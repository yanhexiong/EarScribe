#!/usr/bin/env bash
set -euo pipefail
setup_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "$setup_scripts/setup-local-inference.mjs" "$@"
