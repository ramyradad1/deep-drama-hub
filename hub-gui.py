#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hub-gui.py — Deep Drama Desktop Hub (Python 3 + Tkinter, Zero pip dependencies)
واجهة سطح مكتب خفيفة جداً (بدون متصفح — مناسبة تماماً لخوادم Ubuntu برام 1 جيجا وللويندوز).
تشغّل الأتمتة الشاملة (Archive Autopilot) والمراقبة الحية 24/7 (Live Watcher)
معاً على التوازي في نفس الوقت عبر جسر Node الخلفي (lib/desktop-bridge.mjs)
مع نفس قاعدة البيانات database.json ونفس كل الوظائف بنسبة 100%.
"""

import argparse
import ctypes
import datetime
import glob
import json
import os
import platform
import queue
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ERROR_LOG_PATH = os.path.join(SCRIPT_DIR, "desktop-gui-error.log")
MANUAL_STOP_FILE = os.path.join(SCRIPT_DIR, ".desktop-manual-stop")


def _write_manual_stop_marker():
    try:
        with open(MANUAL_STOP_FILE, "w", encoding="utf-8") as f:
            f.write(str(int(time.time())))
    except Exception:
        pass


def _clear_manual_stop_marker():
    try:
        if os.path.exists(MANUAL_STOP_FILE):
            os.remove(MANUAL_STOP_FILE)
    except Exception:
        pass


def _set_windows_keep_awake(enabled):
    """Prevent Windows from sleeping while Archive/Watcher is running."""
    if os.name != "nt":
        return
    try:
        ES_CONTINUOUS = 0x80000000
        ES_SYSTEM_REQUIRED = 0x00000001
        flags = (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) if enabled else ES_CONTINUOUS
        ctypes.windll.kernel32.SetThreadExecutionState(flags)
    except Exception:
        pass


def _write_error_log(text):
    try:
        with open(ERROR_LOG_PATH, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (datetime.datetime.now().isoformat(), text))
    except Exception:
        pass


def _show_fatal_popup(title, message):
    _write_error_log("%s: %s" % (title, message))
    try:
        sys.stderr.write("%s: %s\n" % (title, message))
    except Exception:
        pass
    if platform.system().lower() == "linux":
        for tool_cmd in (
            ["zenity", "--error", "--title=" + title, "--text=" + message],
            ["kdialog", "--error", message, "--title", title],
            ["xmessage", "-center", title + "\n\n" + message],
        ):
            if shutil.which(tool_cmd[0]):
                try:
                    subprocess.Popen(tool_cmd)
                    return
                except Exception:
                    pass


try:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk
except ImportError:
    _show_fatal_popup(
        "tkinter غير مثبتة",
        "مكتبة tkinter غير مثبتة في Python.\n"
        "على Ubuntu / Debian ثبّتها بالأمر التالي:\n"
        "sudo apt-get update && sudo apt-get install -y python3-tk",
    )
    sys.exit(1)

BRIDGE_PATH = os.path.join(SCRIPT_DIR, "lib", "desktop-bridge.mjs")

# ---------------- Luxury Dark Cinema Theme (Matches aflam.fun) ----------------
COLORS = {
    "bg": "#07080f",
    "surface": "#0f1322",
    "surface_alt": "#14192d",
    "input": "#161b2e",
    "border": "#242c47",
    "text": "#f1f5f9",
    "muted": "#94a3b8",
    "accent": "#f43f5e",
    "accent_hover": "#e11d48",
    "ok": "#10b981",
    "warn": "#f59e0b",
    "err": "#ef4444",
    "info": "#3b82f6",
    "purple": "#8b5cf6",
    "dark_btn": "#1e293b",
    "dark_btn_hover": "#334155",
}

STAGE_LABELS = [
    (1, "1.سحب"),
    (2, "2.تنزيل"),
    (3, "3.Vidara"),
    (4, "4.نشر"),
    (5, "5.تحقق"),
    (6, "6.تنظيف"),
]

MAX_LOG_ENTRIES = 500


def fmt_bytes(n):
    try:
        val = float(n or 0)
    except (TypeError, ValueError):
        return "0 B"
    if val <= 0:
        return "0 B"
    units = ["B", "KB", "MB", "GB", "TB"]
    idx = 0
    while val >= 1024 and idx < len(units) - 1:
        val /= 1024.0
        idx += 1
    if idx == 0:
        return "%d B" % int(val)
    return "%.1f %s" % (val, units[idx])


def fmt_duration(sec):
    try:
        s = max(0, int(float(sec or 0)))
    except (TypeError, ValueError):
        return "0s"
    if s < 60:
        return "%ds" % s
    m, rem = divmod(s, 60)
    if m < 60:
        return "%dm %02ds" % (m, rem)
    h, m2 = divmod(m, 60)
    return "%dh %02dm" % (h, m2)


def fmt_timestamp(ms):
    try:
        ts = float(ms or 0)
    except (TypeError, ValueError):
        return "—"
    if ts <= 0:
        return "—"
    if ts > 1e12:
        ts = ts / 1000.0
    try:
        return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")
    except (OSError, OverflowError, ValueError):
        return "—"


def fmt_time_short(ms):
    try:
        ts = float(ms or 0)
    except (TypeError, ValueError):
        return ""
    if ts <= 0:
        return ""
    if ts > 1e12:
        ts = ts / 1000.0
    try:
        return datetime.datetime.fromtimestamp(ts).strftime("%H:%M:%S")
    except (OSError, OverflowError, ValueError):
        return ""


def get_memory_info():
    """Return (used_mb, total_mb) using only Python stdlib."""
    system_name = platform.system().lower()
    try:
        if system_name == "linux" and os.path.exists("/proc/meminfo"):
            info = {}
            with open("/proc/meminfo", "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    parts = line.split(":")
                    if len(parts) == 2:
                        k = parts[0].strip()
                        v = parts[1].strip().split(" ")[0]
                        info[k] = int(v)
            total_kb = info.get("MemTotal", 0)
            avail_kb = info.get("MemAvailable", info.get("MemFree", 0))
            if total_kb > 0:
                used_mb = (total_kb - avail_kb) / 1024.0
                total_mb = total_kb / 1024.0
                return (used_mb, total_mb)
        elif system_name == "windows":
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                total_mb = stat.ullTotalPhys / (1024.0 * 1024.0)
                avail_mb = stat.ullAvailPhys / (1024.0 * 1024.0)
                return (total_mb - avail_mb, total_mb)
    except Exception:
        pass
    return (0.0, 0.0)


def get_disk_free_gb(target_path):
    try:
        check_path = target_path if target_path and os.path.exists(target_path) else SCRIPT_DIR
        usage = shutil.disk_usage(check_path)
        return usage.free / (1024.0 * 1024.0 * 1024.0)
    except Exception:
        return 0.0


def _check_node_major(candidate):
    if not candidate or not os.path.isfile(candidate):
        return False
    try:
        creationflags = 0
        if os.name == "nt":
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        res = subprocess.run(
            [candidate, "-p", "process.versions.node.split('.')[0]"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=creationflags,
        )
        major = int((res.stdout or "0").strip())
        return major >= 20
    except Exception:
        return False


def find_node_binary():
    candidates = []
    which_node = shutil.which("node")
    if which_node:
        candidates.append(which_node)

    if os.name == "nt":
        for p in (
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "nodejs", "node.exe"),
            os.path.join(os.environ.get("NVM_SYMLINK", ""), "node.exe"),
        ):
            if p:
                candidates.append(p)
    else:
        home = os.path.expanduser("~")
        candidates.extend([
            "/usr/local/bin/node",
            "/usr/bin/node",
            "/snap/bin/node",
            os.path.join(home, ".volta", "bin", "node"),
            os.path.join(home, ".fnm", "aliases", "default", "bin", "node"),
            os.path.join(home, ".asdf", "shims", "node"),
        ])
        nvm_hits = sorted(glob.glob(os.path.join(home, ".nvm", "versions", "node", "*", "bin", "node")), reverse=True)
        candidates.extend(nvm_hits)

    seen = set()
    for cand in candidates:
        norm = os.path.normcase(os.path.abspath(cand)) if cand else ""
        if not norm or norm in seen:
            continue
        seen.add(norm)
        if _check_node_major(cand):
            return cand
    return None


def stop_background_web_gui_if_running():
    """Single-writer handoff: cleanly stop gui.mjs if running on localhost so both never write database.json together."""
    port = os.environ.get("PORT", "17321").strip() or "17321"
    base_url = "http://127.0.0.1:%s" % port
    try:
        req = urllib.request.Request(base_url + "/api/config", method="GET")
        with urllib.request.urlopen(req, timeout=0.6) as resp:
            if resp.status != 200:
                return
    except Exception:
        return
    try:
        shut_req = urllib.request.Request(base_url + "/api/shutdown", data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(shut_req, timeout=1.5):
            pass
        time.sleep(0.6)
    except Exception:
        pass


class BridgeClient:
    """Thread-safe JSON-lines client around node lib/desktop-bridge.mjs."""

    def __init__(self, node_bin, bridge_path, db_path=None, auto_resume=False, on_ready=None, on_event=None, on_stderr=None, on_exit=None):
        self.node_bin = node_bin
        self.bridge_path = bridge_path
        self.db_path = db_path
        self.auto_resume = bool(auto_resume)
        self.on_ready = on_ready
        self.on_event = on_event
        self.on_stderr = on_stderr
        self.on_exit = on_exit
        self.intentional_stop = False
        self.proc = None
        self.msg_queue = queue.Queue()
        self.write_lock = threading.Lock()
        self.callbacks = {}
        self.next_id = 1
        self.running = False

    def start(self):
        kwargs = {
            "stdin": subprocess.PIPE,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
            "bufsize": 1,
            "cwd": SCRIPT_DIR,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

        cmd = [self.node_bin, self.bridge_path]
        if self.db_path:
            cmd.extend(["--db", self.db_path])
        if self.auto_resume:
            cmd.append("--resume")

        self.proc = subprocess.Popen(cmd, **kwargs)
        self.running = True
        t_out = threading.Thread(target=self._reader_loop, args=(self.proc.stdout, "stdout"), daemon=True)
        t_err = threading.Thread(target=self._reader_loop, args=(self.proc.stderr, "stderr"), daemon=True)
        t_out.start()
        t_err.start()

    def _reader_loop(self, pipe, channel):
        try:
            for line in iter(pipe.readline, ""):
                if not line:
                    break
                text = line.strip()
                if not text:
                    continue
                self.msg_queue.put((channel, text))
        except Exception as exc:
            self.msg_queue.put(("stderr", "Reader error (%s): %s" % (channel, exc)))
        finally:
            if channel == "stdout":
                self.msg_queue.put(("exit", ""))

    def send_cmd(self, cmd, params=None, callback=None):
        if not self.proc or self.proc.poll() is not None:
            if callback:
                callback({"ok": False, "error": "الجسر الخلفي غير متصل"})
            return None
        with self.write_lock:
            req_id = self.next_id
            self.next_id += 1
            if callback is not None:
                self.callbacks[req_id] = callback
            payload = {"id": req_id, "cmd": cmd, "params": params or {}}
            try:
                self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                self.proc.stdin.flush()
            except Exception as exc:
                self.callbacks.pop(req_id, None)
                if callback:
                    callback({"ok": False, "error": str(exc)})
                return None
            return req_id

    def pump_messages(self):
        """Process queued messages on the Tkinter main thread."""
        handled = 0
        while handled < 80:
            try:
                channel, text = self.msg_queue.get_nowait()
            except queue.Empty:
                break
            handled += 1
            if channel == "stderr":
                if self.on_stderr:
                    self.on_stderr(text)
                continue
            if channel == "exit":
                self.running = False
                if not self.intentional_stop:
                    if self.on_stderr:
                        self.on_stderr("تم إغلاق الجسر الخلفي بشكل غير متوقع — جاري إعادة التشغيل التلقائي.")
                    if self.on_exit:
                        self.on_exit(self)
                continue
            try:
                msg = json.loads(text)
            except ValueError:
                if self.on_stderr:
                    self.on_stderr(text)
                continue
            msg_type = msg.get("type")
            if msg_type == "ready":
                if self.on_ready:
                    self.on_ready(msg)
            elif msg_type == "event":
                if self.on_event:
                    self.on_event(msg.get("event") or {})
            elif msg_type == "response":
                req_id = msg.get("id")
                cb = self.callbacks.pop(req_id, None)
                if cb:
                    try:
                        cb(msg)
                    except Exception as exc:
                        if self.on_stderr:
                            self.on_stderr("Callback error: %s" % exc)

    def stop(self):
        self.intentional_stop = True
        self.running = False
        if not self.proc:
            return
        if self.proc.poll() is None:
            try:
                self.send_cmd("shutdown")
            except Exception:
                pass
            try:
                self.proc.wait(timeout=2.0)
            except Exception:
                try:
                    self.proc.terminate()
                    self.proc.wait(timeout=1.5)
                except Exception:
                    try:
                        self.proc.kill()
                    except Exception:
                        pass


class DesktopHubApp:
    def __init__(self, root, node_bin, db_path=None, auto_resume=False):
        self.root = root
        self.node_bin = node_bin
        self.db_path = db_path
        self.auto_resume = bool(auto_resume)
        self.root.title("Deep Drama Desktop Hub — الأتمتة والمراقبة بالتوازي")
        self.root.geometry("1200x780")
        self.root.minsize(960, 650)
        self.root.configure(bg=COLORS["bg"])

        # App state
        self.state = {}
        self.settings = {}
        self.history = {}
        self.db_info = {}
        self.config_hydrated = False
        self.settings_loaded = False
        self._last_processed_sig = None
        self.log_entries = []
        self.log_filter = "all"
        self.watcher_next_check_at = 0
        self.current_out_dir = SCRIPT_DIR
        self.user_requested_stop = False
        self.closing = False
        self.bridge_restarting = False
        self.missed_pongs = 0
        self._awake_active = False

        # Never die silently from an uncaught Tkinter callback exception
        def _tk_exc_handler(exc_type, exc_val, exc_tb):
            tb_txt = "".join(traceback.format_exception(exc_type, exc_val, exc_tb))
            _write_error_log("[TkCallback] " + tb_txt)
            try:
                self._append_log_entry({
                    "t": int(time.time() * 1000),
                    "level": "warn",
                    "source": "system",
                    "message": "⚠ خطأ تم احتواؤه لاستمرار التشغيل: %s" % (exc_val,),
                })
            except Exception:
                pass
        self.root.report_callback_exception = _tk_exc_handler

        # Configure ttk dark theme
        self._setup_styles()

        # Build UI layout
        self._build_header()
        self._build_tabs()
        self._build_statusbar()

        # Start backend bridge
        self.bridge = self._create_and_start_bridge(self.db_path, self.auto_resume)

        # Close handler (minimize to stay running or explicit manual exit)
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)

        # Periodic never-dying UI loops
        self.root.after(100, self._poll_bridge)
        self.root.after(1000, self._tick_countdown)
        self.root.after(3000, self._tick_resources)
        self.root.after(30000, self._tick_heartbeat)

    def _create_and_start_bridge(self, db_path=None, auto_resume=False):
        client = BridgeClient(
            node_bin=self.node_bin,
            bridge_path=BRIDGE_PATH,
            db_path=db_path,
            auto_resume=auto_resume,
            on_ready=self._on_bridge_ready,
            on_event=self._on_bridge_event,
            on_stderr=self._on_bridge_stderr,
            on_exit=self._on_bridge_exit,
        )
        client.start()
        return client

    # ---------------- Styling ----------------
    def _setup_styles(self):
        style = ttk.Style(self.root)
        style.theme_use("clam")

        style.configure(".", background=COLORS["bg"], foreground=COLORS["text"], font=("Segoe UI", 9))
        style.configure("TFrame", background=COLORS["bg"])
        style.configure("Card.TFrame", background=COLORS["surface"], relief="flat")
        style.configure("TLabel", background=COLORS["bg"], foreground=COLORS["text"])
        style.configure("Card.TLabel", background=COLORS["surface"], foreground=COLORS["text"])
        style.configure("Muted.TLabel", background=COLORS["surface"], foreground=COLORS["muted"])
        style.configure("Header.TLabel", background=COLORS["surface"], foreground=COLORS["text"], font=("Segoe UI", 13, "bold"))
        style.configure("CardTitle.TLabel", background=COLORS["surface"], foreground=COLORS["text"], font=("Segoe UI", 11, "bold"))

        style.configure("TNotebook", background=COLORS["bg"], borderwidth=0)
        style.configure(
            "TNotebook.Tab",
            background=COLORS["surface"],
            foreground=COLORS["muted"],
            padding=(16, 8),
            borderwidth=0,
            font=("Segoe UI", 10, "bold"),
        )
        style.map(
            "TNotebook.Tab",
            background=[("selected", COLORS["accent"]), ("active", COLORS["surface_alt"])],
            foreground=[("selected", "#ffffff"), ("active", COLORS["text"])],
        )

        style.configure(
            "TCheckbutton",
            background=COLORS["surface"],
            foreground=COLORS["text"],
            font=("Segoe UI", 9),
        )
        style.map("TCheckbutton", background=[("active", COLORS["surface"])])

        style.configure(
            "TEntry",
            fieldbackground=COLORS["input"],
            foreground=COLORS["text"],
            insertcolor=COLORS["text"],
            bordercolor=COLORS["border"],
            lightcolor=COLORS["border"],
            darkcolor=COLORS["border"],
            padding=5,
        )
        style.configure(
            "TCombobox",
            fieldbackground=COLORS["input"],
            background=COLORS["surface_alt"],
            foreground=COLORS["text"],
            arrowcolor=COLORS["text"],
            bordercolor=COLORS["border"],
            padding=4,
        )
        style.map(
            "TCombobox",
            fieldbackground=[("readonly", COLORS["input"])],
            foreground=[("readonly", COLORS["text"])],
            selectbackground=[("readonly", COLORS["input"])],
            selectforeground=[("readonly", COLORS["text"])],
        )
        style.configure(
            "TSpinbox",
            fieldbackground=COLORS["input"],
            background=COLORS["surface_alt"],
            foreground=COLORS["text"],
            arrowcolor=COLORS["text"],
            bordercolor=COLORS["border"],
            padding=4,
        )

        style.configure(
            "Archive.Horizontal.TProgressbar",
            troughcolor=COLORS["input"],
            background=COLORS["accent"],
            bordercolor=COLORS["border"],
            lightcolor=COLORS["accent"],
            darkcolor=COLORS["accent"],
            thickness=16,
        )
        style.configure(
            "Watcher.Horizontal.TProgressbar",
            troughcolor=COLORS["input"],
            background=COLORS["ok"],
            bordercolor=COLORS["border"],
            lightcolor=COLORS["ok"],
            darkcolor=COLORS["ok"],
            thickness=16,
        )

        style.configure(
            "Treeview",
            background=COLORS["surface_alt"],
            fieldbackground=COLORS["surface_alt"],
            foreground=COLORS["text"],
            bordercolor=COLORS["border"],
            rowheight=26,
        )
        style.configure(
            "Treeview.Heading",
            background=COLORS["surface"],
            foreground=COLORS["text"],
            font=("Segoe UI", 9, "bold"),
            bordercolor=COLORS["border"],
        )
        style.map("Treeview", background=[("selected", COLORS["accent"])], foreground=[("selected", "#ffffff")])

    def _make_btn(self, parent, text, command, bg=None, fg="#ffffff", hover=None, pad_x=12, pad_y=6, font_size=9, bold=True):
        btn_bg = bg or COLORS["dark_btn"]
        btn_hover = hover or (COLORS["accent_hover"] if btn_bg == COLORS["accent"] else COLORS["dark_btn_hover"])
        fnt = ("Segoe UI", font_size, "bold" if bold else "normal")
        btn = tk.Button(
            parent,
            text=text,
            command=command,
            bg=btn_bg,
            fg=fg,
            activebackground=btn_hover,
            activeforeground=fg,
            relief="flat",
            bd=0,
            cursor="hand2",
            font=fnt,
            padx=pad_x,
            pady=pad_y,
        )
        btn.bind("<Enter>", lambda _e: btn.configure(bg=btn_hover) if str(btn["state"]) != "disabled" else None)
        btn.bind("<Leave>", lambda _e: btn.configure(bg=btn_bg) if str(btn["state"]) != "disabled" else None)
        return btn

    def _make_pill(self, parent, text, bg=None, fg=None):
        lbl = tk.Label(
            parent,
            text=text,
            bg=bg or COLORS["surface_alt"],
            fg=fg or COLORS["muted"],
            font=("Segoe UI", 8, "bold"),
            padx=8,
            pady=3,
        )
        return lbl

    # ---------------- Header ----------------
    def _build_header(self):
        hdr = tk.Frame(self.root, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        hdr.pack(fill="x", padx=10, pady=(10, 6))

        top_row = tk.Frame(hdr, bg=COLORS["surface"])
        top_row.pack(fill="x", padx=14, pady=(10, 6))

        title_lbl = tk.Label(
            top_row,
            text="🎬 Deep Drama Desktop Hub",
            bg=COLORS["surface"],
            fg=COLORS["text"],
            font=("Segoe UI", 14, "bold"),
        )
        title_lbl.pack(side="left")

        sub_lbl = tk.Label(
            top_row,
            text="  |  نسخة خفيفة بدون متصفح (1GB RAM Ready)",
            bg=COLORS["surface"],
            fg=COLORS["muted"],
            font=("Segoe UI", 9),
        )
        sub_lbl.pack(side="left", padx=(4, 14))

        # Status pills
        self.pill_arch = self._make_pill(top_row, "📦 الأتمتة: متوقفة")
        self.pill_arch.pack(side="left", padx=4)

        self.pill_watch = self._make_pill(top_row, "👁 المراقبة: متوقفة")
        self.pill_watch.pack(side="left", padx=4)

        self.pill_parallel = self._make_pill(top_row, "⚡ التوازي: غير نشط")
        self.pill_parallel.pack(side="left", padx=4)

        self.pill_always_on = self._make_pill(top_row, "🔒 شغال دائم 24/7", bg="#064e3b", fg="#6ee7b7")
        self.pill_always_on.pack(side="left", padx=4)

        # System resources meter on right
        self.res_lbl = tk.Label(
            top_row,
            text="RAM: ... | القرص الحر: ...",
            bg=COLORS["surface_alt"],
            fg=COLORS["muted"],
            font=("Segoe UI", 8, "bold"),
            padx=10,
            pady=4,
        )
        self.res_lbl.pack(side="right")

        # Master controls row
        ctrl_row = tk.Frame(hdr, bg=COLORS["surface"])
        ctrl_row.pack(fill="x", padx=14, pady=(2, 10))

        self.btn_start_both = self._make_btn(
            ctrl_row,
            "🚀 تشغيل الأتمتة + المراقبة بالتوازي",
            self._cmd_start_both,
            bg=COLORS["accent"],
            hover=COLORS["accent_hover"],
            pad_x=16,
            pad_y=7,
            font_size=10,
        )
        self.btn_start_both.pack(side="left", padx=(0, 8))

        self.btn_stop_all = self._make_btn(
            ctrl_row,
            "⏹ إيقاف الكل",
            self._cmd_stop_all,
            bg="#7f1d1d",
            hover="#991b1b",
            pad_x=14,
            pad_y=7,
            font_size=10,
        )
        self.btn_stop_all.pack(side="left", padx=(0, 8))

        self.btn_hdr_check = self._make_btn(
            ctrl_row,
            "🔍 فحص الجاهزية",
            self._cmd_header_check,
            bg=COLORS["info"],
            hover="#2563eb",
            pad_x=12,
            pad_y=7,
            font_size=9,
        )
        self.btn_hdr_check.pack(side="left", padx=(0, 8))

        self.btn_manual_exit = self._make_btn(
            ctrl_row,
            "🛑 إغلاق نهائي",
            self._cmd_manual_exit,
            bg="#450a0a",
            hover="#7f1d1d",
            pad_x=12,
            pad_y=7,
            font_size=9,
        )
        self.btn_manual_exit.pack(side="left", padx=(0, 8))

        self.hdr_toast = tk.Label(
            ctrl_row,
            text="جاري الاتصال بالمحرك الخلفي...",
            bg=COLORS["surface"],
            fg=COLORS["muted"],
            font=("Segoe UI", 9),
        )
        self.hdr_toast.pack(side="right")

    # ---------------- Tabs ----------------
    def _build_tabs(self):
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True, padx=10, pady=(0, 6))

        self.tab_parallel = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_sync = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_stats = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_settings = tk.Frame(self.notebook, bg=COLORS["bg"])

        self.notebook.add(self.tab_parallel, text="  🤖 الأتمتة والمراقبة بالتوازي  ")
        self.notebook.add(self.tab_sync, text="  🔄 المزامنة ومنع التكرار  ")
        self.notebook.add(self.tab_stats, text="  📊 الإحصائيات والجاهزية  ")
        self.notebook.add(self.tab_settings, text="  ⚙️ الإعدادات الكاملة  ")

        self._build_parallel_tab()
        self._build_sync_tab()
        self._build_stats_tab()
        self._build_settings_tab()

    # ---------------- Tab 1: Parallel Automation & Monitor ----------------
    def _build_parallel_tab(self):
        # Daily Quota Strip (Default: 400 uploads / 400 episodes per day)
        qbar = tk.Frame(self.tab_parallel, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        qbar.pack(fill="x", padx=2, pady=(8, 4))
        qrow = tk.Frame(qbar, bg=COLORS["surface"])
        qrow.pack(fill="x", padx=12, pady=7)

        tk.Label(qrow, text="📊 الحد اليومي:", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 9, "bold")).pack(side="left", padx=(0, 8))
        self.daily_badge = self._make_pill(qrow, "اليوم: رفع 0/400 | حلقات 0/400", bg="#064e3b", fg="#6ee7b7")
        self.daily_badge.pack(side="left", padx=(0, 12))

        tk.Label(qrow, text="رفع/يوم:", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8)).pack(side="left", padx=(0, 3))
        self.var_max_uploads_day = tk.StringVar(value="400")
        ttk.Spinbox(qrow, from_=0, to=100000, textvariable=self.var_max_uploads_day, width=7).pack(side="left", padx=(0, 10))

        tk.Label(qrow, text="حلقات/يوم:", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8)).pack(side="left", padx=(0, 3))
        self.var_max_eps_day = tk.StringVar(value="400")
        ttk.Spinbox(qrow, from_=0, to=100000, textvariable=self.var_max_eps_day, width=7).pack(side="left", padx=(0, 10))

        self._make_btn(qrow, "💾 حفظ الحد", self._cmd_save_daily_limits, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=3, font_size=8).pack(side="left", padx=(0, 6))
        self._make_btn(qrow, "🔄 تصفير اليوم", self._cmd_reset_daily_usage, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8).pack(side="left")
        tk.Label(qrow, text="(0 = بدون حد • يستكمل بعد منتصف الليل)", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8)).pack(side="right")

        cards_frame = tk.Frame(self.tab_parallel, bg=COLORS["bg"])
        cards_frame.pack(fill="x", padx=2, pady=(2, 6))
        cards_frame.grid_columnconfigure(0, weight=1, uniform="cols")
        cards_frame.grid_columnconfigure(1, weight=1, uniform="cols")

        self._build_archive_card(cards_frame)
        self._build_watcher_card(cards_frame)
        self._build_log_panel(self.tab_parallel)

    def _build_archive_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=0, column=0, sticky="nsew", padx=(0, 5), pady=2)

        # Card header
        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tk.Label(ch, text="📦 الأتمتة الشاملة (الأرشيف)", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 11, "bold")).pack(side="left")
        self.arch_state_badge = self._make_pill(ch, "متوقفة")
        self.arch_state_badge.pack(side="right")

        # Options grid
        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        tk.Label(opt, text="التصنيف:", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_cat = tk.StringVar(value="all")
        ttk.Combobox(opt, textvariable=self.var_arch_cat, values=["all", "series", "movies"], state="readonly", width=11).grid(row=0, column=1, sticky="w", padx=(0, 12), pady=3)

        tk.Label(opt, text="الحد (0=الكل):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_limit = tk.StringVar(value="0")
        ttk.Entry(opt, textvariable=self.var_arch_limit, width=8).grid(row=0, column=3, sticky="w", padx=(0, 12), pady=3)

        tk.Label(opt, text="الاتصالات:", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=4, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_conc = tk.StringVar(value="16")
        ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_arch_conc, width=5).grid(row=0, column=5, sticky="w", pady=3)

        chk_row = tk.Frame(card, bg=COLORS["surface"])
        chk_row.pack(fill="x", padx=12, pady=(2, 6))
        self.var_arch_skip = tk.BooleanVar(value=True)
        self.var_arch_del = tk.BooleanVar(value=True)
        ttk.Checkbutton(chk_row, text="تخطي المنشور سابقاً", variable=self.var_arch_skip).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(chk_row, text="حذف المحلي بعد التحقق على aflam.fun", variable=self.var_arch_del).pack(side="left")

        # Buttons
        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_arch_start = self._make_btn(btns, "▶ تشغيل الأتمتة", self._cmd_arch_start, bg=COLORS["accent"], hover=COLORS["accent_hover"])
        self.btn_arch_start.pack(side="left", padx=(0, 6))
        self.btn_arch_pause = self._make_btn(btns, "⏸ إيقاف مؤقت", self._cmd_arch_pause_toggle, bg=COLORS["warn"], fg="#111827", hover="#d97706")
        self.btn_arch_pause.pack(side="left", padx=(0, 6))
        self.btn_arch_stop = self._make_btn(btns, "⏹ إيقاف الأتمتة", self._cmd_arch_stop, bg="#7f1d1d", hover="#991b1b")
        self.btn_arch_stop.pack(side="left")

        # Stage pills
        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.arch_stage_pills = {}
        for idx, label in STAGE_LABELS:
            p = self._make_pill(stages, label, bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.pack(side="left", padx=(0, 4))
            self.arch_stage_pills[idx] = p

        # Progress box
        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.arch_title_lbl = tk.Label(pbox, text="لا يوجد عمل قيد المعالجة", bg=COLORS["surface_alt"], fg=COLORS["text"], font=("Segoe UI", 9, "bold"), anchor="w")
        self.arch_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.arch_stage_lbl = tk.Label(pbox, text="—", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="w")
        self.arch_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.arch_progress = ttk.Progressbar(pbox, style="Archive.Horizontal.TProgressbar", maximum=100, value=0)
        self.arch_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.arch_meta_lbl = tk.Label(pbox, text="0.0%  |  مكتمل: 0  |  متخطّى: 0  |  فشل: 0  |  طابور: 0", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="w")
        self.arch_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_watcher_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=0, column=1, sticky="nsew", padx=(5, 0), pady=2)

        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tk.Label(ch, text="👁 المراقبة الحية 24/7 (الجديد)", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 11, "bold")).pack(side="left")
        self.watch_state_badge = self._make_pill(ch, "متوقفة")
        self.watch_state_badge.pack(side="right")

        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        tk.Label(opt, text="كل (دقيقة):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_watch_interval = tk.StringVar(value="10")
        ttk.Spinbox(opt, from_=1, to=180, textvariable=self.var_watch_interval, width=6).grid(row=0, column=1, sticky="w", padx=(0, 12), pady=3)

        tk.Label(opt, text="الاتصالات:", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_watch_conc = tk.StringVar(value="16")
        ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_watch_conc, width=5).grid(row=0, column=3, sticky="w", padx=(0, 12), pady=3)

        self.var_watch_del = tk.BooleanVar(value=True)
        ttk.Checkbutton(opt, text="حذف المحلي بعد التحقق", variable=self.var_watch_del).grid(row=0, column=4, sticky="w", pady=3)

        kw = tk.Frame(card, bg=COLORS["surface"])
        kw.pack(fill="x", padx=12, pady=(2, 6))
        kw.grid_columnconfigure(1, weight=1)
        kw.grid_columnconfigure(3, weight=1)
        tk.Label(kw, text="تصفية (كلمات):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=0, sticky="w", padx=(0, 4))
        self.var_watch_filter = tk.StringVar(value="")
        ttk.Entry(kw, textvariable=self.var_watch_filter).grid(row=0, column=1, sticky="ew", padx=(0, 10))
        tk.Label(kw, text="استبعاد:", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=0, column=2, sticky="w", padx=(0, 4))
        self.var_watch_exclude = tk.StringVar(value="")
        ttk.Entry(kw, textvariable=self.var_watch_exclude).grid(row=0, column=3, sticky="ew")

        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_watch_start = self._make_btn(btns, "♾️ تشغيل المراقبة", self._cmd_watch_start, bg=COLORS["ok"], fg="#041c13", hover="#059669")
        self.btn_watch_start.pack(side="left", padx=(0, 6))
        self.btn_watch_now = self._make_btn(btns, "🔄 فحص الآن", self._cmd_watch_now, bg=COLORS["info"], hover="#2563eb")
        self.btn_watch_now.pack(side="left", padx=(0, 6))
        self.btn_watch_stop = self._make_btn(btns, "⏹ إيقاف المراقبة", self._cmd_watch_stop, bg="#7f1d1d", hover="#991b1b")
        self.btn_watch_stop.pack(side="left")

        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.watch_stage_pills = {}
        for idx, label in STAGE_LABELS:
            p = self._make_pill(stages, label, bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.pack(side="left", padx=(0, 4))
            self.watch_stage_pills[idx] = p

        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.watch_title_lbl = tk.Label(pbox, text="في انتظار تشغيل المراقب الحي", bg=COLORS["surface_alt"], fg=COLORS["text"], font=("Segoe UI", 9, "bold"), anchor="w")
        self.watch_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.watch_stage_lbl = tk.Label(pbox, text="الفحص القادم: —  |  آخر فحص: —", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="w")
        self.watch_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.watch_progress = ttk.Progressbar(pbox, style="Watcher.Horizontal.TProgressbar", maximum=100, value=0)
        self.watch_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.watch_meta_lbl = tk.Label(pbox, text="0.0%  |  مكتشف: 0  |  منشور: 0  |  فشل: 0  |  طابور: 0", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="w")
        self.watch_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_log_panel(self, parent):
        box = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        box.pack(fill="both", expand=True, padx=2, pady=(4, 4))

        bar = tk.Frame(box, bg=COLORS["surface"])
        bar.pack(fill="x", padx=12, pady=(8, 4))
        tk.Label(bar, text="📜 السجل المباشر الموحّد", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 10, "bold")).pack(side="left", padx=(0, 12))

        self.filter_btns = {}
        for key, label in [("all", "الكل"), ("archive", "📦 الأتمتة"), ("watcher", "👁 المراقبة"), ("err", "⚠ أخطاء")]:
            b = self._make_btn(
                bar,
                label,
                lambda k=key: self._set_log_filter(k),
                bg=COLORS["purple"] if key == "all" else COLORS["dark_btn"],
                pad_x=10,
                pad_y=3,
                font_size=8,
            )
            b.pack(side="left", padx=3)
            self.filter_btns[key] = b

        self._make_btn(bar, "🗑 مسح السجل", self._clear_logs, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8).pack(side="right")

        txt_wrap = tk.Frame(box, bg=COLORS["bg"])
        txt_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))

        self.log_text = tk.Text(
            txt_wrap,
            bg="#05070e",
            fg=COLORS["text"],
            font=("Consolas", 9),
            wrap="word",
            relief="flat",
            bd=0,
            state="disabled",
            padx=8,
            pady=6,
        )
        sb = ttk.Scrollbar(txt_wrap, orient="vertical", command=self.log_text.yview)
        self.log_text.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.log_text.pack(side="left", fill="both", expand=True)

        self.log_text.tag_configure("archive", foreground="#fda4af")
        self.log_text.tag_configure("watcher", foreground="#6ee7b7")
        self.log_text.tag_configure("system", foreground="#93c5fd")
        self.log_text.tag_configure("warn", foreground="#fcd34d")
        self.log_text.tag_configure("err", foreground="#f87171")
        self.log_text.tag_configure("ok", foreground="#34d399")
        self.log_text.tag_configure("ts", foreground="#64748b")

    # ---------------- Tab 2: Sync & Dedupe (Vidara <-> aflam.fun) ----------------
    def _build_sync_tab(self):
        self.sync_state = {}
        self.sync_cfg_hydrated = False

        # KPI Row
        kpi_wrap = tk.Frame(self.tab_sync, bg=COLORS["bg"])
        kpi_wrap.pack(fill="x", padx=2, pady=(10, 6))
        self.sync_kpis = {}
        s_kpis = [
            ("vidaraVideos", "فيديوهات Vidara", COLORS["info"]),
            ("aflamSeries", "مسلسلات aflam.fun", COLORS["accent"]),
            ("aflamEpisodes", "حلقات aflam.fun", COLORS["ok"]),
            ("missingOnAflamFound", "ناقص على الموقع", COLORS["warn"]),
            ("aflamDuplicatesFound", "مكرر aflam.fun", COLORS["err"]),
            ("vidaraDuplicatesFound", "مكرر Vidara", COLORS["purple"]),
        ]
        for col, (key, title, color) in enumerate(s_kpis):
            kpi_wrap.grid_columnconfigure(col, weight=1, uniform="skpis")
            c = tk.Frame(kpi_wrap, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            c.grid(row=0, column=col, sticky="nsew", padx=3, pady=2)
            tk.Label(c, text=title, bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8)).pack(pady=(8, 2))
            val = tk.Label(c, text="0", bg=COLORS["surface"], fg=color, font=("Segoe UI", 14, "bold"))
            val.pack(pady=(0, 8))
            self.sync_kpis[key] = val

        # Controls card
        ctrl = tk.Frame(self.tab_sync, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        ctrl.pack(fill="x", padx=4, pady=6)

        chk_row = tk.Frame(ctrl, bg=COLORS["surface"])
        chk_row.pack(fill="x", padx=12, pady=(10, 6))
        self.var_sync_dedupe_aflam = tk.BooleanVar(value=True)
        self.var_sync_dedupe_vidara = tk.BooleanVar(value=True)
        self.var_sync_publish_missing = tk.BooleanVar(value=True)
        self.var_sync_auto_start = tk.BooleanVar(value=True)
        ttk.Checkbutton(chk_row, text="حذف المكرر من aflam.fun (بعد دمج الحلقات)", variable=self.var_sync_dedupe_aflam, command=self._cmd_save_sync_config).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(chk_row, text="حذف المكرر من Vidara", variable=self.var_sync_dedupe_vidara, command=self._cmd_save_sync_config).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(chk_row, text="نشر الناقص من Vidara تلقائياً", variable=self.var_sync_publish_missing, command=self._cmd_save_sync_config).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(chk_row, text="مزامنة تلقائية عند بدء الأتمتة", variable=self.var_sync_auto_start, command=self._cmd_save_sync_config).pack(side="left")

        btn_row = tk.Frame(ctrl, bg=COLORS["surface"])
        btn_row.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_sync_check = self._make_btn(btn_row, "🔍 فحص ومقارنة فقط", lambda: self._cmd_run_sync(True), bg=COLORS["info"], hover="#2563eb", pad_x=14, pad_y=6)
        self.btn_sync_check.pack(side="left", padx=(0, 8))
        self.btn_sync_run = self._make_btn(btn_row, "⚡ مزامنة وتنظيف ونشر الناقص", lambda: self._cmd_run_sync(False), bg=COLORS["accent"], hover=COLORS["accent_hover"], pad_x=14, pad_y=6)
        self.btn_sync_run.pack(side="left", padx=(0, 8))
        self.btn_sync_stop = self._make_btn(btn_row, "⏹ إيقاف المزامنة", self._cmd_stop_sync, bg="#7f1d1d", hover="#991b1b", pad_x=12, pad_y=6)
        self.btn_sync_stop.configure(state="disabled")
        self.btn_sync_stop.pack(side="left")

        self.sync_status_lbl = tk.Label(ctrl, text="اضغط «فحص ومقارنة فقط» لرؤية الفرق بين Vidara والموقع والتكرارات قبل الحذف.", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 9), anchor="w")
        self.sync_status_lbl.pack(fill="x", padx=12, pady=(0, 4))
        self.sync_progress = ttk.Progressbar(ctrl, style="Watcher.Horizontal.TProgressbar", maximum=100, value=0)
        self.sync_progress.pack(fill="x", padx=12, pady=(0, 10))

        # Results Treeview
        box = tk.Frame(self.tab_sync, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        box.pack(fill="both", expand=True, padx=4, pady=(2, 4))
        tk.Label(box, text="📋 نتائج الفحص والمزامنة (المكررات والفيديوهات الناقصة)", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 10, "bold"), anchor="w").pack(fill="x", padx=12, pady=(8, 4))

        tv_wrap = tk.Frame(box, bg=COLORS["surface"])
        tv_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))
        cols = ("kind", "title", "detail", "action")
        self.sync_tree = ttk.Treeview(tv_wrap, columns=cols, show="headings")
        self.sync_tree.heading("kind", text="النوع")
        self.sync_tree.heading("title", text="العنوان")
        self.sync_tree.heading("detail", text="التفاصيل")
        self.sync_tree.heading("action", text="الإجراء / الحالة")
        self.sync_tree.column("kind", width=120, anchor="center")
        self.sync_tree.column("title", width=250, anchor="w")
        self.sync_tree.column("detail", width=470, anchor="w")
        self.sync_tree.column("action", width=170, anchor="center")
        sb = ttk.Scrollbar(tv_wrap, orient="vertical", command=self.sync_tree.yview)
        self.sync_tree.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.sync_tree.pack(side="left", fill="both", expand=True)

    def _apply_sync_state(self, st):
        if not isinstance(st, dict):
            return
        self.sync_state = st
        is_running = bool(st.get("running"))
        self.btn_sync_check.configure(state="disabled" if is_running else "normal")
        self.btn_sync_run.configure(state="disabled" if is_running else "normal")
        self.btn_sync_stop.configure(state="normal" if is_running else "disabled")
        cfg = st.get("config") or {}
        if not self.sync_cfg_hydrated and cfg:
            self.sync_cfg_hydrated = True
            self.var_sync_dedupe_aflam.set(bool(cfg.get("dedupeAflam", True)))
            self.var_sync_dedupe_vidara.set(bool(cfg.get("dedupeVidara", True)))
            self.var_sync_publish_missing.set(bool(cfg.get("publishMissingFromVidara", True)))
            self.var_sync_auto_start.set(bool(cfg.get("autoSyncOnStart", True)))
        pr = st.get("progress") or {}
        if pr:
            self.sync_progress.configure(value=max(0.0, min(100.0, float(pr.get("percent") or 0))))
            if pr.get("label"):
                self.sync_status_lbl.configure(text=str(pr.get("label")))
        rep = st.get("lastReport") or {}
        summary = rep.get("summary") or {}
        if summary:
            for k, lbl in self.sync_kpis.items():
                lbl.configure(text=str(summary.get(k, 0)))
            for row in self.sync_tree.get_children():
                self.sync_tree.delete(row)
            kind_map = {
                "aflam-dup": "مكرر aflam.fun",
                "aflam-ep-dup": "حلقة مكررة",
                "vidara-dup": "مكرر Vidara",
                "missing": "ناقص على الموقع",
            }
            for it in (rep.get("items") or []):
                self.sync_tree.insert("", "end", values=(
                    kind_map.get(it.get("kind"), it.get("kind") or ""),
                    it.get("title") or "",
                    it.get("detail") or "",
                    it.get("action") or "",
                ))

    def _cmd_save_sync_config(self):
        self.bridge.send_cmd("saveSyncConfig", {
            "dedupeAflam": bool(self.var_sync_dedupe_aflam.get()),
            "dedupeVidara": bool(self.var_sync_dedupe_vidara.get()),
            "publishMissingFromVidara": bool(self.var_sync_publish_missing.get()),
            "autoSyncOnStart": bool(self.var_sync_auto_start.get()),
        })

    def _cmd_run_sync(self, dry_run=True):
        if not dry_run:
            if not messagebox.askyesno(
                "تأكيد المزامنة والتنظيف",
                "سيتم:\n• دمج وحذف الأعمال المكررة من aflam.fun\n• حذف الفيديوهات المكررة من Vidara (إن كان مفعلاً)\n• نشر أي فيديو ناقص من Vidara إلى الموقع\n\nهل تريد المتابعة؟",
            ):
                return
        self._toast("🔍 جاري الفحص والمقارنة..." if dry_run else "⚡ جاري المزامنة والتنظيف...", COLORS["info"])
        params = {
            "dryRun": bool(dry_run),
            "dedupeAflam": bool(self.var_sync_dedupe_aflam.get()),
            "dedupeVidara": bool(self.var_sync_dedupe_vidara.get()),
            "publishMissingFromVidara": bool(self.var_sync_publish_missing.get()),
        }

        def _done(resp):
            if not resp.get("ok"):
                self._toast("✖ " + str(resp.get("error")), COLORS["err"])
                return
            d = resp.get("data") or {}
            s = d.get("summary") or {}
            if d.get("ok"):
                if dry_run:
                    self._toast(
                        "✓ الفحص انتهى — مكرر: %d | ناقص: %d" % (
                            s.get("aflamDuplicatesFound", 0) + s.get("vidaraDuplicatesFound", 0),
                            s.get("missingOnAflamFound", 0),
                        ),
                        COLORS["ok"],
                    )
                else:
                    self._toast(
                        "✅ حُذف %d مكرر ونُشر %d فيديو ناقص" % (
                            s.get("aflamDuplicatesDeleted", 0) + s.get("vidaraDuplicatesDeleted", 0),
                            s.get("missingPublished", 0),
                        ),
                        COLORS["ok"],
                    )
                    self._cmd_refresh_db_info()
                    self._cmd_refresh_history()
            else:
                self._toast("⚠ " + str(d.get("error") or "تعذّرت المزامنة"), COLORS["warn"])

        self.bridge.send_cmd("runSync", params, callback=_done)

    def _cmd_stop_sync(self):
        self.bridge.send_cmd("stopSync", callback=lambda r: self._on_simple_result(r, "تم إيقاف المزامنة"))

    # ---------------- Tab 3: Statistics & Readiness ----------------
    def _build_stats_tab(self):
        # KPI row
        kpi_wrap = tk.Frame(self.tab_stats, bg=COLORS["bg"])
        kpi_wrap.pack(fill="x", padx=2, pady=(10, 6))
        self.kpi_labels = {}
        kpi_defs = [
            ("worksCompleted", "أعمال مكتملة", COLORS["ok"]),
            ("episodesUploaded", "حلقات Vidara", COLORS["info"]),
            ("episodesPublished", "حلقات aflam.fun", COLORS["accent"]),
            ("bytesFreed", "مساحة محرّرة", COLORS["purple"]),
            ("processedCount", "السجل المعالج", COLORS["warn"]),
            ("skipFail", "متخطّى / فاشل", COLORS["muted"]),
        ]
        for col, (key, title, color) in enumerate(kpi_defs):
            kpi_wrap.grid_columnconfigure(col, weight=1, uniform="kpis")
            c = tk.Frame(kpi_wrap, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            c.grid(row=0, column=col, sticky="nsew", padx=3, pady=2)
            tk.Label(c, text=title, bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8)).pack(pady=(8, 2))
            val = tk.Label(c, text="0", bg=COLORS["surface"], fg=color, font=("Segoe UI", 14, "bold"))
            val.pack(pady=(0, 8))
            self.kpi_labels[key] = val

        # Readiness box
        rd_box = tk.Frame(self.tab_stats, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        rd_box.pack(fill="x", padx=4, pady=6)

        rd_hdr = tk.Frame(rd_box, bg=COLORS["surface"])
        rd_hdr.pack(fill="x", padx=12, pady=(8, 4))
        tk.Label(rd_hdr, text="🩺 جاهزية السيرفرات والأدوات", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 10, "bold")).pack(side="left")
        self.btn_rd_check = self._make_btn(rd_hdr, "🔍 فحص الجاهزية الآن", self._cmd_check_readiness, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8)
        self.btn_rd_check.pack(side="right")

        rd_grid = tk.Frame(rd_box, bg=COLORS["surface"])
        rd_grid.pack(fill="x", padx=12, pady=(2, 10))
        self.rd_labels = {}
        rd_items = [
            ("deepDrama", "deep-drama.net"),
            ("vidara", "Vidara API"),
            ("aflam", "aflam.fun (Health + Auth)"),
            ("ffmpeg", "ffmpeg"),
            ("ytdlp", "yt-dlp (احتياطي)"),
            ("aflamSeo", "SEO (Meta + robots + Sitemaps)"),
        ]
        for idx, (key, title) in enumerate(rd_items):
            r = idx // 3
            c = idx % 3
            rd_grid.grid_columnconfigure(c, weight=1, uniform="rd")
            cell = tk.Frame(rd_grid, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
            cell.grid(row=r, column=c, sticky="nsew", padx=4, pady=3)
            tk.Label(cell, text=title, bg=COLORS["surface_alt"], fg=COLORS["muted"], font=("Segoe UI", 8, "bold"), anchor="w").pack(fill="x", padx=8, pady=(5, 1))
            lbl = tk.Label(cell, text="غير مفحوص بعد", bg=COLORS["surface_alt"], fg=COLORS["text"], font=("Segoe UI", 8), anchor="w")
            lbl.pack(fill="x", padx=8, pady=(0, 5))
            self.rd_labels[key] = lbl

        # Recent History Table
        hist_box = tk.Frame(self.tab_stats, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        hist_box.pack(fill="both", expand=True, padx=4, pady=(2, 4))

        hh = tk.Frame(hist_box, bg=COLORS["surface"])
        hh.pack(fill="x", padx=12, pady=(8, 4))
        tk.Label(hh, text="📋 آخر الأعمال المنشورة على aflam.fun (دبل كليك لفتح الرابط)", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 10, "bold")).pack(side="left")
        self._make_btn(hh, "🗑 تصفير سجل الأتمتة", self._cmd_reset_processed, bg="#7f1d1d", hover="#991b1b", pad_x=10, pad_y=4, font_size=8).pack(side="right", padx=(6, 0))
        self._make_btn(hh, "🔄 تحديث البيانات", self._cmd_refresh_history, bg=COLORS["dark_btn"], pad_x=10, pad_y=4, font_size=8).pack(side="right")

        tv_wrap = tk.Frame(hist_box, bg=COLORS["surface"])
        tv_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))
        cols = ("title", "ep", "cat", "url", "time")
        self.hist_tree = ttk.Treeview(tv_wrap, columns=cols, show="headings")
        self.hist_tree.heading("title", text="العمل")
        self.hist_tree.heading("ep", text="الحلقة")
        self.hist_tree.heading("cat", text="التصنيف")
        self.hist_tree.heading("url", text="الرابط")
        self.hist_tree.heading("time", text="الوقت")
        self.hist_tree.column("title", width=260, anchor="w")
        self.hist_tree.column("ep", width=70, anchor="center")
        self.hist_tree.column("cat", width=130, anchor="center")
        self.hist_tree.column("url", width=360, anchor="w")
        self.hist_tree.column("time", width=150, anchor="center")

        tv_sb = ttk.Scrollbar(tv_wrap, orient="vertical", command=self.hist_tree.yview)
        self.hist_tree.configure(yscrollcommand=tv_sb.set)
        tv_sb.pack(side="right", fill="y")
        self.hist_tree.pack(side="left", fill="both", expand=True)
        self.hist_tree.bind("<Double-1>", self._on_history_dblclick)

    # ---------------- Tab 3: Full Settings ----------------
    def _build_settings_tab(self):
        canvas = tk.Canvas(self.tab_settings, bg=COLORS["bg"], highlightthickness=0)
        sb = ttk.Scrollbar(self.tab_settings, orient="vertical", command=canvas.yview)
        inner = tk.Frame(canvas, bg=COLORS["bg"])

        inner_id = canvas.create_window((0, 0), window=inner, anchor="nw")
        canvas.configure(yscrollcommand=sb.set)

        def _on_inner_cfg(_e):
            canvas.configure(scrollregion=canvas.bbox("all"))

        def _on_canvas_cfg(e):
            canvas.itemconfigure(inner_id, width=e.width)

        inner.bind("<Configure>", _on_inner_cfg)
        canvas.bind("<Configure>", _on_canvas_cfg)

        def _on_mousewheel(event):
            if platform.system().lower() == "linux":
                if event.num == 4:
                    canvas.yview_scroll(-1, "units")
                elif event.num == 5:
                    canvas.yview_scroll(1, "units")
            else:
                delta = int(-1 * (event.delta / 120)) if event.delta else 0
                if delta:
                    canvas.yview_scroll(delta, "units")

        canvas.bind("<Enter>", lambda _e: (
            canvas.bind_all("<MouseWheel>", _on_mousewheel),
            canvas.bind_all("<Button-4>", _on_mousewheel),
            canvas.bind_all("<Button-5>", _on_mousewheel),
        ))
        canvas.bind("<Leave>", lambda _e: (
            canvas.unbind_all("<MouseWheel>"),
            canvas.unbind_all("<Button-4>"),
            canvas.unbind_all("<Button-5>"),
        ))

        sb.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True, padx=4, pady=4)

        self.set_vars = {}
        self.secret_entries = {}

        def make_section(title):
            sec = tk.Frame(inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            sec.pack(fill="x", padx=6, pady=5)
            tk.Label(sec, text=title, bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 10, "bold"), anchor="w").pack(fill="x", padx=12, pady=(8, 4))
            grid = tk.Frame(sec, bg=COLORS["surface"])
            grid.pack(fill="x", padx=12, pady=(0, 10))
            grid.grid_columnconfigure(1, weight=1)
            return grid

        def add_entry(grid, row, label, key, default="", secret=False):
            tk.Label(grid, text=label, bg=COLORS["surface"], fg=COLORS["muted"], anchor="w").grid(row=row, column=0, sticky="w", padx=(0, 10), pady=4)
            var = tk.StringVar(value=default)
            self.set_vars[key] = var
            ent = ttk.Entry(grid, textvariable=var, show="•" if secret else "")
            ent.grid(row=row, column=1, sticky="ew", pady=4)
            if secret:
                self.secret_entries[key] = (ent, False)
                def _toggle(k=key):
                    e_widget, shown = self.secret_entries[k]
                    new_state = not shown
                    e_widget.configure(show="" if new_state else "•")
                    self.secret_entries[k] = (e_widget, new_state)
                self._make_btn(grid, "👁 إظهار/إخفاء", _toggle, bg=COLORS["dark_btn"], pad_x=8, pad_y=3, font_size=8).grid(row=row, column=2, padx=(6, 0), pady=4)
            return ent

        # Section 0: Database Continuity (database.json)
        s0 = make_section("🗄️ قاعدة البيانات (database.json) — استكمال نفس السيرفر بدون تكرار")
        self.db_info_path_lbl = tk.Label(s0, text="المسار النشط: جاري التحميل...", bg=COLORS["surface"], fg=COLORS["text"], font=("Segoe UI", 9, "bold"), anchor="w")
        self.db_info_path_lbl.grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 3))
        self.db_info_meta_lbl = tk.Label(s0, text="الأعمال المسجلة: —  |  الحلقات: —  |  Vidara Key: —  |  aflam.fun Key: —", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="w")
        self.db_info_meta_lbl.grid(row=1, column=0, columnspan=3, sticky="w", pady=(0, 6))
        db_btns = tk.Frame(s0, bg=COLORS["surface"])
        db_btns.grid(row=2, column=0, columnspan=3, sticky="w", pady=(2, 2))
        self._make_btn(db_btns, "📂 فتح واستكمال من database.json آخر", self._cmd_switch_db, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8).pack(side="left", padx=(0, 8))
        self._make_btn(db_btns, "📥 دمج database.json مع الحالي", self._cmd_merge_db, bg=COLORS["purple"], hover="#7c3aed", pad_x=10, pad_y=4, font_size=8).pack(side="left")

        # Section 1: Storage & Download Defaults
        s1 = make_section("📁 مجلد الحفظ وإعدادات التنزيل الافتراضية")
        add_entry(s1, 0, "مجلد الحفظ (outDir):", "outDir", SCRIPT_DIR)
        self._make_btn(s1, "📁 تصفح", self._cmd_browse_outdir, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8).grid(row=0, column=2, padx=(6, 0), pady=4)

        tk.Label(s1, text="الجودة الافتراضية:", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=1, column=0, sticky="w", pady=4)
        self.set_vars["quality"] = tk.StringVar(value="best")
        ttk.Combobox(s1, textvariable=self.set_vars["quality"], values=["best", "1080p", "720p", "480p"], state="readonly").grid(row=1, column=1, sticky="ew", pady=4)

        tk.Label(s1, text="الصيغة (Format):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=2, column=0, sticky="w", pady=4)
        self.set_vars["format"] = tk.StringVar(value="auto")
        ttk.Combobox(s1, textvariable=self.set_vars["format"], values=["auto", "mp4", "ts"], state="readonly").grid(row=2, column=1, sticky="ew", pady=4)

        tk.Label(s1, text="عدد الاتصالات (1GB RAM: 6-8):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=3, column=0, sticky="w", pady=4)
        self.set_vars["concurrency"] = tk.StringVar(value="16")
        ttk.Spinbox(s1, from_=1, to=32, textvariable=self.set_vars["concurrency"]).grid(row=3, column=1, sticky="ew", pady=4)

        tk.Label(s1, text="وضع الترجمة (subMode):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=4, column=0, sticky="w", pady=4)
        self.set_vars["subMode"] = tk.StringVar(value="soft")
        ttk.Combobox(s1, textvariable=self.set_vars["subMode"], values=["soft", "external", "none"], state="readonly").grid(row=4, column=1, sticky="ew", pady=4)

        tk.Label(s1, text="لغات الترجمة (subLangs):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=5, column=0, sticky="w", pady=4)
        self.set_vars["subLangs"] = tk.StringVar(value="ar,en")
        ttk.Combobox(s1, textvariable=self.set_vars["subLangs"], values=["ar,en", "ar", "en", "all"], state="readonly").grid(row=5, column=1, sticky="ew", pady=4)

        add_entry(s1, 6, "دومينات مخصصة (مفصولة بفاصلة):", "customDomains", "")

        sub_chk = tk.Frame(s1, bg=COLORS["surface"])
        sub_chk.grid(row=7, column=1, sticky="w", pady=(6, 2))
        self.set_vars["autoTranslateSubs"] = tk.BooleanVar(value=True)
        self.set_vars["cleanSubs"] = tk.BooleanVar(value=True)
        ttk.Checkbutton(sub_chk, text="ترجمة تلقائية للترجمة (Auto-translate)", variable=self.set_vars["autoTranslateSubs"]).pack(side="left", padx=(0, 14))
        ttk.Checkbutton(sub_chk, text="تنظيف RTL للترجمة العربية", variable=self.set_vars["cleanSubs"]).pack(side="left")

        # Section 2: Vidara
        s2 = make_section("☁️ إعدادات الرفع على Vidara")
        add_entry(s2, 0, "Vidara API Key:", "vidaraApiKey", "", secret=True)
        add_entry(s2, 1, "Vidara API Base:", "vidaraApiBase", "https://api.vidara.so/v1")
        add_entry(s2, 2, "Vidara Folder ID (اختياري):", "vidaraFolderId", "")
        v_row = tk.Frame(s2, bg=COLORS["surface"])
        v_row.grid(row=3, column=1, sticky="w", pady=(6, 2))
        self._make_btn(v_row, "🧪 اختبار اتصال Vidara", self._cmd_test_vidara, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8).pack(side="left")
        self.vidara_test_lbl = tk.Label(v_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8))
        self.vidara_test_lbl.pack(side="left", padx=10)

        # Section 3: aflam.fun
        s3 = make_section("🌐 إعدادات النشر على aflam.fun")
        add_entry(s3, 0, "رابط الموقع (aflamSiteUrl):", "aflamSiteUrl", "https://aflam.fun")
        add_entry(s3, 1, "INGEST_API_KEY:", "aflamIngestKey", "", secret=True)
        tk.Label(s3, text="حالة النشر (aflamStatus):", bg=COLORS["surface"], fg=COLORS["muted"]).grid(row=2, column=0, sticky="w", pady=4)
        self.set_vars["aflamStatus"] = tk.StringVar(value="published")
        ttk.Combobox(s3, textvariable=self.set_vars["aflamStatus"], values=["published", "draft"], state="readonly").grid(row=2, column=1, sticky="ew", pady=4)
        a_row = tk.Frame(s3, bg=COLORS["surface"])
        a_row.grid(row=3, column=1, sticky="w", pady=(6, 2))
        self._make_btn(a_row, "🧪 اختبار اتصال aflam.fun", self._cmd_test_aflam, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8).pack(side="left")
        self.aflam_test_lbl = tk.Label(a_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8))
        self.aflam_test_lbl.pack(side="left", padx=10)

        # Section 4: Telegram
        s4 = make_section("🔔 إشعارات Telegram (اختياري)")
        add_entry(s4, 0, "Telegram Bot Token:", "telegramBotToken", "", secret=True)
        add_entry(s4, 1, "Telegram Chat ID:", "telegramChatId", "")

        # Save bar
        save_bar = tk.Frame(inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        save_bar.pack(fill="x", padx=6, pady=(6, 12))
        self.btn_save_settings = self._make_btn(save_bar, "💾 حفظ الإعدادات في database.json", self._cmd_save_settings, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=16, pad_y=7, font_size=10)
        self.btn_save_settings.configure(state="disabled")
        self.btn_save_settings.pack(side="left", padx=12, pady=10)
        self._make_btn(save_bar, "🔄 إعادة تحميل", self._cmd_reload_settings, bg=COLORS["dark_btn"], pad_x=12, pad_y=7, font_size=9).pack(side="left", pady=10)
        self.settings_msg = tk.Label(save_bar, text="جاري تحميل الإعدادات الحالية...", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 9, "bold"))
        self.settings_msg.pack(side="right", padx=14)

    # ---------------- Bottom Status Bar ----------------
    def _build_statusbar(self):
        bar = tk.Frame(self.root, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        bar.pack(fill="x", padx=10, pady=(0, 8))
        self.status_lbl = tk.Label(bar, text="● جاري التهيئة...", bg=COLORS["surface"], fg=COLORS["warn"], font=("Segoe UI", 8), anchor="w")
        self.status_lbl.pack(side="left", padx=10, pady=4)
        self.db_lbl = tk.Label(bar, text="database.json", bg=COLORS["surface"], fg=COLORS["muted"], font=("Segoe UI", 8), anchor="e")
        self.db_lbl.pack(side="right", padx=10, pady=4)

    # ---------------- Toast helper ----------------
    def _toast(self, text, color=None):
        self.hdr_toast.configure(text=text, fg=color or COLORS["text"])

    # ---------------- Bridge Event Loop & Always-On Watchdog ----------------
    def _poll_bridge(self):
        try:
            self.bridge.pump_messages()
        except Exception as exc:
            _write_error_log("poll_bridge error: %s" % exc)
        finally:
            if not self.closing:
                self.root.after(100, self._poll_bridge)

    def _on_bridge_exit(self, client):
        if self.user_requested_stop or self.closing:
            return
        if client is not self.bridge:
            return
        self._schedule_bridge_restart("توقف الجسر الخلفي بشكل غير متوقع")

    def _schedule_bridge_restart(self, reason="إعادة تشغيل تلقائية"):
        if self.user_requested_stop or self.closing or self.bridge_restarting:
            return
        self.bridge_restarting = True
        self.settings_loaded = False
        self.config_hydrated = False
        try:
            self.btn_save_settings.configure(state="disabled")
            self.status_lbl.configure(text="● %s — إعادة التشغيل خلال 3 ثوانٍ..." % reason, fg=COLORS["warn"])
            self._toast("⚠ %s — جاري الاستكمال التلقائي خلال 3 ثوانٍ..." % reason, COLORS["warn"])
            self._append_log_entry({
                "t": int(time.time() * 1000),
                "level": "warn",
                "source": "system",
                "message": "🔄 %s — جاري إعادة تشغيل المحرك الخلفي واستكمال الأتمتة والمراقبة..." % reason,
            })
        except Exception:
            pass
        self.root.after(3000, self._do_bridge_restart)

    def _do_bridge_restart(self):
        self.bridge_restarting = False
        if self.user_requested_stop or self.closing:
            return
        try:
            if self.bridge:
                self.bridge.stop()
        except Exception:
            pass
        self.missed_pongs = 0
        self.auto_resume = True
        self.bridge = self._create_and_start_bridge(self.db_path, auto_resume=True)

    def _tick_heartbeat(self):
        try:
            if not self.user_requested_stop and not self.closing and not self.bridge_restarting:
                if not self.bridge or not self.bridge.proc or self.bridge.proc.poll() is not None:
                    self._schedule_bridge_restart("الجسر الخلفي غير نشط (Heartbeat)")
                else:
                    self.missed_pongs += 1
                    if self.missed_pongs >= 3:
                        try:
                            self.bridge.proc.kill()
                        except Exception:
                            pass
                        self._schedule_bridge_restart("الجسر الخلفي لم يستجب (Heartbeat timeout)")
                    else:
                        def _on_pong(resp):
                            if resp.get("ok"):
                                self.missed_pongs = 0
                        self.bridge.send_cmd("ping", callback=_on_pong)
        except Exception as exc:
            _write_error_log("heartbeat error: %s" % exc)
        finally:
            if not self.closing:
                self.root.after(30000, self._tick_heartbeat)

    def _update_db_info_ui(self, info):
        if not isinstance(info, dict):
            return
        self.db_info = info
        meta = info.get("dbMeta") or {}
        db_path = info.get("dbPath") or meta.get("path") or "database.json"
        size_str = fmt_bytes(meta.get("sizeBytes") or 0)
        p_cnt = info.get("processedCount")
        if p_cnt is None:
            p_cnt = (meta.get("counts") or {}).get("autopilotProcessed", 0)
        ep_cnt = info.get("processedEpisodesCount")
        if ep_cnt is None:
            ep_cnt = 0
        v_ok = "✓" if info.get("hasVidaraKey") else "✖"
        a_ok = "✓" if info.get("hasAflamKey") else "✖"
        self.db_lbl.configure(text="DB: %s (%s) | أعمال: %s | Vidara:%s aflam:%s" % (db_path, size_str, p_cnt, v_ok, a_ok))
        self.db_info_path_lbl.configure(text="المسار النشط: %s  (%s)" % (db_path, size_str))
        self.db_info_meta_lbl.configure(
            text="أعمال منشورة (سيتم تخطيها تلقائياً): %s  |  حلقات: %s  |  Vidara Key: %s  |  aflam.fun Key: %s" % (p_cnt, ep_cnt, v_ok, a_ok)
        )

    def _on_bridge_ready(self, msg):
        ver = msg.get("nodeVersion", "")
        self.status_lbl.configure(text="● متصل بالمحرك الخلفي (Node %s)" % ver, fg=COLORS["ok"])
        self._update_db_info_ui(msg)
        p_cnt = int(msg.get("processedCount") or 0)
        ep_cnt = int(msg.get("processedEpisodesCount") or 0)
        if p_cnt > 0:
            self._toast(
                "✓ تم تحميل database.json بنجاح — استكمال من %d عمل منشور و %d حلقة (لن يتم تكرارها)" % (p_cnt, ep_cnt),
                COLORS["ok"],
            )
        else:
            self._toast("جاهز للعمل — يمكنك تشغيل الأتمتة والمراقبة معاً بالتوازي", COLORS["ok"])
        if msg.get("state"):
            self._apply_state(msg["state"])
        if msg.get("syncState"):
            self._apply_sync_state(msg["syncState"])
        self._cmd_refresh_db_info()
        self._cmd_reload_settings()
        self._cmd_refresh_history()
        self._update_resources_now()

    def _cmd_refresh_db_info(self):
        self.bridge.send_cmd(
            "getDbInfo",
            callback=lambda r: self._update_db_info_ui(r.get("data")) if r.get("ok") else None,
        )

    def _cmd_switch_db(self):
        chosen = filedialog.askopenfilename(
            title="اختر ملف database.json للاستكمال عليه",
            initialdir=os.path.dirname(self.db_path) if self.db_path else SCRIPT_DIR,
            filetypes=[("JSON Database", "*.json"), ("All Files", "*.*")],
        )
        if not chosen:
            return
        active = bool(
            self.state.get("archiveRunning")
            or self.state.get("archiveWorkerActive")
            or self.state.get("watcherEnabled")
            or self.state.get("watcherWorkerActive")
        )
        if active:
            if not messagebox.askyesno(
                "تبديل قاعدة البيانات",
                "الأتمتة أو المراقبة تعمل حالياً.\nهل تريد إيقافهما بأمان والتحويل إلى الملف المحدد؟",
            ):
                return
        self.settings_loaded = False
        self.config_hydrated = False
        self.btn_save_settings.configure(state="disabled")
        self.log_entries.clear()
        self._set_log_filter(self.log_filter)
        self._toast("🔄 جاري التبديل إلى %s ..." % chosen, COLORS["info"])
        self.bridge.stop()
        self.db_path = os.path.abspath(chosen)
        self.bridge = self._create_and_start_bridge(self.db_path, self.auto_resume)

    def _cmd_merge_db(self):
        chosen = filedialog.askopenfilename(
            title="اختر ملف database.json لدمجه مع الملف الحالي بدون فقدان البيانات",
            initialdir=os.path.dirname(self.db_path) if self.db_path else SCRIPT_DIR,
            filetypes=[("JSON Database", "*.json"), ("All Files", "*.*")],
        )
        if not chosen:
            return
        if not messagebox.askyesno(
            "تأكيد الدمج الآمن",
            "سيتم دمج السجل والإعدادات من:\n%s\nمع قاعدة البيانات الحالية بدون حذف الأعمال المنشورة سابقاً.\nهل تريد المتابعة؟" % chosen,
        ):
            return

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                self._update_db_info_ui(d)
                if d.get("state"):
                    self._apply_state(d["state"])
                self._cmd_reload_settings()
                self._cmd_refresh_history()
                self.settings_msg.configure(text="✓ تم دمج قاعدة البيانات بنجاح!", fg=COLORS["ok"])
                self._toast("✓ تم دمج database.json — إجمالي الأعمال المسجلة: %s" % d.get("processedCount", 0), COLORS["ok"])
            else:
                self.settings_msg.configure(text="✖ " + str(resp.get("error")), fg=COLORS["err"])
                self._toast("✖ فشل الدمج: " + str(resp.get("error")), COLORS["err"])

        self.bridge.send_cmd("importDb", {"filePath": os.path.abspath(chosen)}, callback=_done)

    def _on_bridge_event(self, ev):
        etype = ev.get("type")
        if etype == "autopilotState" and ev.get("state"):
            self._apply_state(ev["state"])
        elif etype == "autopilotProgress":
            self._apply_progress(
                ev.get("archiveWork"),
                ev.get("watcherWork"),
                ev.get("archiveOverall"),
                ev.get("watcherOverall"),
                ev.get("watcherNextCheckAt", 0),
            )
        elif etype == "autopilotLog" and ev.get("entry"):
            self._append_log_entry(ev["entry"])
        elif etype == "syncState" and ev.get("state"):
            self._apply_sync_state(ev["state"])
        elif etype == "syncProgress" and ev.get("progress"):
            pr = ev["progress"]
            self.sync_progress.configure(value=max(0.0, min(100.0, float(pr.get("percent") or 0))))
            if pr.get("label"):
                self.sync_status_lbl.configure(text=str(pr.get("label")))
        elif etype == "syncLog" and ev.get("entry"):
            self._append_log_entry(ev["entry"])

    def _on_bridge_stderr(self, line):
        self._append_log_entry({"t": int(time.time() * 1000), "level": "warn", "source": "system", "message": "[bridge] " + line})

    # ---------------- State & Progress Rendering ----------------
    def _set_stage_pills(self, pills_dict, stage_idx, stage_name):
        for idx, lbl in pills_dict.items():
            if stage_name == "done" or (stage_idx > 0 and idx < stage_idx):
                lbl.configure(bg="#064e3b", fg="#6ee7b7")
            elif idx == stage_idx and stage_idx > 0:
                lbl.configure(bg=COLORS["accent"], fg="#ffffff")
            else:
                lbl.configure(bg=COLORS["surface_alt"], fg=COLORS["muted"])

    def _apply_progress(self, arch_work, watch_work, arch_ov, watch_ov, next_check_at=0):
        if next_check_at is not None:
            self.watcher_next_check_at = float(next_check_at or 0)

        # Archive card progress
        if arch_work:
            ep_str = ""
            if (arch_work.get("episodeTotal") or 0) > 1:
                ep_str = " (حلقة %d/%d)" % (arch_work.get("episodeIndex") or 1, arch_work.get("episodeTotal") or 0)
            self.arch_title_lbl.configure(text=(arch_work.get("title") or arch_work.get("url") or "") + ep_str)
            self.arch_stage_lbl.configure(text=arch_work.get("stageLabel") or arch_work.get("stage") or "—")
            self._set_stage_pills(self.arch_stage_pills, int(arch_work.get("stageIndex") or 0), arch_work.get("stage") or "")
            p = arch_work.get("progress") or {}
            pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
            self.arch_progress.configure(value=pct)
            sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
            eta = (" | متبقي %s" % fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
            ov = arch_ov or self.state.get("archiveOverall") or {}
            q_cnt = self.state.get("archiveQueuedCount", 0)
            self.arch_meta_lbl.configure(
                text="%.1f%%%s%s  |  مكتمل: %d  |  متخطّى: %d  |  فشل: %d  |  طابور: %d" % (
                    pct, sp, eta, ov.get("doneWorks", 0), ov.get("skippedWorks", 0), ov.get("failedWorks", 0), q_cnt
                )
            )
        else:
            self._set_stage_pills(self.arch_stage_pills, 0, "")
            self.arch_progress.configure(value=0)
            ov = arch_ov or self.state.get("archiveOverall") or {}
            q_cnt = self.state.get("archiveQueuedCount", 0)
            self.arch_title_lbl.configure(text="لا يوجد عمل قيد المعالجة")
            self.arch_stage_lbl.configure(text="—")
            self.arch_meta_lbl.configure(
                text="0.0%%  |  مكتمل: %d  |  متخطّى: %d  |  فشل: %d  |  طابور: %d" % (
                    ov.get("doneWorks", 0), ov.get("skippedWorks", 0), ov.get("failedWorks", 0), q_cnt
                )
            )

        # Watcher card progress
        w_ov = watch_ov or self.state.get("watcherOverall") or {}
        wq_cnt = self.state.get("watcherQueuedCount", 0)
        if watch_work:
            ep_str = ""
            if (watch_work.get("episodeTotal") or 0) > 1:
                ep_str = " (حلقة %d/%d)" % (watch_work.get("episodeIndex") or 1, watch_work.get("episodeTotal") or 0)
            self.watch_title_lbl.configure(text=(watch_work.get("title") or watch_work.get("url") or "") + ep_str)
            self.watch_stage_lbl.configure(text=watch_work.get("stageLabel") or watch_work.get("stage") or "—")
            self._set_stage_pills(self.watch_stage_pills, int(watch_work.get("stageIndex") or 0), watch_work.get("stage") or "")
            p = watch_work.get("progress") or {}
            pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
            self.watch_progress.configure(value=pct)
            sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
            eta = (" | متبقي %s" % fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
            self.watch_meta_lbl.configure(
                text="%.1f%%%s%s  |  مكتشف: %d  |  منشور: %d  |  فشل: %d  |  طابور: %d" % (
                    pct, sp, eta, w_ov.get("detectedCount", 0), w_ov.get("doneWorks", 0), w_ov.get("failedWorks", 0), wq_cnt
                )
            )
        else:
            self._set_stage_pills(self.watch_stage_pills, 0, "")
            self.watch_progress.configure(value=0)
            w_enabled = bool(self.state.get("watcherEnabled"))
            self.watch_title_lbl.configure(text="المراقب الحي نشط — في انتظار أعمال جديدة" if w_enabled else "المراقب الحي متوقف")
            self.watch_meta_lbl.configure(
                text="0.0%%  |  مكتشف: %d  |  منشور: %d  |  فشل: %d  |  طابور: %d" % (
                    w_ov.get("detectedCount", 0), w_ov.get("doneWorks", 0), w_ov.get("failedWorks", 0), wq_cnt
                )
            )
            self._update_watcher_countdown_label()

    def _apply_state(self, st):
        self.state = st or {}
        arch_on = bool(st.get("archiveRunning") or st.get("archiveWorkerActive"))
        arch_paused = bool(st.get("archivePaused"))
        watch_on = bool(st.get("watcherEnabled") or st.get("watcherWorkerActive"))
        parallel_on = bool(st.get("parallelActive")) or (arch_on and watch_on)
        self.watcher_next_check_at = float(st.get("watcherNextCheckAt") or 0)

        # Header pills
        if arch_on and arch_paused:
            self.pill_arch.configure(text="📦 الأتمتة: متوقفة مؤقتاً", bg="#78350f", fg="#fde68a")
            self.arch_state_badge.configure(text="مؤقتاً", bg="#78350f", fg="#fde68a")
        elif arch_on:
            self.pill_arch.configure(text="📦 الأتمتة: شغالة", bg="#881337", fg="#fecdd3")
            self.arch_state_badge.configure(text="شغالة ●", bg="#881337", fg="#fecdd3")
        else:
            self.pill_arch.configure(text="📦 الأتمتة: متوقفة", bg=COLORS["surface_alt"], fg=COLORS["muted"])
            self.arch_state_badge.configure(text="متوقفة", bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if watch_on:
            w_txt = "👁 المراقبة: تفحص الآن..." if st.get("watcherChecking") else "👁 المراقبة: شغالة 24/7"
            self.pill_watch.configure(text=w_txt, bg="#064e3b", fg="#6ee7b7")
            self.watch_state_badge.configure(text="تفحص..." if st.get("watcherChecking") else "شغالة ●", bg="#064e3b", fg="#6ee7b7")
        else:
            self.pill_watch.configure(text="👁 المراقبة: متوقفة", bg=COLORS["surface_alt"], fg=COLORS["muted"])
            self.watch_state_badge.configure(text="متوقفة", bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if parallel_on:
            self.pill_parallel.configure(text="⚡ التوازي: نشط (معاً!)", bg="#4c1d95", fg="#ddd6fe")
        else:
            self.pill_parallel.configure(text="⚡ التوازي: غير نشط", bg=COLORS["surface_alt"], fg=COLORS["muted"])

        # Keep Windows awake while any worker is active
        should_stay_awake = bool(arch_on or watch_on)
        if should_stay_awake != self._awake_active:
            self._awake_active = should_stay_awake
            _set_windows_keep_awake(should_stay_awake)

        # Buttons state management
        self.btn_arch_pause.configure(
            text="▶ استكمال" if arch_paused else "⏸ إيقاف مؤقت",
            state="normal" if arch_on else "disabled",
        )
        self.btn_arch_start.configure(state="disabled" if arch_on else "normal")
        self.btn_arch_stop.configure(state="normal" if arch_on else "disabled")
        self.btn_watch_start.configure(state="disabled" if watch_on else "normal")
        self.btn_watch_stop.configure(state="normal" if watch_on else "disabled")
        self.btn_watch_now.configure(state="disabled" if st.get("watcherChecking") else "normal")
        self.btn_start_both.configure(state="disabled" if (arch_on and watch_on) else "normal")
        self.btn_stop_all.configure(state="normal" if (arch_on or watch_on) else "disabled")

        # Auto-refresh DB info and history table when processed counts change after initial hydration
        proc_sig = (int(st.get("processedCount") or 0), int(st.get("processedEpisodesCount") or 0))
        if self._last_processed_sig is not None and proc_sig != self._last_processed_sig:
            self._cmd_refresh_db_info()
            self._cmd_refresh_history()
        self._last_processed_sig = proc_sig

        # Hydrate config once on load
        daily = st.get("daily") or {}
        if daily:
            u_val = int(daily.get("uploads") or 0)
            e_val = int(daily.get("episodes") or 0)
            u_max = int(daily.get("maxUploadsPerDay", 400))
            e_max = int(daily.get("maxEpisodesPerDay", 400))
            u_max_str = str(u_max) if u_max > 0 else "∞"
            e_max_str = str(e_max) if e_max > 0 else "∞"
            reached = bool(daily.get("limitReached"))
            self.daily_badge.configure(
                text="اليوم: رفع %d/%s | حلقات %d/%s" % (u_val, u_max_str, e_val, e_max_str),
                bg="#78350f" if reached else "#064e3b",
                fg="#fde68a" if reached else "#6ee7b7",
            )
            if not self.config_hydrated:
                self.var_max_uploads_day.set(str(u_max))
                self.var_max_eps_day.set(str(e_max))

        cfg = st.get("config") or {}
        if not self.config_hydrated and cfg:
            self.config_hydrated = True
            a_cfg = cfg.get("archive") or {}
            w_cfg = cfg.get("watcher") or {}
            self.var_arch_cat.set(str(a_cfg.get("category") or "all"))
            self.var_arch_limit.set(str(a_cfg.get("limit", 0)))
            self.var_arch_conc.set(str(a_cfg.get("concurrency", 16)))
            self.var_arch_skip.set(bool(a_cfg.get("skipProcessed", True)))
            self.var_arch_del.set(bool(a_cfg.get("deleteLocalAfterVerify", True)))
            self.var_watch_interval.set(str(w_cfg.get("intervalMinutes", 10)))
            self.var_watch_conc.set(str(w_cfg.get("concurrency", 16)))
            self.var_watch_filter.set(", ".join(w_cfg.get("filterKeywords") or []))
            self.var_watch_exclude.set(", ".join(w_cfg.get("excludeKeywords") or []))
            self.var_watch_del.set(bool(w_cfg.get("deleteLocalAfterVerify", True)))

        # KPIs
        ap_stats = st.get("stats") or {}
        self.kpi_labels["worksCompleted"].configure(text=str(ap_stats.get("worksCompleted", 0)))
        self.kpi_labels["episodesUploaded"].configure(text=str(ap_stats.get("episodesUploaded", 0)))
        self.kpi_labels["episodesPublished"].configure(text=str(ap_stats.get("episodesPublished", 0)))
        self.kpi_labels["bytesFreed"].configure(text=fmt_bytes(ap_stats.get("bytesFreed", 0)))
        self.kpi_labels["processedCount"].configure(text=str(st.get("processedCount", 0)))
        self.kpi_labels["skipFail"].configure(text="%d / %d" % (ap_stats.get("worksSkipped", 0), ap_stats.get("worksFailed", 0)))

        # Progress
        self._apply_progress(
            st.get("archiveWork"),
            st.get("watcherWork"),
            st.get("archiveOverall"),
            st.get("watcherOverall"),
            st.get("watcherNextCheckAt", 0),
        )

        # Initial logs hydration
        if not self.log_entries and st.get("logs"):
            for entry in st.get("logs") or []:
                self._append_log_entry(entry)

    def _update_watcher_countdown_label(self):
        if self.state.get("watcherWork"):
            return
        w_cfg = (self.state.get("config") or {}).get("watcher") or {}
        last_str = fmt_timestamp(w_cfg.get("lastChecked"))
        if self.state.get("watcherChecking"):
            self.watch_stage_lbl.configure(text="جاري فحص الموقع الآن...  |  آخر فحص: %s" % last_str)
            return
        if self.state.get("watcherEnabled") and self.watcher_next_check_at > 0:
            rem_sec = max(0, int((self.watcher_next_check_at - time.time() * 1000) / 1000))
            self.watch_stage_lbl.configure(text="الفحص القادم خلال: %s  |  آخر فحص: %s" % (fmt_duration(rem_sec), last_str))
        else:
            err = w_cfg.get("lastError")
            extra = ("  |  ⚠ %s" % err) if err else ""
            self.watch_stage_lbl.configure(text="الفحص القادم: —  |  آخر فحص: %s%s" % (last_str, extra))

    def _tick_countdown(self):
        try:
            self._update_watcher_countdown_label()
        except Exception:
            pass
        finally:
            if not self.closing:
                self.root.after(1000, self._tick_countdown)

    def _update_resources_now(self):
        used_mb, total_mb = get_memory_info()
        free_gb = get_disk_free_gb(self.current_out_dir)
        if total_mb > 0:
            ram_str = "RAM: %d/%d MB" % (int(used_mb), int(total_mb))
        else:
            ram_str = "RAM: —"
        self.res_lbl.configure(text="%s  |  القرص الحر: %.1f GB" % (ram_str, free_gb))

    def _tick_resources(self):
        try:
            self._update_resources_now()
        except Exception:
            pass
        finally:
            if not self.closing:
                self.root.after(3000, self._tick_resources)

    # ---------------- Logs ----------------
    def _matches_log_filter(self, entry):
        if self.log_filter == "all":
            return True
        if self.log_filter == "err":
            return entry.get("level") in ("err", "warn")
        return entry.get("source") == self.log_filter

    def _render_log_line(self, entry):
        ts = fmt_time_short(entry.get("t"))
        msg = str(entry.get("message") or "")
        src = entry.get("source") or "system"
        lvl = entry.get("level") or "info"
        tag = src if src in ("archive", "watcher", "system") else "system"
        if lvl == "err":
            tag = "err"
        elif lvl == "warn":
            tag = "warn"
        elif "✅" in msg or "✓" in msg:
            tag = "ok"

        if ts:
            self.log_text.insert("end", "[%s] " % ts, "ts")
        self.log_text.insert("end", msg + "\n", tag)

    def _append_log_entry(self, entry):
        self.log_entries.append(entry)
        if len(self.log_entries) > MAX_LOG_ENTRIES:
            self.log_entries = self.log_entries[-MAX_LOG_ENTRIES:]
        if not self._matches_log_filter(entry):
            return
        self.log_text.configure(state="normal")
        self._render_log_line(entry)
        lines = int(float(self.log_text.index("end-1c").split(".")[0]))
        if lines > MAX_LOG_ENTRIES:
            self.log_text.delete("1.0", "2.0")
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _set_log_filter(self, flt):
        self.log_filter = flt
        for k, b in self.filter_btns.items():
            b.configure(bg=COLORS["purple"] if k == flt else COLORS["dark_btn"])
        self.log_text.configure(state="normal")
        self.log_text.delete("1.0", "end")
        for entry in self.log_entries:
            if self._matches_log_filter(entry):
                self._render_log_line(entry)
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _clear_logs(self):
        self.log_entries.clear()
        self.log_text.configure(state="normal")
        self.log_text.delete("1.0", "end")
        self.log_text.configure(state="disabled")

    # ---------------- Gather Card Options ----------------
    def _get_daily_limit_opts(self):
        try:
            max_u = max(0, min(100000, int(str(self.var_max_uploads_day.get()).strip() or "400")))
        except ValueError:
            max_u = 400
        try:
            max_e = max(0, min(100000, int(str(self.var_max_eps_day.get()).strip() or "400")))
        except ValueError:
            max_e = 400
        return {"maxUploadsPerDay": max_u, "maxEpisodesPerDay": max_e}

    def _cmd_save_daily_limits(self):
        dl = self._get_daily_limit_opts()
        self.bridge.send_cmd(
            "saveAutopilotConfig",
            {"dailyLimits": dl},
            callback=lambda r: self._on_simple_result(
                r,
                "تم حفظ الحد اليومي (%d رفع / %d حلقة)" % (dl["maxUploadsPerDay"], dl["maxEpisodesPerDay"]),
            ),
        )

    def _cmd_reset_daily_usage(self):
        if not messagebox.askyesno("تصفير عداد اليوم", "هل تريد تصفير عداد الرفع والحلقات لليوم؟"):
            return
        self.bridge.send_cmd(
            "resetDailyUsage",
            callback=lambda r: self._on_simple_result(r, "تم تصفير عداد الحد اليومي"),
        )

    def _get_archive_opts(self):
        try:
            limit = max(0, int(self.var_arch_limit.get().strip() or "0"))
        except ValueError:
            limit = 0
        try:
            conc = max(1, min(32, int(self.var_arch_conc.get().strip() or "16")))
        except ValueError:
            conc = 16
        dl = self._get_daily_limit_opts()
        opts = {
            "category": self.var_arch_cat.get() or "all",
            "limit": limit,
            "concurrency": conc,
            "skipProcessed": bool(self.var_arch_skip.get()),
            "deleteLocalAfterVerify": bool(self.var_arch_del.get()),
            "maxUploadsPerDay": dl["maxUploadsPerDay"],
            "maxEpisodesPerDay": dl["maxEpisodesPerDay"],
        }
        if self.settings_loaded:
            opts["quality"] = self.set_vars["quality"].get() or "best"
            opts["format"] = self.set_vars["format"].get() or "auto"
            opts["subMode"] = self.set_vars["subMode"].get() or "soft"
            opts["subLangs"] = self.set_vars["subLangs"].get() or "ar,en"
            opts["autoTranslateSubs"] = bool(self.set_vars["autoTranslateSubs"].get())
        return opts

    def _get_watcher_opts(self):
        try:
            interval = max(1, min(180, int(self.var_watch_interval.get().strip() or "10")))
        except ValueError:
            interval = 10
        try:
            conc = max(1, min(32, int(self.var_watch_conc.get().strip() or "16")))
        except ValueError:
            conc = 16
        dl = self._get_daily_limit_opts()
        opts = {
            "intervalMinutes": interval,
            "concurrency": conc,
            "filterKeywords": self.var_watch_filter.get().strip(),
            "excludeKeywords": self.var_watch_exclude.get().strip(),
            "deleteLocalAfterVerify": bool(self.var_watch_del.get()),
            "maxUploadsPerDay": dl["maxUploadsPerDay"],
            "maxEpisodesPerDay": dl["maxEpisodesPerDay"],
        }
        if self.settings_loaded:
            opts["quality"] = self.set_vars["quality"].get() or "best"
            opts["format"] = self.set_vars["format"].get() or "auto"
            opts["subMode"] = self.set_vars["subMode"].get() or "soft"
            opts["subLangs"] = self.set_vars["subLangs"].get() or "ar,en"
            opts["autoTranslateSubs"] = bool(self.set_vars["autoTranslateSubs"].get())
        return opts

    # ---------------- Commands: Parallel / Archive / Watcher ----------------
    def _cmd_start_both(self):
        self._toast("🚀 جاري تشغيل الأتمتة والمراقبة معاً بالتوازي...", COLORS["purple"])
        self.bridge.send_cmd(
            "startBoth",
            {"archive": self._get_archive_opts(), "watcher": self._get_watcher_opts()},
            callback=lambda r: self._toast(
                "⚡ الأتمتة والمراقبة شغالين معاً بالتوازي!" if r.get("ok") else ("✖ " + str(r.get("error"))),
                COLORS["ok"] if r.get("ok") else COLORS["err"],
            ),
        )

    def _cmd_stop_all(self):
        self._toast("⏹ جاري إيقاف الكل...", COLORS["warn"])
        self.bridge.send_cmd(
            "stopAll",
            callback=lambda r: self._toast(
                "تم إيقاف الأتمتة والمراقبة" if r.get("ok") else ("✖ " + str(r.get("error"))),
                COLORS["warn"] if r.get("ok") else COLORS["err"],
            ),
        )

    def _cmd_arch_start(self):
        self.bridge.send_cmd(
            "startArchive",
            self._get_archive_opts(),
            callback=lambda r: self._on_simple_result(r, "تم تشغيل أتمتة الأرشيف"),
        )

    def _cmd_arch_pause_toggle(self):
        cmd = "resumeArchive" if self.state.get("archivePaused") else "pauseArchive"
        self.bridge.send_cmd(cmd, callback=lambda r: self._on_simple_result(r, "تم تحديث حالة الأتمتة"))

    def _cmd_arch_stop(self):
        self.bridge.send_cmd("stopArchive", callback=lambda r: self._on_simple_result(r, "تم إيقاف أتمتة الأرشيف فقط"))

    def _cmd_watch_start(self):
        self.bridge.send_cmd(
            "startWatcher",
            self._get_watcher_opts(),
            callback=lambda r: self._on_simple_result(r, "تم تشغيل المراقبة الحية 24/7"),
        )

    def _cmd_watch_now(self):
        self._toast("🔄 جاري فحص أحدث الإصدارات...", COLORS["info"])
        self.bridge.send_cmd(
            "checkWatcherNow",
            callback=lambda r: self._on_watch_check_result(r),
        )

    def _cmd_watch_stop(self):
        self.bridge.send_cmd("stopWatcher", callback=lambda r: self._on_simple_result(r, "تم إيقاف المراقبة الحية فقط"))

    def _on_simple_result(self, resp, ok_msg):
        if resp.get("ok"):
            data = resp.get("data") or {}
            if isinstance(data, dict) and data.get("ok") is False:
                self._toast("⚠ " + str(data.get("error") or "تعذّر التنفيذ"), COLORS["warn"])
            else:
                self._toast("✓ " + ok_msg, COLORS["ok"])
        else:
            self._toast("✖ " + str(resp.get("error")), COLORS["err"])

    def _on_watch_check_result(self, resp):
        if not resp.get("ok"):
            self._toast("✖ " + str(resp.get("error")), COLORS["err"])
            return
        d = resp.get("data") or {}
        if d.get("ok"):
            self._toast("👁 تم الفحص — أعمال جديدة مضافة: %s" % d.get("added", 0), COLORS["ok"])
        else:
            self._toast("⚠ " + str(d.get("error") or "خطأ في الفحص"), COLORS["warn"])

    # ---------------- Commands: Readiness & Stats ----------------
    def _cmd_header_check(self):
        self.notebook.select(self.tab_stats)
        self._cmd_check_readiness()

    def _cmd_check_readiness(self):
        self.btn_rd_check.configure(state="disabled")
        self._toast("🔍 جاري فحص جاهزية كل السيرفرات...", COLORS["info"])
        for lbl in self.rd_labels.values():
            lbl.configure(text="جاري الفحص...", fg=COLORS["muted"])

        def _done(resp):
            self.btn_rd_check.configure(state="normal")
            if not resp.get("ok"):
                self._toast("✖ " + str(resp.get("error")), COLORS["err"])
                return
            r = resp.get("data") or {}
            dd = r.get("deepDrama") or {}
            vid = r.get("vidara") or {}
            af = r.get("aflam") or {}
            af_h = af.get("health") or {}

            self._set_rd("deepDrama", dd.get("ok"), "متصل (%s)" % (dd.get("source") or "ok") if dd.get("ok") else dd.get("error"))
            self._set_rd("vidara", vid.get("ok"), ("متصل (%s)" % (vid.get("username") or "ok")) if vid.get("ok") else vid.get("error"))
            self._set_rd("aflam", af.get("ok"), ("متصل (%s عمل)" % af_h.get("seriesCount", 0)) if af.get("ok") else af.get("error"))
            self._set_rd("ffmpeg", r.get("ffmpeg"), "جاهز" if r.get("ffmpeg") else "غير مثبت")
            self._set_rd("ytdlp", r.get("ytdlp"), "جاهز" if r.get("ytdlp") else "غير مثبت (اختياري)", optional=True)
            seo = r.get("aflamSeo") or {}
            seo_issues = seo.get("issues") or []
            seo_ok_txt = "متاح (%d خرائط + robots + meta)" % int(seo.get("sitemapCount") or 0)
            self._set_rd("aflamSeo", bool(seo.get("ok")), seo_ok_txt if seo.get("ok") else (" | ".join(seo_issues) or "تعذّر الفحص"))

            if r.get("ok") and seo.get("ok"):
                self._toast("✅ كل السيرفرات والـ SEO جاهزة 100% للتشغيل بالتوازي!", COLORS["ok"])
            elif r.get("ok") and not seo.get("ok"):
                self._toast("⚠ السيرفرات شغالة لكن يوجد تنبيه في SEO / robots / Sitemaps", COLORS["warn"])
            else:
                self._toast("⚠ يوجد سيرفر غير جاهز — راجع تبويب الإحصائيات والجاهزية", COLORS["warn"])

        self.bridge.send_cmd("checkReadiness", callback=_done)

    def _set_rd(self, key, ok, detail, optional=False):
        lbl = self.rd_labels.get(key)
        if not lbl:
            return
        msg = str(detail or "")
        if ok:
            lbl.configure(text="✓ " + msg, fg=COLORS["ok"])
        elif optional:
            lbl.configure(text="○ " + msg, fg=COLORS["muted"])
        else:
            lbl.configure(text="✖ " + msg[:90], fg=COLORS["err"])

    def _cmd_refresh_history(self):
        def _done(resp):
            if not resp.get("ok"):
                return
            d = resp.get("data") or {}
            self.history = d
            for item in self.hist_tree.get_children():
                self.hist_tree.delete(item)
            rows = d.get("aflamPublished") or []
            if rows:
                for rec in rows:
                    self.hist_tree.insert("", "end", values=(
                        rec.get("title") or rec.get("slug") or "",
                        str(rec.get("epNum") or ""),
                        rec.get("category") or "",
                        rec.get("seriesUrl") or rec.get("embedUrl") or "",
                        fmt_timestamp(rec.get("uploadedAt") or rec.get("publishedAt") or rec.get("at") or 0),
                    ))
            else:
                for rec in d.get("processedUrls") or []:
                    self.hist_tree.insert("", "end", values=(
                        rec.get("title") or rec.get("slug") or "",
                        str(rec.get("episodesCount") or ""),
                        rec.get("category") or "",
                        rec.get("seriesUrl") or rec.get("url") or "",
                        fmt_timestamp(rec.get("completedAt") or 0),
                    ))

        self.bridge.send_cmd("getRecentHistory", callback=_done)

    def _on_history_dblclick(self, _event):
        sel = self.hist_tree.selection()
        if not sel:
            return
        vals = self.hist_tree.item(sel[0], "values")
        if len(vals) >= 4 and str(vals[3]).startswith("http"):
            webbrowser.open(str(vals[3]))

    def _cmd_reset_processed(self):
        if not messagebox.askyesno("تأكيد التصفير", "هل أنت متأكد من تصفير سجل الأعمال المنشورة في الأتمتة؟\nسيتم إعادة فحص كل الروابط عند تشغيل الأرشيف."):
            return
        self.bridge.send_cmd(
            "resetProcessed",
            callback=lambda r: (
                self._on_simple_result(r, "تم تصفير سجل الأتمتة"),
                self._cmd_refresh_db_info(),
                self._cmd_refresh_history(),
            ),
        )

    # ---------------- Commands: Settings ----------------
    def _cmd_browse_outdir(self):
        cur = self.set_vars["outDir"].get().strip() or SCRIPT_DIR
        chosen = filedialog.askdirectory(initialdir=cur if os.path.isdir(cur) else SCRIPT_DIR, title="اختر مجلد الحفظ")
        if chosen:
            self.set_vars["outDir"].set(chosen)

    def _cmd_reload_settings(self):
        def _done(resp):
            if not resp.get("ok"):
                self.settings_msg.configure(text="✖ تعذّر تحميل الإعدادات الحالية", fg=COLORS["err"])
                return
            d = resp.get("data") or {}
            s = d.get("settings") or {}
            self.settings = s
            self.settings_loaded = True
            self.btn_save_settings.configure(state="normal")
            self.settings_msg.configure(text="✓ الإعدادات محمّلة من database.json", fg=COLORS["muted"])
            self.current_out_dir = s.get("outDir") or SCRIPT_DIR
            defaults = {
                "outDir": SCRIPT_DIR,
                "quality": "best",
                "format": "auto",
                "subMode": "soft",
                "subLangs": "ar,en",
                "aflamStatus": "published",
                "vidaraApiBase": "https://api.vidara.so/v1",
                "aflamSiteUrl": "https://aflam.fun",
            }
            for key, var in self.set_vars.items():
                if key == "customDomains":
                    domains = s.get("customDomains") or []
                    var.set(", ".join(domains) if isinstance(domains, list) else str(domains))
                elif key in ("autoTranslateSubs", "cleanSubs"):
                    var.set(bool(s.get(key, True)))
                elif key == "concurrency":
                    var.set(str(s.get(key, 16) or 16))
                else:
                    raw_val = s.get(key)
                    if raw_val is None or (isinstance(raw_val, str) and not raw_val.strip() and key in defaults):
                        var.set(defaults.get(key, ""))
                    else:
                        var.set(str(raw_val))

        self.bridge.send_cmd("getSettings", callback=_done)

    def _cmd_save_settings(self):
        if not self.settings_loaded:
            self._toast("⚠ انتظر حتى يتم تحميل الإعدادات من database.json أولاً", COLORS["warn"])
            return
        payload = {}
        for key, var in self.set_vars.items():
            if key in ("autoTranslateSubs", "cleanSubs"):
                payload[key] = bool(var.get())
            elif key == "concurrency":
                try:
                    payload[key] = max(1, min(32, int(str(var.get()).strip() or "16")))
                except ValueError:
                    payload[key] = 16
            else:
                payload[key] = str(var.get()).strip()

        def _done(resp):
            if resp.get("ok"):
                self.current_out_dir = payload.get("outDir") or SCRIPT_DIR
                self._cmd_refresh_db_info()
                self.settings_msg.configure(text="✓ تم حفظ الإعدادات بنجاح في database.json", fg=COLORS["ok"])
                self._toast("✓ تم حفظ الإعدادات بنجاح", COLORS["ok"])
            else:
                self.settings_msg.configure(text="✖ " + str(resp.get("error")), fg=COLORS["err"])

        self.bridge.send_cmd("saveSettings", payload, callback=_done)

    def _cmd_test_vidara(self):
        self.vidara_test_lbl.configure(text="جاري الاختبار...", fg=COLORS["muted"])
        params = {
            "apiKey": self.set_vars["vidaraApiKey"].get().strip(),
            "apiBase": self.set_vars["vidaraApiBase"].get().strip(),
        }

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                self.vidara_test_lbl.configure(text="✓ متصل (%s)" % (d.get("username") or "ok"), fg=COLORS["ok"])
            else:
                self.vidara_test_lbl.configure(text="✖ " + str(resp.get("error"))[:80], fg=COLORS["err"])

        self.bridge.send_cmd("testVidara", params, callback=_done)

    def _cmd_test_aflam(self):
        self.aflam_test_lbl.configure(text="جاري الاختبار...", fg=COLORS["muted"])
        params = {
            "siteUrl": self.set_vars["aflamSiteUrl"].get().strip(),
            "ingestKey": self.set_vars["aflamIngestKey"].get().strip(),
        }

        def _done(resp):
            if not resp.get("ok"):
                self.aflam_test_lbl.configure(text="✖ " + str(resp.get("error"))[:80], fg=COLORS["err"])
                return
            d = resp.get("data") or {}
            if d.get("ok"):
                h = d.get("health") or {}
                self.aflam_test_lbl.configure(text="✓ متصل (%s عمل / %s حلقة)" % (h.get("seriesCount", 0), h.get("episodesCount", 0)), fg=COLORS["ok"])
            else:
                self.aflam_test_lbl.configure(text="✖ " + str(d.get("error") or "فشل الاتصال")[:80], fg=COLORS["err"])

        self.bridge.send_cmd("testAflam", params, callback=_done)

    # ---------------- Always-On Close Guard & Explicit Manual Exit ----------------
    def _force_manual_shutdown(self, write_marker=True):
        self.user_requested_stop = True
        self.closing = True
        if write_marker:
            _write_manual_stop_marker()
        _set_windows_keep_awake(False)
        try:
            if self.bridge:
                self.bridge.stop()
        except Exception:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    def _cmd_manual_exit(self):
        if messagebox.askyesno(
            "تأكيد الإغلاق النهائي",
            "هل أنت متأكد إنك عاوز تقفل الأداة تماماً؟\n"
            "(بدون التأكيد ده هتفضل شغالة تلقائياً 24/7 ومش هتقفل أبداً.)",
        ):
            self._force_manual_shutdown(write_marker=True)

    def _on_close(self):
        choice = messagebox.askyesnocancel(
            "وضع التشغيل الدائم 24/7",
            "الأداة مضبوطة إنها تفضل شغالة دائماً!\n\n"
            "• اضغط «نعم / Yes» لتصغير النافذة وتفضل شغالة في الخلفية\n"
            "• اضغط «لا / No» لإيقاف الأداة وإغلاقها نهائياً\n"
            "• اضغط «إلغاء / Cancel» لإبقائها مفتوحة",
        )
        if choice is True:
            self.root.iconify()
            self._toast("🔒 تم التصغير — الأداة لسه شغالة في الخلفية 24/7", COLORS["ok"])
        elif choice is False:
            self._force_manual_shutdown(write_marker=True)


def main():
    try:
        # Survive terminal/SSH closure on Linux
        if hasattr(signal, "SIGHUP"):
            try:
                signal.signal(signal.SIGHUP, signal.SIG_IGN)
            except Exception:
                pass
        _clear_manual_stop_marker()

        parser = argparse.ArgumentParser(description="Deep Drama Desktop Hub (Python Tkinter)")
        parser.add_argument("--db", dest="db_path", default=None, help="Path to existing database.json to continue from")
        parser.add_argument("--resume", action="store_true", help="Auto-resume active archive/watcher from database.json")
        parser.add_argument("--no-resume", action="store_true", help="Disable auto-resume on boot")
        args = parser.parse_args()

        auto_resume = bool(args.resume and not args.no_resume)
        resolved_db = os.path.abspath(args.db_path) if args.db_path else None

        if not os.path.exists(BRIDGE_PATH):
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror("خطأ", "ملف الجسر غير موجود:\n%s" % BRIDGE_PATH)
            sys.exit(1)

        node_bin = find_node_binary()
        if not node_bin:
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror(
                "Node.js 20+ مطلوب",
                "لم يتم العثور على Node.js الإصدار 20 أو أحدث.\n"
                "على Ubuntu ثبّته ثم أعد تشغيل الأداة:\n"
                "curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -\n"
                "sudo apt-get install -y nodejs",
            )
            sys.exit(1)

        stop_background_web_gui_if_running()

        root = tk.Tk()
        DesktopHubApp(root, node_bin, db_path=resolved_db, auto_resume=auto_resume)
        root.mainloop()
    except SystemExit:
        raise
    except Exception:
        err_tb = traceback.format_exc()
        _write_error_log(err_tb)
        try:
            err_root = tk.Tk()
            err_root.withdraw()
            messagebox.showerror("Deep Drama Desktop Hub — خطأ", "حدث خطأ غير متوقع (تم الحفظ في desktop-gui-error.log):\n\n" + err_tb[-900:])
            err_root.destroy()
        except Exception:
            pass
        sys.exit(1)


if __name__ == "__main__":
    main()
