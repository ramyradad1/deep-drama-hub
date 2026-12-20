#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "🚀 تجهيز Deep Drama Media Hub ليعمل دائماً 24/7 على Ubuntu..."

# 1. Check Node.js >= 20
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
  if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
    NEED_NODE=1
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  echo "⚙ Node.js 20+ غير مثبت."
  if command -v sudo >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    echo "جاري تثبيت Node.js 20 عبر NodeSource..."
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt-get install -y nodejs
  else
    echo "ثبّت Node.js 20+ يدوياً ثم أعد تشغيل ./setup-ubuntu.sh"
    exit 1
  fi
fi
echo "✓ Node.js $(node -v)"

# 2. Ensure ffmpeg / ffprobe
if command -v ffmpeg >/dev/null 2>&1 || [ -x "$SCRIPT_DIR/tools/ffmpeg" ]; then
  echo "✓ ffmpeg جاهز"
else
  echo "⚙ جاري تثبيت ffmpeg داخل tools/ (بدون sudo)..."
  node dd-download.mjs --install-ffmpeg || {
    echo "يمكنك تثبيته عبر: sudo apt install -y ffmpeg"
  }
fi

# 3. Executable permissions
chmod +x "$SCRIPT_DIR/start-ubuntu.sh" \
         "$SCRIPT_DIR/stop-ubuntu.sh" \
         "$SCRIPT_DIR/install-service-ubuntu.sh" \
         "$SCRIPT_DIR/start-autopilot-ubuntu.sh" \
         "$SCRIPT_DIR/setup-ubuntu.sh" \
         "$SCRIPT_DIR/Deep-Drama-Hub.desktop" \
         "$SCRIPT_DIR/gui.mjs" \
         "$SCRIPT_DIR/dd-download.mjs"

# 4. Install Always-On systemd service (auto-start on boot + auto-restart in 3s on crash)
if [ -x "$SCRIPT_DIR/install-service-ubuntu.sh" ]; then
  "$SCRIPT_DIR/install-service-ubuntu.sh" || true
fi

# 5. Generate silent double-click .desktop launcher (opens dashboard; server stays running forever!)
DESKTOP_CONTENT="[Desktop Entry]
Version=1.0
Type=Application
Name=Deep Drama Hub
Name[ar]=ديب دراما هب
Comment=Deep Drama Media Hub v3.7 — Always-On Background Server & Dashboard
Exec=${SCRIPT_DIR}/start-ubuntu.sh
Path=${SCRIPT_DIR}
Icon=${SCRIPT_DIR}/icon.svg
Terminal=false
StartupNotify=true
Categories=AudioVideo;Network;Utility;
"

printf '%s' "$DESKTOP_CONTENT" > "$SCRIPT_DIR/Deep-Drama-Hub.desktop"
chmod +x "$SCRIPT_DIR/Deep-Drama-Hub.desktop"

# Install into Ubuntu App Menu
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$APP_DIR"
printf '%s' "$DESKTOP_CONTENT" > "$APP_DIR/deep-drama-hub.desktop"
chmod +x "$APP_DIR/deep-drama-hub.desktop"

# Install onto Desktop if available (Ubuntu GNOME double-click ready)
if [ -d "$HOME/Desktop" ]; then
  printf '%s' "$DESKTOP_CONTENT" > "$HOME/Desktop/Deep-Drama-Hub.desktop"
  chmod +x "$HOME/Desktop/Deep-Drama-Hub.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$HOME/Desktop/Deep-Drama-Hub.desktop" metadata::trusted true 2>/dev/null || true
    gio set "$SCRIPT_DIR/Deep-Drama-Hub.desktop" metadata::trusted true 2>/dev/null || true
  fi
  echo "✓ تم إنشاء أيقونة التشغيل على سطح المكتب: $HOME/Desktop/Deep-Drama-Hub.desktop"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo ""
echo "✅ تم التجهيز بالكامل!"
echo "🟢 الخادم شغال دائماً في الخلفية الآن — إغلاق المتصفح أو التيرمينال مش هيوقفه!"
echo "▶ دبل كليك على أيقونة «Deep Drama Hub» على سطح المكتب بيفتح لوحة التحكم مباشرة"
echo "⏹ ولإيقافه يدوياً في أي وقت: ./stop-ubuntu.sh"
