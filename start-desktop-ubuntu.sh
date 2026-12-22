#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "✖ Node.js 20+ غير مثبت."
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs"
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "✖ نسخة Node.js ($(node -v)) قديمة — المطلوب Node.js 20 أو أحدث."
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "✖ python3 غير مثبت."
  echo "  sudo apt-get update && sudo apt-get install -y python3 python3-tk"
  exit 1
fi

if ! python3 -c "import tkinter" >/dev/null 2>&1; then
  echo "⚠ مكتبة python3-tk غير مثبتة."
  if [ -t 0 ] && command -v sudo >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    read -r -p "هل تريد تثبيتها الآن عبر apt؟ [Y/n] " ANS
    if [ -z "$ANS" ] || [[ "$ANS" =~ ^[Yy]$ ]]; then
      sudo apt-get update && sudo apt-get install -y python3-tk
    else
      echo "ثبّتها يدوياً: sudo apt-get update && sudo apt-get install -y python3-tk"
      exit 1
    fi
  else
    echo "ثبّتها بالأمر التالي: sudo apt-get update && sudo apt-get install -y python3-tk"
    exit 1
  fi
fi

if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/tools/ffmpeg" ]; then
  echo "⚙ ffmpeg غير موجود — جاري تثبيته تلقائياً داخل tools/..."
  node dd-download.mjs --install-ffmpeg || true
fi

# Safe single-writer handoff: stop background web server if running so both never write database.json simultaneously
TARGET_PORT="${PORT:-17321}"
if node -e "fetch('http://127.0.0.1:${TARGET_PORT}/api/config',{signal:AbortSignal.timeout(800)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
  echo "🔄 جاري إيقاف خادم الويب (gui.mjs) بأمان لحماية database.json وتوفير الرام..."
  "$SCRIPT_DIR/stop-ubuntu.sh" || true
  sleep 1
fi

# Detect explicit --db / --no-resume flags
HAS_DB_FLAG=0
HAS_NO_RESUME=0
for arg in "$@"; do
  case "$arg" in
    --db|--db=*) HAS_DB_FLAG=1 ;;
    --no-resume) HAS_NO_RESUME=1 ;;
  esac
done

if [ "$HAS_DB_FLAG" -eq 0 ] && [ -f "$SCRIPT_DIR/database.json" ]; then
  echo "✓ الاستكمال على نفس قاعدة البيانات: $SCRIPT_DIR/database.json"
fi

EXTRA_ARGS=()
if [ "$HAS_NO_RESUME" -eq 0 ]; then
  EXTRA_ARGS+=(--resume)
fi

exec python3 "$SCRIPT_DIR/hub-gui.py" "${EXTRA_ARGS[@]}" "$@"
