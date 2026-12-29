"""Install the candidate through pinned HACS, using the local Git archive as GitHub."""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from homeassistant import loader
from homeassistant.core import HomeAssistant

HACS_SHA256 = "97be6b824a4f38e683728cc6dd72367f6b8bad0a43428b1b3b987a3087adf413"
REPO = "conorod1992/Web-Data-Assistant"
DOMAIN = "web_data_assistant"


async def install(directory: Path, archive: bytes) -> None:
    """HACS validates metadata, picks the remote directory, installs and reloads HA."""
    from custom_components.hacs.base import HacsBase
    from custom_components.hacs.repositories.integration import (
        HacsIntegrationRepository,
    )

    hass = HomeAssistant(str(directory))
    loader.async_setup(hass)
    hacs = HacsBase()
    hacs.hass = hass
    hacs.core.config_path = directory
    repo = HacsIntegrationRepository(hacs, REPO)
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        # GitHub prefixes every entry with the repository and release name.
        prefix = bundle.namelist()[0].partition("/")[0] + "/"
        for item in bundle.infolist():
            assert item.filename.startswith(prefix)
            name = item.filename.partition("/")[2].rstrip("/")
            if name:
                repo.tree.append(
                    SimpleNamespace(
                        full_path=name, filename=Path(name).name, is_directory=item.is_dir()
                    )
                )
        contents = {
            name: bundle.read(prefix + name)
            for name in ("hacs.json", f"custom_components/{DOMAIN}/manifest.json")
        }

    manifest = json.loads(contents[f"custom_components/{DOMAIN}/manifest.json"])
    tag = "v" + manifest["version"]
    repo.data.default_branch = "main"
    repo.data.last_version = tag
    repo.data.first_install = True
    repo.ref = f"tags/{tag}"

    # Substitute only remote reads. A PR has no published tag or GitHub archive yet.
    repo.common_update_data = AsyncMock()
    hacs.githubapi = SimpleNamespace(repos=SimpleNamespace(contents={}))

    async def github(*, path, repository, **kwargs):
        assert repository == REPO
        content = base64.b64encode(contents[path]).decode()
        return SimpleNamespace(data=SimpleNamespace(content=content))

    async def download(url, **kwargs):
        assert url == f"https://github.com/{REPO}/archive/refs/tags/{tag}.zip"
        return archive

    hacs.async_github_api_method = github
    hacs.async_download_file = download
    try:
        assert DOMAIN not in await loader.async_get_custom_components(hass)
        assert await repo.validate_repository()
        assert repo.data.domain == DOMAIN and repo.data.config_flow
        assert repo.repository_manifest.name == "Web Data Assistant"
        assert not repo.repository_manifest.content_in_root
        assert repo.repository_manifest.homeassistant == "2026.9.0"
        await repo.async_install(version=tag)
        assert repo.data.installed_version == tag
        components = await loader.async_get_custom_components(hass)
        assert components[DOMAIN].version == manifest["version"]
    finally:
        await hass.async_stop()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hacs_zip", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--archive", type=Path, help="Verify an already published GitHub tag ZIP")
    args = parser.parse_args()
    hacs_zip, output = args.hacs_zip, args.output.resolve()
    if hashlib.sha256(hacs_zip.read_bytes()).hexdigest() != HACS_SHA256:
        raise ValueError("Unexpected HACS 2.0.5 release archive")
    output.mkdir()
    (output / "custom_components").mkdir()
    sys.path.insert(0, str(output.resolve()))
    archive = (
        args.archive.read_bytes()
        if args.archive
        else subprocess.check_output(
            ["git", "archive", "--format=zip", "--prefix=candidate/", "HEAD"]
        )
    )
    with tempfile.TemporaryDirectory() as temp:
        with zipfile.ZipFile(hacs_zip) as bundle:
            bundle.extractall(Path(temp, "custom_components", "hacs"))
        sys.path.insert(0, temp)
        asyncio.run(install(output, archive))

    installed = output / "custom_components" / DOMAIN
    assert {p.name for p in installed.parent.iterdir()} == {DOMAIN}
    expected = Path("custom_components", DOMAIN)
    files = subprocess.check_output(["git", "ls-files", "-z", str(expected)]).decode()
    tracked = set(files.strip("\x00").split("\x00"))
    assert tracked == {
        p.relative_to(output).as_posix()
        for p in installed.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts
    }
    for name in tracked:
        assert (output / name).read_bytes() == Path(name).read_bytes(), name
    print("Verified HACS installation and Home Assistant discovery of all tracked files.")


if __name__ == "__main__":
    main()
