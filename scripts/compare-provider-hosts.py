"""Read-only route comparison; never prints tokens, headers, URL queries or credentials."""

import json
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

application = json.loads(
    (Path.home() / ".local/share/listening/secrets.json").read_text()
)
codex = tomllib.loads((Path.home() / ".codex/config.toml").read_text())
provider = codex.get("model_providers", {}).get(codex.get("model_provider"), {})
app_host = urlsplit(application.get("text", {}).get("baseURL", "")).hostname
codex_host = urlsplit(provider.get("base_url", "")).hostname
print(
    json.dumps(
        {
            "applicationHost": app_host,
            "codexHost": codex_host,
            "sameHost": bool(app_host and app_host == codex_host),
        }
    )
)
