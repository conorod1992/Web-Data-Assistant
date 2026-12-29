# Development and validation

The installed integration lives in `custom_components/web_data_assistant`. Keep setup, preview, Edit, Repair and scheduled polling consistent when changing extraction or type conversion.

## Panel

Edit the Lit modules in `frontend/`. The deployable entry point imports the bundled `custom_components/web_data_assistant/frontend/web-data-assistant-panel.js`. No CDN or build step is needed on the HA host. Commit source and bundle together. Lit’s license is included with the shipped files.

Use Node.js 24 and the locked dependencies.

```sh
npm ci
npm run build
npx playwright install --with-deps chromium --only-shell
npm run test:browser
```

`npm run check:build` rebuilds the panel and fails if the tracked bundle differs. Run it on a clean checkout after committing a frontend change. To format the panel, use `npx prettier --write --print-width 105 "frontend/*.js"` before building.

The Playwright suite uses the shipped panel with fixture WebSocket responses. It covers sequential typing, focused inputs, nested scroll positions, keyboard selection, mobile navigation, stale responses, invalid requests, source lifecycle actions and stable entity keys. The live checks below exercise the real HA frontend and WebSocket API.

## Python tests

Use Linux with Python 3.14 and a virtual environment. For Windows development, run the HA tests in WSL.

```sh
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-test.txt
python -m pytest -q tests
```

The fixture suite uses HA 2026.9.2 via `pytest-homeassistant-custom-component`. The pure extraction and selector tests can also run separately with Beautiful Soup installed.

```sh
python tests/test_extraction_preview.py -v
python tests/test_selector_candidates.py -v
```

Tests cover conversion, stale deadlines, conditional requests, real HTTP fixtures, registry cleanup, rollback, access control, optional attributes, response limits and Repairs. The selector regression counts whole-document scans to keep the performance check independent of machine speed.

## Real Home Assistant and Scrape

The validation workflow starts independent HA instances on 2026.10.0, 2026.11.1 and 2026.12.0. Use a fresh virtual environment for each version, separate from the pytest environment. Install Node and Chromium as above for the full check. The HA service-description dependencies may require Python headers and a C++ compiler.

```sh
python3.14 -m venv .venv-live
. .venv-live/bin/activate
python -m pip install homeassistant==2026.12.0
python ci/ha_requirements.py > "$VIRTUAL_ENV/ha-extras.txt"
python -m pip install -r "$VIRTUAL_ENV/ha-extras.txt"
python -m pip check
WDA_BROWSER=1 python ci/ha_smoke.py
```

`ci/ha_requirements.py` reads the installed HA manifests and this integration’s requirements. Pip resolves them together so a conflicting Beautiful Soup requirement fails the check. The smoke test starts a temporary loopback HTTP fixture and an isolated HA configuration. It loads Scrape and Web Data Assistant, then drives the deployed panel with a temporary local admin.

The browser creates, edits and deletes real sources, corrects a 401 while offline, checks the phone layout, extracts a Windows-1252 price split across tags and reads embedded JSON. Two separate cold starts with the fixture returning HTTP 503 check that 21 °C still displays as 69.8 °F, the original `data` attribute survives and date, timestamp, binary and status entities remain correct.

Omit `WDA_BROWSER` for a backend-only boot check. For visual inspection, point `WDA_SCREENSHOTS` at an existing scratch directory outside the repository. No existing HA configuration or credentials are required.

## Releases

A pull request runs **Validate**. Merging does not publish a release. To publish from `main`, open **Actions → Release → Run workflow**, enter a semantic version without the leading `v` and choose whether it is a prerelease. The workflow reruns validation, checks that `main` has not moved, updates the manifest version if needed and creates the tag and GitHub release. HACS uses the tagged repository directly.
