#!/usr/bin/env bash
set -euo pipefail
ocr_device="${LISTENING_OCR_DEVICE:-cpu}"
if [[ "$ocr_device" == cpu ]]; then
  ocr_scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  exec bash "$ocr_scripts/setup-local-inference.sh"
fi
case "$ocr_device" in
  cpu) ocr_suffix="rapidocr"; ocr_runtime="onnxruntime==1.23.2" ;;
  cuda) ocr_suffix="rapidocr-cuda"; ocr_runtime="onnxruntime-gpu[cuda,cudnn]==1.23.2" ;;
  *) printf 'LISTENING_OCR_DEVICE must be cpu or cuda\n' >&2; exit 1 ;;
esac
ocr_env="${LISTENING_OCR_ENV:-${XDG_CACHE_HOME:-$HOME/.cache}/listening/$ocr_suffix}"
if [[ ! -x "$ocr_env/bin/python" ]]; then uv venv "$ocr_env"; fi
uv pip install --python "$ocr_env/bin/python" 'rapidocr==3.4.1' "$ocr_runtime"
printf 'OCR installed: %s\n' "$ocr_env/bin/python"
