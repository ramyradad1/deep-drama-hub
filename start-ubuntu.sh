#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Load optional .env overrides if present
if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

# Check Node.js >= 20
if ! command -v node >/dev/null 2>&1; then
  echo "✖ Node.js غير مثبت."
  echo "ثبّت Node.js 20+ على Ubuntu بالأمر التالي:"
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "✖ نسخة Node.js الحالية ($(node -v)) قديمة — المطلوب Node.js 20 أو أحدث."
  exit 1
fi

# Ensure ffmpeg is available (PATH or local tools/ffmpeg)
if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/tools/ffmpeg" ]; then
  echo "⚙ ffmpeg غير موجود — جاري تثبيته تلقائياً داخل مجلد tools/ (بدون sudo)..."
  node dd-download.mjs --install-ffmpeg || true
fi

TARGET_PORT="${PORT:-17321}"
OPEN_URL="http://127.0.0.1:${TARGET_PORT}"
SERVICE_NAME="deep-drama-hub.service"
LOG_FILE="${SCRIPT_DIR}/server.log"

is_running() {
  node -e "fetch('${OPEN_URL}/api/config',{signal:AbortSignal.timeout(1000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
}

open_browser() {
  if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
    command -v xdg-open >/dev/null 2>&1 && xdg-open "$OPEN_URL" >/dev/null 2>&1 || true
  fi
}

if is_running; then
  echo "✓ الخادم يعمل بالفعل دائماً في الخلفية على ${OPEN_URL}"
  open_browser
  exit 0
fi

# Start via systemd if installed; otherwise detached background nohup (survives closing terminal/browser!)
STARTED_BY_SYSTEMD=0
if command -v systemctl >/dev/null 2>&1; then
  if [ -f "/etc/systemd/system/${SERVICE_NAME}" ] && systemctl start "$SERVICE_NAME" 2>/dev/null; then
    STARTED_BY_SYSTEMD=1
  elif [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/${SERVICE_NAME}" ] && systemctl --user start "$SERVICE_NAME" 2>/dev/null; then
    STARTED_BY_SYSTEMD=1
  fi
fi

if [ "$STARTED_BY_SYSTEMD" -eq 0 ]; then
  nohup node "$SCRIPT_DIR/gui.mjs" --no-open </dev/null >>"$LOG_FILE" 2>&1 &
  disown 2>/dev/null || true
fi

# Wait up to 8s for server to come up, then open browser and exit cleanly (server keeps running 24/7!)
for _ in $(seq 1 16); do
  if is_running; then
    echo "✅ Deep Drama Hub يعمل الآن دائماً في الخلفية على ${OPEN_URL}"
    echo "   (إغلاق المتصفح أو التيرمينال لن يوقف الخادم — للإيقاف: ./stop-ubuntu.sh)"
    open_browser
    exit 0
  fi
  sleep 0.5
done

echo "⚠ الخادم قيد التشغيل — راجع السجل: ${LOG_FILE}"
open_browser
