#!/usr/bin/env bash
set -euo pipefail
setup_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node --experimental-strip-types "$setup_scripts/setup-export-documents.mjs" "$@"
