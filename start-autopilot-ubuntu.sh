#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ -f ".env" ]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

if ! command -v node >/dev/null 2>&1; then
  echo "✖ Node.js 20+ غير مثبت."
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs"
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "✖ نسخة Node.js ($(node -v)) قديمة — المطلوب Node.js 20 أو أحدث."
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/tools/ffmpeg" ]; then
  echo "⚙ ffmpeg غير موجود — جاري تثبيته تلقائياً داخل tools/..."
  node dd-download.mjs --install-ffmpeg || true
fi

echo "♾️ تشغيل الأتمتة الكاملة 24/7 (Archive + Live Watcher)..."
exec node dd-download.mjs --autopilot-all "$@"
