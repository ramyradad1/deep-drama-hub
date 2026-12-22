#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STOP_FILE="$SCRIPT_DIR/.desktop-manual-stop"
PID_FILE="$SCRIPT_DIR/.desktop-watchdog.pid"

date +%s > "$STOP_FILE"

if [ -f "$PID_FILE" ]; then
  W_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$W_PID" ] && kill -0 "$W_PID" 2>/dev/null; then
    kill "$W_PID" 2>/dev/null || true
    sleep 0.5
  fi
  rm -f "$PID_FILE"
fi

pkill -f "$SCRIPT_DIR/hub-gui.py" 2>/dev/null || true
pkill -f "$SCRIPT_DIR/lib/desktop-bridge.mjs" 2>/dev/null || true

echo "🛑 تم إيقاف Deep Drama Desktop نهائياً وبأمان."
