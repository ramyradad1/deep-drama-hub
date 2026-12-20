#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

pause_if_tty() {
  if [ -t 0 ]; then
    read -r -p "اضغط Enter للإغلاق..." _
  fi
}

# Load optional .env overrides if present
if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

# Check Node.js >= 20
if ! command -v node >/dev/null 2>&1; then
  echo "✖ Node.js غير مثبت على الجهاز."
  echo "ثبّت Node.js 20+ على Ubuntu بالأمر التالي:"
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  pause_if_tty
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "✖ نسخة Node.js الحالية ($(node -v)) قديمة — المطلوب Node.js 20 أو أحدث."
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  pause_if_tty
  exit 1
fi

# Ensure ffmpeg is available (PATH or local tools/ffmpeg)
if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/tools/ffmpeg" ]; then
  echo "⚙ ffmpeg غير موجود — جاري تثبيته تلقائياً داخل مجلد tools/ (بدون sudo)..."
  if ! node dd-download.mjs --install-ffmpeg; then
    echo "⚠ تعذّر التثبيت التلقائي — يمكنك تثبيته يدوياً بالأمر: sudo apt install -y ffmpeg"
  fi
fi

TARGET_PORT="${PORT:-17321}"
OPEN_URL="http://127.0.0.1:${TARGET_PORT}"

# If server is already running, just open browser and exit cleanly
if node -e "fetch('${OPEN_URL}/api/config',{signal:AbortSignal.timeout(1200)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
  echo "✓ Deep Drama Hub يعمل بالفعل على ${OPEN_URL}"
  if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
    command -v xdg-open >/dev/null 2>&1 && xdg-open "$OPEN_URL" >/dev/null 2>&1 || true
  fi
  exit 0
fi

echo "🎬 جاري تشغيل Deep Drama Media Hub v3.7 على ${OPEN_URL} ..."
exec node gui.mjs "$@"
