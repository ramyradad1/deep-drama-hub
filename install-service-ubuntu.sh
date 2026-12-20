#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="$(command -v node || true)"

if [ -z "$NODE_BIN" ]; then
  echo "✖ Node.js غير مثبت — ثبّت Node.js 20+ أولاً."
  exit 1
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "⚠ systemctl غير متاح في هذه البيئة (مثل Docker)."
  echo "استخدم ./start-ubuntu.sh (يعمل في الخلفية بـ nohup) أو pm2 start ecosystem.config.cjs"
  exit 0
fi

SERVICE_NAME="deep-drama-hub.service"
LOG_FILE="${SCRIPT_DIR}/server.log"

make_unit() {
  local extra_user_line="$1"
  cat <<EOF
[Unit]
Description=Deep Drama Media Hub (Always-On 24/7)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${SCRIPT_DIR}
EnvironmentFile=-${SCRIPT_DIR}/.env
ExecStart=${NODE_BIN} ${SCRIPT_DIR}/gui.mjs --no-open
Restart=always
RestartSec=3
StartLimitIntervalSec=0
StandardOutput=append:${LOG_FILE}
StandardError=append:${LOG_FILE}
${extra_user_line}

[Install]
WantedBy=default.target
EOF
}

if [ "${EUID:-$(id -u)}" -eq 0 ]; then
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}"
  make_unit "WantedBy=" > "$UNIT_PATH"
  sed -i '/^WantedBy=$/d' "$UNIT_PATH"
  sed -i 's/WantedBy=default.target/WantedBy=multi-user.target/' "$UNIT_PATH"
  systemctl daemon-reload
  systemctl enable --now "$SERVICE_NAME"
  echo "✅ تم تثبيت وتشغيل الخدمة الدائمة (System): ${SERVICE_NAME}"
  echo "   ستعمل 24/7 وتبدأ تلقائياً عند تشغيل السيرفر وتعيد التشغيل خلال 3 ثوانٍ لو حصل أي خطأ."
  echo "   الحالة: sudo systemctl status ${SERVICE_NAME}"
  echo "   السجل:  tail -f ${LOG_FILE}"
else
  USER_UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$USER_UNIT_DIR"
  UNIT_PATH="${USER_UNIT_DIR}/${SERVICE_NAME}"
  make_unit "" > "$UNIT_PATH"
  if systemctl --user daemon-reload && systemctl --user enable --now "$SERVICE_NAME"; then
    if command -v loginctl >/dev/null 2>&1; then
      loginctl enable-linger "$USER" 2>/dev/null || true
    fi
    echo "✅ تم تثبيت وتشغيل الخدمة الدائمة (User): ${SERVICE_NAME}"
    echo "   تعمل في الخلفية 24/7 ولا تتوقف بإغلاق المتصفح أو التيرمينال أو تسجيل الخروج."
    echo "   الحالة: systemctl --user status ${SERVICE_NAME}"
    echo "   السجل:  tail -f ${LOG_FILE}"
  else
    echo "⚠ تعذّر تفعيل systemd --user في هذه الجلسة — سيعمل الخادم عبر ./start-ubuntu.sh في الخلفية."
    exit 0
  fi
fi
