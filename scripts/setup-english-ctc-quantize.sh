#!/usr/bin/env bash
# Optional experiment; not part of default client installation.
set -euo pipefail
quantize_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
bash "$quantize_scripts/setup-local-inference.sh"
quantize_env="${LISTENING_LOCAL_INFERENCE_ENV:-${XDG_CACHE_HOME:-$HOME/.cache}/listening/local-inference}"
uv pip install --python "$quantize_env/bin/python" -r "$quantize_scripts/requirements-english-ctc-quantize.txt"
