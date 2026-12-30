"""Config flow for Web Data Assistant."""

from __future__ import annotations

import json
from typing import Any

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.config_entries import ConfigFlowResult
from homeassistant.core import callback
from homeassistant.helpers.selector import (
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)
from homeassistant.util import slugify

from .client import (
    WebDataClient,
    WebDataConnectionError,
    WebDataError,
    WebDataRedirectAuthError,
    WebDataRedirectError,
)
from .const import (
    CONF_ENTITIES,
    CONF_FAILURE_MODE,
    CONF_HEADERS,
    CONF_MAX_STALE_MINUTES,
    CONF_METHOD,
    CONF_PAYLOAD,
    CONF_SCAN_INTERVAL,
    CONF_SEARCH_TEXT,
    CONF_SOURCE_NAME,
    CONF_SOURCE_TYPE,
    CONF_UNIT,
    CONF_URL,
    CONF_VERIFY_SSL,
    DEFAULT_FAILURE_MODE,
    DEFAULT_SCAN_INTERVAL_MINUTES,
    DEFAULT_VERIFY_SSL,
    DOMAIN,
    FAILURE_MODES,
    FAILURE_UNAVAILABLE,
    MAX_READING_LENGTH,
    MAX_READINGS,
    METHOD_GET,
    METHOD_POST,
    NUMBER_FORMATS,
    SOURCE_JSON,
    SOURCE_SCRAPE,
    VALUE_BOOLEAN,
    VALUE_JSON,
    VALUE_NUMBER,
    VALUE_TEXT,
)
from .extraction import discover_json_candidates, find_html_text_matches
from .frontend import async_register_frontend
from .models import HtmlMatch, JsonCandidate, WebDataEntityConfig
from .urls import display_origin
from .values import is_price_unit, number_format, parse_number
from .websocket import async_register_websocket_commands


class WebDataAssistantConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Handle a config flow for Web Data Assistant."""

    VERSION = 1
    MINOR_VERSION = 2

    def __init__(self) -> None:
        """Initialise flow state."""
        self._source: dict[str, Any] = {}
        self._response_text: str | None = None
        self._json_candidates: list[JsonCandidate] = []
        self._json_truncated = False
        self._html_matches: list[HtmlMatch] = []
        self._search_text: str = ""
        self._pending_html_match: HtmlMatch | None = None

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Choose the kind of data source to create."""
        async_register_websocket_commands(self.hass)
        await async_register_frontend(self.hass)

        if user_input is not None:
            submitted = dict(user_input)
            if submitted.pop("_panel_create", False):
                title = str(submitted[CONF_SOURCE_NAME]).strip() or "Web data source"
                return self.async_create_entry(title=title, data=submitted)
            submitted[CONF_SOURCE_NAME] = str(submitted[CONF_SOURCE_NAME]).strip()
            self._source.update(submitted)
            return await self.async_step_source()

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_SOURCE_NAME): vol.All(
                        str,
                        vol.Strip,
                        vol.Length(min=1, max=100),
                    ),
                    vol.Required(CONF_SOURCE_TYPE, default=SOURCE_SCRAPE): SelectSelector(
                        SelectSelectorConfig(
                            options=[SOURCE_SCRAPE, SOURCE_JSON],
                            mode=SelectSelectorMode.LIST,
                            translation_key="source_type",
                        )
                    ),
                }
            ),
        )

    async def async_step_source(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for an address before exposing optional request settings."""
        return await self._async_connect(user_input, advanced=False)

    async def async_step_connection(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Only show headers, POST and certificate options on request."""
        return await self._async_connect(user_input, advanced=True)

    async def _async_connect(
        self, user_input: dict[str, Any] | None, *, advanced: bool
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            user_input = dict(user_input)
            url = str(user_input.get(CONF_URL, "")).strip()
            if not self._is_http_url(url):
                errors[CONF_URL] = "invalid_url"
            elif user_input.pop("connection_options", False):
                self._source[CONF_URL] = url
                return await self.async_step_connection()

            try:
                headers = self._parse_headers(user_input.get(CONF_HEADERS, ""))
            except ValueError:
                errors[CONF_HEADERS] = "invalid_headers"

            if not errors:
                user_input.setdefault(CONF_METHOD, METHOD_GET)
                user_input.setdefault(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL)
                self._source.pop(CONF_PAYLOAD, None)
                self._source.update(user_input)
                self._source[CONF_URL] = url
                self._source[CONF_HEADERS] = headers
                if not self._source.get(CONF_PAYLOAD):
                    self._source.pop(CONF_PAYLOAD, None)

                client = WebDataClient(self.hass)
                try:
                    response = await client.async_fetch(
                        self._source[CONF_URL],
                        method=self._source.get(CONF_METHOD, METHOD_GET),
                        headers=headers,
                        payload=self._source.get(CONF_PAYLOAD),
                        verify_ssl=self._source.get(CONF_VERIFY_SSL, DEFAULT_VERIFY_SSL),
                        parse_json=self._source[CONF_SOURCE_TYPE] == SOURCE_JSON,
                    )
                except WebDataRedirectAuthError:
                    errors["base"] = "redirect_auth"
                except WebDataRedirectError:
                    errors["base"] = "unsafe_redirect"
                except WebDataConnectionError as err:
                    errors["base"] = {
                        401: "unauthorized",
                        403: "forbidden",
                        404: "not_found",
                        429: "rate_limited",
                    }.get(err.status, "cannot_connect")
                except WebDataError:
                    errors["base"] = "cannot_connect"
                else:
                    self._response_text = response.text
                    if self._source[CONF_SOURCE_TYPE] == SOURCE_JSON:
                        (
                            self._json_candidates,
                            self._json_truncated,
                        ) = discover_json_candidates(response.json_data)
                        if not self._json_candidates:
                            errors["base"] = "no_json_values"
                        else:
                            return await self.async_step_json_mode()
                    else:
                        return await self.async_step_scrape_search()

        fields = {
            vol.Required(
                CONF_URL, description={"suggested_value": self._source.get(CONF_URL, "")}
            ): TextSelector(TextSelectorConfig(type=TextSelectorType.URL)),
        }
        if advanced:
            fields.update(
                {
                    vol.Required(CONF_METHOD, default=METHOD_GET): SelectSelector(
                        SelectSelectorConfig(options=[METHOD_GET, METHOD_POST])
                    ),
                    vol.Optional(CONF_HEADERS): TextSelector(TextSelectorConfig(multiline=True)),
                    vol.Optional(CONF_PAYLOAD): TextSelector(TextSelectorConfig(multiline=True)),
                    vol.Required(CONF_VERIFY_SSL, default=DEFAULT_VERIFY_SSL): bool,
                }
            )
        else:
            fields[vol.Optional("connection_options", default=False)] = bool

        return self.async_show_form(
            step_id="connection" if advanced else "source",
            # Redisplay the submitted text only within this active admin flow.
            # A cleared field must never fall back to a previously submitted key.
            data_schema=self.add_suggested_values_to_schema(vol.Schema(fields), user_input or {}),
            errors=errors,
        )

    async def async_step_json_mode(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Choose how a JSON response should be represented."""
        return self.async_show_menu(
            step_id="json_mode",
            menu_options=["json_values", "json_full"],
        )

    async def async_step_json_values(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Let the user select scalar values discovered in a JSON response."""
        errors: dict[str, str] = {}
        candidate_map = {candidate.path: candidate for candidate in self._json_candidates}

        if user_input is not None:
            selected: list[str] = user_input.get("selected_values", [])
            if len(selected) > MAX_READINGS:
                errors["base"] = "too_many_readings"
            elif not selected:
                errors["base"] = "select_value"
            else:
                entities: list[dict[str, Any]] = []
                for path in selected:
                    candidate = candidate_map.get(path)
                    if candidate is None:
                        continue
                    name = self._friendly_json_name(candidate.display_path)
                    entities.append(
                        WebDataEntityConfig(
                            key=self._unique_key(path, entities),
                            name=name,
                            path=path,
                            value_type=self._infer_value_type(candidate.value),
                        ).as_dict()
                    )
                if entities:
                    self._source[CONF_ENTITIES] = entities
                    return await self.async_step_behaviour()
                errors["base"] = "select_value"

        options = [
            SelectOptionDict(
                value=candidate.path,
                label=f"{candidate.display_path} — {candidate.preview}",
            )
            for candidate in self._json_candidates
        ]
        limit_note = (
            "Only the first 250 readings are shown."
            if self._json_truncated
            else "All available readings are shown."
        )
        return self.async_show_form(
            step_id="json_values",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema(
                    {
                        vol.Required("selected_values"): SelectSelector(
                            SelectSelectorConfig(options=options, multiple=True)
                        )
                    }
                ),
                user_input or {},
            ),
            errors=errors,
            description_placeholders={
                "count": str(len(options)),
                "limit_note": limit_note,
            },
        )

    async def async_step_json_full(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Create one sensor retaining the complete JSON document as attributes."""
        if user_input is not None and user_input.get("confirm"):
            self._source[CONF_ENTITIES] = [
                WebDataEntityConfig(
                    key="full_response",
                    name=self._source[CONF_SOURCE_NAME],
                    path="",
                    value_type=VALUE_JSON,
                ).as_dict()
            ]
            return await self.async_step_behaviour()

        return self.async_show_form(
            step_id="json_full",
            data_schema=vol.Schema({vol.Required("confirm", default=False): bool}),
        )

    async def async_step_scrape_search(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Find HTML elements using text the user can currently see."""
        errors: dict[str, str] = {}
        if user_input is not None:
            self._search_text = user_input[CONF_SEARCH_TEXT].strip()
            if self._response_text is None:
                return await self.async_step_source()
            self._html_matches = await self.hass.async_add_executor_job(
                find_html_text_matches,
                self._response_text,
                self._search_text,
            )
            if not self._html_matches:
                errors["base"] = "text_not_found"
            elif len(self._html_matches) == 1:
                return await self._async_use_html_match(self._html_matches[0])
            else:
                return await self.async_step_scrape_match()

        return self.async_show_form(
            step_id="scrape_search",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_SEARCH_TEXT): vol.All(
                        str,
                        vol.Strip,
                        vol.Length(min=1, max=500),
                    )
                }
            ),
            errors=errors,
        )

    async def async_step_scrape_match(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Disambiguate multiple HTML text matches."""
        if user_input is not None:
            index = int(user_input["match"])
            if 0 <= index < len(self._html_matches):
                return await self._async_use_html_match(self._html_matches[index])

        options = [
            SelectOptionDict(
                value=str(index),
                label=f"{match.text} — {match.context}",
            )
            for index, match in enumerate(self._html_matches)
        ]
        return self.async_show_form(
            step_id="scrape_match",
            data_schema=vol.Schema(
                {vol.Required("match"): SelectSelector(SelectSelectorConfig(options=options))}
            ),
            description_placeholders={"count": str(len(options))},
        )

    async def _async_use_html_match(self, match: HtmlMatch) -> ConfigFlowResult:
        """Store a selected HTML match temporarily and collect sensor details."""
        self._pending_html_match = match
        return await self.async_step_scrape_value()

    async def async_step_scrape_value(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Name one selected page value and optionally add another."""
        errors: dict[str, str] = {}
        entities = list(self._source.get(CONF_ENTITIES, []))
        match = self._pending_html_match
        if match is None:
            return await self.async_step_scrape_search()

        fmt = number_format(match.text, None)
        if user_input is not None:
            name = str(user_input.get("sensor_name", "")).strip()
            unit = str(user_input.get(CONF_UNIT, "")).strip()
            fmt = user_input.get("number_format", "auto")
            if fmt == "auto":
                fmt = number_format(match.text, unit)
            if not name:
                errors["sensor_name"] = "required"
            elif unit and not self._valid_reading(match.text, unit, fmt):
                errors[CONF_UNIT] = "invalid_number"
            elif unit and fmt == "auto":
                errors["number_format"] = "choose_format"
            elif any(
                entity.get("selector") == match.selector
                and int(entity.get("index", 0)) == match.index
                for entity in entities
            ):
                errors["base"] = "duplicate_value"
            else:
                entity = WebDataEntityConfig(
                    key=self._unique_key(name, entities),
                    name=name,
                    selector=match.selector,
                    index=match.index,
                    unit=unit or None,
                    value_type=VALUE_NUMBER if unit else VALUE_TEXT,
                    number_format=fmt if unit else "auto",
                    state_class="measurement" if is_price_unit(unit) else None,
                ).as_dict()
                entities.append(entity)
                self._source[CONF_ENTITIES] = entities
                self._pending_html_match = None
                self._html_matches = []
                self._search_text = ""
                if user_input.get("add_another") and len(entities) < MAX_READINGS:
                    return await self.async_step_scrape_search()
                return await self.async_step_behaviour()

        default_name = self._source[CONF_SOURCE_NAME] if not entities else ""
        return self.async_show_form(
            step_id="scrape_value",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema(
                    {
                        vol.Required("sensor_name", default=default_name): vol.All(
                            str,
                            vol.Strip,
                            vol.Length(min=1, max=100),
                        ),
                        vol.Optional(CONF_UNIT): str,
                        vol.Optional("number_format", default=fmt): SelectSelector(
                            SelectSelectorConfig(
                                options=list(NUMBER_FORMATS), translation_key="number_format"
                            )
                        ),
                        **(
                            {vol.Required("add_another", default=False): bool}
                            if len(entities) + 1 < MAX_READINGS
                            else {}
                        ),
                    }
                ),
                user_input or {},
            ),
            errors=errors,
            description_placeholders={
                "value": match.text or "(selected value)",
                "count": str(len(entities)),
            },
        )

    async def async_step_behaviour(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Configure refresh and failure behaviour."""
        if user_input is not None:
            self._source.update(user_input)
            if self._source.get(CONF_FAILURE_MODE) == FAILURE_UNAVAILABLE:
                self._source.pop(CONF_MAX_STALE_MINUTES, None)
            elif not self._source.get(CONF_MAX_STALE_MINUTES):
                self._source.pop(CONF_MAX_STALE_MINUTES, None)
            return self.async_create_entry(
                title=self._source[CONF_SOURCE_NAME],
                data=self._source,
            )

        return self.async_show_form(
            step_id="behaviour",
            data_schema=vol.Schema(
                {
                    vol.Required(
                        CONF_SCAN_INTERVAL,
                        default=DEFAULT_SCAN_INTERVAL_MINUTES,
                    ): vol.All(vol.Coerce(int), vol.Range(min=1, max=1440)),
                    vol.Required(
                        CONF_FAILURE_MODE,
                        default=DEFAULT_FAILURE_MODE,
                    ): SelectSelector(
                        SelectSelectorConfig(
                            options=list(FAILURE_MODES),
                            translation_key="failure_mode",
                        )
                    ),
                    vol.Optional(CONF_MAX_STALE_MINUTES): vol.All(
                        vol.Coerce(int), vol.Range(min=1, max=525600)
                    ),
                }
            ),
        )

    @staticmethod
    def _valid_reading(value: str, unit: str, fmt: str) -> bool:
        try:
            parse_number(value, unit, fmt)
        except ValueError:
            return False
        return True

    @staticmethod
    def _parse_headers(value: str | dict[str, str]) -> dict[str, str]:
        """Parse optional JSON headers entered in the flow."""
        if isinstance(value, dict):
            return {str(key): str(item) for key, item in value.items()}
        if not value or not value.strip():
            return {}
        parsed = json.loads(value)
        if not isinstance(parsed, dict):
            raise ValueError("Headers must be a JSON object")
        return {str(key): str(item) for key, item in parsed.items()}

    @staticmethod
    def _is_http_url(value: str) -> bool:
        """Return whether a URL is a usable HTTP(S) endpoint."""
        return bool(display_origin(value))

    @staticmethod
    def _infer_value_type(value: Any) -> str:
        """Infer a basic entity value type from a JSON scalar."""
        if isinstance(value, bool):
            return VALUE_BOOLEAN
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return VALUE_NUMBER
        return VALUE_TEXT

    @staticmethod
    def _friendly_json_name(display_path: str) -> str:
        """Turn a discovered JSON path into a friendly entity name."""
        leaf = display_path.rsplit(".", 1)[-1]
        name = leaf.replace("_", " ").replace("-", " ").strip().title()
        return name[:MAX_READING_LENGTH].rstrip() or "Web value"

    @staticmethod
    def _unique_key(path: str, entities: list[dict[str, Any]]) -> str:
        """Create a stable unique entity key for the selected path."""
        base = slugify(path.replace("/", "_"))[:MAX_READING_LENGTH] or "root"
        existing = {str(entity["key"]) for entity in entities}
        if base not in existing:
            return base
        index = 2
        while True:
            suffix = f"_{index}"
            key = base[: MAX_READING_LENGTH - len(suffix)] + suffix
            if key not in existing:
                return key
            index += 1

    @staticmethod
    @callback
    def async_get_options_flow(
        config_entry: config_entries.ConfigEntry,
    ) -> "WebDataAssistantOptionsFlow":
        """Return the options flow."""
        return WebDataAssistantOptionsFlow()


class WebDataAssistantOptionsFlow(config_entries.OptionsFlowWithReload):
    """Manage refresh and failure settings after setup."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Manage Web Data Assistant options."""
        if user_input is not None:
            if user_input.get(CONF_FAILURE_MODE) == FAILURE_UNAVAILABLE or not user_input.get(
                CONF_MAX_STALE_MINUTES
            ):
                # An explicit null overrides a limit inherited from entry.data.
                user_input[CONF_MAX_STALE_MINUTES] = None
            return self.async_create_entry(data=user_input)

        defaults = {
            CONF_SCAN_INTERVAL: self.config_entry.options.get(
                CONF_SCAN_INTERVAL,
                self.config_entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_MINUTES),
            ),
            CONF_FAILURE_MODE: self.config_entry.options.get(
                CONF_FAILURE_MODE,
                self.config_entry.data.get(CONF_FAILURE_MODE, DEFAULT_FAILURE_MODE),
            ),
        }
        stale = self.config_entry.options.get(
            CONF_MAX_STALE_MINUTES,
            self.config_entry.data.get(CONF_MAX_STALE_MINUTES),
        )
        if stale:
            defaults[CONF_MAX_STALE_MINUTES] = stale

        schema = vol.Schema(
            {
                vol.Required(CONF_SCAN_INTERVAL): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=1440)
                ),
                vol.Required(CONF_FAILURE_MODE): SelectSelector(
                    SelectSelectorConfig(
                        options=list(FAILURE_MODES),
                        translation_key="failure_mode",
                    )
                ),
                vol.Optional(CONF_MAX_STALE_MINUTES): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=525600)
                ),
            }
        )
        return self.async_show_form(
            step_id="init",
            data_schema=self.add_suggested_values_to_schema(schema, defaults),
        )
