#!/usr/bin/env bash
# Developers only; never invoked by worker or client installation.
set -euo pipefail
build_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
build_env="${LISTENING_CTC_BUILD_ENV:-${XDG_CACHE_HOME:-$HOME/.cache}/listening/english-ctc-build}"
if [[ ! -x "$build_env/bin/python" ]]; then uv venv --python 3.11 "$build_env"; fi
uv pip install --python "$build_env/bin/python" -r "$build_scripts/requirements-english-ctc-build.txt" --extra-index-url https://download.pytorch.org/whl/cpu
printf 'Developer exporter: %s\n' "$build_env/bin/python"
