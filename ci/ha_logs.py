"""Fail live tests on HA errors and warnings, even after a successful API result."""

import logging


class CheckLogs(logging.Handler):
    """Observe startup, background tasks and shutdown, including aiohttp handlers."""

    def __init__(self, *, offline=False, expired_key=False):
        super().__init__(logging.WARNING)
        self.failures: list[str] = []
        self.expected = set()
        if offline:
            self.expected.add("Error fetching Local weather source data: Source returned HTTP 503")
        if expired_key:
            self.expected.add(
                "Error fetching Updated kitchen source data: Source returned HTTP 401. "
                "Check the API key or sign-in details."
            )

    def emit(self, record):
        # Expected on every boot for any custom integration.
        if (
            record.name == "homeassistant.loader"
            and record.levelno == logging.WARNING
            and record.getMessage().startswith(
                "We found a custom integration web_data_assistant which has not been tested"
            )
        ):
            return
        if (
            record.name == "custom_components.web_data_assistant.coordinator"
            and record.levelno == logging.ERROR
            and not record.exc_info
            and record.getMessage() in self.expected
        ):
            return
        self.failures.append(f"{record.name} {record.levelname}: {self.format(record)}")

    def __enter__(self):
        logging.getLogger().addHandler(self)
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        logging.getLogger().removeHandler(self)
        self.close()
        if self.failures:
            message = "Unexpected Home Assistant logs:\n" + "\n".join(self.failures)
            if exc_value is not None:
                exc_value.add_note(message)
            else:
                raise AssertionError(message)
