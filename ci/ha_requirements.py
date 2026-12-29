"""Print the integration and HA test instance requirements for pip to resolve together."""

import json
from pathlib import Path

import homeassistant

components = Path(homeassistant.__file__).parent / "components"
integration = Path(__file__).resolve().parents[1] / "custom_components" / "web_data_assistant"
manifests = [
    integration,
    components / "frontend",
    components / "scrape",
    components / "rest",
    components / "recorder",
    # The frontend requests HA's service descriptions on first connect.
    # HA imports the base entity platforms even without configured devices.
    components / "camera",
    components / "conversation",
    components / "assist_pipeline",
    components / "tts",
    components / "ffmpeg",
    components / "hassio",
    # HA's native Settings page also loads the RF and IR integration platforms.
    components / "radio_frequency",
    components / "infrared",
]
# Enable aiohttp compression on a bare HA Core installation.
print("isal==1.9.1")
for folder in manifests:
    data = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    for requirement in data.get("requirements", []):
        print(requirement)
