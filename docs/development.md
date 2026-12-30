# Development and validation

The installed integration lives in `custom_components/web_data_assistant`. Keep setup, preview, Edit, Repair and scheduled polling consistent when changing extraction or type conversion.

## Panel

Edit the Lit modules in `frontend/`. HA registers `custom_components/web_data_assistant/frontend/web-data-assistant-panel.js` directly with the manifest version in the URL. The bundle contains its imports, including the default unit choices in `frontend/units.json`. No CDN or build step is needed on the HA host. Commit source and bundle together. Lit’s license is included with the shipped files.

Use Node.js 24 and the locked dependencies.

```sh
npm ci
npm run build
npx playwright install --with-deps chromium --only-shell
npm run test:unit
npm run test:browser
npm run test:coverage
python3 ci/check_coverage.py browser
```

`npm run check:build` rebuilds the panel and fails if the tracked bundle differs. Run it on a clean checkout after committing a frontend change. To format the panel, use `npx prettier --write --print-width 105 "frontend/*.js"` before building.

The Node tests cover the draft model, metadata, number conventions, literal cURL parsing and date tokens. `ci/ha_metadata.mjs` checks the resulting sensor definitions against the unit and statistics rules of every HA version in the live matrix. The Playwright suite uses the shipped panel with fixture WebSocket responses. It covers sequential typing, focused inputs, nested scroll positions, keyboard selection, mobile navigation, stale responses, invalid requests, source lifecycle actions and stable entity keys. The live checks below exercise the real HA frontend and WebSocket API.

The `guide*.spec.js` scenarios check the first-use language, visible controls, phone action bar, keyboard focus, draft preservation, error recovery, visual filters and handoff to the full editor. All five practice flows must finish without a website request or an additional HA command. The fixtures also check submitted definitions, including the original readings when adding to an existing connection.

`tests_browser/accessibility.spec.js` runs axe-core on 17 panel states in each of two representative light and dark palettes. It covers the guide, a validation error, a selected reading, custom words, date and time controls, draft recovery, dashboard status cards, a repair and an edit. The tests require contrast checks to run and report each rule violation with its target. The checker is a development dependency and stays out of the shipped panel. Automated checks complement keyboard and small-screen tests. They cannot establish accessibility for every custom theme or replace testing with people who use assistive technology.

## Python tests

Use Linux with Python 3.14 and a virtual environment. For Windows development, run the HA tests in WSL.

```sh
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-test.txt
python -m pytest -q tests --cov=custom_components.web_data_assistant --cov-branch \
  --cov-report=term-missing --cov-report=html:coverage/python/html \
  --cov-report=json:coverage/python/coverage.json
python ci/check_coverage.py python
```

The fixture suite uses HA 2026.9.2 via `pytest-homeassistant-custom-component`. The pure extraction and selector tests can also run separately with Beautiful Soup installed.

```sh
python tests/test_extraction_preview.py -v
python tests/test_selector_candidates.py -v
```

Tests cover conversion, stale deadlines, conditional requests, real HTTP fixtures, registry cleanup, rollback, access control, optional attributes, response limits and Repairs. Two loopback servers verify the public header allowlist and that credentials and POST bodies stay on trusted redirect hops. Python and JavaScript share `tests/reading_cases.json` for number selection and conversion. Add both a new example and a counterexample when changing parsing rules. A controlled clock tests rate limits and recovery. Generated examples exercise number parsing and HTML text boundaries. Lifecycle checks follow readings through nulls, missing fields, bad values, recovery and restarts. A recorder test queries hourly minimum, time-weighted mean and maximum for a price per kWh. The selector regression counts whole-document scans to keep the performance check independent of machine speed.

### Coverage checks

Pull requests, pushes to `main` and release candidates all run the same validation workflow. GitHub Actions shows each metric in the job summary and publishes HTML and JSON reports for 14 days.

| Suite | Statements | Branches | Other checks |
| --- | ---: | ---: | --- |
| Python integration | 99.9% | 99.75% | Config flow must cover every statement and branch |
| Frontend | 100% | 99.7% | Functions and lines must each reach 100% |

These are separate minimums, evaluated before rounding. The Python report covers the custom integration. The frontend report combines Node and Chromium execution of the project's JavaScript modules. Istanbul instruments a temporary copy and excludes bundled dependencies. The regular browser suite runs first against the unmodified distribution. A missing source file in either report fails validation.

For local review open `coverage/python/html/index.html` or `coverage/browser/index.html`. Use the missing branch details to design an assertion about observable behavior. Keep the two suites independent so gains in one cannot hide losses in the other.

## Real Home Assistant and Scrape

The validation workflow starts independent HA instances on the minimum 2026.9.0, plus 2026.10.0, 2026.11.1 and 2026.12.0. Use a fresh virtual environment for each version, separate from the pytest environment. Install Node and Chromium as above for the full check. HA loads its camera and FFmpeg dependencies when opening Settings. On Ubuntu install `ffmpeg` and `libturbojpeg0` with apt. The HA service-description dependencies may also require Python headers and a C++ compiler.

