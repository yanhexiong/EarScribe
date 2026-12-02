#!/usr/bin/env bash
set -euo pipefail
ctc_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$ctc_scripts/setup-local-inference.sh"
