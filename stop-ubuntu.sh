#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "${SCRIPT_DIR}/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "${SCRIPT_DIR}/.env"
  set +a
fi

TARGET_PORT="${PORT:-17321}"
SERVICE_NAME="deep-drama-hub.service"
STOPPED=0

if command -v systemctl >/dev/null 2>&1; then
  if [ -f "/etc/systemd/system/${SERVICE_NAME}" ] && systemctl is-active --quiet "$SERVICE_NAME"; then
    systemctl stop "$SERVICE_NAME" && STOPPED=1
  fi
  if [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/${SERVICE_NAME}" ] && systemctl --user is-active --quiet "$SERVICE_NAME"; then
    systemctl --user stop "$SERVICE_NAME" && STOPPED=1
  fi
fi

if [ "$STOPPED" -eq 0 ]; then
  node -e "fetch('http://127.0.0.1:${TARGET_PORT}/api/shutdown',{method:'POST',signal:AbortSignal.timeout(2000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))" 2>/dev/null && STOPPED=1 || true
fi

if [ "$STOPPED" -eq 1 ]; then
  echo "⏹ تم إيقاف Deep Drama Hub بأمان."
else
  echo "ℹ الخادم متوقف بالفعل."
fi
