#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "🛑 1) إيقاف النسخة الحالية بأمان..."
"$SCRIPT_DIR/stop-desktop-ubuntu.sh" || true
sleep 1

if [ -f "$SCRIPT_DIR/database.json" ]; then
  echo "✓ database.json محفوظ وآمن (لن يُلمس)."
fi

echo "⬇ 2) سحب أحدث إصدار من GitHub..."
git fetch origin main
git reset --hard origin/main

echo "⚙ 3) تحديث صلاحيات التشغيل..."
chmod +x "$SCRIPT_DIR"/*.sh "$SCRIPT_DIR/hub-gui.py" 2>/dev/null || true

echo "📌 الإصدار الحالي:"
git log -1 --oneline

echo "▶ 4) تشغيل أحدث نسخة الآن..."
exec "$SCRIPT_DIR/start-desktop-ubuntu.sh" --no-update