```sh
python3.14 -m venv .venv-live
. .venv-live/bin/activate
python -m pip install homeassistant==2026.12.0
python ci/ha_requirements.py > "$VIRTUAL_ENV/ha-extras.txt"
python -m pip install -r "$VIRTUAL_ENV/ha-extras.txt"
python -m pip check
WDA_BROWSER=1 python ci/ha_smoke.py
WDA_BROWSER_CACHE=1 WDA_UPGRADE=1 python ci/ha_smoke.py
```

`ci/ha_requirements.py` reads the installed HA manifests and this integration’s requirements. Pip resolves them together so a conflicting Beautiful Soup requirement fails the check. The smoke test starts a temporary loopback HTTP fixture and an isolated HA configuration. It loads Scrape and Web Data Assistant, then drives the deployed panel with a temporary local admin.

On a fresh instance with zero entries, Chromium opens **Settings → Devices & services → Add integration**. It checks the walkthrough link and five examples before any source exists. It tests a failed connection, checks that the form retains the header, clears it, creates a source in Settings and changes the polling interval through **Configure**. The test checks the loaded config entry and saved options inside HA. Authenticated requests to HA's config-entry HTTP views exercise individual values, full JSON, multi-value scraping, optional connection settings, a failed request and retry, and clearing the age limit. Every form must serialize successfully. Direct calls to the flow manager alone skip this serialization step.

The browser also creates, edits and deletes real sources, corrects a 401 while offline, checks the phone layout, extracts a Windows-1252 price split across tags and reads embedded JSON. Chromium opens a second HA panel before exercising both choices on Back and returning with Forward. The hidden-tab test runs HA’s five-minute callbacks early, verifies the panel is removed, resumes the draft and declines browser Back. The guide must create a price sensor, append an availability reading on the same connection and keep following Dublin when the fixture reverses its list after preview. It must also edit a source renamed in Settings and append a price per kWh while an existing wind reading is null. Two separate cold starts with the fixture returning HTTP 503 check that 21 °C still displays as 69.8 °F, the original `data` attribute survives and date, timestamp, binary and status entities remain correct.

The live jobs fail on browser exceptions, HTTP 5xx responses from HA, and unexpected log warnings or errors. The exceptions in `ci/ha_logs.py` cover HA's standard custom integration notice and the two deliberate upstream failures.

The upgrade run needs a full Git checkout containing the pinned 0.2.0, 0.6.0, 0.6.1 and 0.7.0 commits. It saves sources with each historical version and starts a fresh process with the current files and the existing HA storage. It checks user-assigned names, entity and device IDs, options, readings, attributes and registry membership. The 0.7.0 fixture checks that a price split across elements with intervening whitespace still reads 12.99 before and after the upgrade. With `WDA_BROWSER_CACHE=1`, Chromium loads the 0.7.0 bundle with a 60-day-old modification time. The same browser profile and HA origin must run the new version on navigation and a normal reload while the old bundle is still in the cache.

Omit `WDA_BROWSER` for a backend-only boot check. For visual inspection, point `WDA_SCREENSHOTS` at an existing scratch directory outside the repository. No existing HA configuration or credentials are required.

### HACS distribution

The HA 2026.12.0 job uses the official HACS 2.0.5 installer. It verifies the HACS archive checksum and substitutes local Git data for GitHub's repository and download responses so an unpublished commit can be installed. HACS reads the manifests, selects the integration directory, installs the ZIP and reloads HA discovery. The job compares all installed files with the checkout and runs the live tests against that installation. This covers the HACS repository and installation code. It does not sign in to a HACS account or exercise its UI.

Use a clean checkout and the HA 2026.12.0 environment above. The output directory must be new.

```sh
python -m pip install aiogithubapi==26.0.0
scratch="$(mktemp -d)"
gh release download 2.0.5 --repo hacs/integration --pattern hacs.zip --dir "$scratch"
python ci/hacs_install.py "$scratch/hacs.zip" "$scratch/installed"
export WDA_COMPONENTS="$scratch/installed/custom_components"
WDA_BROWSER=1 python ci/ha_smoke.py
WDA_BROWSER_CACHE=1 WDA_UPGRADE=1 python ci/ha_smoke.py
unset WDA_COMPONENTS
```

For a published release, check out its tag and supply `--archive /path/to/tag.zip` to validate the downloaded GitHub source archive instead of creating one from HEAD.

## Releases

A pull request runs **Validate**. Merging does not publish a release. To publish from `main`, open **Actions → Release → Run workflow**, enter a semantic version without the leading `v` and choose whether it is a prerelease. The workflow reruns validation, checks that `main` has not moved, updates the manifest version if needed and creates the tag and GitHub release. HACS uses the tagged repository directly.
