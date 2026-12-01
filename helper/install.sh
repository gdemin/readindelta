#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/readindelta"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/readindelta"
CONFIG_PATH="$CONFIG_DIR/config.json"
HOST_SCRIPT="$DATA_DIR/readindelta_host.py"
MANIFEST="$ROOT/extension/manifest.json"

EXT_ID_OVERRIDE=""
UNINSTALL=0
PURGE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --extension-id)
      EXT_ID_OVERRIDE="${2:-}"
      shift 2
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --purge)
      PURGE=1
      shift
      ;;
    *)
      echo "Неизвестный аргумент: $1" >&2
      echo "Использование: $0 [--extension-id ID] [--uninstall] [--purge]" >&2
      exit 1
      ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "Нужен python3." >&2
  exit 1
fi

if ! command -v convert >/dev/null 2>&1 && ! command -v magick >/dev/null 2>&1; then
  echo "Внимание: ImageMagick не найден. Картинки не будут сжиматься," >&2
  echo "и помощник сможет приложить только готовый JPEG/PNG до 400 КБ." >&2
fi

if [[ ! -f "$MANIFEST" ]]; then
  echo "Не найден $MANIFEST" >&2
  exit 1
fi

BROWSER_DIRS=(
  "$HOME/.config/google-chrome"
  "$HOME/.config/google-chrome-beta"
  "$HOME/.config/chromium"
  "$HOME/.config/yandex-browser"
  "$HOME/.config/yandex-browser-beta"
  "$HOME/.config/BraveSoftware/Brave-Browser"
  "$HOME/.config/microsoft-edge"
  "$HOME/.config/vivaldi"
  "$HOME/.config/opera"
)

write_host_manifest() {
  local browser_dir="$1"
  local target_dir="$browser_dir/NativeMessagingHosts"
  local target="$target_dir/com.readindelta.host.json"
  mkdir -p "$target_dir"
  python3 - "$HOST_SCRIPT" "$EXT_ID" "$target" <<'PY'
import json
import sys

host_path, ext_id, target = sys.argv[1:4]
payload = {
    "name": "com.readindelta.host",
    "description": "ReadInDelta SMTP helper",
    "path": host_path,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{ext_id}/"],
}
with open(target, "w", encoding="utf-8") as handle:
    json.dump(payload, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
  echo "  $target"
}

EXT_ID="$EXT_ID_OVERRIDE"
if [[ -z "$EXT_ID" ]]; then
  EXT_ID="$(python3 - "$MANIFEST" <<'PY'
import base64
import hashlib
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    manifest = json.load(handle)
key = manifest.get("key")
if not key:
    raise SystemExit("В manifest.json нет поля key — ID расширения будет нестабильным.")
der = base64.b64decode(key)
digest = hashlib.sha256(der).hexdigest()[:32]
print("".join(chr(ord("a") + int(ch, 16)) for ch in digest), end="")
PY
)"
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  echo "Удаляю Native Messaging-манифесты ReadInDelta…"
  for browser_dir in "${BROWSER_DIRS[@]}"; do
    rm -f "$browser_dir/NativeMessagingHosts/com.readindelta.host.json"
  done
  if [[ "$PURGE" -eq 1 ]]; then
    rm -rf "$DATA_DIR" "$CONFIG_DIR"
    echo "Удалены данные и конфиг."
  else
    echo "Конфиг оставлен: $CONFIG_PATH"
    echo "Для полного удаления: $0 --uninstall --purge"
  fi
  exit 0
fi

mkdir -p "$DATA_DIR" "$CONFIG_DIR"
cp "$SCRIPT_DIR/readindelta_host.py" "$HOST_SCRIPT"
if [[ -f "$SCRIPT_DIR/sample.jpg" ]]; then
  cp "$SCRIPT_DIR/sample.jpg" "$DATA_DIR/sample.jpg"
fi
chmod 755 "$HOST_SCRIPT"

python3 "$HOST_SCRIPT" --init >/dev/null

echo "ReadInDelta helper установлен."
echo
echo "  Host script:   $HOST_SCRIPT"
echo "  Config:        $CONFIG_PATH"
echo "  Extension ID:  $EXT_ID"
echo

INSTALLED=0
for browser_dir in "${BROWSER_DIRS[@]}"; do
  if [[ -d "$browser_dir" ]]; then
    write_host_manifest "$browser_dir"
    INSTALLED=$((INSTALLED + 1))
  fi
done

if [[ "$INSTALLED" -eq 0 ]]; then
  echo "Профили браузеров не найдены, пишу в стандартные каталоги Chrome/Chromium/Yandex:"
  for browser_dir in \
    "$HOME/.config/google-chrome" \
    "$HOME/.config/chromium" \
    "$HOME/.config/yandex-browser"; do
    write_host_manifest "$browser_dir"
  done
fi

TOKEN="$(python3 - "$CONFIG_PATH" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    config = json.load(handle)
print(config.get("http", {}).get("token", ""), end="")
PY
)"

echo
echo "  HTTP token:    $TOKEN"
echo
echo "Дальше:"
echo "  1. Откройте chrome://extensions (Яндекс: browser://extensions)."
echo "  2. Включите Developer mode и загрузите unpacked: $ROOT/extension"
echo "  3. Убедитесь, что ID расширения совпадает с $EXT_ID."
echo "     Если нет — перезапустите: $0 --extension-id <фактический ID>"
echo "  4. Откройте настройки расширения и заполните SMTP."
echo "  5. Нажмите «Сохранить и отправить тест»."
echo
