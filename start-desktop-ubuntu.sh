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

# Parse launcher flags
FOREGROUND=0
RESTART=0
NO_UPDATE=0
HAS_DB_FLAG=0
HAS_NO_RESUME=0
PASS_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --foreground) FOREGROUND=1 ;;
    --restart) RESTART=1 ;;
    --no-update) NO_UPDATE=1 ;;
    --db|--db=*) HAS_DB_FLAG=1; PASS_ARGS+=("$arg") ;;
    --no-resume) HAS_NO_RESUME=1; PASS_ARGS+=("$arg") ;;
    *) PASS_ARGS+=("$arg") ;;
  esac
done

# Safe non-fatal auto-update (database.json is gitignored & untouched)
if [ "$NO_UPDATE" -eq 0 ] && [ -d "$SCRIPT_DIR/.git" ] && command -v git >/dev/null 2>&1; then
  git checkout -- Deep-Drama-Desktop.desktop Deep-Drama-Hub.desktop 2>/dev/null || true
  if command -v timeout >/dev/null 2>&1; then
    timeout 8 git pull --ff-only origin main >/dev/null 2>&1 || true
  else
    git pull --ff-only origin main >/dev/null 2>&1 || true
  fi
fi

if [ "$HAS_DB_FLAG" -eq 0 ] && [ -f "$SCRIPT_DIR/database.json" ]; then
  echo "✓ الاستكمال على نفس قاعدة البيانات: $SCRIPT_DIR/database.json"
fi

if [ "$HAS_NO_RESUME" -eq 0 ]; then
  PASS_ARGS=(--resume "${PASS_ARGS[@]}")
fi

STOP_FILE="$SCRIPT_DIR/.desktop-manual-stop"
PID_FILE="$SCRIPT_DIR/.desktop-watchdog.pid"
LOG_FILE="$SCRIPT_DIR/desktop-gui.log"

if [ "$RESTART" -eq 1 ]; then
  echo "🔄 جاري إيقاف النسخة القديمة لإعادة التشغيل بأحدث إصدار..."
  "$SCRIPT_DIR/stop-desktop-ubuntu.sh" || true
  sleep 1
fi

rm -f "$STOP_FILE"

if [ "$FOREGROUND" -eq 1 ]; then
  exec python3 "$SCRIPT_DIR/hub-gui.py" "${PASS_ARGS[@]}"
fi

# Prevent duplicate Always-On watchdogs
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "✓ Deep Drama Desktop يعمل بالفعل دائماً في الخلفية (watchdog PID: $OLD_PID)."
    echo "   للإيقاف اليدوي: ./stop-desktop-ubuntu.sh"
    exit 0
  fi
fi

# Launch detached Always-On watchdog (survives terminal close, auto-restarts in 3s until explicit manual stop!)
nohup bash -c '
  trap "" HUP
  SCRIPT_DIR="$1"
  STOP_FILE="$2"
  PID_FILE="$3"
  shift 3
  echo $$ > "$PID_FILE"
  while [ ! -f "$STOP_FILE" ]; do
    echo "[$(date "+%F %T")] ▶ Starting Deep Drama Desktop Hub..."
    python3 "$SCRIPT_DIR/hub-gui.py" "$@"
    RC=$?
    if [ -f "$STOP_FILE" ]; then
      echo "[$(date "+%F %T")] 🛑 Manual stop requested — exiting watchdog."
      break
    fi
    echo "[$(date "+%F %T")] ⚠ Exited (code=$RC) — auto-restarting in 3s..."
    sleep 3
  done
  rm -f "$PID_FILE"
' _ "$SCRIPT_DIR" "$STOP_FILE" "$PID_FILE" "${PASS_ARGS[@]}" </dev/null >>"$LOG_FILE" 2>&1 &
disown 2>/dev/null || true

echo "🔒 تم تشغيل Deep Drama Desktop في الوضع الدائم 24/7 (مش هيقفل مهما حصل غير لما توقفه بنفسك)!"
echo "   السجل: tail -f $LOG_FILE"
echo "   للإيقاف اليدوي: ./stop-desktop-ubuntu.sh (أو زر «🛑 إغلاق نهائي» داخل البرنامج)"
