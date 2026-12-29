#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hub-gui.py — Deep Drama Desktop Hub (Python 3 + Tkinter, Zero pip dependencies)
Lightweight native desktop GUI (no browser — ideal for 1GB RAM Ubuntu & Windows).
Supports English (default, crisp on Linux Tk) and Arabic with a 1-click live toggle.
Runs Archive Autopilot and Live 24/7 Site Monitor genuinely in parallel via
lib/desktop-bridge.mjs using the exact same database.json.
"""

import argparse
import ctypes
import datetime
import glob
import json
import os
import platform
import queue
import re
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

UI_FONT = "Segoe UI" if os.name == "nt" else "DejaVu Sans"
MONO_FONT = "Consolas" if os.name == "nt" else "DejaVu Sans Mono"

IS_LINUX = platform.system().lower() == "linux"

# Pure-Python Arabic Presentation Forms-B table: (isolated, final, initial, medial)
_AR_FORMS = {
    "\u0621": ("\ufe80", None, None, None),
    "\u0622": ("\ufe81", "\ufe82", None, None),
    "\u0623": ("\ufe83", "\ufe84", None, None),
    "\u0624": ("\ufe85", "\ufe86", None, None),
    "\u0625": ("\ufe87", "\ufe88", None, None),
    "\u0626": ("\ufe89", "\ufe8a", "\ufe8b", "\ufe8c"),
    "\u0627": ("\ufe8d", "\ufe8e", None, None),
    "\u0628": ("\ufe8f", "\ufe90", "\ufe91", "\ufe92"),
    "\u0629": ("\ufe93", "\ufe94", None, None),
    "\u062a": ("\ufe95", "\ufe96", "\ufe97", "\ufe98"),
    "\u062b": ("\ufe99", "\ufe9a", "\ufe9b", "\ufe9c"),
    "\u062c": ("\ufe9d", "\ufe9e", "\ufe9f", "\ufea0"),
    "\u062d": ("\ufea1", "\ufea2", "\ufea3", "\ufea4"),
    "\u062e": ("\ufea5", "\ufea6", "\ufea7", "\ufea8"),
    "\u062f": ("\ufea9", "\ufeaa", None, None),
    "\u0630": ("\ufeab", "\ufeac", None, None),
    "\u0631": ("\ufead", "\ufeae", None, None),
    "\u0632": ("\ufeaf", "\ufeb0", None, None),
    "\u0633": ("\ufeb1", "\ufeb2", "\ufeb3", "\ufeb4"),
    "\u0634": ("\ufeb5", "\ufeb6", "\ufeb7", "\ufeb8"),
    "\u0635": ("\ufeb9", "\ufeba", "\ufebb", "\ufebc"),
    "\u0636": ("\ufebd", "\ufebe", "\ufebf", "\ufec0"),
    "\u0637": ("\ufec1", "\ufec2", "\ufec3", "\ufec4"),
    "\u0638": ("\ufec5", "\ufec6", "\ufec7", "\ufec8"),
    "\u0639": ("\ufec9", "\ufeca", "\ufecb", "\ufecc"),
    "\u063a": ("\ufecd", "\ufece", "\ufecf", "\ufed0"),
    "\u0641": ("\ufed1", "\ufed2", "\ufed3", "\ufed4"),
    "\u0642": ("\ufed5", "\ufed6", "\ufed7", "\ufed8"),
    "\u0643": ("\ufed9", "\ufeda", "\ufedb", "\ufedc"),
    "\u0644": ("\ufedd", "\ufede", "\ufedf", "\ufee0"),
    "\u0645": ("\ufee1", "\ufee2", "\ufee3", "\ufee4"),
    "\u0646": ("\ufee5", "\ufee6", "\ufee7", "\ufee8"),
    "\u0647": ("\ufee9", "\ufeea", "\ufeeb", "\ufeec"),
    "\u0648": ("\ufeed", "\ufeee", None, None),
    "\u0649": ("\ufeef", "\ufef0", None, None),
    "\u064a": ("\ufef1", "\ufef2", "\ufef3", "\ufef4"),
    "\u067e": ("\ufb56", "\ufb57", "\ufb58", "\ufb59"),
    "\u0686": ("\ufb7a", "\ufb7b", "\ufb7c", "\ufb7d"),
    "\u0698": ("\ufb8a", "\ufb8b", None, None),
    "\u06af": ("\ufb92", "\ufb93", "\ufb94", "\ufb95"),
    "\u06a9": ("\ufb8e", "\ufb8f", "\ufb90", "\ufb91"),
    "\u06cc": ("\ufbfc", "\ufbfd", "\ufbfe", "\ufbff"),
}
_LAM_ALEF = {
    "\u0622": ("\ufef5", "\ufef6"),
    "\u0623": ("\ufef7", "\ufef8"),
    "\u0625": ("\ufef9", "\ufefa"),
    "\u0627": ("\ufefb", "\ufefc"),
}
_MIRROR = {"(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<"}
_AR_RE = re.compile(r"[\u0600-\u06ff\u0750-\u077f\ufe70-\ufeff]")
_DIAC_RE = re.compile(r"[\u064b-\u065f\u0670]")
_LTR_RUN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:%+\-@&=]*(?:[ \t]+[A-Za-z0-9][A-Za-z0-9_./:%+\-@&=]*)*")


def _can_connect_next(ch):
    if ch == "\u0640":
        return True
    f = _AR_FORMS.get(ch)
    return bool(f and f[2])


def _can_connect_prev(ch):
    if ch == "\u0640":
        return True
    f = _AR_FORMS.get(ch)
    return bool(f and f[1])


def _reshape_arabic_word(text):
    clean = _DIAC_RE.sub("", text)
    out = []
    n = len(clean)
    i = 0
    while i < n:
        ch = clean[i]
        if ch == "\u0644" and i + 1 < n and clean[i + 1] in _LAM_ALEF:
            prev_conn = i > 0 and _can_connect_next(clean[i - 1])
            iso, fin = _LAM_ALEF[clean[i + 1]]
            out.append(fin if prev_conn else iso)
            i += 2
            continue
        forms = _AR_FORMS.get(ch)
        if not forms:
            out.append(ch)
            i += 1
            continue
        prev_conn = i > 0 and _can_connect_next(clean[i - 1])
        next_conn = i + 1 < n and _can_connect_prev(clean[i + 1])
        iso, fin, ini, med = forms
        if prev_conn and next_conn and med:
            out.append(med)
        elif prev_conn and fin:
            out.append(fin)
        elif next_conn and ini:
            out.append(ini)
        else:
            out.append(iso)
        i += 1
    return "".join(out)


def _bidi_line_visual(line):
    if not _AR_RE.search(line):
        return line
    shaped = _reshape_arabic_word(line)
    # Tokenize into LTR runs vs individual RTL/neutral chars
    tokens = []
    pos = 0
    for m in _LTR_RUN_RE.finditer(shaped):
        if m.start() > pos:
            for ch in shaped[pos:m.start()]:
                tokens.append(_MIRROR.get(ch, ch))
        tokens.append(m.group(0))
        pos = m.end()
    if pos < len(shaped):
        for ch in shaped[pos:]:
            tokens.append(_MIRROR.get(ch, ch))
    tokens.reverse()
    return "".join(tokens)


def shape_arabic_for_tk(text, force=False):
    """Shape and visually reorder Arabic for Linux Tkinter (no-op on Windows which shapes natively)."""
    s = "" if text is None else str(text)
    if not s:
        return s
    if not force and not IS_LINUX:
        return s
    if not _AR_RE.search(s):
        return s
    return "\n".join(_bidi_line_visual(ln) for ln in s.split("\n"))


def _write_error_log(text):
    try:
        with open(ERROR_LOG_PATH, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (datetime.datetime.now().isoformat(), text))
    except Exception:
        pass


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
        "tkinter is not installed",
        "Python tkinter module is missing.\n"
        "On Ubuntu / Debian install it with:\n"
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

MAX_LOG_ENTRIES = 500

# ---------------- Bilingual UI Strings (EN default / AR optional) ----------------
STRINGS = {
    "en": {
        "win_title": "Deep Drama Desktop Hub — Parallel Automation & Monitor",
        "hdr_title": "◈ Deep Drama Desktop Hub",
        "hdr_sub": "  |  Lightweight Native App (No Browser · 1GB RAM Ready)",
        "lang_toggle_btn": "⇄ العربية",
        "pill_arch_off": "■ Archive: Stopped",
        "pill_arch_on": "■ Archive: Running",
        "pill_arch_paused": "■ Archive: Paused",
        "pill_watch_off": "◎ Monitor: Stopped",
        "pill_watch_on": "◎ Monitor: Live 24/7",
        "pill_watch_chk": "◎ Monitor: Checking...",
        "pill_asd_off": "◆ ArabSeed: Stopped",
        "pill_asd_on": "◆ ArabSeed: Running",
        "pill_asd_paused": "◆ ArabSeed: Paused",
        "pill_osc_off": "★ Oscar TV: Stopped",
        "pill_osc_on": "★ Oscar TV: Running",
        "pill_osc_paused": "★ Oscar TV: Paused",
        "pill_par_off": "⚡ Parallel: Idle",
        "pill_par_on": "⚡ Parallel: Active!",
        "pill_always_on": "● Always-On 24/7",
        "ram_disk": "RAM: %s  |  Free Disk: %.1f GB",
        "cpu_pill": "CPU: %.0f%%",
        "ram_pill": "RAM: %d/%d MB (%.0f%%)",
        "ram_pill_na": "RAM: —",
        "disk_pill": "Disk: %.1f GB",
        "sys_res_title": "⚡ System Load (Live CPU / RAM / Disk)",
        "sys_cpu_lbl": "CPU Load:",
        "sys_ram_lbl": "RAM Usage:",
        "sys_disk_lbl": "Free Disk:",
        "sys_cpu_val": "%.1f%%  (%d cores%s)",
        "sys_ram_val": "%d / %d MB  (%.0f%%)",
        "sys_disk_val": "%.2f GB free",
        "btn_start_both": "▶ Start Archive + Monitor (Parallel)",
        "btn_stop_all": "■ Stop All",
        "btn_hdr_check": "⌕ Check Readiness",
        "btn_clean_disk": "Clean Disk",
        "toast_disk_cleaned": "Cleaned %s MB (%d folders, %d temp)",
        "btn_manual_exit": "■ Quit App",
        "toast_connecting": "Connecting to background engine...",
        "toast_ready": "Ready — start Archive and Live Monitor in parallel",
        "toast_ready_cont": "✓ Loaded database.json — continuing from %d published works & %d episodes (no duplicates)",
        "toast_starting_both": "▶ Starting Archive & Monitor in parallel...",
        "toast_started_both": "⚡ Archive & Monitor are running in parallel!",
        "toast_stopping_all": "■ Stopping all workers...",
        "toast_stopped_all": "Archive & Monitor stopped",
        "toast_arch_started": "Archive automation started",
        "toast_arch_paused": "Archive state updated",
        "toast_arch_stopped": "Archive stopped (Monitor keeps running)",
        "toast_asd_started": "ArabSeed automation started",
        "toast_asd_paused": "ArabSeed state updated",
        "toast_asd_stopped": "ArabSeed stopped (other workers keep running)",
        "toast_osc_started": "Oscar TV automation started",
        "toast_osc_paused": "Oscar TV state updated",
        "toast_osc_stopped": "Oscar TV stopped (other workers keep running)",
        "toast_watch_started": "24/7 Live Monitor started",
        "toast_watch_checking": "↻ Checking latest releases...",
        "toast_watch_checked": "◎ Check complete — %s new works queued",
        "toast_watch_stopped": "Monitor stopped (Archive keeps running)",
        "toast_checking_rd": "⌕ Checking all servers & SEO...",
        "toast_rd_all_ok": "✓ All servers & SEO are 100% ready!",
        "toast_rd_seo_warn": "⚠ Servers are online, but check SEO / robots / Sitemaps",
        "toast_rd_warn": "⚠ One or more services need attention — see Stats & Readiness",
        "toast_minimized": "● Minimized — still running 24/7 in background",
        "toast_saved_settings": "✓ Settings saved to database.json",
        "toast_saved_daily": "Daily limit saved (%d uploads / %d episodes)",
        "toast_reset_daily": "Daily counter reset for today",
        "toast_reset_proc": "Autopilot processed history reset",
        "toast_sync_checking": "⌕ Scanning & comparing Vidara vs aflam.fun...",
        "toast_sync_running": "⚡ Syncing, cleaning duplicates & publishing missing...",
        "toast_sync_voe_started": "⚡ Syncing Vidara → VOE...",
        "toast_sync_stopped": "Sync stopped",
        "toast_sync_dry_ok": "✓ Scan complete — dups: %d | missing site: %d | missing VOE: %d",
        "toast_sync_run_ok": "✓ Deleted %d dups | published %d | VOE linked: %d | →VOE Q: %d",
        "toast_voe_saved_ok": "✓ VOE key saved & auto-sync started!",
        "toast_lang_saved": "✓ Language switched to English",
        "toast_wait_settings": "⚠ Wait for settings to load from database.json first",
        "tab_parallel": "  ◈ Parallel Automation  ",
        "tab_sync": "  ↻ Sync & Dedupe  ",
        "tab_stats": "  ▤ Stats & Readiness  ",
        "tab_settings": "  ⚙ Settings  ",
        "daily_label": "▤ Daily Limit:",
        "daily_badge": "Today: Uploads %d/%s | Episodes %d/%s",
        "daily_badge_voe": "⚡ VOE Active (Vidara %d/%s | VOE %d | Ep %d/%s)",
        "mirror_suffix": " · Mirror Q: %d",
        "mirror_voe_suffix": " · →VOE: %d",
        "daily_badge_limit": "⏸ Limit (%d/%s | %d/%s) · Resume in %s (%s)",
        "daily_uploads": "Uploads/day:",
        "daily_episodes": "Episodes/day:",
        "btn_save_daily": "✓ Save Limit",
        "btn_reset_daily": "↻ Reset Today",
        "daily_hint": "(0 = unlimited · auto-resets at 00:00 UTC)",
        "arch_title": "■ Archive Automation (Backfill)",
        "badge_stopped": "Stopped",
        "badge_running": "Running ●",
        "badge_paused": "Paused",
        "badge_checking": "Checking...",
        "lbl_category": "Category:",
        "lbl_limit": "Limit (0=All):",
        "lbl_concurrency": "Threads:",
        "btn_save_threads": "✓ Save",
        "toast_saved_threads": "Saved %s threads (%d) — applied live",
        "worker_archive": "Archive",
        "worker_watcher": "Monitor",
        "worker_arabseed": "ArabSeed",
        "worker_oscar": "Oscar TV",
        "chk_skip_proc": "Skip already published",
        "chk_del_local": "Delete local after verifying on aflam.fun",
        "chk_del_local_short": "Delete local after verify",
        "btn_arch_start": "▶ Start Archive",
        "btn_arch_pause": "⏸ Pause",
        "btn_arch_resume": "▶ Resume",
        "btn_arch_stop": "■ Stop Archive",
        "stage_1": "1.Crawl",
        "stage_2": "2.Download",
        "stage_3": "3.Vidara",
        "stage_4": "4.Publish",
        "stage_5": "5.Verify",
        "stage_6": "6.Cleanup",
        "arch_idle_title": "No active archive job",
        "arch_meta": "%.1f%%%s%s  |  Done: %d  |  Skipped: %d  |  Failed: %d  |  Queue: %d",
        "asd_title": "◆ ArabSeed / MySeed (Movies & Series)",
        "chk_skip_cam": "Skip CAM/TS rips",
        "btn_asd_start": "▶ Start ArabSeed",
        "btn_asd_pause": "⏸ Pause",
        "btn_asd_resume": "▶ Resume",
        "btn_asd_stop": "■ Stop ArabSeed",
        "asd_idle_title": "No ArabSeed movie/series running",
        "osc_title": "★ Oscar TV (Movies, Series & Anime)",
        "btn_osc_start": "▶ Start Oscar TV",
        "btn_osc_pause": "⏸ Pause",
        "btn_osc_resume": "▶ Resume",
        "btn_osc_stop": "■ Stop Oscar TV",
        "osc_idle_title": "No Oscar TV movie/series running",
        "watch_title": "◎ Live Monitor 24/7 (New Releases)",
        "lbl_interval": "Every (min):",
        "lbl_watch_sources": "Sources:",
        "chk_watch_dd": "Deep Drama",
        "chk_watch_asd": "ArabSeed",
        "chk_watch_osc": "Oscar TV",
        "toast_watch_sources_saved": "Watcher sources updated",
        "lbl_filter": "Include keywords:",
        "lbl_exclude": "Exclude:",
        "btn_watch_start": "∞ Start Monitor",
        "btn_watch_now": "↻ Check Now",
        "btn_watch_stop": "■ Stop Monitor",
        "watch_idle_on": "Live Monitor active — waiting for new releases",
        "watch_idle_off": "Live Monitor stopped",
        "watch_checking_now": "Checking site for new releases...  |  Last check: %s",
        "watch_next_check": "Next check in: %s  |  Last check: %s",
        "watch_no_next": "Next check: —  |  Last check: %s%s",
        "watch_meta": "%.1f%%%s%s  |  Found: %d  |  Published: %d  |  Failed: %d  |  Queue: %d",
        "ep_fmt": " (Ep %d/%d)",
        "eta_fmt": " | ETA %s",
        "log_title": "≡ Unified Live Logs",
        "flt_all": "All",
        "flt_archive": "■ Archive",
        "flt_arabseed": "◆ ArabSeed",
        "flt_oscar": "★ Oscar TV",
        "flt_watcher": "◎ Monitor",
        "flt_err": "⚠ Errors",
        "btn_clear_logs": "✕ Clear Logs",
        "sync_kpi_vidara": "Vidara Videos",
        "sync_kpi_voe": "VOE Videos",
        "sync_kpi_voe_q": "→VOE Queue",
        "sync_kpi_af_series": "aflam.fun Series",
        "sync_kpi_af_eps": "aflam.fun Episodes",
        "sync_kpi_missing": "Missing on Site",
        "sync_kpi_af_dup": "aflam.fun Duplicates",
        "sync_kpi_vid_dup": "Vidara Duplicates",
        "sync_chk_af": "Delete duplicates on aflam.fun (merges eps first)",
        "sync_chk_vid": "Delete duplicates on Vidara",
        "sync_chk_pub": "Auto-publish missing from Vidara",
        "sync_chk_auto": "Auto-sync when automation starts",
        "sync_chk_voe": "Sync Vidara ⇄ VOE (copy missing)",
        "btn_sync_check": "⌕ Scan & Compare Only",
        "btn_sync_run": "⚡ Sync, Dedupe & Publish Missing",
        "btn_sync_voe_now": "⚡ Sync Vidara → VOE",
        "btn_sync_stop": "■ Stop Sync",
        "sync_idle_lbl": "Click 'Scan & Compare Only' to inspect duplicates and missing videos before cleanup.",
        "sync_tree_title": "≡ Scan & Sync Results (Duplicates & Missing Videos)",
        "col_kind": "Type",
        "col_title": "Title",
        "col_detail": "Details",
        "col_action": "Action / Status",
        "kind_af_dup": "aflam.fun Dup",
        "kind_af_ep_dup": "Episode Dup",
        "kind_vid_dup": "Vidara Dup",
        "kind_missing": "Missing on Site",
        "kind_missing_voe": "Missing on VOE",
        "st_kpi_done": "Works Completed",
        "st_kpi_vid": "Vidara Uploads",
        "st_kpi_pub": "aflam.fun Published",
        "st_kpi_freed": "Space Freed",
        "st_kpi_proc": "Processed Works",
        "st_kpi_sf": "Skipped / Failed",
        "rd_title": "● Servers, Tools & SEO Readiness",
        "btn_rd_check": "⌕ Check Readiness Now",
        "rd_unchecked": "Not checked yet",
        "rd_checking": "Checking...",
        "rd_connected": "Connected (%s)",
        "rd_aflam_ok": "Connected (%s works)",
        "rd_ready": "Ready",
        "rd_missing": "Not installed",
        "rd_missing_opt": "Not installed (optional)",
        "rd_seo_ok": "OK (%d sitemaps + robots + meta)",
        "rd_seo_title": "SEO (Meta + robots + Sitemaps)",
        "hist_title": "≡ Recently Published on aflam.fun (double-click to open)",
        "btn_reset_proc": "✕ Reset History",
        "btn_refresh_hist": "↻ Refresh",
        "col_ep": "Ep",
        "col_cat": "Category",
        "col_url": "URL",
        "col_time": "Time",
        "sec_db": "▤ Database (database.json) — Continue on Existing Server State",
        "db_path_loading": "Active path: Loading...",
        "db_path_fmt": "Active path: %s  (%s)",
        "db_meta_loading": "Published works: —  |  Episodes: —  |  Vidara Key: —  |  VOE Key: —  |  aflam.fun Key: —",
        "db_meta_fmt": "Published works (auto-skipped): %s  |  Episodes: %s  |  Vidara Key: %s  |  VOE Key: %s  |  aflam.fun Key: %s",
        "btn_switch_db": "▪ Open & Continue from Another database.json",
        "btn_merge_db": "↓ Merge database.json into Current",
        "sec_storage": "▪ Storage, Language & Download Defaults",
        "lbl_outdir": "Output Folder (outDir):",
        "btn_browse": "▪ Browse",
        "lbl_quality": "Default Quality:",
        "lbl_format": "Format:",
        "lbl_conc_hint": "Threads (1GB RAM: 6-8):",
        "lbl_submode": "Subtitle Mode (subMode):",
        "lbl_sublangs": "Subtitle Languages:",
        "lbl_domains": "Custom Domains (comma-sep):",
        "lbl_ui_lang": "Desktop UI Language:",
        "chk_auto_tr": "Auto-translate subtitles",
        "chk_clean_rtl": "Clean RTL Arabic subtitles",
        "btn_show_hide": "◎ Show/Hide",
        "sec_vidara": "☁ Vidara Upload Settings",
        "lbl_vid_key": "Vidara API Key:",
        "lbl_vid_base": "Vidara API Base:",
        "lbl_vid_fld": "Vidara Folder ID (optional):",
        "btn_test_vid": "◇ Test Vidara Connection",
        "btn_save_vid": "✓ Save Vidara Key",
        "sec_voe": "⚡ VOE.sx Upload & Auto-Failover",
        "lbl_voe_key": "VOE API Key:",
        "lbl_voe_base": "VOE API Base:",
        "lbl_voe_fld": "VOE Folder ID (optional):",
        "lbl_upload_mode": "Upload Host Mode:",
        "btn_test_voe": "◇ Test VOE Connection",
        "btn_save_voe": "✓ Save VOE Key",
        "chk_mirror_vidara": "Auto-mirror VOE uploads to Vidara (dual servers)",
        "chk_mirror_voe": "Auto-mirror Vidara uploads to VOE (dual servers)",
        "sec_aflam": "⇄ aflam.fun Publishing Settings",
        "lbl_af_url": "Site URL (aflamSiteUrl):",
        "lbl_af_key": "INGEST_API_KEY:",
        "lbl_af_status": "Publish Status (aflamStatus):",
        "btn_test_af": "◇ Test aflam.fun Connection",
        "btn_save_af": "✓ Save aflam.fun Key",
        "sec_tg": "● Telegram Notifications (optional)",
        "lbl_tg_token": "Telegram Bot Token:",
        "lbl_tg_chat": "Telegram Chat ID:",
        "btn_save_tg": "✓ Save Telegram",
        "ctx_paste": "Paste",
        "ctx_copy": "Copy",
        "ctx_select_all": "Select All",
        "ctx_clear": "Clear",
        "saved_inline": "✓ Saved in database.json",
        "btn_save_settings": "✓ Save Settings to database.json",
        "btn_reload_settings": "↻ Reload",
        "settings_loading": "Loading current settings...",
        "settings_loaded": "✓ Settings loaded from database.json",
        "settings_load_err": "✕ Failed to load current settings",
        "settings_saved": "✓ Settings saved to database.json",
        "status_init": "● Initializing...",
        "status_conn": "● Connected to backend engine (Node %s)",
        "status_restarting": "● %s — auto-restarting in 3s...",
        "dlg_reset_daily_t": "Reset Daily Counter",
        "dlg_reset_daily_m": "Reset today's uploads and episodes counter to 0?",
        "dlg_reset_proc_t": "Confirm Reset",
        "dlg_reset_proc_m": "Reset autopilot processed works history?\nExisting videos on aflam.fun will NOT be deleted.",
        "dlg_switch_db_t": "Switch Database",
        "dlg_switch_db_m": "Archive or Monitor is currently running.\nStop safely and switch to the selected database.json?",
        "dlg_merge_db_t": "Confirm Safe Merge",
        "dlg_merge_db_m": "Merge settings and history from:\n%s\ninto the active database without losing published records?",
        "dlg_sync_t": "Confirm Sync & Cleanup",
        "dlg_sync_m": "This will:\n• Merge and delete duplicate works on aflam.fun\n• Delete duplicate videos on Vidara (if enabled)\n• Publish any missing videos from Vidara to aflam.fun\n\nContinue?",
        "dlg_exit_t": "Confirm Final Quit",
        "dlg_exit_m": "Are you sure you want to quit completely?\n(Without confirming, it keeps running 24/7.)",
        "dlg_close_t": "Always-On 24/7 Mode",
        "dlg_close_m": "This app is configured to stay running 24/7!\n\n• Click YES to minimize and keep running in background\n• Click NO to stop and quit completely\n• Click CANCEL to keep it open",
        "stage_lbl_crawl": "1. Crawling site links...",
        "stage_lbl_resolve": "1. Reading work & episodes...",
        "stage_lbl_quota": "Paused — daily limit reached (auto-resumes after 00:00 UTC)",
        "stage_lbl_download": "2. Downloading episode...",
        "stage_lbl_upload": "3. Uploading to Vidara...",
        "stage_lbl_publish": "4. Publishing to aflam.fun...",
        "stage_lbl_verify": "5. Verifying live on aflam.fun...",
        "stage_lbl_cleanup": "6. Cleaning up local files...",
        "stage_lbl_done": "Done ✓",
        "err_bridge_offline": "Backend bridge is offline",
    },
    "ar": {
        "win_title": "Deep Drama Desktop Hub — الأتمتة والمراقبة بالتوازي",
        "hdr_title": "◈ Deep Drama Desktop Hub",
        "hdr_sub": "  |  نسخة خفيفة بدون متصفح (1GB RAM Ready)",
        "lang_toggle_btn": "⇄ English",
        "pill_arch_off": "■ الأتمتة: متوقفة",
        "pill_arch_on": "■ الأتمتة: شغالة",
        "pill_arch_paused": "■ الأتمتة: متوقفة مؤقتاً",
        "pill_watch_off": "◎ المراقبة: متوقفة",
        "pill_watch_on": "◎ المراقبة: شغالة 24/7",
        "pill_watch_chk": "◎ المراقبة: تفحص الآن...",
        "pill_asd_off": "◆ عرب سيد: متوقف",
        "pill_asd_on": "◆ عرب سيد: شغال",
        "pill_asd_paused": "◆ عرب سيد: مؤقتاً",
        "pill_osc_off": "★ أوسكار: متوقف",
        "pill_osc_on": "★ أوسكار: شغال",
        "pill_osc_paused": "★ أوسكار: مؤقتاً",
        "pill_par_off": "⚡ التوازي: غير نشط",
        "pill_par_on": "⚡ التوازي: نشط (معاً!)",
        "pill_always_on": "● شغال دائم 24/7",
        "ram_disk": "RAM: %s  |  القرص الحر: %.1f GB",
        "cpu_pill": "المعالج: %.0f%%",
        "ram_pill": "الرام: %d/%d MB (%.0f%%)",
        "ram_pill_na": "الرام: —",
        "disk_pill": "القرص: %.1f GB",
        "sys_res_title": "⚡ ضغط النظام (المعالج / الرام / القرص)",
        "sys_cpu_lbl": "ضغط المعالج (CPU):",
        "sys_ram_lbl": "استهلاك الرام (RAM):",
        "sys_disk_lbl": "المساحة الحرة:",
        "sys_cpu_val": "%.1f%%  (%d أنوية%s)",
        "sys_ram_val": "%d / %d MB  (%.0f%%)",
        "sys_disk_val": "%.2f GB متاح",
        "btn_start_both": "▶ تشغيل الأتمتة + المراقبة بالتوازي",
        "btn_stop_all": "■ إيقاف الكل",
        "btn_hdr_check": "⌕ فحص الجاهزية",
        "btn_clean_disk": "تنظيف القرص",
        "toast_disk_cleaned": "تم تنظيف %s ميجا (%d مجلد، %d مؤقت)",
        "btn_manual_exit": "■ إغلاق نهائي",
        "toast_connecting": "جاري الاتصال بالمحرك الخلفي...",
        "toast_ready": "جاهز للعمل — يمكنك تشغيل الأتمتة والمراقبة معاً بالتوازي",
        "toast_ready_cont": "✓ تم تحميل database.json بنجاح — استكمال من %d عمل منشور و %d حلقة (لن يتم تكرارها)",
        "toast_starting_both": "▶ جاري تشغيل الأتمتة والمراقبة معاً بالتوازي...",
        "toast_started_both": "⚡ الأتمتة والمراقبة شغالين معاً بالتوازي!",
        "toast_stopping_all": "■ جاري إيقاف الكل...",
        "toast_stopped_all": "تم إيقاف الأتمتة والمراقبة",
        "toast_arch_started": "تم تشغيل أتمتة الأرشيف",
        "toast_arch_paused": "تم تحديث حالة الأتمتة",
        "toast_arch_stopped": "تم إيقاف أتمتة الأرشيف فقط",
        "toast_asd_started": "تم تشغيل أتمتة عرب سيد",
        "toast_asd_paused": "تم تحديث حالة عرب سيد",
        "toast_asd_stopped": "تم إيقاف أتمتة عرب سيد فقط",
        "toast_osc_started": "تم تشغيل أتمتة أوسكار TV",
        "toast_osc_paused": "تم تحديث حالة أوسكار TV",
        "toast_osc_stopped": "تم إيقاف أتمتة أوسكار TV فقط",
        "toast_watch_started": "تم تشغيل المراقبة الحية 24/7",
        "toast_watch_checking": "↻ جاري فحص أحدث الإصدارات...",
        "toast_watch_checked": "◎ تم الفحص — أعمال جديدة مضافة: %s",
        "toast_watch_stopped": "تم إيقاف المراقبة الحية فقط",
        "toast_checking_rd": "⌕ جاري فحص جاهزية كل السيرفرات...",
        "toast_rd_all_ok": "✓ كل السيرفرات والـ SEO جاهزة 100% للتشغيل بالتوازي!",
        "toast_rd_seo_warn": "⚠ السيرفرات شغالة لكن يوجد تنبيه في SEO / robots / Sitemaps",
        "toast_rd_warn": "⚠ يوجد سيرفر غير جاهز — راجع تبويب الإحصائيات والجاهزية",
        "toast_minimized": "● تم التصغير — الأداة لسه شغالة في الخلفية 24/7",
        "toast_saved_settings": "✓ تم حفظ الإعدادات بنجاح",
        "toast_saved_daily": "تم حفظ الحد اليومي (%d رفع / %d حلقة)",
        "toast_reset_daily": "تم تصفير عداد الحد اليومي",
        "toast_reset_proc": "تم تصفير سجل الأتمتة",
        "toast_sync_checking": "⌕ جاري الفحص والمقارنة...",
        "toast_sync_running": "⚡ جاري المزامنة والتنظيف...",
        "toast_sync_voe_started": "⚡ جاري مزامنة ونقل Vidara إلى VOE...",
        "toast_sync_stopped": "تم إيقاف المزامنة",
        "toast_sync_dry_ok": "✓ الفحص انتهى — مكرر: %d | ناقص موقع: %d | ناقص VOE: %d",
        "toast_sync_run_ok": "✓ حُذف %d مكرر | نُشر %d | ربط VOE: %d | طابور →VOE: %d",
        "toast_voe_saved_ok": "✓ تم حفظ مفتاح VOE وبدأت المزامنة التلقائية!",
        "toast_lang_saved": "✓ تم التحويل للغة العربية",
        "toast_wait_settings": "⚠ انتظر حتى يتم تحميل الإعدادات من database.json أولاً",
        "tab_parallel": "  ◈ الأتمتة والمراقبة بالتوازي  ",
        "tab_sync": "  ↻ المزامنة ومنع التكرار  ",
        "tab_stats": "  ▤ الإحصائيات والجاهزية  ",
        "tab_settings": "  ⚙ الإعدادات الكاملة  ",
        "daily_label": "▤ الحد اليومي:",
        "daily_badge": "اليوم: رفع %d/%s | حلقات %d/%s",
        "daily_badge_voe": "⚡ VOE نشط (Vidara %d/%s | VOE %d | حلقات %d/%s)",
        "mirror_suffix": " · انتظار Vidara: %d",
        "mirror_voe_suffix": " · →VOE: %d",
        "daily_badge_limit": "⏸ الحد (%d/%s | %d/%s) · استئناف خلال %s (%s)",
        "daily_uploads": "رفع/يوم:",
        "daily_episodes": "حلقات/يوم:",
        "btn_save_daily": "✓ حفظ الحد",
        "btn_reset_daily": "↻ تصفير اليوم",
        "daily_hint": "(0 = بدون حد • يستكمل بعد 00:00 UTC)",
        "arch_title": "■ الأتمتة الشاملة (الأرشيف)",
        "badge_stopped": "متوقفة",
        "badge_running": "شغالة ●",
        "badge_paused": "مؤقتاً",
        "badge_checking": "تفحص...",
        "lbl_category": "التصنيف:",
        "lbl_limit": "الحد (0=الكل):",
        "lbl_concurrency": "الاتصالات:",
        "btn_save_threads": "✓ حفظ",
        "toast_saved_threads": "تم حفظ اتصالات %s (%d) — يُطبّق فوراً",
        "worker_archive": "الأرشيف",
        "worker_watcher": "المراقبة",
        "worker_arabseed": "عرب سيد",
        "worker_oscar": "أوسكار TV",
        "chk_skip_proc": "تخطي المنشور سابقاً",
        "chk_del_local": "حذف المحلي بعد التحقق على aflam.fun",
        "chk_del_local_short": "حذف المحلي بعد التحقق",
        "btn_arch_start": "▶ تشغيل الأتمتة",
        "btn_arch_pause": "⏸ إيقاف مؤقت",
        "btn_arch_resume": "▶ استكمال",
        "btn_arch_stop": "■ إيقاف الأتمتة",
        "stage_1": "1.سحب",
        "stage_2": "2.تنزيل",
        "stage_3": "3.Vidara",
        "stage_4": "4.نشر",
        "stage_5": "5.تحقق",
        "stage_6": "6.تنظيف",
        "arch_idle_title": "لا يوجد عمل قيد المعالجة",
        "arch_meta": "%.1f%%%s%s  |  مكتمل: %d  |  متخطّى: %d  |  فشل: %d  |  طابور: %d",
        "asd_title": "◆ أتمتة عرب سيد / ماي سيد (أفلام ومسلسلات)",
        "chk_skip_cam": "تخطي نسخ الكاميرا (CAM)",
        "btn_asd_start": "▶ تشغيل عرب سيد",
        "btn_asd_pause": "⏸ إيقاف مؤقت",
        "btn_asd_resume": "▶ استكمال",
        "btn_asd_stop": "■ إيقاف عرب سيد",
        "asd_idle_title": "لا يوجد فيلم/مسلسل قيد المعالجة",
        "osc_title": "★ أتمتة أوسكار TV (أفلام ومسلسلات وأنمي)",
        "btn_osc_start": "▶ تشغيل أوسكار TV",
        "btn_osc_pause": "⏸ إيقاف مؤقت",
        "btn_osc_resume": "▶ استكمال",
        "btn_osc_stop": "■ إيقاف أوسكار TV",
        "osc_idle_title": "لا يوجد عمل أوسكار TV قيد المعالجة",
        "watch_title": "◎ المراقبة الحية 24/7 (الجديد)",
        "lbl_interval": "كل (دقيقة):",
        "lbl_watch_sources": "المصادر:",
        "chk_watch_dd": "ديب دراما",
        "chk_watch_asd": "عرب سيد",
        "chk_watch_osc": "أوسكار TV",
        "toast_watch_sources_saved": "تم تحديث مصادر المراقب",
        "lbl_filter": "تصفية (كلمات):",
        "lbl_exclude": "استبعاد:",
        "btn_watch_start": "∞ تشغيل المراقبة",
        "btn_watch_now": "↻ فحص الآن",
        "btn_watch_stop": "■ إيقاف المراقبة",
        "watch_idle_on": "المراقب الحي نشط — في انتظار أعمال جديدة",
        "watch_idle_off": "المراقب الحي متوقف",
        "watch_checking_now": "جاري فحص الموقع الآن...  |  آخر فحص: %s",
        "watch_next_check": "الفحص القادم خلال: %s  |  آخر فحص: %s",
        "watch_no_next": "الفحص القادم: —  |  آخر فحص: %s%s",
        "watch_meta": "%.1f%%%s%s  |  مكتشف: %d  |  منشور: %d  |  فشل: %d  |  طابور: %d",
        "ep_fmt": " (حلقة %d/%d)",
        "eta_fmt": " | متبقي %s",
        "log_title": "≡ السجل المباشر الموحّد",
        "flt_all": "الكل",
        "flt_archive": "■ الأتمتة",
        "flt_arabseed": "◆ عرب سيد",
        "flt_oscar": "★ أوسكار",
        "flt_watcher": "◎ المراقبة",
        "flt_err": "⚠ أخطاء",
        "btn_clear_logs": "✕ مسح السجل",
        "sync_kpi_vidara": "فيديوهات Vidara",
        "sync_kpi_voe": "فيديوهات VOE",
        "sync_kpi_voe_q": "طابور →VOE",
        "sync_kpi_af_series": "مسلسلات aflam.fun",
        "sync_kpi_af_eps": "حلقات aflam.fun",
        "sync_kpi_missing": "ناقص على الموقع",
        "sync_kpi_af_dup": "مكرر aflam.fun",
        "sync_kpi_vid_dup": "مكرر Vidara",
        "sync_chk_af": "حذف المكرر من aflam.fun (بعد دمج الحلقات)",
        "sync_chk_vid": "حذف المكرر من Vidara",
        "sync_chk_pub": "نشر الناقص من Vidara تلقائياً",
        "sync_chk_auto": "مزامنة تلقائية عند بدء الأتمتة",
        "sync_chk_voe": "مزامنة Vidara ⇄ VOE (نسخ الناقص)",
        "btn_sync_check": "⌕ فحص ومقارنة فقط",
        "btn_sync_run": "⚡ مزامنة وتنظيف ونشر الناقص",
        "btn_sync_voe_now": "⚡ نقل Vidara ← VOE الآن",
        "btn_sync_stop": "■ إيقاف المزامنة",
        "sync_idle_lbl": "اضغط «فحص ومقارنة فقط» لرؤية الفرق بين Vidara والموقع والتكرارات قبل الحذف.",
        "sync_tree_title": "≡ نتائج الفحص والمزامنة (المكررات والفيديوهات الناقصة)",
        "col_kind": "النوع",
        "col_title": "العنوان",
        "col_detail": "التفاصيل",
        "col_action": "الإجراء / الحالة",
        "kind_af_dup": "مكرر aflam.fun",
        "kind_af_ep_dup": "حلقة مكررة",
        "kind_vid_dup": "مكرر Vidara",
        "kind_missing": "ناقص على الموقع",
        "kind_missing_voe": "ناقص على VOE",
        "st_kpi_done": "أعمال مكتملة",
        "st_kpi_vid": "حلقات Vidara",
        "st_kpi_pub": "حلقات aflam.fun",
        "st_kpi_freed": "مساحة محرّرة",
        "st_kpi_proc": "السجل المعالج",
        "st_kpi_sf": "متخطّى / فاشل",
        "rd_title": "● جاهزية السيرفرات والأدوات",
        "btn_rd_check": "⌕ فحص الجاهزية الآن",
        "rd_unchecked": "غير مفحوص بعد",
        "rd_checking": "جاري الفحص...",
        "rd_connected": "متصل (%s)",
        "rd_aflam_ok": "متصل (%s عمل)",
        "rd_ready": "جاهز",
        "rd_missing": "غير مثبت",
        "rd_missing_opt": "غير مثبت (اختياري)",
        "rd_seo_ok": "متاح (%d خرائط + robots + meta)",
        "rd_seo_title": "SEO (Meta + robots + Sitemaps)",
        "hist_title": "≡ آخر الأعمال المنشورة على aflam.fun (دبل كليك لفتح الرابط)",
        "btn_reset_proc": "✕ تصفير سجل الأتمتة",
        "btn_refresh_hist": "↻ تحديث البيانات",
        "col_ep": "الحلقة",
        "col_cat": "التصنيف",
        "col_url": "الرابط",
        "col_time": "الوقت",
        "sec_db": "▤ قاعدة البيانات (database.json) — استكمال نفس السيرفر بدون تكرار",
        "db_path_loading": "المسار النشط: جاري التحميل...",
        "db_path_fmt": "المسار النشط: %s  (%s)",
        "db_meta_loading": "الأعمال المسجلة: —  |  الحلقات: —  |  Vidara Key: —  |  VOE Key: —  |  aflam.fun Key: —",
        "db_meta_fmt": "أعمال منشورة (سيتم تخطيها تلقائياً): %s  |  حلقات: %s  |  Vidara Key: %s  |  VOE Key: %s  |  aflam.fun Key: %s",
        "btn_switch_db": "▪ فتح واستكمال من database.json آخر",
        "btn_merge_db": "↓ دمج database.json مع الحالي",
        "sec_storage": "▪ مجلد الحفظ واللغة وإعدادات التنزيل الافتراضية",
        "lbl_outdir": "مجلد الحفظ (outDir):",
        "btn_browse": "▪ تصفح",
        "lbl_quality": "الجودة الافتراضية:",
        "lbl_format": "الصيغة (Format):",
        "lbl_conc_hint": "عدد الاتصالات (1GB RAM: 6-8):",
        "lbl_submode": "وضع الترجمة (subMode):",
        "lbl_sublangs": "لغات الترجمة (subLangs):",
        "lbl_domains": "دومينات مخصصة (مفصولة بفاصلة):",
        "lbl_ui_lang": "لغة واجهة البرنامج:",
        "chk_auto_tr": "ترجمة تلقائية للترجمة (Auto-translate)",
        "chk_clean_rtl": "تنظيف RTL للترجمة العربية",
        "btn_show_hide": "◎ إظهار/إخفاء",
        "sec_vidara": "☁ إعدادات الرفع على Vidara",
        "lbl_vid_key": "Vidara API Key:",
        "lbl_vid_base": "Vidara API Base:",
        "lbl_vid_fld": "Vidara Folder ID (اختياري):",
        "btn_test_vid": "◇ اختبار اتصال Vidara",
        "btn_save_vid": "✓ حفظ مفتاح Vidara",
        "sec_voe": "⚡ إعدادات VOE.sx (تحويل تلقائي بدون حد 400)",
        "lbl_voe_key": "VOE API Key:",
        "lbl_voe_base": "VOE API Base:",
        "lbl_voe_fld": "VOE Folder ID (اختياري):",
        "lbl_upload_mode": "وضع سيرفر الرفع:",
        "btn_test_voe": "◇ اختبار اتصال VOE",
        "btn_save_voe": "✓ حفظ مفتاح VOE",
        "chk_mirror_vidara": "نسخ ما يُرفع على VOE تلقائياً إلى Vidara (سيرفرين)",
        "chk_mirror_voe": "نسخ ما يُرفع على Vidara تلقائياً إلى VOE (سيرفرين)",
        "sec_aflam": "⇄ إعدادات النشر على aflam.fun",
        "lbl_af_url": "رابط الموقع (aflamSiteUrl):",
        "lbl_af_key": "INGEST_API_KEY:",
        "lbl_af_status": "حالة النشر (aflamStatus):",
        "btn_test_af": "◇ اختبار اتصال aflam.fun",
        "btn_save_af": "✓ حفظ مفتاح aflam.fun",
        "sec_tg": "● إشعارات Telegram (اختياري)",
        "lbl_tg_token": "Telegram Bot Token:",
        "lbl_tg_chat": "Telegram Chat ID:",
        "btn_save_tg": "✓ حفظ إعدادات Telegram",
        "ctx_paste": "لصق",
        "ctx_copy": "نسخ",
        "ctx_select_all": "تحديد الكل",
        "ctx_clear": "مسح",
        "saved_inline": "✓ تم الحفظ في database.json",
        "btn_save_settings": "✓ حفظ الإعدادات في database.json",
        "btn_reload_settings": "↻ إعادة تحميل",
        "settings_loading": "جاري تحميل الإعدادات الحالية...",
        "settings_loaded": "✓ الإعدادات محمّلة من database.json",
        "settings_load_err": "✕ تعذّر تحميل الإعدادات الحالية",
        "settings_saved": "✓ تم حفظ الإعدادات بنجاح في database.json",
        "status_init": "● جاري التهيئة...",
        "status_conn": "● متصل بالمحرك الخلفي (Node %s)",
        "status_restarting": "● %s — إعادة التشغيل خلال 3 ثوانٍ...",
        "dlg_reset_daily_t": "تصفير عداد اليوم",
        "dlg_reset_daily_m": "هل تريد تصفير عداد الرفع والحلقات لليوم؟",
        "dlg_reset_proc_t": "تأكيد التصفير",
        "dlg_reset_proc_m": "هل أنت متأكد من تصفير سجل الأعمال المنشورة في الأتمتة؟\nسيتم إعادة فحص كل الروابط عند تشغيل الأرشيف.",
        "dlg_switch_db_t": "تبديل قاعدة البيانات",
        "dlg_switch_db_m": "الأتمتة أو المراقبة تعمل حالياً.\nهل تريد إيقافهما بأمان والتحويل إلى الملف المحدد؟",
        "dlg_merge_db_t": "تأكيد الدمج الآمن",
        "dlg_merge_db_m": "سيتم دمج السجل والإعدادات من:\n%s\nمع قاعدة البيانات الحالية بدون حذف الأعمال المنشورة سابقاً.\nهل تريد المتابعة؟",
        "dlg_sync_t": "تأكيد المزامنة والتنظيف",
        "dlg_sync_m": "سيتم:\n• دمج وحذف الأعمال المكررة من aflam.fun\n• حذف الفيديوهات المكررة من Vidara (إن كان مفعلاً)\n• نشر أي فيديو ناقص من Vidara إلى الموقع\n\nهل تريد المتابعة؟",
        "dlg_exit_t": "تأكيد الإغلاق النهائي",
        "dlg_exit_m": "هل أنت متأكد إنك عاوز تقفل الأداة تماماً؟\n(بدون التأكيد ده هتفضل شغالة تلقائياً 24/7.)",
        "dlg_close_t": "وضع التشغيل الدائم 24/7",
        "dlg_close_m": "الأداة مضبوطة إنها تفضل شغالة دائماً!\n\n• اضغط «نعم / Yes» لتصغير النافذة وتفضل شغالة في الخلفية\n• اضغط «لا / No» لإيقاف الأداة وإغلاقها نهائياً\n• اضغط «إلغاء / Cancel» لإبقائها مفتوحة",
        "stage_lbl_crawl": "1. سحب روابط الأعمال من الموقع...",
        "stage_lbl_resolve": "1. قراءة صفحة العمل والحلقات...",
        "stage_lbl_quota": "⏸ بلوغ الحد اليومي — استئناف تلقائي بعد 00:00 UTC",
        "stage_lbl_download": "2. تنزيل الحلقة...",
        "stage_lbl_upload": "3. رفع الحلقة على Vidara...",
        "stage_lbl_publish": "4. نشر الحلقة على aflam.fun...",
        "stage_lbl_verify": "5. التحقق على aflam.fun...",
        "stage_lbl_cleanup": "6. حذف الملف المحلي...",
        "stage_lbl_done": "اكتمل ✓",
        "err_bridge_offline": "الجسر الخلفي غير متصل",
    },
}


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


def _read_cpu_times():
    """Return (idle_ticks, total_ticks) using only Python stdlib on Linux/Windows."""
    system_name = platform.system().lower()
    try:
        if system_name == "linux" and os.path.exists("/proc/stat"):
            with open("/proc/stat", "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("cpu "):
                        parts = line.split()[1:]
                        vals = [int(x) for x in parts[:8]]
                        if len(vals) >= 4:
                            idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
                            return (idle, sum(vals))
                        break
        elif system_name == "windows":
            class FILETIME(ctypes.Structure):
                _fields_ = [
                    ("dwLowDateTime", ctypes.c_ulong),
                    ("dwHighDateTime", ctypes.c_ulong),
                ]
            idle_ft, kernel_ft, user_ft = FILETIME(), FILETIME(), FILETIME()
            if ctypes.windll.kernel32.GetSystemTimes(
                ctypes.byref(idle_ft),
                ctypes.byref(kernel_ft),
                ctypes.byref(user_ft),
            ):
                idle = (idle_ft.dwHighDateTime << 32) | idle_ft.dwLowDateTime
                kernel = (kernel_ft.dwHighDateTime << 32) | kernel_ft.dwLowDateTime
                user = (user_ft.dwHighDateTime << 32) | user_ft.dwLowDateTime
                # On Windows, kernel time includes idle time.
                return (idle, kernel + user)
    except Exception:
        pass
    return None


_CPU_PREV = _read_cpu_times()
_CPU_LAST_PCT = 0.0


def get_cpu_info():
    """Return live CPU load dict: percent, cores, load1, load5."""
    global _CPU_PREV, _CPU_LAST_PCT
    cur = _read_cpu_times()
    if cur is not None:
        if _CPU_PREV is not None:
            d_idle = cur[0] - _CPU_PREV[0]
            d_total = cur[1] - _CPU_PREV[1]
            if d_total > 0:
                _CPU_LAST_PCT = max(0.0, min(100.0, ((d_total - d_idle) / float(d_total)) * 100.0))
        _CPU_PREV = cur
    cores = os.cpu_count() or 1
    load1, load5 = None, None
    try:
        avg = os.getloadavg()
        load1 = float(avg[0])
        load5 = float(avg[1])
    except (AttributeError, OSError):
        pass
    return {
        "percent": round(_CPU_LAST_PCT, 1),
        "cores": cores,
        "load1": load1,
        "load5": load5,
    }


def _usage_colors(pct):
    """Return (pill_bg, pill_fg, bar_color) for a 0..100 usage percentage."""
    if pct >= 85.0:
        return ("#7f1d1d", "#fca5a5", "#ef4444")
    if pct >= 65.0:
        return ("#78350f", "#fde68a", "#f59e0b")
    return ("#064e3b", "#6ee7b7", "#10b981")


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
                return ((total_kb - avail_kb) / 1024.0, total_kb / 1024.0)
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
        self.ctrl_queue = queue.Queue()
        self.last_rx_time = time.monotonic()
        self._latest_progress_lock = threading.Lock()
        self._latest_ap_progress = None
        self._latest_sync_progress = None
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
        threading.Thread(target=self._reader_loop, args=(self.proc.stdout, "stdout"), daemon=True).start()
        threading.Thread(target=self._reader_loop, args=(self.proc.stderr, "stderr"), daemon=True).start()

    def _enqueue_event_msg(self, ev):
        et = ev.get("type")
        if et == "autopilotProgress":
            with self._latest_progress_lock:
                self._latest_ap_progress = ev
            return
        if et == "syncProgress":
            with self._latest_progress_lock:
                self._latest_sync_progress = ev
            return
        if self.msg_queue.qsize() > 600:
            try:
                self.msg_queue.get_nowait()
            except queue.Empty:
                pass
        self.msg_queue.put(("event", ev))

    def _reader_loop(self, pipe, channel):
        try:
            for line in iter(pipe.readline, ""):
                if not line:
                    break
                text = line.strip()
                if not text:
                    continue
                if channel == "stdout":
                    self.last_rx_time = time.monotonic()
                    try:
                        msg = json.loads(text)
                    except ValueError:
                        self.msg_queue.put(("stderr", text))
                        continue
                    msg_type = msg.get("type")
                    if msg_type in ("ready", "response"):
                        self.ctrl_queue.put(msg)
                    elif msg_type == "event":
                        self._enqueue_event_msg(msg.get("event") or {})
                    else:
                        self.msg_queue.put(("stderr", text))
                else:
                    self.msg_queue.put((channel, text))
        except Exception as exc:
            self.msg_queue.put(("stderr", "Reader error (%s): %s" % (channel, exc)))
        finally:
            if channel == "stdout":
                self.msg_queue.put(("exit", ""))

    def send_cmd(self, cmd, params=None, callback=None):
        if not self.proc or self.proc.poll() is not None:
            if callback:
                callback({"ok": False, "error": "Backend bridge is offline"})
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

    def _dispatch_ctrl_msg(self, msg):
        msg_type = msg.get("type")
        if msg_type == "ready":
            if self.on_ready:
                self.on_ready(msg)
        elif msg_type == "response":
            req_id = msg.get("id")
            cb = self.callbacks.pop(req_id, None)
            if cb:
                try:
                    cb(msg)
                except Exception as exc:
                    if self.on_stderr:
                        self.on_stderr("Callback error: %s" % exc)

    def pump_messages(self):
        # Step A: Always drain ALL high-priority control messages (ready / response / ping pong) first
        while True:
            try:
                ctrl_msg = self.ctrl_queue.get_nowait()
            except queue.Empty:
                break
            self._dispatch_ctrl_msg(ctrl_msg)

        # Step B: Deliver single latest coalesced progress updates (latest-wins, zero backlog)
        ap_prog = None
        sync_prog = None
        with self._latest_progress_lock:
            ap_prog = self._latest_ap_progress
            sync_prog = self._latest_sync_progress
            self._latest_ap_progress = None
            self._latest_sync_progress = None
        if ap_prog is not None and self.on_event:
            self.on_event(ap_prog)
        if sync_prog is not None and self.on_event:
            self.on_event(sync_prog)

        # Step C: Drain up to 80 regular events/logs/stderr/exit items
        handled = 0
        while handled < 80:
            try:
                channel, payload = self.msg_queue.get_nowait()
            except queue.Empty:
                break
            handled += 1
            if channel == "stderr":
                if self.on_stderr:
                    self.on_stderr(payload)
                continue
            if channel == "exit":
                self.running = False
                if not self.intentional_stop:
                    if self.on_stderr:
                        self.on_stderr("Backend bridge exited unexpectedly — auto-restarting.")
                    if self.on_exit:
                        self.on_exit(self)
                continue
            if channel == "event":
                if self.on_event:
                    self.on_event(payload)
                continue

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
    def __init__(self, root, node_bin, db_path=None, auto_resume=False, initial_lang="en"):
        self.root = root
        self.node_bin = node_bin
        self.db_path = db_path
        self.auto_resume = bool(auto_resume)
        self.lang = "ar" if initial_lang == "ar" else "en"
        self.lang_explicit_cli = False
        self.root.title(self.t("win_title"))
        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        init_w = min(1220, max(680, sw - 40))
        init_h = min(790, max(540, sh - 70))
        pos_x = max(0, (sw - init_w) // 2)
        pos_y = max(0, (sh - init_h) // 2)
        self.root.geometry("%dx%d+%d+%d" % (init_w, init_h, pos_x, pos_y))
        self.root.minsize(640, 500)
        self.root.configure(bg=COLORS["bg"])

        # Responsive layout state
        self._layout_mode = None
        self._resize_after_id = None
        self._scroll_canvases = []
        self._scroll_map = {}  # tab frame -> (canvas, sb, inner, inner_id)
        self._mousewheel_bound = False
        self._kpi_cols = None
        self._sync_kpi_cols = None
        self._sync_chk_cols = None
        self._rd_cols = None
        self._arch_chk_cols = None
        self._qctrl_cols = None
        self._last_daily_limits = None

        # App state
        self.state = {}
        self.sync_state = {}
        self.settings = {}
        self.history = {}
        self.db_info = {}
        self.config_hydrated = False
        self.sync_cfg_hydrated = False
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

        # Registry for live i18n text updates: list of (widget, key)
        self._i18n_widgets = []
        self._i18n_chk = []
        self._i18n_headings = []

        # Global callback exception guard (never die silently)
        def _tk_exc_handler(exc_type, exc_val, exc_tb):
            tb_txt = "".join(traceback.format_exception(exc_type, exc_val, exc_tb))
            _write_error_log("[TkCallback] " + tb_txt)
            try:
                self._append_log_entry({
                    "t": int(time.time() * 1000),
                    "level": "warn",
                    "source": "system",
                    "message": "Contained UI error: %s" % (exc_val,),
                })
            except Exception:
                pass
        self.root.report_callback_exception = _tk_exc_handler

        self._setup_styles()
        self._build_header()
        self._build_tabs()
        self._build_statusbar()
        self._apply_responsive_layout(force=True)
        self.root.bind("<Configure>", self._on_root_configure)
        self.root.after(250, lambda: [cv.yview_moveto(0) for cv in self._scroll_canvases])

        # Start backend bridge
        self.bridge = self._create_and_start_bridge(self.db_path, self.auto_resume)

        # Close guard
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)

        # Periodic never-dying loops
        self.root.after(100, self._poll_bridge)
        self.root.after(1000, self._tick_countdown)
        self.root.after(3000, self._tick_resources)
        self.root.after(30000, self._tick_heartbeat)

    # ---------------- i18n Helpers ----------------
    def t_raw(self, key, *args):
        table = STRINGS.get(self.lang) or STRINGS["en"]
        tmpl = table.get(key) or STRINGS["en"].get(key) or key
        if args:
            try:
                return tmpl % args
            except Exception:
                return tmpl
        return tmpl

    def t(self, key, *args):
        out = self.t_raw(key, *args)
        if key == "win_title":
            return out
        return shape_arabic_for_tk(out)

    def _reg_text(self, widget, key):
        self._i18n_widgets.append((widget, key))
        return widget

    def _reg_heading(self, tree, col, key):
        self._i18n_headings.append((tree, col, key))

    def _stage_label_for_ui(self, stage, raw_label):
        if self.lang == "en":
            mapping = {
                "crawl": "stage_lbl_crawl",
                "resolve": "stage_lbl_resolve",
                "quota": "stage_lbl_quota",
                "download": "stage_lbl_download",
                "upload": "stage_lbl_upload",
                "publish": "stage_lbl_publish",
                "verify": "stage_lbl_verify",
                "cleanup": "stage_lbl_cleanup",
                "done": "stage_lbl_done",
            }
            if stage in mapping:
                return self.t(mapping[stage])
        return raw_label or stage or "—"

    def _cmd_toggle_lang(self):
        self.lang = "ar" if self.lang == "en" else "en"
        if "desktopLang" in self.set_vars:
            self.set_vars["desktopLang"].set(self.lang)
        self._apply_language()
        self.bridge.send_cmd("saveSettings", {"desktopLang": self.lang})
        self._toast(self.t("toast_lang_saved"), COLORS["ok"])

    def _apply_language(self):
        self.root.title(self.t("win_title"))
        for w, key in self._i18n_widgets:
            try:
                w.configure(text=self.t(key))
            except Exception:
                pass
        for tree, col, key in self._i18n_headings:
            try:
                tree.heading(col, text=self.t(key))
            except Exception:
                pass
        # Tabs
        self.notebook.tab(self.tab_parallel, text=self.t("tab_parallel"))
        self.notebook.tab(self.tab_sync, text=self.t("tab_sync"))
        self.notebook.tab(self.tab_stats, text=self.t("tab_stats"))
        self.notebook.tab(self.tab_settings, text=self.t("tab_settings"))
        # Stage pills
        for idx in range(1, 7):
            lbl_txt = self.t("stage_%d" % idx)
            if idx in self.arch_stage_pills:
                self.arch_stage_pills[idx].configure(text=lbl_txt)
            if hasattr(self, "asd_stage_pills") and idx in self.asd_stage_pills:
                self.asd_stage_pills[idx].configure(text=lbl_txt)
            if hasattr(self, "osc_stage_pills") and idx in self.osc_stage_pills:
                self.osc_stage_pills[idx].configure(text=lbl_txt)
            if idx in self.watch_stage_pills:
                self.watch_stage_pills[idx].configure(text=lbl_txt)
        # Log filter buttons
        flt_map = {"all": "flt_all", "archive": "flt_archive", "arabseed": "flt_arabseed", "oscar": "flt_oscar", "watcher": "flt_watcher", "err": "flt_err"}
        for k, b in self.filter_btns.items():
            if k in flt_map:
                b.configure(text=self.t(flt_map[k]))
        # Dynamic states
        if self.state:
            self._apply_state(self.state)
        else:
            self._apply_progress(None, None, None, None, 0)
        if self.sync_state:
            self._apply_sync_state(self.sync_state)
        if self.db_info:
            self._update_db_info_ui(self.db_info)
        self._update_resources_now()
        if self.settings_loaded:
            self.settings_msg.configure(text=self.t("settings_loaded"), fg=COLORS["muted"])
        else:
            self.settings_msg.configure(text=self.t("settings_loading"), fg=COLORS["muted"])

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

        style.configure(".", background=COLORS["bg"], foreground=COLORS["text"], font=(UI_FONT, 9))
        style.configure("TFrame", background=COLORS["bg"])
        style.configure("Card.TFrame", background=COLORS["surface"], relief="flat")
        style.configure("TLabel", background=COLORS["bg"], foreground=COLORS["text"])
        style.configure("Card.TLabel", background=COLORS["surface"], foreground=COLORS["text"])
        style.configure("Muted.TLabel", background=COLORS["surface"], foreground=COLORS["muted"])
        style.configure("Header.TLabel", background=COLORS["surface"], foreground=COLORS["text"], font=(UI_FONT, 13, "bold"))
        style.configure("CardTitle.TLabel", background=COLORS["surface"], foreground=COLORS["text"], font=(UI_FONT, 11, "bold"))

        style.configure("TNotebook", background=COLORS["bg"], borderwidth=0)
        style.configure(
            "TNotebook.Tab",
            background=COLORS["surface"],
            foreground=COLORS["muted"],
            padding=(16, 8),
            borderwidth=0,
            font=(UI_FONT, 10, "bold"),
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
            font=(UI_FONT, 9),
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
            "Arabseed.Horizontal.TProgressbar",
            troughcolor=COLORS["input"],
            background=COLORS["info"],
            bordercolor=COLORS["border"],
            lightcolor=COLORS["info"],
            darkcolor=COLORS["info"],
            thickness=16,
        )
        style.configure(
            "Oscar.Horizontal.TProgressbar",
            troughcolor="#070a14",
            background="#a855f7",
            bordercolor=COLORS["border"],
            lightcolor="#a855f7",
            darkcolor="#a855f7",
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
            font=(UI_FONT, 9, "bold"),
            bordercolor=COLORS["border"],
        )
        style.map("Treeview", background=[("selected", COLORS["accent"])], foreground=[("selected", "#ffffff")])

    def _make_btn(self, parent, text, command, bg=None, fg="#ffffff", hover=None, pad_x=12, pad_y=6, font_size=9, bold=True):
        btn_bg = bg or COLORS["dark_btn"]
        btn_hover = hover or (COLORS["accent_hover"] if btn_bg == COLORS["accent"] else COLORS["dark_btn_hover"])
        fnt = (UI_FONT, font_size, "bold" if bold else "normal")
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
        return tk.Label(
            parent,
            text=text,
            bg=bg or COLORS["surface_alt"],
            fg=fg or COLORS["muted"],
            font=(UI_FONT, 8, "bold"),
            padx=8,
            pady=3,
        )

    # ---------------- Responsive Helpers ----------------
    def _make_scrollable_frame(self, parent):
        canvas = tk.Canvas(parent, bg=COLORS["bg"], highlightthickness=0)
        sb = ttk.Scrollbar(parent, orient="vertical", command=canvas.yview)
        inner = tk.Frame(canvas, bg=COLORS["bg"])
        inner_id = canvas.create_window((0, 0), window=inner, anchor="nw")
        canvas.configure(yscrollcommand=sb.set)

        def _sync_scroll(_e=None):
            try:
                cw = max(1, canvas.winfo_width())
                ch = max(1, canvas.winfo_height())
                req_h = inner.winfo_reqheight()
                target_h = req_h if req_h > ch else ch
                canvas.itemconfigure(inner_id, width=cw, height=target_h)
                canvas.configure(scrollregion=(0, 0, cw, target_h))
                need_sb = req_h > ch + 4
                if need_sb and not sb.winfo_ismapped():
                    sb.pack(side="right", fill="y", before=canvas)
                elif not need_sb and sb.winfo_ismapped():
                    sb.pack_forget()
                    canvas.yview_moveto(0)
            except Exception:
                pass

        inner.bind("<Configure>", _sync_scroll)
        canvas.bind("<Configure>", _sync_scroll)
        canvas.pack(side="left", fill="both", expand=True)

        self._scroll_canvases.append(canvas)
        self._scroll_map[parent] = (canvas, sb, inner, inner_id, _sync_scroll)

        if not self._mousewheel_bound:
            self._mousewheel_bound = True

            def _global_mousewheel(event):
                try:
                    w = event.widget
                    # Do not hijack scrolling inside Text logs or Treeview tables
                    cur = w
                    while cur is not None:
                        if isinstance(cur, (tk.Text, ttk.Treeview)):
                            return
                        cur = getattr(cur, "master", None)
                    sel_id = self.notebook.select()
                    if not sel_id:
                        return
                    sel_widget = self.root.nametowidget(sel_id)
                    entry = self._scroll_map.get(sel_widget)
                    if not entry:
                        return
                    cv, _sb, inn, _iid, _fn = entry
                    if inn.winfo_reqheight() <= cv.winfo_height() + 4:
                        return
                    if platform.system().lower() == "linux":
                        if event.num == 4:
                            cv.yview_scroll(-2, "units")
                        elif event.num == 5:
                            cv.yview_scroll(2, "units")
                    else:
                        delta = int(-1 * (event.delta / 120)) if event.delta else 0
                        if delta:
                            cv.yview_scroll(delta * 2, "units")
                except Exception:
                    pass

            if platform.system().lower() == "linux":
                self.root.bind_all("<Button-4>", _global_mousewheel)
                self.root.bind_all("<Button-5>", _global_mousewheel)
            else:
                self.root.bind_all("<MouseWheel>", _global_mousewheel)

        return inner

    def _reflow_grid(self, parent, widgets, cols, pad_x=3, pad_y=2, sticky="nsew"):
        for c in range(6):
            parent.grid_columnconfigure(c, weight=0, uniform="")
        for c in range(cols):
            parent.grid_columnconfigure(c, weight=1, uniform="rg_%d" % cols)
        for idx, w in enumerate(widgets):
            r = idx // cols
            c = idx % cols
            w.grid(row=r, column=c, sticky=sticky, padx=pad_x, pady=pad_y)

    def _bind_proportional_tree(self, tree, weights):
        total_w = float(sum(w for _c, w, _m in weights)) or 1.0

        def _resize(event):
            avail = max(200, int(event.width) - 20)
            for col_name, frac, min_w in weights:
                col_w = max(min_w, int(avail * (frac / total_w)))
                tree.column(col_name, width=col_w)

        tree.bind("<Configure>", _resize)

    def _on_root_configure(self, event):
        if event.widget is not self.root:
            return
        if self._resize_after_id is not None:
            try:
                self.root.after_cancel(self._resize_after_id)
            except Exception:
                pass
        self._resize_after_id = self.root.after(80, self._apply_responsive_layout)

    def _apply_responsive_layout(self, force=False):
        self._resize_after_id = None
        if not hasattr(self, "hdr_top_row"):
            return
        w = self.root.winfo_width()
        if w <= 1:
            try:
                geo = self.root.geometry().split("+")[0]
                w = int(geo.split("x")[0])
            except Exception:
                w = 1220
        if w >= 1060:
            mode = "wide"
        elif w >= 820:
            mode = "medium"
        else:
            mode = "compact"

        # Update dynamic wraplengths on every resize
        toast_wrap = max(280, w - 60)
        if hasattr(self, "hdr_toast"):
            self.hdr_toast.configure(wraplength=toast_wrap)
        card_wrap = max(240, (w // 2 - 70) if mode == "wide" else (w - 80))
        for attr in ("arch_title_lbl", "arch_stage_lbl", "arch_meta_lbl", "watch_title_lbl", "watch_stage_lbl", "watch_meta_lbl", "asd_title_lbl", "asd_stage_lbl", "asd_meta_lbl", "osc_title_lbl", "osc_stage_lbl", "osc_meta_lbl"):
            lbl = getattr(self, attr, None)
            if lbl is not None:
                lbl.configure(wraplength=card_wrap)
        if hasattr(self, "daily_badge"):
            self.daily_badge.configure(wraplength=max(260, w - 180))

        # Adaptive Daily Limit hint visibility
        if hasattr(self, "lbl_daily_hint"):
            if w < 780:
                self.lbl_daily_hint.pack_forget()
            elif not self.lbl_daily_hint.winfo_ismapped():
                self.lbl_daily_hint.pack(side="right")

        # KPI / checkbox / readiness column breakpoints
        kpi_cols = 6 if w >= 1060 else (3 if w >= 760 else 2)
        sync_kpi_cols = 4 if w >= 900 else 2
        sync_chk_cols = 4 if w >= 980 else (2 if w >= 640 else 1)
        rd_cols = 3 if w >= 960 else (2 if w >= 680 else 1)
        arch_chk_cols = 2 if (mode == "wide" and w >= 1140) or (mode != "wide" and w >= 680) else 1
        qctrl_cols = 2 if w >= 720 else 1

        if force or sync_kpi_cols != self._sync_kpi_cols:
            self._sync_kpi_cols = sync_kpi_cols
            if hasattr(self, "_sync_kpi_cards"):
                self._reflow_grid(self.sync_kpi_wrap, self._sync_kpi_cards, sync_kpi_cols, pad_x=3, pad_y=2)

        if force or kpi_cols != self._kpi_cols:
            self._kpi_cols = kpi_cols
            if hasattr(self, "_stats_kpi_cards"):
                self._reflow_grid(self.stats_kpi_wrap, self._stats_kpi_cards, kpi_cols, pad_x=3, pad_y=2)

        if force or sync_chk_cols != self._sync_chk_cols:
            self._sync_chk_cols = sync_chk_cols
            if hasattr(self, "_sync_chk_widgets"):
                self._reflow_grid(self.sync_chk_frame, self._sync_chk_widgets, sync_chk_cols, pad_x=6, pad_y=2, sticky="w")

        if force or rd_cols != self._rd_cols:
            self._rd_cols = rd_cols
            if hasattr(self, "_rd_cells"):
                self._reflow_grid(self.rd_grid, self._rd_cells, rd_cols, pad_x=4, pad_y=3)

        if force or arch_chk_cols != self._arch_chk_cols:
            self._arch_chk_cols = arch_chk_cols
            if hasattr(self, "_arch_chk_widgets"):
                self._reflow_grid(self.arch_chk_row, self._arch_chk_widgets, arch_chk_cols, pad_x=4, pad_y=1, sticky="w")

        if force or qctrl_cols != self._qctrl_cols:
            self._qctrl_cols = qctrl_cols
            if hasattr(self, "qctrl_inputs") and hasattr(self, "qctrl_btns"):
                if qctrl_cols == 2:
                    self.qctrl_inputs.grid(row=0, column=0, sticky="w")
                    self.qctrl_btns.grid(row=0, column=1, sticky="w", padx=(10, 0))
                else:
                    self.qctrl_inputs.grid(row=0, column=0, sticky="w")
                    self.qctrl_btns.grid(row=1, column=0, sticky="w", pady=(4, 0))

        if force or mode != self._layout_mode:
            self._layout_mode = mode
            # Header top row (Title + Subtitle + CPU/RAM/Disk)
            if mode == "wide":
                self.hdr_sub_lbl.pack(side="left", padx=(6, 8))
                self.hdr_res_frame.grid(row=0, column=1, sticky="e", padx=(8, 0), pady=0)
            elif mode == "medium":
                self.hdr_sub_lbl.pack_forget()
                self.hdr_res_frame.grid(row=0, column=1, sticky="e", padx=(8, 0), pady=0)
            else:
                self.hdr_sub_lbl.pack_forget()
                self.hdr_res_frame.grid(row=1, column=0, columnspan=2, sticky="w", padx=0, pady=(4, 0))

            # Status pills row (1x4 wide/medium, 2x2 compact)
            for p in self._hdr_status_pills:
                p.grid_forget()
            if mode == "compact":
                for i, p in enumerate(self._hdr_status_pills):
                    p.grid(row=i // 2, column=i % 2, sticky="w", padx=(0, 6), pady=2)
            else:
                for i, p in enumerate(self._hdr_status_pills):
                    p.grid(row=0, column=i, sticky="w", padx=(0, 6), pady=0)

            # Control buttons + toast row
            for b in self._hdr_ctrl_btns:
                b.grid_forget()
            if mode == "compact":
                for i, b in enumerate(self._hdr_ctrl_btns):
                    b.grid(row=i // 3, column=i % 3, sticky="w", padx=(0, 6), pady=2)
                self.hdr_btns_row.grid(row=0, column=0, columnspan=2, sticky="w")
                self.hdr_toast.grid(row=1, column=0, columnspan=2, sticky="w", pady=(4, 0))
            elif mode == "medium":
                for i, b in enumerate(self._hdr_ctrl_btns):
                    b.grid(row=0, column=i, sticky="w", padx=(0, 6), pady=0)
                self.hdr_btns_row.grid(row=0, column=0, columnspan=2, sticky="w")
                self.hdr_toast.grid(row=1, column=0, columnspan=2, sticky="w", pady=(4, 0))
            else:
                for i, b in enumerate(self._hdr_ctrl_btns):
                    b.grid(row=0, column=i, sticky="w", padx=(0, 6), pady=0)
                self.hdr_btns_row.grid(row=0, column=0, sticky="w")
                self.hdr_toast.grid(row=0, column=1, sticky="e", padx=(8, 0))

            # Archive & Watcher & ArabSeed & Oscar cards (2x2 wide, stacked medium/compact)
            if hasattr(self, "cards_frame"):
                if mode == "wide":
                    self.cards_frame.grid_columnconfigure(0, weight=1, uniform="cols")
                    self.cards_frame.grid_columnconfigure(1, weight=1, uniform="cols")
                    self.arch_card.grid(row=0, column=0, sticky="nsew", padx=(0, 5), pady=2)
                    self.watch_card.grid(row=0, column=1, sticky="nsew", padx=(5, 0), pady=2)
                    if hasattr(self, "asd_card"):
                        self.asd_card.grid(row=1, column=0, columnspan=1, sticky="nsew", padx=(0, 5), pady=(6, 2))
                    if hasattr(self, "osc_card"):
                        self.osc_card.grid(row=1, column=1, columnspan=1, sticky="nsew", padx=(5, 0), pady=(6, 2))
                else:
                    self.cards_frame.grid_columnconfigure(0, weight=1, uniform="")
                    self.cards_frame.grid_columnconfigure(1, weight=0, uniform="")
                    self.arch_card.grid(row=0, column=0, sticky="nsew", padx=0, pady=(2, 4))
                    self.watch_card.grid(row=1, column=0, sticky="nsew", padx=0, pady=(2, 4))
                    if hasattr(self, "asd_card"):
                        self.asd_card.grid(row=2, column=0, columnspan=1, sticky="nsew", padx=0, pady=(2, 4))
                    if hasattr(self, "osc_card"):
                        self.osc_card.grid(row=3, column=0, columnspan=1, sticky="nsew", padx=0, pady=(2, 4))

        # Trigger scrollregion sync across tabs
        for entry in self._scroll_map.values():
            try:
                entry[4]()
            except Exception:
                pass

    # ---------------- Header ----------------
    def _build_header(self):
        hdr = tk.Frame(self.root, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        hdr.pack(fill="x", padx=10, pady=(8, 6))

        self.hdr_top_row = tk.Frame(hdr, bg=COLORS["surface"])
        self.hdr_top_row.pack(fill="x", padx=12, pady=(8, 4))
        self.hdr_top_row.grid_columnconfigure(0, weight=1)

        title_wrap = tk.Frame(self.hdr_top_row, bg=COLORS["surface"])
        title_wrap.grid(row=0, column=0, sticky="w")

        title_lbl = tk.Label(title_wrap, text=self.t("hdr_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 13, "bold"))
        self._reg_text(title_lbl, "hdr_title").pack(side="left")

        self.hdr_sub_lbl = tk.Label(title_wrap, text=self.t("hdr_sub"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self._reg_text(self.hdr_sub_lbl, "hdr_sub").pack(side="left", padx=(6, 8))

        self.hdr_res_frame = tk.Frame(self.hdr_top_row, bg=COLORS["surface"])
        self.hdr_res_frame.grid(row=0, column=1, sticky="e")

        self.cpu_lbl = tk.Label(self.hdr_res_frame, text="CPU: —%", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8, "bold"), padx=7, pady=3)
        self.cpu_lbl.pack(side="left", padx=(0, 4))

        self.ram_lbl = tk.Label(self.hdr_res_frame, text="RAM: —", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8, "bold"), padx=7, pady=3)
        self.ram_lbl.pack(side="left", padx=(0, 4))

        self.disk_lbl = tk.Label(self.hdr_res_frame, text="Disk: — GB", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8, "bold"), padx=7, pady=3)
        self.disk_lbl.pack(side="left")

        self.res_lbl = self.ram_lbl

        self.hdr_status_row = tk.Frame(hdr, bg=COLORS["surface"])
        self.hdr_status_row.pack(fill="x", padx=12, pady=(0, 5))

        self.pill_arch = self._make_pill(self.hdr_status_row, self.t("pill_arch_off"))
        self.pill_asd = self._make_pill(self.hdr_status_row, self.t("pill_asd_off"))
        self.pill_osc = self._make_pill(self.hdr_status_row, self.t("pill_osc_off"))
        self.pill_watch = self._make_pill(self.hdr_status_row, self.t("pill_watch_off"))
        self.pill_parallel = self._make_pill(self.hdr_status_row, self.t("pill_par_off"))
        self.pill_always_on = self._make_pill(self.hdr_status_row, self.t("pill_always_on"), bg="#064e3b", fg="#6ee7b7")
        self._reg_text(self.pill_always_on, "pill_always_on")
        self._hdr_status_pills = [self.pill_arch, self.pill_asd, self.pill_osc, self.pill_watch, self.pill_parallel, self.pill_always_on]

        self.hdr_ctrl_row = tk.Frame(hdr, bg=COLORS["surface"])
        self.hdr_ctrl_row.pack(fill="x", padx=12, pady=(2, 8))
        self.hdr_ctrl_row.grid_columnconfigure(0, weight=1)

        self.hdr_btns_row = tk.Frame(self.hdr_ctrl_row, bg=COLORS["surface"])
        self.hdr_btns_row.grid(row=0, column=0, sticky="w")

        self.btn_start_both = self._make_btn(self.hdr_btns_row, self.t("btn_start_both"), self._cmd_start_both, bg=COLORS["accent"], hover=COLORS["accent_hover"], pad_x=12, pad_y=6, font_size=9)
        self._reg_text(self.btn_start_both, "btn_start_both")

        self.btn_stop_all = self._make_btn(self.hdr_btns_row, self.t("btn_stop_all"), self._cmd_stop_all, bg="#7f1d1d", hover="#991b1b", pad_x=10, pad_y=6, font_size=9)
        self._reg_text(self.btn_stop_all, "btn_stop_all")

        self.btn_hdr_check = self._make_btn(self.hdr_btns_row, self.t("btn_hdr_check"), self._cmd_header_check, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=6, font_size=9)
        self._reg_text(self.btn_hdr_check, "btn_hdr_check")

        self.btn_clean_disk = self._make_btn(self.hdr_btns_row, self.t("btn_clean_disk"), self._cmd_clean_disk, bg=COLORS["warn"], fg="#1f1400", hover="#d97706", pad_x=10, pad_y=6, font_size=9)
        self._reg_text(self.btn_clean_disk, "btn_clean_disk")

        self.btn_lang = self._make_btn(self.hdr_btns_row, self.t("lang_toggle_btn"), self._cmd_toggle_lang, bg=COLORS["purple"], hover="#7c3aed", pad_x=10, pad_y=6, font_size=9)
        self._reg_text(self.btn_lang, "lang_toggle_btn")

        self.btn_manual_exit = self._make_btn(self.hdr_btns_row, self.t("btn_manual_exit"), self._cmd_manual_exit, bg="#450a0a", hover="#7f1d1d", pad_x=10, pad_y=6, font_size=9)
        self._reg_text(self.btn_manual_exit, "btn_manual_exit")

        self._hdr_ctrl_btns = [self.btn_start_both, self.btn_stop_all, self.btn_hdr_check, self.btn_clean_disk, self.btn_lang, self.btn_manual_exit]

        self.hdr_toast = tk.Label(self.hdr_ctrl_row, text=self.t("toast_connecting"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.hdr_toast.grid(row=0, column=1, sticky="e", padx=(8, 0))

    # ---------------- Tabs ----------------
    def _build_tabs(self):
        self.notebook = ttk.Notebook(self.root)
        self.notebook.pack(fill="both", expand=True, padx=10, pady=(0, 6))

        self.tab_parallel = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_sync = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_stats = tk.Frame(self.notebook, bg=COLORS["bg"])
        self.tab_settings = tk.Frame(self.notebook, bg=COLORS["bg"])

        self.notebook.add(self.tab_parallel, text=self.t("tab_parallel"))
        self.notebook.add(self.tab_sync, text=self.t("tab_sync"))
        self.notebook.add(self.tab_stats, text=self.t("tab_stats"))
        self.notebook.add(self.tab_settings, text=self.t("tab_settings"))

        self._build_parallel_tab()
        self._build_sync_tab()
        self._build_stats_tab()
        self._build_settings_tab()
        self.notebook.bind("<<NotebookTabChanged>>", self._on_tab_changed)

    def _on_tab_changed(self, _event=None):
        try:
            sel_id = self.notebook.select()
            if not sel_id:
                return
            sel_widget = self.root.nametowidget(sel_id)
            entry = self._scroll_map.get(sel_widget)
            if entry:
                cv, _sb, _inn, _iid, sync_fn = entry
                cv.yview_moveto(0)
                sync_fn()
        except Exception:
            pass

    # ---------------- Tab 1: Parallel Automation & Monitor ----------------
    def _build_parallel_tab(self):
        par_inner = self._make_scrollable_frame(self.tab_parallel)

        qbar = tk.Frame(par_inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        qbar.pack(fill="x", padx=2, pady=(8, 4))

        qrow_top = tk.Frame(qbar, bg=COLORS["surface"])
        qrow_top.pack(fill="x", padx=12, pady=(7, 3))

        lbl_dl = tk.Label(qrow_top, text=self.t("daily_label"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"))
        self._reg_text(lbl_dl, "daily_label").pack(side="left", padx=(0, 8))
        self.daily_badge = self._make_pill(qrow_top, self.t("daily_badge", 0, "400", 0, "400"), bg="#064e3b", fg="#6ee7b7")
        self.daily_badge.configure(justify="left")
        self.daily_badge.pack(side="left", padx=(0, 10))

        self.lbl_daily_hint = tk.Label(qrow_top, text=self.t("daily_hint"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self._reg_text(self.lbl_daily_hint, "daily_hint").pack(side="right")

        qrow_ctrl = tk.Frame(qbar, bg=COLORS["surface"])
        qrow_ctrl.pack(fill="x", padx=12, pady=(2, 7))

        self.qctrl_inputs = tk.Frame(qrow_ctrl, bg=COLORS["surface"])
        self.qctrl_inputs.grid(row=0, column=0, sticky="w")
        lbl_du = tk.Label(self.qctrl_inputs, text=self.t("daily_uploads"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self._reg_text(lbl_du, "daily_uploads").pack(side="left", padx=(0, 3))
        self.var_max_uploads_day = tk.StringVar(value="400")
        ttk.Spinbox(self.qctrl_inputs, from_=0, to=100000, textvariable=self.var_max_uploads_day, width=7).pack(side="left", padx=(0, 10))

        lbl_de = tk.Label(self.qctrl_inputs, text=self.t("daily_episodes"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self._reg_text(lbl_de, "daily_episodes").pack(side="left", padx=(0, 3))
        self.var_max_eps_day = tk.StringVar(value="400")
        ttk.Spinbox(self.qctrl_inputs, from_=0, to=100000, textvariable=self.var_max_eps_day, width=7).pack(side="left")

        self.qctrl_btns = tk.Frame(qrow_ctrl, bg=COLORS["surface"])
        self.qctrl_btns.grid(row=0, column=1, sticky="w", padx=(10, 0))
        b_sd = self._make_btn(self.qctrl_btns, self.t("btn_save_daily"), self._cmd_save_daily_limits, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=3, font_size=8)
        self._reg_text(b_sd, "btn_save_daily").pack(side="left", padx=(0, 6))
        b_rd = self._make_btn(self.qctrl_btns, self.t("btn_reset_daily"), self._cmd_reset_daily_usage, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8)
        self._reg_text(b_rd, "btn_reset_daily").pack(side="left")

        self.cards_frame = tk.Frame(par_inner, bg=COLORS["bg"])
        self.cards_frame.pack(fill="x", padx=2, pady=(2, 6))
        self.cards_frame.grid_columnconfigure(0, weight=1, uniform="cols")
        self.cards_frame.grid_columnconfigure(1, weight=1, uniform="cols")

        self._build_archive_card(self.cards_frame)
        self._build_watcher_card(self.cards_frame)
        self._build_arabseed_card(self.cards_frame)
        self._build_oscar_card(self.cards_frame)
        self._build_log_panel(par_inner)

    def _build_archive_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=0, column=0, sticky="nsew", padx=(0, 5), pady=2)
        self.arch_card = card

        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tl = tk.Label(ch, text=self.t("arch_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 11, "bold"))
        self._reg_text(tl, "arch_title").pack(side="left")
        self.arch_state_badge = self._make_pill(ch, self.t("badge_stopped"))
        self.arch_state_badge.pack(side="right")

        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        self._reg_text(tk.Label(opt, text=self.t("lbl_category"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_category").grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_cat = tk.StringVar(value="all")
        ttk.Combobox(opt, textvariable=self.var_arch_cat, values=["all", "series", "movies"], state="readonly", width=13).grid(row=0, column=1, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_limit"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_limit").grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_limit = tk.StringVar(value="0")
        ttk.Entry(opt, textvariable=self.var_arch_limit, width=8).grid(row=0, column=3, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_concurrency"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_concurrency").grid(row=0, column=4, sticky="w", padx=(0, 4), pady=3)
        self.var_arch_conc = tk.StringVar(value="16")
        arch_conc_sb = ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_arch_conc, width=4)
        arch_conc_sb.grid(row=0, column=5, sticky="w", pady=3)
        arch_conc_sb.bind("<Return>", lambda _e: self._cmd_save_worker_threads("archive"))
        self.btn_arch_save_conc = self._make_btn(opt, self.t("btn_save_threads"), lambda: self._cmd_save_worker_threads("archive"), bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=7, pad_y=2, font_size=8)
        self._reg_text(self.btn_arch_save_conc, "btn_save_threads").grid(row=0, column=6, sticky="w", padx=(6, 0), pady=3)

        self.arch_chk_row = tk.Frame(card, bg=COLORS["surface"])
        self.arch_chk_row.pack(fill="x", padx=12, pady=(2, 6))
        self.var_arch_skip = tk.BooleanVar(value=True)
        self.var_arch_del = tk.BooleanVar(value=True)
        chk1 = self._reg_text(ttk.Checkbutton(self.arch_chk_row, text=self.t("chk_skip_proc"), variable=self.var_arch_skip), "chk_skip_proc")
        chk2 = self._reg_text(ttk.Checkbutton(self.arch_chk_row, text=self.t("chk_del_local"), variable=self.var_arch_del), "chk_del_local")
        self._arch_chk_widgets = [chk1, chk2]
        chk1.grid(row=0, column=0, sticky="w", padx=(0, 12))
        chk2.grid(row=0, column=1, sticky="w")

        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_arch_start = self._make_btn(btns, self.t("btn_arch_start"), self._cmd_arch_start, bg=COLORS["accent"], hover=COLORS["accent_hover"])
        self._reg_text(self.btn_arch_start, "btn_arch_start").pack(side="left", padx=(0, 6))
        self.btn_arch_pause = self._make_btn(btns, self.t("btn_arch_pause"), self._cmd_arch_pause_toggle, bg=COLORS["warn"], fg="#111827", hover="#d97706")
        self.btn_arch_pause.pack(side="left", padx=(0, 6))
        self.btn_arch_stop = self._make_btn(btns, self.t("btn_arch_stop"), self._cmd_arch_stop, bg="#7f1d1d", hover="#991b1b")
        self._reg_text(self.btn_arch_stop, "btn_arch_stop").pack(side="left")

        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.arch_stage_pills = {}
        for idx in range(1, 7):
            p = self._make_pill(stages, self.t("stage_%d" % idx), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.configure(padx=6)
            p.pack(side="left", padx=(0, 3))
            self.arch_stage_pills[idx] = p

        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.arch_title_lbl = tk.Label(pbox, text=self.t("arch_idle_title"), bg=COLORS["surface_alt"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"), anchor="w", justify="left")
        self.arch_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.arch_stage_lbl = tk.Label(pbox, text="—", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.arch_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.arch_progress = ttk.Progressbar(pbox, style="Archive.Horizontal.TProgressbar", maximum=100, value=0)
        self.arch_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.arch_meta_lbl = tk.Label(pbox, text=self.t("arch_meta", 0.0, "", "", 0, 0, 0, 0), bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.arch_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_watcher_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=0, column=1, sticky="nsew", padx=(5, 0), pady=2)
        self.watch_card = card

        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tl = tk.Label(ch, text=self.t("watch_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 11, "bold"))
        self._reg_text(tl, "watch_title").pack(side="left")
        self.watch_state_badge = self._make_pill(ch, self.t("badge_stopped"))
        self.watch_state_badge.pack(side="right")

        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        self._reg_text(tk.Label(opt, text=self.t("lbl_interval"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_interval").grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_watch_interval = tk.StringVar(value="10")
        ttk.Spinbox(opt, from_=1, to=180, textvariable=self.var_watch_interval, width=5).grid(row=0, column=1, sticky="w", padx=(0, 8), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_concurrency"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_concurrency").grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_watch_conc = tk.StringVar(value="16")
        watch_conc_sb = ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_watch_conc, width=4)
        watch_conc_sb.grid(row=0, column=3, sticky="w", padx=(0, 6), pady=3)
        watch_conc_sb.bind("<Return>", lambda _e: self._cmd_save_worker_threads("watcher"))
        self.btn_watch_save_conc = self._make_btn(opt, self.t("btn_save_threads"), lambda: self._cmd_save_worker_threads("watcher"), bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=7, pad_y=2, font_size=8)
        self._reg_text(self.btn_watch_save_conc, "btn_save_threads").grid(row=0, column=4, sticky="w", padx=(0, 10), pady=3)

        self.var_watch_del = tk.BooleanVar(value=True)
        self._reg_text(ttk.Checkbutton(opt, text=self.t("chk_del_local_short"), variable=self.var_watch_del), "chk_del_local_short").grid(row=0, column=5, sticky="w", pady=3)

        src_row = tk.Frame(card, bg=COLORS["surface"])
        src_row.pack(fill="x", padx=12, pady=(0, 4))
        self._reg_text(tk.Label(src_row, text=self.t("lbl_watch_sources"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_watch_sources").pack(side="left", padx=(0, 6))
        self.var_watch_dd = tk.BooleanVar(value=True)
        self.var_watch_asd = tk.BooleanVar(value=True)
        self.var_watch_osc = tk.BooleanVar(value=True)
        self._reg_text(ttk.Checkbutton(src_row, text=self.t("chk_watch_dd"), variable=self.var_watch_dd, command=self._cmd_save_watch_sources), "chk_watch_dd").pack(side="left", padx=(0, 8))
        self._reg_text(ttk.Checkbutton(src_row, text=self.t("chk_watch_asd"), variable=self.var_watch_asd, command=self._cmd_save_watch_sources), "chk_watch_asd").pack(side="left", padx=(0, 8))
        self._reg_text(ttk.Checkbutton(src_row, text=self.t("chk_watch_osc"), variable=self.var_watch_osc, command=self._cmd_save_watch_sources), "chk_watch_osc").pack(side="left")

        kw = tk.Frame(card, bg=COLORS["surface"])
        kw.pack(fill="x", padx=12, pady=(2, 6))
        kw.grid_columnconfigure(1, weight=1)
        kw.grid_columnconfigure(3, weight=1)
        self._reg_text(tk.Label(kw, text=self.t("lbl_filter"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_filter").grid(row=0, column=0, sticky="w", padx=(0, 4))
        self.var_watch_filter = tk.StringVar(value="")
        ttk.Entry(kw, textvariable=self.var_watch_filter).grid(row=0, column=1, sticky="ew", padx=(0, 10))
        self._reg_text(tk.Label(kw, text=self.t("lbl_exclude"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_exclude").grid(row=0, column=2, sticky="w", padx=(0, 4))
        self.var_watch_exclude = tk.StringVar(value="")
        ttk.Entry(kw, textvariable=self.var_watch_exclude).grid(row=0, column=3, sticky="ew")

        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_watch_start = self._make_btn(btns, self.t("btn_watch_start"), self._cmd_watch_start, bg=COLORS["ok"], fg="#041c13", hover="#059669")
        self._reg_text(self.btn_watch_start, "btn_watch_start").pack(side="left", padx=(0, 6))
        self.btn_watch_now = self._make_btn(btns, self.t("btn_watch_now"), self._cmd_watch_now, bg=COLORS["info"], hover="#2563eb")
        self._reg_text(self.btn_watch_now, "btn_watch_now").pack(side="left", padx=(0, 6))
        self.btn_watch_stop = self._make_btn(btns, self.t("btn_watch_stop"), self._cmd_watch_stop, bg="#7f1d1d", hover="#991b1b")
        self._reg_text(self.btn_watch_stop, "btn_watch_stop").pack(side="left")

        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.watch_stage_pills = {}
        for idx in range(1, 7):
            p = self._make_pill(stages, self.t("stage_%d" % idx), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.configure(padx=6)
            p.pack(side="left", padx=(0, 3))
            self.watch_stage_pills[idx] = p

        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.watch_title_lbl = tk.Label(pbox, text=self.t("watch_idle_off"), bg=COLORS["surface_alt"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"), anchor="w", justify="left")
        self.watch_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.watch_stage_lbl = tk.Label(pbox, text=self.t("watch_no_next", "—", ""), bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.watch_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.watch_progress = ttk.Progressbar(pbox, style="Watcher.Horizontal.TProgressbar", maximum=100, value=0)
        self.watch_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.watch_meta_lbl = tk.Label(pbox, text=self.t("watch_meta", 0.0, "", "", 0, 0, 0, 0), bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.watch_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_arabseed_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=1, column=0, columnspan=1, sticky="nsew", padx=(0, 5), pady=(6, 2))
        self.asd_card = card

        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tl = tk.Label(ch, text=self.t("asd_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 11, "bold"))
        self._reg_text(tl, "asd_title").pack(side="left")
        self.asd_state_badge = self._make_pill(ch, self.t("badge_stopped"))
        self.asd_state_badge.pack(side="right")

        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        self._reg_text(tk.Label(opt, text=self.t("lbl_category"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_category").grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_asd_cat = tk.StringVar(value="arabseed-movies-series")
        ttk.Combobox(
            opt,
            textvariable=self.var_asd_cat,
            values=[
                "arabseed-movies-series",
                "arabseed-all",
                "arabseed-films",
                "arabseed-series",
                "arabseed-foreign-movies",
                "arabseed-arabic-movies",
                "arabseed-indian-movies",
                "arabseed-asian-movies",
                "arabseed-turkish-movies",
                "arabseed-cartoon-movies",
                "arabseed-anime-movies",
                "arabseed-dubbed-movies",
                "arabseed-foreign-series",
                "arabseed-arabic-series",
                "arabseed-turkish-series",
                "arabseed-asian-series",
                "arabseed-indian-series",
                "arabseed-anime-series",
                "arabseed-ramadan",
                "arabseed-tv-shows",
                "arabseed-wrestling",
            ],
            state="readonly",
            width=25,
        ).grid(row=0, column=1, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_limit"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_limit").grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_asd_limit = tk.StringVar(value="0")
        ttk.Entry(opt, textvariable=self.var_asd_limit, width=8).grid(row=0, column=3, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_concurrency"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_concurrency").grid(row=0, column=4, sticky="w", padx=(0, 4), pady=3)
        self.var_asd_conc = tk.StringVar(value="16")
        asd_conc_sb = ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_asd_conc, width=4)
        asd_conc_sb.grid(row=0, column=5, sticky="w", pady=3)
        asd_conc_sb.bind("<Return>", lambda _e: self._cmd_save_worker_threads("arabseed"))
        self.btn_asd_save_conc = self._make_btn(opt, self.t("btn_save_threads"), lambda: self._cmd_save_worker_threads("arabseed"), bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=7, pad_y=2, font_size=8)
        self._reg_text(self.btn_asd_save_conc, "btn_save_threads").grid(row=0, column=6, sticky="w", padx=(6, 0), pady=3)

        self.asd_chk_row = tk.Frame(card, bg=COLORS["surface"])
        self.asd_chk_row.pack(fill="x", padx=12, pady=(2, 6))
        self.var_asd_skip = tk.BooleanVar(value=True)
        self.var_asd_del = tk.BooleanVar(value=True)
        self.var_asd_skip_cam = tk.BooleanVar(value=True)
        ac1 = self._reg_text(ttk.Checkbutton(self.asd_chk_row, text=self.t("chk_skip_proc"), variable=self.var_asd_skip), "chk_skip_proc")
        ac2 = self._reg_text(ttk.Checkbutton(self.asd_chk_row, text=self.t("chk_del_local"), variable=self.var_asd_del), "chk_del_local")
        ac3 = self._reg_text(ttk.Checkbutton(self.asd_chk_row, text=self.t("chk_skip_cam"), variable=self.var_asd_skip_cam), "chk_skip_cam")
        ac1.pack(side="left", padx=(0, 14))
        ac2.pack(side="left", padx=(0, 14))
        ac3.pack(side="left")

        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_asd_start = self._make_btn(btns, self.t("btn_asd_start"), self._cmd_asd_start, bg=COLORS["info"], hover="#2563eb")
        self._reg_text(self.btn_asd_start, "btn_asd_start").pack(side="left", padx=(0, 6))
        self.btn_asd_pause = self._make_btn(btns, self.t("btn_asd_pause"), self._cmd_asd_pause_toggle, bg=COLORS["warn"], fg="#111827", hover="#d97706")
        self.btn_asd_pause.pack(side="left", padx=(0, 6))
        self.btn_asd_stop = self._make_btn(btns, self.t("btn_asd_stop"), self._cmd_asd_stop, bg="#7f1d1d", hover="#991b1b")
        self._reg_text(self.btn_asd_stop, "btn_asd_stop").pack(side="left")

        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.asd_stage_pills = {}
        for idx in range(1, 7):
            p = self._make_pill(stages, self.t("stage_%d" % idx), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.configure(padx=6)
            p.pack(side="left", padx=(0, 3))
            self.asd_stage_pills[idx] = p

        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.asd_title_lbl = tk.Label(pbox, text=self.t("asd_idle_title"), bg=COLORS["surface_alt"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"), anchor="w", justify="left")
        self.asd_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.asd_stage_lbl = tk.Label(pbox, text="—", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.asd_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.asd_progress = ttk.Progressbar(pbox, style="Arabseed.Horizontal.TProgressbar", maximum=100, value=0)
        self.asd_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.asd_meta_lbl = tk.Label(pbox, text=self.t("arch_meta", 0.0, "", "", 0, 0, 0, 0), bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.asd_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_oscar_card(self, parent):
        card = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        card.grid(row=1, column=1, columnspan=1, sticky="nsew", padx=(5, 0), pady=(6, 2))
        self.osc_card = card

        ch = tk.Frame(card, bg=COLORS["surface"])
        ch.pack(fill="x", padx=12, pady=(10, 6))
        tl = tk.Label(ch, text=self.t("osc_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 11, "bold"))
        self._reg_text(tl, "osc_title").pack(side="left")
        self.osc_state_badge = self._make_pill(ch, self.t("badge_stopped"))
        self.osc_state_badge.pack(side="right")

        opt = tk.Frame(card, bg=COLORS["surface"])
        opt.pack(fill="x", padx=12, pady=4)

        self._reg_text(tk.Label(opt, text=self.t("lbl_category"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_category").grid(row=0, column=0, sticky="w", padx=(0, 4), pady=3)
        self.var_osc_cat = tk.StringVar(value="oscar-all")
        ttk.Combobox(
            opt,
            textvariable=self.var_osc_cat,
            values=[
                "oscar-all",
                "oscar-movies",
                "oscar-series",
                "oscar-short-dramas",
                "oscar-korean",
                "oscar-chinese",
                "oscar-western",
                "oscar-anime",
                "oscar-variety",
                "oscar-documentary",
            ],
            state="readonly",
            width=22,
        ).grid(row=0, column=1, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_limit"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_limit").grid(row=0, column=2, sticky="w", padx=(0, 4), pady=3)
        self.var_osc_limit = tk.StringVar(value="0")
        ttk.Entry(opt, textvariable=self.var_osc_limit, width=8).grid(row=0, column=3, sticky="w", padx=(0, 12), pady=3)

        self._reg_text(tk.Label(opt, text=self.t("lbl_concurrency"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_concurrency").grid(row=0, column=4, sticky="w", padx=(0, 4), pady=3)
        self.var_osc_conc = tk.StringVar(value="6")
        osc_conc_sb = ttk.Spinbox(opt, from_=1, to=32, textvariable=self.var_osc_conc, width=4)
        osc_conc_sb.grid(row=0, column=5, sticky="w", pady=3)
        osc_conc_sb.bind("<Return>", lambda _e: self._cmd_save_worker_threads("oscar"))
        self.btn_osc_save_conc = self._make_btn(opt, self.t("btn_save_threads"), lambda: self._cmd_save_worker_threads("oscar"), bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=7, pad_y=2, font_size=8)
        self._reg_text(self.btn_osc_save_conc, "btn_save_threads").grid(row=0, column=6, sticky="w", padx=(6, 0), pady=3)

        self.osc_chk_row = tk.Frame(card, bg=COLORS["surface"])
        self.osc_chk_row.pack(fill="x", padx=12, pady=(2, 6))
        self.var_osc_skip = tk.BooleanVar(value=True)
        self.var_osc_del = tk.BooleanVar(value=True)
        self.var_osc_skip_cam = tk.BooleanVar(value=True)
        oc1 = self._reg_text(ttk.Checkbutton(self.osc_chk_row, text=self.t("chk_skip_proc"), variable=self.var_osc_skip), "chk_skip_proc")
        oc2 = self._reg_text(ttk.Checkbutton(self.osc_chk_row, text=self.t("chk_del_local"), variable=self.var_osc_del), "chk_del_local")
        oc3 = self._reg_text(ttk.Checkbutton(self.osc_chk_row, text=self.t("chk_skip_cam"), variable=self.var_osc_skip_cam), "chk_skip_cam")
        oc1.pack(side="left", padx=(0, 14))
        oc2.pack(side="left", padx=(0, 14))
        oc3.pack(side="left")

        btns = tk.Frame(card, bg=COLORS["surface"])
        btns.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_osc_start = self._make_btn(btns, self.t("btn_osc_start"), self._cmd_osc_start, bg="#7c3aed", hover="#6d28d9")
        self._reg_text(self.btn_osc_start, "btn_osc_start").pack(side="left", padx=(0, 6))
        self.btn_osc_pause = self._make_btn(btns, self.t("btn_osc_pause"), self._cmd_osc_pause_toggle, bg=COLORS["warn"], fg="#111827", hover="#d97706")
        self.btn_osc_pause.pack(side="left", padx=(0, 6))
        self.btn_osc_stop = self._make_btn(btns, self.t("btn_osc_stop"), self._cmd_osc_stop, bg="#7f1d1d", hover="#991b1b")
        self._reg_text(self.btn_osc_stop, "btn_osc_stop").pack(side="left")

        stages = tk.Frame(card, bg=COLORS["surface"])
        stages.pack(fill="x", padx=12, pady=(2, 6))
        self.osc_stage_pills = {}
        for idx in range(1, 7):
            p = self._make_pill(stages, self.t("stage_%d" % idx), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            p.configure(padx=6)
            p.pack(side="left", padx=(0, 3))
            self.osc_stage_pills[idx] = p

        pbox = tk.Frame(card, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
        pbox.pack(fill="x", padx=12, pady=(2, 10))
        self.osc_title_lbl = tk.Label(pbox, text=self.t("osc_idle_title"), bg=COLORS["surface_alt"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"), anchor="w", justify="left")
        self.osc_title_lbl.pack(fill="x", padx=10, pady=(8, 2))
        self.osc_stage_lbl = tk.Label(pbox, text="—", bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.osc_stage_lbl.pack(fill="x", padx=10, pady=(0, 4))
        self.osc_progress = ttk.Progressbar(pbox, style="Oscar.Horizontal.TProgressbar", maximum=100, value=0)
        self.osc_progress.pack(fill="x", padx=10, pady=(0, 4))
        self.osc_meta_lbl = tk.Label(pbox, text=self.t("arch_meta", 0.0, "", "", 0, 0, 0, 0), bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w", justify="left")
        self.osc_meta_lbl.pack(fill="x", padx=10, pady=(0, 8))

    def _build_log_panel(self, parent):
        box = tk.Frame(parent, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        box.pack(fill="both", expand=True, padx=2, pady=(4, 4))

        bar = tk.Frame(box, bg=COLORS["surface"])
        bar.pack(fill="x", padx=12, pady=(8, 4))
        self._reg_text(tk.Label(bar, text=self.t("log_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold")), "log_title").pack(side="left", padx=(0, 12))

        self.filter_btns = {}
        for key, str_key in [("all", "flt_all"), ("archive", "flt_archive"), ("arabseed", "flt_arabseed"), ("oscar", "flt_oscar"), ("watcher", "flt_watcher"), ("err", "flt_err")]:
            b = self._make_btn(
                bar,
                self.t(str_key),
                lambda k=key: self._set_log_filter(k),
                bg=COLORS["purple"] if key == "all" else COLORS["dark_btn"],
                pad_x=10,
                pad_y=3,
                font_size=8,
            )
            b.pack(side="left", padx=3)
            self.filter_btns[key] = b

        b_clr = self._make_btn(bar, self.t("btn_clear_logs"), self._clear_logs, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8)
        self._reg_text(b_clr, "btn_clear_logs").pack(side="right")

        txt_wrap = tk.Frame(box, bg=COLORS["bg"])
        txt_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))

        self.log_text = tk.Text(txt_wrap, bg="#05070e", fg=COLORS["text"], font=(MONO_FONT, 9), height=10, wrap="word", relief="flat", bd=0, state="disabled", padx=8, pady=6)
        sb = ttk.Scrollbar(txt_wrap, orient="vertical", command=self.log_text.yview)
        self.log_text.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.log_text.pack(side="left", fill="both", expand=True)

        self.log_text.tag_configure("archive", foreground="#fda4af")
        self.log_text.tag_configure("arabseed", foreground="#38bdf8")
        self.log_text.tag_configure("oscar", foreground="#c4b5fd")
        self.log_text.tag_configure("watcher", foreground="#6ee7b7")
        self.log_text.tag_configure("system", foreground="#93c5fd")
        self.log_text.tag_configure("warn", foreground="#fcd34d")
        self.log_text.tag_configure("err", foreground="#f87171")
        self.log_text.tag_configure("ok", foreground="#34d399")
        self.log_text.tag_configure("ts", foreground="#64748b")

    # ---------------- Tab 2: Sync & Dedupe ----------------
    def _build_sync_tab(self):
        self.sync_kpi_wrap = tk.Frame(self.tab_sync, bg=COLORS["bg"])
        self.sync_kpi_wrap.pack(fill="x", padx=2, pady=(10, 6))
        self.sync_kpis = {}
        self._sync_kpi_cards = []
        s_kpis = [
            ("vidaraVideos", "sync_kpi_vidara", COLORS["info"]),
            ("voeVideos", "sync_kpi_voe", "#38bdf8"),
            ("voeMirrorQueueTotal", "sync_kpi_voe_q", COLORS["warn"]),
            ("aflamSeries", "sync_kpi_af_series", COLORS["accent"]),
            ("aflamEpisodes", "sync_kpi_af_eps", COLORS["ok"]),
            ("missingOnAflamFound", "sync_kpi_missing", COLORS["warn"]),
            ("aflamDuplicatesFound", "sync_kpi_af_dup", COLORS["err"]),
            ("vidaraDuplicatesFound", "sync_kpi_vid_dup", COLORS["purple"]),
        ]
        for col, (key, str_key, color) in enumerate(s_kpis):
            c = tk.Frame(self.sync_kpi_wrap, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            self._reg_text(tk.Label(c, text=self.t(str_key), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8)), str_key).pack(pady=(6, 1))
            val = tk.Label(c, text="0", bg=COLORS["surface"], fg=color, font=(UI_FONT, 13, "bold"))
            val.pack(pady=(0, 6))
            self.sync_kpis[key] = val
            self._sync_kpi_cards.append(c)
        self._reflow_grid(self.sync_kpi_wrap, self._sync_kpi_cards, 4, pad_x=3, pad_y=2)

        ctrl = tk.Frame(self.tab_sync, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        ctrl.pack(fill="x", padx=4, pady=6)

        self.sync_chk_frame = tk.Frame(ctrl, bg=COLORS["surface"])
        self.sync_chk_frame.pack(fill="x", padx=12, pady=(10, 6))
        self.var_sync_dedupe_aflam = tk.BooleanVar(value=True)
        self.var_sync_dedupe_vidara = tk.BooleanVar(value=False)
        self.var_sync_publish_missing = tk.BooleanVar(value=True)
        self.var_sync_auto_start = tk.BooleanVar(value=True)
        self.var_sync_vidara_voe = tk.BooleanVar(value=True)
        sc1 = self._reg_text(ttk.Checkbutton(self.sync_chk_frame, text=self.t("sync_chk_af"), variable=self.var_sync_dedupe_aflam, command=self._cmd_save_sync_config), "sync_chk_af")
        sc2 = self._reg_text(ttk.Checkbutton(self.sync_chk_frame, text=self.t("sync_chk_vid"), variable=self.var_sync_dedupe_vidara, command=self._cmd_save_sync_config), "sync_chk_vid")
        sc3 = self._reg_text(ttk.Checkbutton(self.sync_chk_frame, text=self.t("sync_chk_pub"), variable=self.var_sync_publish_missing, command=self._cmd_save_sync_config), "sync_chk_pub")
        sc4 = self._reg_text(ttk.Checkbutton(self.sync_chk_frame, text=self.t("sync_chk_auto"), variable=self.var_sync_auto_start, command=self._cmd_save_sync_config), "sync_chk_auto")
        sc5 = self._reg_text(ttk.Checkbutton(self.sync_chk_frame, text=self.t("sync_chk_voe"), variable=self.var_sync_vidara_voe, command=self._cmd_save_sync_config), "sync_chk_voe")
        self._sync_chk_widgets = [sc1, sc2, sc3, sc4, sc5]
        self._reflow_grid(self.sync_chk_frame, self._sync_chk_widgets, 3, pad_x=6, pad_y=2, sticky="w")

        btn_row = tk.Frame(ctrl, bg=COLORS["surface"])
        btn_row.pack(fill="x", padx=12, pady=(2, 8))
        self.btn_sync_check = self._make_btn(btn_row, self.t("btn_sync_check"), lambda: self._cmd_run_sync(True), bg=COLORS["info"], hover="#2563eb", pad_x=14, pad_y=6)
        self._reg_text(self.btn_sync_check, "btn_sync_check").pack(side="left", padx=(0, 8))
        self.btn_sync_run = self._make_btn(btn_row, self.t("btn_sync_run"), lambda: self._cmd_run_sync(False), bg=COLORS["accent"], hover=COLORS["accent_hover"], pad_x=14, pad_y=6)
        self._reg_text(self.btn_sync_run, "btn_sync_run").pack(side="left", padx=(0, 8))
        self.btn_sync_voe_now = self._make_btn(btn_row, self.t("btn_sync_voe_now"), self._cmd_sync_voe_only, bg="#0284c7", hover="#0369a1", pad_x=12, pad_y=6)
        self._reg_text(self.btn_sync_voe_now, "btn_sync_voe_now").pack(side="left", padx=(0, 8))
        self.btn_sync_stop = self._make_btn(btn_row, self.t("btn_sync_stop"), self._cmd_stop_sync, bg="#7f1d1d", hover="#991b1b", pad_x=12, pad_y=6)
        self.btn_sync_stop.configure(state="disabled")
        self._reg_text(self.btn_sync_stop, "btn_sync_stop").pack(side="left")

        self.sync_status_lbl = tk.Label(ctrl, text=self.t("sync_idle_lbl"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 9), anchor="w")
        self._reg_text(self.sync_status_lbl, "sync_idle_lbl").pack(fill="x", padx=12, pady=(0, 4))
        self.sync_progress = ttk.Progressbar(ctrl, style="Watcher.Horizontal.TProgressbar", maximum=100, value=0)
        self.sync_progress.pack(fill="x", padx=12, pady=(0, 10))

        box = tk.Frame(self.tab_sync, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        box.pack(fill="both", expand=True, padx=4, pady=(2, 4))
        self._reg_text(tk.Label(box, text=self.t("sync_tree_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold"), anchor="w"), "sync_tree_title").pack(fill="x", padx=12, pady=(8, 4))

        tv_wrap = tk.Frame(box, bg=COLORS["surface"])
        tv_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))
        cols = ("kind", "title", "detail", "action")
        self.sync_tree = ttk.Treeview(tv_wrap, columns=cols, show="headings")
        for col, hkey in [("kind", "col_kind"), ("title", "col_title"), ("detail", "col_detail"), ("action", "col_action")]:
            self.sync_tree.heading(col, text=self.t(hkey))
            self._reg_heading(self.sync_tree, col, hkey)
        self.sync_tree.column("kind", width=130, minwidth=70, anchor="center")
        self.sync_tree.column("title", width=250, minwidth=100, anchor="w")
        self.sync_tree.column("detail", width=470, minwidth=140, anchor="w")
        self.sync_tree.column("action", width=170, minwidth=80, anchor="center")
        self._bind_proportional_tree(self.sync_tree, [
            ("kind", 0.14, 70),
            ("title", 0.25, 100),
            ("detail", 0.44, 140),
            ("action", 0.17, 80),
        ])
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
        if hasattr(self, "btn_sync_voe_now"):
            self.btn_sync_voe_now.configure(state="disabled" if is_running else "normal")
        self.btn_sync_stop.configure(state="normal" if is_running else "disabled")
        cfg = st.get("config") or {}
        if not self.sync_cfg_hydrated and cfg:
            self.sync_cfg_hydrated = True
            self.var_sync_dedupe_aflam.set(bool(cfg.get("dedupeAflam", True)))
            self.var_sync_dedupe_vidara.set(bool(cfg.get("dedupeVidara", False)))
            self.var_sync_publish_missing.set(bool(cfg.get("publishMissingFromVidara", True)))
            self.var_sync_auto_start.set(bool(cfg.get("autoSyncOnStart", True)))
            self.var_sync_vidara_voe.set(bool(cfg.get("syncVidaraVoe", True)))
        pr = st.get("progress") or {}
        if pr:
            self.sync_progress.configure(value=max(0.0, min(100.0, float(pr.get("percent") or 0))))
            if pr.get("label") and (is_running or self.lang == "ar"):
                self.sync_status_lbl.configure(text=shape_arabic_for_tk(str(pr.get("label"))))
        rep = st.get("lastReport") or {}
        summary = rep.get("summary") or {}
        if summary:
            for k, lbl in self.sync_kpis.items():
                lbl.configure(text=str(summary.get(k, 0)))
            for row in self.sync_tree.get_children():
                self.sync_tree.delete(row)
            kind_map = {
                "aflam-dup": self.t("kind_af_dup"),
                "aflam-ep-dup": self.t("kind_af_ep_dup"),
                "vidara-dup": self.t("kind_vid_dup"),
                "missing": self.t("kind_missing"),
                "missing-voe": self.t("kind_missing_voe"),
            }
            for it in (rep.get("items") or []):
                self.sync_tree.insert("", "end", values=(
                    kind_map.get(it.get("kind"), it.get("kind") or ""),
                    shape_arabic_for_tk(it.get("title") or ""),
                    shape_arabic_for_tk(it.get("detail") or ""),
                    shape_arabic_for_tk(it.get("action") or ""),
                ))

    def _cmd_save_sync_config(self):
        self.bridge.send_cmd("saveSyncConfig", {
            "dedupeAflam": bool(self.var_sync_dedupe_aflam.get()),
            "dedupeVidara": bool(self.var_sync_dedupe_vidara.get()),
            "publishMissingFromVidara": bool(self.var_sync_publish_missing.get()),
            "autoSyncOnStart": bool(self.var_sync_auto_start.get()),
            "syncVidaraVoe": bool(self.var_sync_vidara_voe.get()),
        })

    def _cmd_run_sync(self, dry_run=True):
        if not dry_run:
            if not messagebox.askyesno(self.t("dlg_sync_t"), self.t("dlg_sync_m")):
                return
        self._toast(self.t("toast_sync_checking" if dry_run else "toast_sync_running"), COLORS["info"])
        params = {
            "dryRun": bool(dry_run),
            "dedupeAflam": bool(self.var_sync_dedupe_aflam.get()),
            "dedupeVidara": bool(self.var_sync_dedupe_vidara.get()),
            "publishMissingFromVidara": bool(self.var_sync_publish_missing.get()),
            "syncVidaraVoe": bool(self.var_sync_vidara_voe.get()),
        }

        def _done(resp):
            if not resp.get("ok"):
                self._toast("✕ " + str(resp.get("error")), COLORS["err"])
                return
            d = resp.get("data") or {}
            s = d.get("summary") or {}
            if d.get("ok"):
                if dry_run:
                    self._toast(
                        self.t(
                            "toast_sync_dry_ok",
                            int(s.get("aflamDuplicatesFound", 0)) + int(s.get("vidaraDuplicatesFound", 0)),
                            int(s.get("missingOnAflamFound", 0)),
                            int(s.get("missingOnVoeFound", 0)),
                        ),
                        COLORS["ok"],
                    )
                else:
                    self._toast(
                        self.t(
                            "toast_sync_run_ok",
                            int(s.get("aflamDuplicatesDeleted", 0)) + int(s.get("vidaraDuplicatesDeleted", 0)),
                            int(s.get("missingPublished", 0)),
                            int(s.get("voeLinkedOnAflam", 0)),
                            int(s.get("voeMirrorQueueTotal", s.get("voeMirrorQueued", 0))),
                        ),
                        COLORS["ok"],
                    )
                    self._cmd_refresh_db_info()
                    self._cmd_refresh_history()
            else:
                self._toast("⚠ " + str(d.get("error") or "Sync failed"), COLORS["warn"])

        self.bridge.send_cmd("runSync", params, callback=_done)

    def _cmd_sync_voe_only(self):
        self._toast(self.t("toast_sync_voe_started"), COLORS["info"])
        params = {
            "dryRun": False,
            "dedupeAflam": False,
            "dedupeVidara": False,
            "publishMissingFromVidara": False,
            "syncVidaraVoe": True,
        }

        def _done(resp):
            if not resp.get("ok"):
                self._toast("✕ " + str(resp.get("error")), COLORS["err"])
                return
            d = resp.get("data") or {}
            s = d.get("summary") or {}
            if d.get("ok"):
                self._toast(
                    self.t(
                        "toast_sync_run_ok",
                        0,
                        int(s.get("missingPublished", 0)),
                        int(s.get("voeLinkedOnAflam", 0)),
                        int(s.get("voeMirrorQueueTotal", s.get("voeMirrorQueued", 0))),
                    ),
                    COLORS["ok"],
                )
            else:
                self._toast("⚠ " + str(d.get("error") or "Sync failed"), COLORS["warn"])

        self.bridge.send_cmd("runSync", params, callback=_done)

    def _cmd_stop_sync(self):
        self.bridge.send_cmd("stopSync", callback=lambda r: self._on_simple_result(r, self.t("toast_sync_stopped")))

    # ---------------- Tab 3: Statistics & Readiness ----------------
    def _build_stats_tab(self):
        stats_inner = self._make_scrollable_frame(self.tab_stats)

        self.stats_kpi_wrap = tk.Frame(stats_inner, bg=COLORS["bg"])
        self.stats_kpi_wrap.pack(fill="x", padx=2, pady=(10, 6))
        self.kpi_labels = {}
        self._stats_kpi_cards = []
        kpi_defs = [
            ("worksCompleted", "st_kpi_done", COLORS["ok"]),
            ("episodesUploaded", "st_kpi_vid", COLORS["info"]),
            ("episodesPublished", "st_kpi_pub", COLORS["accent"]),
            ("bytesFreed", "st_kpi_freed", COLORS["purple"]),
            ("processedCount", "st_kpi_proc", COLORS["warn"]),
            ("skipFail", "st_kpi_sf", COLORS["muted"]),
        ]
        for col, (key, str_key, color) in enumerate(kpi_defs):
            self.stats_kpi_wrap.grid_columnconfigure(col, weight=1, uniform="kpis")
            c = tk.Frame(self.stats_kpi_wrap, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            c.grid(row=0, column=col, sticky="nsew", padx=3, pady=2)
            self._reg_text(tk.Label(c, text=self.t(str_key), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8)), str_key).pack(pady=(8, 2))
            val = tk.Label(c, text="0", bg=COLORS["surface"], fg=color, font=(UI_FONT, 14, "bold"))
            val.pack(pady=(0, 8))
            self.kpi_labels[key] = val
            self._stats_kpi_cards.append(c)

        sys_box = tk.Frame(stats_inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        sys_box.pack(fill="x", padx=4, pady=(4, 2))
        self._reg_text(
            tk.Label(sys_box, text=self.t("sys_res_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold")),
            "sys_res_title",
        ).pack(anchor="w", padx=12, pady=(8, 6))

        sys_grid = tk.Frame(sys_box, bg=COLORS["surface"])
        sys_grid.pack(fill="x", padx=12, pady=(0, 10))
        sys_grid.grid_columnconfigure(1, weight=1)

        self._bar_last_state = {}

        # Row 0: CPU
        self._reg_text(
            tk.Label(sys_grid, text=self.t("sys_cpu_lbl"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 9, "bold"), width=18, anchor="w"),
            "sys_cpu_lbl",
        ).grid(row=0, column=0, sticky="w", pady=3)
        self.sys_cpu_canvas = tk.Canvas(sys_grid, height=12, bg=COLORS["surface_alt"], highlightthickness=0)
        self.sys_cpu_canvas.grid(row=0, column=1, sticky="ew", padx=(6, 10), pady=3)
        self.sys_cpu_bar_rect = self.sys_cpu_canvas.create_rectangle(0, 0, 0, 12, fill="#10b981", width=0)
        self.sys_cpu_canvas.bind("<Configure>", lambda _e: self._redraw_canvas_bar(self.sys_cpu_canvas, self.sys_cpu_bar_rect))
        self.sys_cpu_val_lbl = tk.Label(sys_grid, text="—", bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 8, "bold"), width=28, anchor="w")
        self.sys_cpu_val_lbl.grid(row=0, column=2, sticky="w", pady=3)

        # Row 1: RAM
        self._reg_text(
            tk.Label(sys_grid, text=self.t("sys_ram_lbl"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 9, "bold"), width=18, anchor="w"),
            "sys_ram_lbl",
        ).grid(row=1, column=0, sticky="w", pady=3)
        self.sys_ram_canvas = tk.Canvas(sys_grid, height=12, bg=COLORS["surface_alt"], highlightthickness=0)
        self.sys_ram_canvas.grid(row=1, column=1, sticky="ew", padx=(6, 10), pady=3)
        self.sys_ram_bar_rect = self.sys_ram_canvas.create_rectangle(0, 0, 0, 12, fill="#10b981", width=0)
        self.sys_ram_canvas.bind("<Configure>", lambda _e: self._redraw_canvas_bar(self.sys_ram_canvas, self.sys_ram_bar_rect))
        self.sys_ram_val_lbl = tk.Label(sys_grid, text="—", bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 8, "bold"), width=28, anchor="w")
        self.sys_ram_val_lbl.grid(row=1, column=2, sticky="w", pady=3)

        # Row 2: Disk
        self._reg_text(
            tk.Label(sys_grid, text=self.t("sys_disk_lbl"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 9, "bold"), width=18, anchor="w"),
            "sys_disk_lbl",
        ).grid(row=2, column=0, sticky="w", pady=3)
        self.sys_disk_val_lbl = tk.Label(sys_grid, text="—", bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 8, "bold"), anchor="w")
        self.sys_disk_val_lbl.grid(row=2, column=1, columnspan=2, sticky="w", padx=(6, 0), pady=3)

        rd_box = tk.Frame(stats_inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        rd_box.pack(fill="x", padx=4, pady=6)

        rd_hdr = tk.Frame(rd_box, bg=COLORS["surface"])
        rd_hdr.pack(fill="x", padx=12, pady=(8, 4))
        self._reg_text(tk.Label(rd_hdr, text=self.t("rd_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold")), "rd_title").pack(side="left")
        self.btn_rd_check = self._make_btn(rd_hdr, self.t("btn_rd_check"), self._cmd_check_readiness, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(self.btn_rd_check, "btn_rd_check").pack(side="right")

        self.rd_grid = tk.Frame(rd_box, bg=COLORS["surface"])
        self.rd_grid.pack(fill="x", padx=12, pady=(2, 10))
        self.rd_labels = {}
        self._rd_cells = []
        rd_items = [
            ("deepDrama", "deep-drama.net"),
            ("vidara", "Vidara API"),
            ("aflam", "aflam.fun (Health + Auth)"),
            ("ffmpeg", "ffmpeg"),
            ("ytdlp", "yt-dlp (fallback)"),
            ("aflamSeo", "SEO (Meta + robots + Sitemaps)"),
        ]
        for idx, (key, title) in enumerate(rd_items):
            r = idx // 3
            c = idx % 3
            self.rd_grid.grid_columnconfigure(c, weight=1, uniform="rd")
            cell = tk.Frame(self.rd_grid, bg=COLORS["surface_alt"], highlightthickness=1, highlightbackground=COLORS["border"])
            cell.grid(row=r, column=c, sticky="nsew", padx=4, pady=3)
            tk.Label(cell, text=title, bg=COLORS["surface_alt"], fg=COLORS["muted"], font=(UI_FONT, 8, "bold"), anchor="w").pack(fill="x", padx=8, pady=(5, 1))
            lbl = tk.Label(cell, text=self.t("rd_unchecked"), bg=COLORS["surface_alt"], fg=COLORS["text"], font=(UI_FONT, 8), anchor="w")
            lbl.pack(fill="x", padx=8, pady=(0, 5))
            self.rd_labels[key] = lbl
            self._rd_cells.append(cell)

        hist_box = tk.Frame(stats_inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        hist_box.pack(fill="both", expand=True, padx=4, pady=(2, 4))

        hh = tk.Frame(hist_box, bg=COLORS["surface"])
        hh.pack(fill="x", padx=12, pady=(8, 4))
        self._reg_text(tk.Label(hh, text=self.t("hist_title"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold")), "hist_title").pack(side="left")
        b_rp = self._make_btn(hh, self.t("btn_reset_proc"), self._cmd_reset_processed, bg="#7f1d1d", hover="#991b1b", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(b_rp, "btn_reset_proc").pack(side="right", padx=(6, 0))
        b_rh = self._make_btn(hh, self.t("btn_refresh_hist"), self._cmd_refresh_history, bg=COLORS["dark_btn"], pad_x=10, pad_y=4, font_size=8)
        self._reg_text(b_rh, "btn_refresh_hist").pack(side="right")

        tv_wrap = tk.Frame(hist_box, bg=COLORS["surface"])
        tv_wrap.pack(fill="both", expand=True, padx=10, pady=(2, 10))
        cols = ("title", "ep", "cat", "url", "time")
        self.hist_tree = ttk.Treeview(tv_wrap, columns=cols, show="headings")
        for col, hkey in [("title", "col_title"), ("ep", "col_ep"), ("cat", "col_cat"), ("url", "col_url"), ("time", "col_time")]:
            self.hist_tree.heading(col, text=self.t(hkey))
            self._reg_heading(self.hist_tree, col, hkey)
        self.hist_tree.column("title", width=260, minwidth=100, anchor="w")
        self.hist_tree.column("ep", width=70, minwidth=50, anchor="center")
        self.hist_tree.column("cat", width=130, minwidth=70, anchor="center")
        self.hist_tree.column("url", width=360, minwidth=120, anchor="w")
        self.hist_tree.column("time", width=150, minwidth=85, anchor="center")
        self._bind_proportional_tree(self.hist_tree, [
            ("title", 0.28, 100),
            ("ep", 0.07, 50),
            ("cat", 0.14, 70),
            ("url", 0.35, 120),
            ("time", 0.16, 85),
        ])

        tv_sb = ttk.Scrollbar(tv_wrap, orient="vertical", command=self.hist_tree.yview)
        self.hist_tree.configure(yscrollcommand=tv_sb.set)
        tv_sb.pack(side="right", fill="y")
        self.hist_tree.pack(side="left", fill="both", expand=True)
        self.hist_tree.bind("<Double-1>", self._on_history_dblclick)

    # ---------------- Tab 4: Full Settings ----------------
    def _build_settings_tab(self):
        # Sticky save bar pinned outside scroll canvas so Save is ALWAYS visible
        save_bar = tk.Frame(self.tab_settings, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        save_bar.pack(side="bottom", fill="x", padx=6, pady=(4, 6))
        self.btn_save_settings = self._make_btn(save_bar, self.t("btn_save_settings"), self._cmd_save_settings, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=16, pad_y=7, font_size=10)
        self.btn_save_settings.configure(state="disabled")
        self._reg_text(self.btn_save_settings, "btn_save_settings").pack(side="left", padx=12, pady=8)
        self._reg_text(self._make_btn(save_bar, self.t("btn_reload_settings"), self._cmd_reload_settings, bg=COLORS["dark_btn"], pad_x=12, pad_y=7, font_size=9), "btn_reload_settings").pack(side="left", pady=8)
        self.settings_msg = tk.Label(save_bar, text=self.t("settings_loading"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 9, "bold"))
        self.settings_msg.pack(side="right", padx=14)

        inner = self._make_scrollable_frame(self.tab_settings)

        self.set_vars = {}
        self.secret_entries = {}

        def make_section(str_key):
            sec = tk.Frame(inner, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
            sec.pack(fill="x", padx=6, pady=5)
            self._reg_text(tk.Label(sec, text=self.t(str_key), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 10, "bold"), anchor="w"), str_key).pack(fill="x", padx=12, pady=(8, 4))
            grid = tk.Frame(sec, bg=COLORS["surface"])
            grid.pack(fill="x", padx=12, pady=(0, 10))
            grid.grid_columnconfigure(1, weight=1)
            return grid

        def add_entry(grid, row, str_key, key, default="", secret=False, on_enter=None):
            self._reg_text(tk.Label(grid, text=self.t(str_key), bg=COLORS["surface"], fg=COLORS["muted"], anchor="w"), str_key).grid(row=row, column=0, sticky="w", padx=(0, 10), pady=4)
            var = tk.StringVar(value=default)
            self.set_vars[key] = var
            ent = ttk.Entry(grid, textvariable=var, show="•" if secret else "")
            ent.grid(row=row, column=1, sticky="ew", pady=4)

            def _do_paste(w=ent):
                try:
                    clip = self.root.clipboard_get()
                except Exception:
                    return "break"
                try:
                    if w.selection_present():
                        w.delete("sel.first", "sel.last")
                except Exception:
                    pass
                w.insert("insert", clip)
                return "break"

            def _do_copy(w=ent):
                try:
                    if w.selection_present():
                        txt = w.selection_get()
                    else:
                        txt = w.get()
                    self.root.clipboard_clear()
                    self.root.clipboard_append(txt)
                except Exception:
                    pass
                return "break"

            def _do_select_all(w=ent):
                w.selection_range(0, "end")
                w.icursor("end")
                return "break"

            def _do_clear(w=ent):
                w.delete(0, "end")
                return "break"

            def _popup_menu(event, w=ent):
                try:
                    w.focus_set()
                    menu = tk.Menu(w, tearoff=0, bg=COLORS["surface_alt"], fg=COLORS["text"], activebackground=COLORS["accent"], activeforeground="#ffffff")
                    menu.add_command(label=self.t("ctx_paste"), command=lambda: _do_paste(w))
                    menu.add_command(label=self.t("ctx_copy"), command=lambda: _do_copy(w))
                    menu.add_command(label=self.t("ctx_select_all"), command=lambda: _do_select_all(w))
                    menu.add_separator()
                    menu.add_command(label=self.t("ctx_clear"), command=lambda: _do_clear(w))
                    menu.tk_popup(event.x_root, event.y_root)
                finally:
                    try:
                        menu.grab_release()
                    except Exception:
                        pass

            ent.bind("<Button-3>", _popup_menu)
            ent.bind("<Control-v>", lambda _e, w=ent: _do_paste(w))
            ent.bind("<Control-V>", lambda _e, w=ent: _do_paste(w))
            if on_enter is not None:
                ent.bind("<Return>", lambda _e: on_enter())

            if secret:
                self.secret_entries[key] = (ent, False)

                def _toggle(k=key):
                    e_widget, shown = self.secret_entries[k]
                    new_state = not shown
                    e_widget.configure(show="" if new_state else "•")
                    self.secret_entries[k] = (e_widget, new_state)

                tb = self._make_btn(grid, self.t("btn_show_hide"), _toggle, bg=COLORS["dark_btn"], pad_x=8, pad_y=3, font_size=8)
                self._reg_text(tb, "btn_show_hide").grid(row=row, column=2, padx=(6, 0), pady=4)
            return ent

        # Section 0: Database Continuity
        s0 = make_section("sec_db")
        self.db_info_path_lbl = tk.Label(s0, text=self.t("db_path_loading"), bg=COLORS["surface"], fg=COLORS["text"], font=(UI_FONT, 9, "bold"), anchor="w")
        self.db_info_path_lbl.grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 3))
        self.db_info_meta_lbl = tk.Label(s0, text=self.t("db_meta_loading"), bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="w")
        self.db_info_meta_lbl.grid(row=1, column=0, columnspan=3, sticky="w", pady=(0, 6))
        db_btns = tk.Frame(s0, bg=COLORS["surface"])
        db_btns.grid(row=2, column=0, columnspan=3, sticky="w", pady=(2, 2))
        self._reg_text(self._make_btn(db_btns, self.t("btn_switch_db"), self._cmd_switch_db, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8), "btn_switch_db").pack(side="left", padx=(0, 8))
        self._reg_text(self._make_btn(db_btns, self.t("btn_merge_db"), self._cmd_merge_db, bg=COLORS["purple"], hover="#7c3aed", pad_x=10, pad_y=4, font_size=8), "btn_merge_db").pack(side="left")

        # Section 1: Storage, Language & Download Defaults
        s1 = make_section("sec_storage")
        add_entry(s1, 0, "lbl_outdir", "outDir", SCRIPT_DIR)
        self._reg_text(self._make_btn(s1, self.t("btn_browse"), self._cmd_browse_outdir, bg=COLORS["dark_btn"], pad_x=10, pad_y=3, font_size=8), "btn_browse").grid(row=0, column=2, padx=(6, 0), pady=4)

        self._reg_text(tk.Label(s1, text=self.t("lbl_quality"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_quality").grid(row=1, column=0, sticky="w", pady=4)
        self.set_vars["quality"] = tk.StringVar(value="best")
        ttk.Combobox(s1, textvariable=self.set_vars["quality"], values=["best", "1080p", "720p", "480p"], state="readonly").grid(row=1, column=1, sticky="ew", pady=4)

        self._reg_text(tk.Label(s1, text=self.t("lbl_format"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_format").grid(row=2, column=0, sticky="w", pady=4)
        self.set_vars["format"] = tk.StringVar(value="auto")
        ttk.Combobox(s1, textvariable=self.set_vars["format"], values=["auto", "mp4", "ts"], state="readonly").grid(row=2, column=1, sticky="ew", pady=4)

        self._reg_text(tk.Label(s1, text=self.t("lbl_conc_hint"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_conc_hint").grid(row=3, column=0, sticky="w", pady=4)
        self.set_vars["concurrency"] = tk.StringVar(value="16")
        ttk.Spinbox(s1, from_=1, to=32, textvariable=self.set_vars["concurrency"]).grid(row=3, column=1, sticky="ew", pady=4)

        self._reg_text(tk.Label(s1, text=self.t("lbl_submode"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_submode").grid(row=4, column=0, sticky="w", pady=4)
        self.set_vars["subMode"] = tk.StringVar(value="soft")
        ttk.Combobox(s1, textvariable=self.set_vars["subMode"], values=["soft", "external", "none"], state="readonly").grid(row=4, column=1, sticky="ew", pady=4)

        self._reg_text(tk.Label(s1, text=self.t("lbl_sublangs"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_sublangs").grid(row=5, column=0, sticky="w", pady=4)
        self.set_vars["subLangs"] = tk.StringVar(value="ar,en")
        ttk.Combobox(s1, textvariable=self.set_vars["subLangs"], values=["ar,en", "ar", "en", "all"], state="readonly").grid(row=5, column=1, sticky="ew", pady=4)

        add_entry(s1, 6, "lbl_domains", "customDomains", "")

        self._reg_text(tk.Label(s1, text=self.t("lbl_ui_lang"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_ui_lang").grid(row=7, column=0, sticky="w", pady=4)
        self.set_vars["desktopLang"] = tk.StringVar(value=self.lang)
        lang_cb = ttk.Combobox(s1, textvariable=self.set_vars["desktopLang"], values=["en", "ar"], state="readonly")
        lang_cb.grid(row=7, column=1, sticky="ew", pady=4)
        lang_cb.bind("<<ComboboxSelected>>", self._on_lang_combo_change)

        sub_chk = tk.Frame(s1, bg=COLORS["surface"])
        sub_chk.grid(row=8, column=1, sticky="w", pady=(6, 2))
        self.set_vars["autoTranslateSubs"] = tk.BooleanVar(value=True)
        self.set_vars["cleanSubs"] = tk.BooleanVar(value=True)
        self._reg_text(ttk.Checkbutton(sub_chk, text=self.t("chk_auto_tr"), variable=self.set_vars["autoTranslateSubs"]), "chk_auto_tr").pack(side="left", padx=(0, 14))
        self._reg_text(ttk.Checkbutton(sub_chk, text=self.t("chk_clean_rtl"), variable=self.set_vars["cleanSubs"]), "chk_clean_rtl").pack(side="left")

        # Section 2: Vidara
        s2 = make_section("sec_vidara")
        add_entry(s2, 0, "lbl_vid_key", "vidaraApiKey", "", secret=True, on_enter=self._cmd_save_vidara)
        add_entry(s2, 1, "lbl_vid_base", "vidaraApiBase", "https://api.vidara.so/v1")
        add_entry(s2, 2, "lbl_vid_fld", "vidaraFolderId", "")
        v_row = tk.Frame(s2, bg=COLORS["surface"])
        v_row.grid(row=3, column=1, sticky="w", pady=(6, 2))
        self.btn_save_vidara = self._make_btn(v_row, self.t("btn_save_vid"), self._cmd_save_vidara, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(self.btn_save_vidara, "btn_save_vid").pack(side="left", padx=(0, 8))
        self._reg_text(self._make_btn(v_row, self.t("btn_test_vid"), self._cmd_test_vidara, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8), "btn_test_vid").pack(side="left")
        self.vidara_test_lbl = tk.Label(v_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self.vidara_test_lbl.pack(side="left", padx=10)

        # Section 2B: VOE.sx Auto-Failover
        s2b = make_section("sec_voe")
        add_entry(s2b, 0, "lbl_voe_key", "voeApiKey", "", secret=True, on_enter=self._cmd_save_voe)
        add_entry(s2b, 1, "lbl_voe_base", "voeApiBase", "https://voe.sx/api")
        add_entry(s2b, 2, "lbl_voe_fld", "voeFolderId", "")
        self._reg_text(tk.Label(s2b, text=self.t("lbl_upload_mode"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_upload_mode").grid(row=3, column=0, sticky="w", pady=4)
        self.set_vars["uploadHostMode"] = tk.StringVar(value="auto")
        ttk.Combobox(s2b, textvariable=self.set_vars["uploadHostMode"], values=["auto", "vidara", "voe"], state="readonly").grid(row=3, column=1, sticky="ew", pady=4)
        self.set_vars["autoMirrorVoeToVidara"] = tk.BooleanVar(value=True)
        self._reg_text(ttk.Checkbutton(s2b, text=self.t("chk_mirror_vidara"), variable=self.set_vars["autoMirrorVoeToVidara"]), "chk_mirror_vidara").grid(row=4, column=1, sticky="w", pady=(4, 2))
        self.set_vars["autoMirrorVidaraToVoe"] = tk.BooleanVar(value=True)
        self._reg_text(ttk.Checkbutton(s2b, text=self.t("chk_mirror_voe"), variable=self.set_vars["autoMirrorVidaraToVoe"]), "chk_mirror_voe").grid(row=5, column=1, sticky="w", pady=(2, 2))
        voe_row = tk.Frame(s2b, bg=COLORS["surface"])
        voe_row.grid(row=6, column=1, sticky="w", pady=(6, 2))
        self.btn_save_voe = self._make_btn(voe_row, self.t("btn_save_voe"), self._cmd_save_voe, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(self.btn_save_voe, "btn_save_voe").pack(side="left", padx=(0, 8))
        self._reg_text(self._make_btn(voe_row, self.t("btn_test_voe"), self._cmd_test_voe, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8), "btn_test_voe").pack(side="left")
        self.voe_test_lbl = tk.Label(voe_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self.voe_test_lbl.pack(side="left", padx=10)

        # Section 3: aflam.fun
        s3 = make_section("sec_aflam")
        add_entry(s3, 0, "lbl_af_url", "aflamSiteUrl", "https://aflam.fun")
        add_entry(s3, 1, "lbl_af_key", "aflamIngestKey", "", secret=True, on_enter=self._cmd_save_aflam)
        self._reg_text(tk.Label(s3, text=self.t("lbl_af_status"), bg=COLORS["surface"], fg=COLORS["muted"]), "lbl_af_status").grid(row=2, column=0, sticky="w", pady=4)
        self.set_vars["aflamStatus"] = tk.StringVar(value="published")
        ttk.Combobox(s3, textvariable=self.set_vars["aflamStatus"], values=["published", "draft"], state="readonly").grid(row=2, column=1, sticky="ew", pady=4)
        a_row = tk.Frame(s3, bg=COLORS["surface"])
        a_row.grid(row=3, column=1, sticky="w", pady=(6, 2))
        self.btn_save_aflam = self._make_btn(a_row, self.t("btn_save_af"), self._cmd_save_aflam, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(self.btn_save_aflam, "btn_save_af").pack(side="left", padx=(0, 8))
        self._reg_text(self._make_btn(a_row, self.t("btn_test_af"), self._cmd_test_aflam, bg=COLORS["info"], hover="#2563eb", pad_x=10, pad_y=4, font_size=8), "btn_test_af").pack(side="left")
        self.aflam_test_lbl = tk.Label(a_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self.aflam_test_lbl.pack(side="left", padx=10)

        # Section 4: Telegram
        s4 = make_section("sec_tg")
        add_entry(s4, 0, "lbl_tg_token", "telegramBotToken", "", secret=True, on_enter=self._cmd_save_telegram)
        add_entry(s4, 1, "lbl_tg_chat", "telegramChatId", "", on_enter=self._cmd_save_telegram)
        tg_row = tk.Frame(s4, bg=COLORS["surface"])
        tg_row.grid(row=2, column=1, sticky="w", pady=(6, 2))
        self.btn_save_tg = self._make_btn(tg_row, self.t("btn_save_tg"), self._cmd_save_telegram, bg=COLORS["ok"], fg="#041c13", hover="#059669", pad_x=10, pad_y=4, font_size=8)
        self._reg_text(self.btn_save_tg, "btn_save_tg").pack(side="left")
        self.tg_test_lbl = tk.Label(tg_row, text="", bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8))
        self.tg_test_lbl.pack(side="left", padx=10)

    def _on_lang_combo_change(self, _event=None):
        chosen = self.set_vars["desktopLang"].get()
        if chosen in ("en", "ar") and chosen != self.lang:
            self.lang = chosen
            self._apply_language()
            self.bridge.send_cmd("saveSettings", {"desktopLang": self.lang})
            self._toast(self.t("toast_lang_saved"), COLORS["ok"])

    # ---------------- Bottom Status Bar ----------------
    def _build_statusbar(self):
        bar = tk.Frame(self.root, bg=COLORS["surface"], highlightthickness=1, highlightbackground=COLORS["border"])
        bar.pack(fill="x", padx=10, pady=(0, 8))
        self.status_lbl = tk.Label(bar, text=self.t("status_init"), bg=COLORS["surface"], fg=COLORS["warn"], font=(UI_FONT, 8), anchor="w")
        self.status_lbl.pack(side="left", padx=10, pady=4)
        self.db_lbl = tk.Label(bar, text="database.json", bg=COLORS["surface"], fg=COLORS["muted"], font=(UI_FONT, 8), anchor="e")
        self.db_lbl.pack(side="right", padx=10, pady=4)

    def _toast(self, text, color=None):
        self.hdr_toast.configure(text=shape_arabic_for_tk(text), fg=color or COLORS["text"])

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
        self._schedule_bridge_restart("Bridge exited unexpectedly")

    def _schedule_bridge_restart(self, reason="Auto-restart"):
        if self.user_requested_stop or self.closing or self.bridge_restarting:
            return
        self.bridge_restarting = True
        self.settings_loaded = False
        self.config_hydrated = False
        try:
            self.btn_save_settings.configure(state="disabled")
            self.status_lbl.configure(text=self.t("status_restarting", reason), fg=COLORS["warn"])
            self._toast("⚠ %s — restarting in 3s..." % reason, COLORS["warn"])
            self._append_log_entry({
                "t": int(time.time() * 1000),
                "level": "warn",
                "source": "system",
                "message": "↻ %s — restarting backend engine & resuming..." % reason,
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
                    self._schedule_bridge_restart("Heartbeat: bridge down")
                else:
                    def _on_pong(resp):
                        if resp.get("ok"):
                            self.missed_pongs = 0
                    idle_sec = time.monotonic() - getattr(self.bridge, "last_rx_time", time.monotonic())
                    if idle_sec < 45.0:
                        # Backend is actively sending stdout traffic; reset counter and send ping without penalizing
                        self.missed_pongs = 0
                        self.bridge.send_cmd("ping", callback=_on_pong)
                    else:
                        self.missed_pongs += 1
                        if self.missed_pongs >= 4:
                            try:
                                self.bridge.intentional_stop = True
                                self.bridge.proc.kill()
                            except Exception:
                                pass
                            self._schedule_bridge_restart("Heartbeat timeout")
                        else:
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
        v_ok = "✓" if info.get("hasVidaraKey") else "✕"
        voe_ok = "✓" if info.get("hasVoeKey") else "✕"
        a_ok = "✓" if info.get("hasAflamKey") else "✕"
        self.db_lbl.configure(text="DB: %s (%s) | Works: %s | Vidara:%s VOE:%s aflam:%s" % (db_path, size_str, p_cnt, v_ok, voe_ok, a_ok))
        self.db_info_path_lbl.configure(text=self.t("db_path_fmt", db_path, size_str))
        self.db_info_meta_lbl.configure(text=self.t("db_meta_fmt", p_cnt, ep_cnt, v_ok, voe_ok, a_ok))

    def _on_bridge_ready(self, msg):
        self.missed_pongs = 0
        ver = msg.get("nodeVersion", "")
        self.status_lbl.configure(text=self.t("status_conn", ver), fg=COLORS["ok"])
        self._update_db_info_ui(msg)
        p_cnt = int(msg.get("processedCount") or 0)
        ep_cnt = int(msg.get("processedEpisodesCount") or 0)
        if p_cnt > 0:
            self._toast(self.t("toast_ready_cont", p_cnt, ep_cnt), COLORS["ok"])
        else:
            self._toast(self.t("toast_ready"), COLORS["ok"])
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
            title=self.t("btn_switch_db"),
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
        if active and not messagebox.askyesno(self.t("dlg_switch_db_t"), self.t("dlg_switch_db_m")):
            return
        self.settings_loaded = False
        self.config_hydrated = False
        self.sync_cfg_hydrated = False
        self.btn_save_settings.configure(state="disabled")
        self.log_entries.clear()
        self._set_log_filter(self.log_filter)
        self._toast("↻ Switching to %s ..." % chosen, COLORS["info"])
        self.bridge.stop()
        self.db_path = os.path.abspath(chosen)
        self.bridge = self._create_and_start_bridge(self.db_path, self.auto_resume)

    def _cmd_merge_db(self):
        chosen = filedialog.askopenfilename(
            title=self.t("btn_merge_db"),
            initialdir=os.path.dirname(self.db_path) if self.db_path else SCRIPT_DIR,
            filetypes=[("JSON Database", "*.json"), ("All Files", "*.*")],
        )
        if not chosen:
            return
        if not messagebox.askyesno(self.t("dlg_merge_db_t"), self.t("dlg_merge_db_m", chosen)):
            return

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                self._update_db_info_ui(d)
                if d.get("state"):
                    self._apply_state(d["state"])
                self._cmd_reload_settings()
                self._cmd_refresh_history()
                self.settings_msg.configure(text=self.t("settings_saved"), fg=COLORS["ok"])
                self._toast("✓ Merged database.json — total works: %s" % d.get("processedCount", 0), COLORS["ok"])
            else:
                self.settings_msg.configure(text="✕ " + str(resp.get("error")), fg=COLORS["err"])
                self._toast("✕ Merge failed: " + str(resp.get("error")), COLORS["err"])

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
                ev.get("arabseedWork"),
                ev.get("arabseedOverall"),
                ev.get("oscarWork"),
                ev.get("oscarOverall"),
            )
        elif etype == "autopilotLog" and ev.get("entry"):
            self._append_log_entry(ev["entry"])
        elif etype == "syncState" and ev.get("state"):
            self._apply_sync_state(ev["state"])
        elif etype == "syncProgress" and ev.get("progress"):
            pr = ev["progress"]
            self.sync_progress.configure(value=max(0.0, min(100.0, float(pr.get("percent") or 0))))
            if pr.get("label"):
                self.sync_status_lbl.configure(text=shape_arabic_for_tk(str(pr.get("label"))))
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

    def _apply_progress(self, arch_work, watch_work, arch_ov, watch_ov, next_check_at=0, asd_work=None, asd_ov=None, osc_work=None, osc_ov=None):
        if next_check_at is not None:
            self.watcher_next_check_at = float(next_check_at or 0)

        # Archive progress
        if arch_work:
            ep_str = ""
            if (arch_work.get("episodeTotal") or 0) > 1:
                ep_str = self.t_raw("ep_fmt", arch_work.get("episodeIndex") or 1, arch_work.get("episodeTotal") or 0)
            self.arch_title_lbl.configure(text=shape_arabic_for_tk((arch_work.get("title") or arch_work.get("url") or "") + ep_str))
            self.arch_stage_lbl.configure(text=shape_arabic_for_tk(self._stage_label_for_ui(arch_work.get("stage"), arch_work.get("stageLabel"))))
            self._set_stage_pills(self.arch_stage_pills, int(arch_work.get("stageIndex") or 0), arch_work.get("stage") or "")
            p = arch_work.get("progress") or {}
            pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
            self.arch_progress.configure(value=pct)
            sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
            eta = self.t_raw("eta_fmt", fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
            ov = arch_ov or self.state.get("archiveOverall") or {}
            q_cnt = self.state.get("archiveQueuedCount", 0)
            self.arch_meta_lbl.configure(text=self.t("arch_meta", pct, sp, eta, ov.get("doneWorks", 0), ov.get("skippedWorks", 0), ov.get("failedWorks", 0), q_cnt))
        else:
            self._set_stage_pills(self.arch_stage_pills, 0, "")
            self.arch_progress.configure(value=0)
            ov = arch_ov or self.state.get("archiveOverall") or {}
            q_cnt = self.state.get("archiveQueuedCount", 0)
            self.arch_title_lbl.configure(text=self.t("arch_idle_title"))
            self.arch_stage_lbl.configure(text="—")
            self.arch_meta_lbl.configure(text=self.t("arch_meta", 0.0, "", "", ov.get("doneWorks", 0), ov.get("skippedWorks", 0), ov.get("failedWorks", 0), q_cnt))

        # Watcher progress
        w_ov = watch_ov or self.state.get("watcherOverall") or {}
        wq_cnt = self.state.get("watcherQueuedCount", 0)
        if watch_work:
            ep_str = ""
            if (watch_work.get("episodeTotal") or 0) > 1:
                ep_str = self.t_raw("ep_fmt", watch_work.get("episodeIndex") or 1, watch_work.get("episodeTotal") or 0)
            self.watch_title_lbl.configure(text=shape_arabic_for_tk((watch_work.get("title") or watch_work.get("url") or "") + ep_str))
            self.watch_stage_lbl.configure(text=shape_arabic_for_tk(self._stage_label_for_ui(watch_work.get("stage"), watch_work.get("stageLabel"))))
            self._set_stage_pills(self.watch_stage_pills, int(watch_work.get("stageIndex") or 0), watch_work.get("stage") or "")
            p = watch_work.get("progress") or {}
            pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
            self.watch_progress.configure(value=pct)
            sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
            eta = self.t_raw("eta_fmt", fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
            self.watch_meta_lbl.configure(text=self.t("watch_meta", pct, sp, eta, w_ov.get("detectedCount", 0), w_ov.get("doneWorks", 0), w_ov.get("failedWorks", 0), wq_cnt))
        else:
            self._set_stage_pills(self.watch_stage_pills, 0, "")
            self.watch_progress.configure(value=0)
            w_enabled = bool(self.state.get("watcherEnabled"))
            self.watch_title_lbl.configure(text=self.t("watch_idle_on" if w_enabled else "watch_idle_off"))
            self.watch_meta_lbl.configure(text=self.t("watch_meta", 0.0, "", "", w_ov.get("detectedCount", 0), w_ov.get("doneWorks", 0), w_ov.get("failedWorks", 0), wq_cnt))
            self._update_watcher_countdown_label()

        # ArabSeed progress
        if hasattr(self, "asd_progress"):
            s_ov = asd_ov or self.state.get("arabseedOverall") or {}
            sq_cnt = self.state.get("arabseedQueuedCount", 0)
            if asd_work:
                ep_str = ""
                if (asd_work.get("episodeTotal") or 0) > 1:
                    ep_str = self.t_raw("ep_fmt", asd_work.get("episodeIndex") or 1, asd_work.get("episodeTotal") or 0)
                self.asd_title_lbl.configure(text=shape_arabic_for_tk((asd_work.get("title") or asd_work.get("url") or "") + ep_str))
                self.asd_stage_lbl.configure(text=shape_arabic_for_tk(self._stage_label_for_ui(asd_work.get("stage"), asd_work.get("stageLabel"))))
                self._set_stage_pills(self.asd_stage_pills, int(asd_work.get("stageIndex") or 0), asd_work.get("stage") or "")
                p = asd_work.get("progress") or {}
                pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
                self.asd_progress.configure(value=pct)
                sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
                eta = self.t_raw("eta_fmt", fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
                self.asd_meta_lbl.configure(text=self.t("arch_meta", pct, sp, eta, s_ov.get("doneWorks", 0), s_ov.get("skippedWorks", 0), s_ov.get("failedWorks", 0), sq_cnt))
            else:
                self._set_stage_pills(self.asd_stage_pills, 0, "")
                self.asd_progress.configure(value=0)
                self.asd_title_lbl.configure(text=self.t("asd_idle_title"))
                self.asd_stage_lbl.configure(text="—")
                self.asd_meta_lbl.configure(text=self.t("arch_meta", 0.0, "", "", s_ov.get("doneWorks", 0), s_ov.get("skippedWorks", 0), s_ov.get("failedWorks", 0), sq_cnt))

        # Oscar TV progress
        if hasattr(self, "osc_progress"):
            o_ov = osc_ov or self.state.get("oscarOverall") or {}
            oq_cnt = self.state.get("oscarQueuedCount", 0)
            if osc_work:
                ep_str = ""
                if (osc_work.get("episodeTotal") or 0) > 1:
                    ep_str = self.t_raw("ep_fmt", osc_work.get("episodeIndex") or 1, osc_work.get("episodeTotal") or 0)
                self.osc_title_lbl.configure(text=shape_arabic_for_tk((osc_work.get("title") or osc_work.get("url") or "") + ep_str))
                self.osc_stage_lbl.configure(text=shape_arabic_for_tk(self._stage_label_for_ui(osc_work.get("stage"), osc_work.get("stageLabel"))))
                self._set_stage_pills(self.osc_stage_pills, int(osc_work.get("stageIndex") or 0), osc_work.get("stage") or "")
                p = osc_work.get("progress") or {}
                pct = max(0.0, min(100.0, float(p.get("percent") or 0)))
                self.osc_progress.configure(value=pct)
                sp = (" | %s/s" % fmt_bytes(p.get("speed"))) if (p.get("speed") or 0) > 0 else ""
                eta = self.t_raw("eta_fmt", fmt_duration(p.get("eta"))) if (p.get("eta") or 0) > 0 else ""
                self.osc_meta_lbl.configure(text=self.t("arch_meta", pct, sp, eta, o_ov.get("doneWorks", 0), o_ov.get("skippedWorks", 0), o_ov.get("failedWorks", 0), oq_cnt))
            else:
                self._set_stage_pills(self.osc_stage_pills, 0, "")
                self.osc_progress.configure(value=0)
                self.osc_title_lbl.configure(text=self.t("osc_idle_title"))
                self.osc_stage_lbl.configure(text="—")
                self.osc_meta_lbl.configure(text=self.t("arch_meta", 0.0, "", "", o_ov.get("doneWorks", 0), o_ov.get("skippedWorks", 0), o_ov.get("failedWorks", 0), oq_cnt))

    def _apply_state(self, st):
        self.state = st or {}
        arch_on = bool(st.get("archiveRunning") or st.get("archiveWorkerActive"))
        arch_paused = bool(st.get("archivePaused"))
        asd_on = bool(st.get("arabseedRunning") or st.get("arabseedWorkerActive"))
        asd_paused = bool(st.get("arabseedPaused"))
        osc_on = bool(st.get("oscarRunning") or st.get("oscarWorkerActive"))
        osc_paused = bool(st.get("oscarPaused"))
        watch_on = bool(st.get("watcherEnabled") or st.get("watcherWorkerActive"))
        parallel_on = bool(st.get("parallelActive")) or (sum(1 for x in (arch_on, asd_on, watch_on) if x) >= 2)
        self.watcher_next_check_at = float(st.get("watcherNextCheckAt") or 0)

        if hasattr(self, "pill_asd"):
            if asd_on and asd_paused:
                self.pill_asd.configure(text=self.t("pill_asd_paused"), bg="#78350f", fg="#fde68a")
                self.asd_state_badge.configure(text=self.t("badge_paused"), bg="#78350f", fg="#fde68a")
            elif asd_on:
                self.pill_asd.configure(text=self.t("pill_asd_on"), bg="#1e3a8a", fg="#bfdbfe")
                self.asd_state_badge.configure(text=self.t("badge_running"), bg="#1e3a8a", fg="#bfdbfe")
            else:
                self.pill_asd.configure(text=self.t("pill_asd_off"), bg=COLORS["surface_alt"], fg=COLORS["muted"])
                self.asd_state_badge.configure(text=self.t("badge_stopped"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if hasattr(self, "pill_osc"):
            if osc_on and osc_paused:
                self.pill_osc.configure(text=self.t("pill_osc_paused"), bg="#78350f", fg="#fde68a")
                self.osc_state_badge.configure(text=self.t("badge_paused"), bg="#78350f", fg="#fde68a")
            elif osc_on:
                self.pill_osc.configure(text=self.t("pill_osc_on"), bg="#4c1d95", fg="#e9d5ff")
                self.osc_state_badge.configure(text=self.t("badge_running"), bg="#4c1d95", fg="#e9d5ff")
            else:
                self.pill_osc.configure(text=self.t("pill_osc_off"), bg=COLORS["surface_alt"], fg=COLORS["muted"])
                self.osc_state_badge.configure(text=self.t("badge_stopped"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if arch_on and arch_paused:
            self.pill_arch.configure(text=self.t("pill_arch_paused"), bg="#78350f", fg="#fde68a")
            self.arch_state_badge.configure(text=self.t("badge_paused"), bg="#78350f", fg="#fde68a")
        elif arch_on:
            self.pill_arch.configure(text=self.t("pill_arch_on"), bg="#881337", fg="#fecdd3")
            self.arch_state_badge.configure(text=self.t("badge_running"), bg="#881337", fg="#fecdd3")
        else:
            self.pill_arch.configure(text=self.t("pill_arch_off"), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            self.arch_state_badge.configure(text=self.t("badge_stopped"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if watch_on:
            checking = bool(st.get("watcherChecking"))
            self.pill_watch.configure(text=self.t("pill_watch_chk" if checking else "pill_watch_on"), bg="#064e3b", fg="#6ee7b7")
            self.watch_state_badge.configure(text=self.t("badge_checking" if checking else "badge_running"), bg="#064e3b", fg="#6ee7b7")
        else:
            self.pill_watch.configure(text=self.t("pill_watch_off"), bg=COLORS["surface_alt"], fg=COLORS["muted"])
            self.watch_state_badge.configure(text=self.t("badge_stopped"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        if parallel_on:
            self.pill_parallel.configure(text=self.t("pill_par_on"), bg="#4c1d95", fg="#ddd6fe")
        else:
            self.pill_parallel.configure(text=self.t("pill_par_off"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        should_stay_awake = bool(arch_on or asd_on or osc_on or watch_on)
        if should_stay_awake != self._awake_active:
            self._awake_active = should_stay_awake
            _set_windows_keep_awake(should_stay_awake)

        self.btn_arch_pause.configure(
            text=self.t("btn_arch_resume" if arch_paused else "btn_arch_pause"),
            state="normal" if arch_on else "disabled",
        )
        self.btn_arch_start.configure(state="disabled" if arch_on else "normal")
        self.btn_arch_stop.configure(state="normal" if arch_on else "disabled")
        if hasattr(self, "btn_asd_start"):
            self.btn_asd_pause.configure(
                text=self.t("btn_asd_resume" if asd_paused else "btn_asd_pause"),
                state="normal" if asd_on else "disabled",
            )
            self.btn_asd_start.configure(state="disabled" if asd_on else "normal")
            self.btn_asd_stop.configure(state="normal" if asd_on else "disabled")
        if hasattr(self, "btn_osc_start"):
            self.btn_osc_pause.configure(
                text=self.t("btn_osc_resume" if osc_paused else "btn_osc_pause"),
                state="normal" if osc_on else "disabled",
            )
            self.btn_osc_start.configure(state="disabled" if osc_on else "normal")
            self.btn_osc_stop.configure(state="normal" if osc_on else "disabled")
        self.btn_watch_start.configure(state="disabled" if watch_on else "normal")
        self.btn_watch_stop.configure(state="normal" if watch_on else "disabled")
        self.btn_watch_now.configure(state="disabled" if st.get("watcherChecking") else "normal")
        self.btn_start_both.configure(state="disabled" if (arch_on and watch_on) else "normal")
        self.btn_stop_all.configure(state="normal" if (arch_on or asd_on or osc_on or watch_on) else "disabled")

        proc_sig = (int(st.get("processedCount") or 0), int(st.get("processedEpisodesCount") or 0))
        if self._last_processed_sig is not None and proc_sig != self._last_processed_sig:
            self._cmd_refresh_db_info()
            self._cmd_refresh_history()
        self._last_processed_sig = proc_sig

        daily = st.get("daily") or {}
        if daily:
            u_max = int(daily.get("maxUploadsPerDay", 400))
            e_max = int(daily.get("maxEpisodesPerDay", 400))
            self._update_daily_badge_now(daily)
            if (u_max, e_max) != self._last_daily_limits:
                self._last_daily_limits = (u_max, e_max)
                self.var_max_uploads_day.set(str(u_max))
                self.var_max_eps_day.set(str(e_max))

        if hasattr(self, "sync_kpis") and "voeMirrorQueueTotal" in self.sync_kpis:
            self.sync_kpis["voeMirrorQueueTotal"].configure(text=str(int(st.get("voeMirrorQueuedCount") or 0)))

        cfg = st.get("config") or {}
        if not self.config_hydrated and cfg:
            self.config_hydrated = True
            a_cfg = cfg.get("archive") or {}
            w_cfg = cfg.get("watcher") or {}
            raw_arch_cat = str(a_cfg.get("category") or "all")
            self.var_arch_cat.set(raw_arch_cat if raw_arch_cat in ("all", "series", "movies") else "all")
            self.var_arch_limit.set(str(a_cfg.get("limit", 0)))
            self.var_arch_conc.set(str(a_cfg.get("concurrency", 16)))
            self.var_arch_skip.set(bool(a_cfg.get("skipProcessed", True)))
            self.var_arch_del.set(bool(a_cfg.get("deleteLocalAfterVerify", True)))
            self.var_watch_interval.set(str(w_cfg.get("intervalMinutes", 10)))
            self.var_watch_conc.set(str(w_cfg.get("concurrency", 16)))
            self.var_watch_filter.set(", ".join(w_cfg.get("filterKeywords") or []))
            self.var_watch_exclude.set(", ".join(w_cfg.get("excludeKeywords") or []))
            self.var_watch_del.set(bool(w_cfg.get("deleteLocalAfterVerify", True)))
            if hasattr(self, "var_watch_dd"):
                self.var_watch_dd.set(bool(w_cfg.get("monitorDeepDrama", True)))
                self.var_watch_asd.set(bool(w_cfg.get("monitorArabSeed", True)))
                self.var_watch_osc.set(bool(w_cfg.get("monitorOscar", True)))
            s_cfg = cfg.get("arabseed") or {}
            if hasattr(self, "var_asd_cat"):
                self.var_asd_cat.set(str(s_cfg.get("category") or "arabseed-movies-series"))
                self.var_asd_limit.set(str(s_cfg.get("limit", 0)))
                self.var_asd_conc.set(str(s_cfg.get("concurrency", 16)))
                self.var_asd_skip.set(bool(s_cfg.get("skipProcessed", True)))
                self.var_asd_del.set(bool(s_cfg.get("deleteLocalAfterVerify", True)))
                self.var_asd_skip_cam.set(bool(s_cfg.get("skipCam", True)))
            o_cfg = cfg.get("oscar") or {}
            if hasattr(self, "var_osc_cat"):
                self.var_osc_cat.set(str(o_cfg.get("category") or "oscar-all"))
                self.var_osc_limit.set(str(o_cfg.get("limit", 0)))
                self.var_osc_conc.set(str(o_cfg.get("concurrency", 6)))
                self.var_osc_skip.set(bool(o_cfg.get("skipProcessed", True)))
                self.var_osc_del.set(bool(o_cfg.get("deleteLocalAfterVerify", True)))
                self.var_osc_skip_cam.set(bool(o_cfg.get("skipCam", True)))

        ap_stats = st.get("stats") or {}
        self.kpi_labels["worksCompleted"].configure(text=str(ap_stats.get("worksCompleted", 0)))
        self.kpi_labels["episodesUploaded"].configure(text=str(ap_stats.get("episodesUploaded", 0)))
        self.kpi_labels["episodesPublished"].configure(text=str(ap_stats.get("episodesPublished", 0)))
        self.kpi_labels["bytesFreed"].configure(text=fmt_bytes(ap_stats.get("bytesFreed", 0)))
        self.kpi_labels["processedCount"].configure(text=str(st.get("processedCount", 0)))
        self.kpi_labels["skipFail"].configure(text="%d / %d" % (ap_stats.get("worksSkipped", 0), ap_stats.get("worksFailed", 0)))

        self._apply_progress(
            st.get("archiveWork"),
            st.get("watcherWork"),
            st.get("archiveOverall"),
            st.get("watcherOverall"),
            st.get("watcherNextCheckAt", 0),
            st.get("arabseedWork"),
            st.get("arabseedOverall"),
            st.get("oscarWork"),
            st.get("oscarOverall"),
        )

        if not self.log_entries and st.get("logs"):
            for entry in st.get("logs") or []:
                self._append_log_entry(entry)

    def _update_watcher_countdown_label(self):
        if self.state.get("watcherWork"):
            return
        w_cfg = (self.state.get("config") or {}).get("watcher") or {}
        last_str = fmt_timestamp(w_cfg.get("lastChecked"))
        if self.state.get("watcherChecking"):
            self.watch_stage_lbl.configure(text=self.t("watch_checking_now", last_str))
            return
        if self.state.get("watcherEnabled") and self.watcher_next_check_at > 0:
            rem_sec = max(0, int((self.watcher_next_check_at - time.time() * 1000) / 1000))
            self.watch_stage_lbl.configure(text=self.t("watch_next_check", fmt_duration(rem_sec), last_str))
        else:
            err = w_cfg.get("lastError")
            extra = ("  |  ⚠ %s" % err) if err else ""
            self.watch_stage_lbl.configure(text=self.t("watch_no_next", last_str, extra))

    def _update_daily_badge_now(self, daily=None):
        d = daily if isinstance(daily, dict) else (self.state.get("daily") or {})
        if not d:
            return
        u_val = int(d.get("uploads") or 0)
        voe_val = int(d.get("voeUploads") or 0)
        e_val = int(d.get("episodes") or 0)
        u_max = int(d.get("maxUploadsPerDay", 400))
        e_max = int(d.get("maxEpisodesPerDay", 400))
        u_max_s = str(u_max) if u_max > 0 else "∞"
        e_max_s = str(e_max) if e_max > 0 else "∞"
        reached = bool(d.get("limitReached"))
        voe_active = bool(d.get("voeFallbackActive"))
        if reached:
            resume_at_ms = float(d.get("resumeAt") or d.get("resetAt") or 0)
            if resume_at_ms > 0:
                rem_sec = max(0, int((resume_at_ms - time.time() * 1000) / 1000))
                target_utc = time.strftime("%H:%M UTC", time.gmtime(resume_at_ms / 1000.0))
            else:
                rem_sec = max(0, int(d.get("resumeInSec") or 0))
                target_utc = "00:00 UTC"
            cd_str = fmt_duration(rem_sec)
            txt = self.t("daily_badge_limit", u_val, u_max_s, e_val, e_max_s, cd_str, target_utc)
            bg_c, fg_c = "#78350f", "#fde68a"
        elif voe_active:
            txt = self.t("daily_badge_voe", u_val, u_max_s, voe_val, e_val, e_max_s)
            bg_c, fg_c = "#1e3a8a", "#93c5fd"
        else:
            txt = self.t("daily_badge", u_val, u_max_s, e_val, e_max_s)
            bg_c, fg_c = "#064e3b", "#6ee7b7"
        mirror_q = int(self.state.get("vidaraMirrorQueuedCount") or 0)
        if mirror_q > 0:
            txt = txt + self.t("mirror_suffix", mirror_q)
        voe_q = int(self.state.get("voeMirrorQueuedCount") or 0)
        if voe_q > 0:
            txt = txt + self.t("mirror_voe_suffix", voe_q)
        self.daily_badge.configure(text=txt, bg=bg_c, fg=fg_c)

    def _tick_countdown(self):
        try:
            self._update_watcher_countdown_label()
            if (self.state.get("daily") or {}).get("limitReached"):
                self._update_daily_badge_now()
        except Exception:
            pass
        finally:
            if not self.closing:
                self.root.after(1000, self._tick_countdown)

    def _set_canvas_bar(self, canvas, rect_id, pct, fill_color):
        pct_c = max(0.0, min(100.0, float(pct)))
        self._bar_last_state[canvas] = (pct_c, fill_color)
        cw = canvas.winfo_width()
        if cw <= 1:
            cw = 260
        w = max(0, min(cw, int(cw * (pct_c / 100.0))))
        canvas.coords(rect_id, 0, 0, w, 12)
        canvas.itemconfigure(rect_id, fill=fill_color)

    def _redraw_canvas_bar(self, canvas, rect_id):
        state = self._bar_last_state.get(canvas)
        if not state:
            return
        pct_c, fill_color = state
        cw = canvas.winfo_width()
        if cw <= 1:
            return
        w = max(0, min(cw, int(cw * (pct_c / 100.0))))
        canvas.coords(rect_id, 0, 0, w, 12)
        canvas.itemconfigure(rect_id, fill=fill_color)

    def _update_resources_now(self):
        cpu = get_cpu_info()
        cpu_pct = float(cpu.get("percent") or 0.0)
        cores = int(cpu.get("cores") or 1)
        load1 = cpu.get("load1")
        cpu_bg, cpu_fg, cpu_bar = _usage_colors(cpu_pct)
        self.cpu_lbl.configure(text=self.t("cpu_pill", cpu_pct), bg=cpu_bg, fg=cpu_fg)

        used_mb, total_mb = get_memory_info()
        ram_pct = (used_mb / total_mb * 100.0) if total_mb > 0 else 0.0
        if total_mb > 0:
            ram_bg, ram_fg, ram_bar = _usage_colors(ram_pct)
            self.ram_lbl.configure(
                text=self.t("ram_pill", int(used_mb), int(total_mb), ram_pct),
                bg=ram_bg,
                fg=ram_fg,
            )
        else:
            ram_bar = "#10b981"
            self.ram_lbl.configure(text=self.t("ram_pill_na"), bg=COLORS["surface_alt"], fg=COLORS["muted"])

        free_gb = get_disk_free_gb(self.current_out_dir)
        if free_gb < 1.0:
            disk_bg, disk_fg = "#7f1d1d", "#fca5a5"
        elif free_gb < 3.0:
            disk_bg, disk_fg = "#78350f", "#fde68a"
        else:
            disk_bg, disk_fg = COLORS["surface_alt"], COLORS["muted"]
        self.disk_lbl.configure(text=self.t("disk_pill", free_gb), bg=disk_bg, fg=disk_fg)

        if hasattr(self, "sys_cpu_canvas"):
            load_extra = (" · load %.2f" % load1) if load1 is not None else ""
            self._set_canvas_bar(self.sys_cpu_canvas, self.sys_cpu_bar_rect, cpu_pct, cpu_bar)
            self.sys_cpu_val_lbl.configure(text=self.t("sys_cpu_val", cpu_pct, cores, load_extra), fg=cpu_fg)

            self._set_canvas_bar(self.sys_ram_canvas, self.sys_ram_bar_rect, ram_pct, ram_bar)
            if total_mb > 0:
                self.sys_ram_val_lbl.configure(
                    text=self.t("sys_ram_val", int(used_mb), int(total_mb), ram_pct),
                    fg=ram_fg,
                )
            else:
                self.sys_ram_val_lbl.configure(text="—", fg=COLORS["muted"])

            self.sys_disk_val_lbl.configure(text=self.t("sys_disk_val", free_gb), fg=disk_fg if free_gb < 3.0 else COLORS["text"])

    def _tick_resources(self):
        try:
            self._update_resources_now()
        except Exception:
            pass
        finally:
            if not self.closing:
                self.root.after(2000, self._tick_resources)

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
        tag = src if src in ("archive", "arabseed", "oscar", "watcher", "system") else "system"
        if lvl == "err":
            tag = "err"
        elif lvl == "warn":
            tag = "warn"
        elif "✓" in msg or "✓" in msg:
            tag = "ok"
        if ts:
            self.log_text.insert("end", "[%s] " % ts, "ts")
        self.log_text.insert("end", shape_arabic_for_tk(msg) + "\n", tag)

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
            callback=lambda r: self._on_simple_result(r, self.t("toast_saved_daily", dl["maxUploadsPerDay"], dl["maxEpisodesPerDay"])),
        )

    def _cmd_save_worker_threads(self, worker):
        mapping = {
            "archive": (self.var_arch_conc, "worker_archive"),
            "watcher": (self.var_watch_conc, "worker_watcher"),
            "arabseed": (self.var_asd_conc, "worker_arabseed"),
            "oscar": (self.var_osc_conc, "worker_oscar"),
        }
        entry = mapping.get(worker)
        if not entry:
            return
        var, lbl_key = entry
        try:
            conc = max(1, min(32, int(str(var.get()).strip() or "16")))
        except ValueError:
            conc = 16
        var.set(str(conc))
        self.bridge.send_cmd(
            "saveAutopilotConfig",
            {worker: {"concurrency": conc}},
            callback=lambda r: self._on_simple_result(r, self.t("toast_saved_threads", self.t_raw(lbl_key), conc)),
        )

    def _cmd_reset_daily_usage(self):
        if not messagebox.askyesno(self.t("dlg_reset_daily_t"), self.t("dlg_reset_daily_m")):
            return
        self.bridge.send_cmd("resetDailyUsage", callback=lambda r: self._on_simple_result(r, self.t("toast_reset_daily")))

    def _get_archive_opts(self):
        try:
            limit = max(0, int(self.var_arch_limit.get().strip() or "0"))
        except ValueError:
            limit = 0
        try:
            conc = max(1, min(32, int(self.var_arch_conc.get().strip() or "16")))
        except ValueError:
            conc = 16
        opts = {
            "category": self.var_arch_cat.get() or "all",
            "limit": limit,
            "concurrency": conc,
            "skipProcessed": bool(self.var_arch_skip.get()),
            "deleteLocalAfterVerify": bool(self.var_arch_del.get()),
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
        opts = {
            "intervalMinutes": interval,
            "concurrency": conc,
            "filterKeywords": self.var_watch_filter.get().strip(),
            "excludeKeywords": self.var_watch_exclude.get().strip(),
            "deleteLocalAfterVerify": bool(self.var_watch_del.get()),
            "monitorDeepDrama": bool(self.var_watch_dd.get()),
            "monitorArabSeed": bool(self.var_watch_asd.get()),
            "monitorOscar": bool(self.var_watch_osc.get()),
            "skipCam": True,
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
        self._toast(self.t("toast_starting_both"), COLORS["purple"])
        self.bridge.send_cmd(
            "startBoth",
            {"archive": self._get_archive_opts(), "watcher": self._get_watcher_opts()},
            callback=lambda r: self._toast(
                self.t("toast_started_both") if r.get("ok") else ("✕ " + str(r.get("error"))),
                COLORS["ok"] if r.get("ok") else COLORS["err"],
            ),
        )

    def _cmd_stop_all(self):
        self._toast(self.t("toast_stopping_all"), COLORS["warn"])
        self.bridge.send_cmd(
            "stopAll",
            callback=lambda r: self._toast(
                self.t("toast_stopped_all") if r.get("ok") else ("✕ " + str(r.get("error"))),
                COLORS["warn"] if r.get("ok") else COLORS["err"],
            ),
        )

    def _cmd_arch_start(self):
        self.bridge.send_cmd("startArchive", self._get_archive_opts(), callback=lambda r: self._on_simple_result(r, self.t("toast_arch_started")))

    def _cmd_arch_pause_toggle(self):
        cmd = "resumeArchive" if self.state.get("archivePaused") else "pauseArchive"
        self.bridge.send_cmd(cmd, callback=lambda r: self._on_simple_result(r, self.t("toast_arch_paused")))

    def _get_arabseed_opts(self):
        try:
            limit = max(0, int(self.var_asd_limit.get().strip() or "0"))
        except ValueError:
            limit = 0
        try:
            conc = max(1, min(32, int(self.var_asd_conc.get().strip() or "16")))
        except ValueError:
            conc = 16
        opts = {
            "category": self.var_asd_cat.get() or "arabseed-movies-series",
            "limit": limit,
            "concurrency": conc,
            "skipProcessed": bool(self.var_asd_skip.get()),
            "deleteLocalAfterVerify": bool(self.var_asd_del.get()),
            "skipCam": bool(self.var_asd_skip_cam.get()),
        }
        if self.settings_loaded:
            opts["quality"] = self.set_vars["quality"].get() or "best"
            opts["format"] = self.set_vars["format"].get() or "auto"
            opts["subMode"] = self.set_vars["subMode"].get() or "soft"
            opts["subLangs"] = self.set_vars["subLangs"].get() or "ar,en"
            opts["autoTranslateSubs"] = bool(self.set_vars["autoTranslateSubs"].get())
        return opts

    def _cmd_asd_start(self):
        self.bridge.send_cmd("startArabseed", self._get_arabseed_opts(), callback=lambda r: self._on_simple_result(r, self.t("toast_asd_started")))

    def _cmd_asd_pause_toggle(self):
        cmd = "resumeArabseed" if self.state.get("arabseedPaused") else "pauseArabseed"
        self.bridge.send_cmd(cmd, callback=lambda r: self._on_simple_result(r, self.t("toast_asd_paused")))

    def _cmd_asd_stop(self):
        self.bridge.send_cmd("stopArabseed", callback=lambda r: self._on_simple_result(r, self.t("toast_asd_stopped")))

    def _get_oscar_opts(self):
        try:
            limit = max(0, int(self.var_osc_limit.get().strip() or "0"))
        except ValueError:
            limit = 0
        try:
            conc = max(1, min(32, int(self.var_osc_conc.get().strip() or "6")))
        except ValueError:
            conc = 16
        return {
            "category": self.var_osc_cat.get() or "oscar-all",
            "limit": limit,
            "concurrency": conc,
            "skipProcessed": bool(self.var_osc_skip.get()),
            "deleteLocalAfterVerify": bool(self.var_osc_del.get()),
            "skipCam": bool(self.var_osc_skip_cam.get()),
            "subMode": "none",
        }

    def _cmd_osc_start(self):
        self.bridge.send_cmd("startOscar", self._get_oscar_opts(), callback=lambda r: self._on_simple_result(r, self.t("toast_osc_started")))

    def _cmd_osc_pause_toggle(self):
        cmd = "resumeOscar" if self.state.get("oscarPaused") else "pauseOscar"
        self.bridge.send_cmd(cmd, callback=lambda r: self._on_simple_result(r, self.t("toast_osc_paused")))

    def _cmd_osc_stop(self):
        self.bridge.send_cmd("stopOscar", callback=lambda r: self._on_simple_result(r, self.t("toast_osc_stopped")))

    def _cmd_arch_stop(self):
        self.bridge.send_cmd("stopArchive", callback=lambda r: self._on_simple_result(r, self.t("toast_arch_stopped")))

    def _cmd_save_watch_sources(self):
        payload = {
            "watcher": {
                "monitorDeepDrama": bool(self.var_watch_dd.get()),
                "monitorArabSeed": bool(self.var_watch_asd.get()),
                "monitorOscar": bool(self.var_watch_osc.get()),
            }
        }
        self.bridge.send_cmd(
            "saveAutopilotConfig",
            payload,
            callback=lambda r: self._on_simple_result(r, self.t("toast_watch_sources_saved")),
        )

    def _cmd_watch_start(self):
        self.bridge.send_cmd("startWatcher", self._get_watcher_opts(), callback=lambda r: self._on_simple_result(r, self.t("toast_watch_started")))

    def _cmd_watch_now(self):
        self._toast(self.t("toast_watch_checking"), COLORS["info"])
        self.bridge.send_cmd("checkWatcherNow", self._get_watcher_opts(), callback=lambda r: self._on_watch_check_result(r))

    def _cmd_watch_stop(self):
        self.bridge.send_cmd("stopWatcher", callback=lambda r: self._on_simple_result(r, self.t("toast_watch_stopped")))

    def _on_simple_result(self, resp, ok_msg):
        if resp.get("ok"):
            data = resp.get("data") or {}
            if isinstance(data, dict) and data.get("ok") is False:
                self._toast("⚠ " + str(data.get("error") or "Error"), COLORS["warn"])
            else:
                self._toast("✓ " + ok_msg, COLORS["ok"])
        else:
            self._toast("✕ " + str(resp.get("error")), COLORS["err"])

    def _on_watch_check_result(self, resp):
        if not resp.get("ok"):
            self._toast("✕ " + str(resp.get("error")), COLORS["err"])
            return
        d = resp.get("data") or {}
        if d.get("ok"):
            self._toast(self.t("toast_watch_checked", d.get("added", 0)), COLORS["ok"])
        else:
            self._toast("⚠ " + str(d.get("error") or "Error"), COLORS["warn"])

    # ---------------- Commands: Readiness & Stats ----------------
    def _cmd_header_check(self):
        self.notebook.select(self.tab_stats)
        self._cmd_check_readiness()

    def _cmd_clean_disk(self):
        self._toast(self.t("rd_checking"), COLORS["warn"])

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                mb = str(d.get("freedMB", 0))
                dirs = int(d.get("removedDirs", 0))
                tmps = int(d.get("removedTmpDirs", 0))
                self._toast(self.t("toast_disk_cleaned", mb, dirs, tmps), COLORS["ok"])
                try:
                    self._update_resources()
                except Exception:
                    pass
            else:
                self._toast("✕ " + str(resp.get("error"))[:80], COLORS["err"])

        self.bridge.send_cmd("cleanupDisk", {}, callback=_done)

    def _cmd_check_readiness(self):
        self.btn_rd_check.configure(state="disabled")
        self._toast(self.t("toast_checking_rd"), COLORS["info"])
        for lbl in self.rd_labels.values():
            lbl.configure(text=self.t("rd_checking"), fg=COLORS["muted"])

        def _done(resp):
            self.btn_rd_check.configure(state="normal")
            if not resp.get("ok"):
                self._toast("✕ " + str(resp.get("error")), COLORS["err"])
                return
            r = resp.get("data") or {}
            dd = r.get("deepDrama") or {}
            vid = r.get("vidara") or {}
            af = r.get("aflam") or {}
            af_h = af.get("health") or {}
            seo = r.get("aflamSeo") or {}

            self._set_rd("deepDrama", dd.get("ok"), self.t("rd_connected", dd.get("source") or "ok") if dd.get("ok") else dd.get("error"))
            self._set_rd("vidara", vid.get("ok"), self.t("rd_connected", vid.get("username") or "ok") if vid.get("ok") else vid.get("error"))
            af_count = af_h.get("seriesCount", 0)
            af_mode = str(af_h.get("storageMode") or "")
            af_tag = f"{af_count} · Cloudflare D1" if af_mode.startswith("cloudflare") else str(af_count)
            self._set_rd("aflam", af.get("ok"), self.t("rd_aflam_ok", af_tag) if af.get("ok") else af.get("error"))
            self._set_rd("ffmpeg", r.get("ffmpeg"), self.t("rd_ready") if r.get("ffmpeg") else self.t("rd_missing"))
            self._set_rd("ytdlp", r.get("ytdlp"), self.t("rd_ready") if r.get("ytdlp") else self.t("rd_missing_opt"), optional=True)
            seo_issues = seo.get("issues") or []
            self._set_rd("aflamSeo", bool(seo.get("ok")), self.t("rd_seo_ok", int(seo.get("sitemapCount") or 0)) if seo.get("ok") else (" | ".join(seo_issues) or "Error"))

            if r.get("ok") and seo.get("ok"):
                self._toast(self.t("toast_rd_all_ok"), COLORS["ok"])
            elif r.get("ok") and not seo.get("ok"):
                self._toast(self.t("toast_rd_seo_warn"), COLORS["warn"])
            else:
                self._toast(self.t("toast_rd_warn"), COLORS["warn"])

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
            lbl.configure(text="✕ " + msg[:90], fg=COLORS["err"])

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
                        shape_arabic_for_tk(rec.get("title") or rec.get("slug") or ""),
                        str(rec.get("epNum") or ""),
                        shape_arabic_for_tk(rec.get("category") or ""),
                        rec.get("seriesUrl") or rec.get("embedUrl") or "",
                        fmt_timestamp(rec.get("uploadedAt") or rec.get("publishedAt") or rec.get("at") or 0),
                    ))
            else:
                for rec in d.get("processedUrls") or []:
                    self.hist_tree.insert("", "end", values=(
                        shape_arabic_for_tk(rec.get("title") or rec.get("slug") or ""),
                        str(rec.get("episodesCount") or ""),
                        shape_arabic_for_tk(rec.get("category") or ""),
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
        if not messagebox.askyesno(self.t("dlg_reset_proc_t"), self.t("dlg_reset_proc_m")):
            return
        self.bridge.send_cmd(
            "resetProcessed",
            callback=lambda r: (
                self._on_simple_result(r, self.t("toast_reset_proc")),
                self._cmd_refresh_db_info(),
                self._cmd_refresh_history(),
            ),
        )

    # ---------------- Commands: Settings ----------------
    def _cmd_browse_outdir(self):
        cur = self.set_vars["outDir"].get().strip() or SCRIPT_DIR
        chosen = filedialog.askdirectory(initialdir=cur if os.path.isdir(cur) else SCRIPT_DIR, title=self.t("lbl_outdir"))
        if chosen:
            self.set_vars["outDir"].set(chosen)

    def _cmd_reload_settings(self):
        def _done(resp):
            if not resp.get("ok"):
                self.settings_msg.configure(text=self.t("settings_load_err"), fg=COLORS["err"])
                return
            d = resp.get("data") or {}
            s = d.get("settings") or {}
            self.settings = s
            self.settings_loaded = True
            self.btn_save_settings.configure(state="normal")
            self.settings_msg.configure(text=self.t("settings_loaded"), fg=COLORS["muted"])
            self.current_out_dir = s.get("outDir") or SCRIPT_DIR
            defaults = {
                "outDir": SCRIPT_DIR,
                "quality": "best",
                "format": "auto",
                "subMode": "soft",
                "subLangs": "ar,en",
                "aflamStatus": "published",
                "vidaraApiBase": "https://api.vidara.so/v1",
                "voeApiBase": "https://voe.sx/api",
                "uploadHostMode": "auto",
                "aflamSiteUrl": "https://aflam.fun",
                "desktopLang": "en",
            }
            for key, var in self.set_vars.items():
                if key == "customDomains":
                    domains = s.get("customDomains") or []
                    var.set(", ".join(domains) if isinstance(domains, list) else str(domains))
                elif key in ("autoTranslateSubs", "cleanSubs", "autoMirrorVoeToVidara", "autoMirrorVidaraToVoe"):
                    var.set(bool(s.get(key, True)))
                elif key == "concurrency":
                    var.set(str(s.get(key, 16) or 16))
                elif key == "desktopLang":
                    saved_lang = s.get("desktopLang")
                    ui_lang = saved_lang if saved_lang in ("en", "ar") else "en"
                    if self.lang_explicit_cli:
                        ui_lang = self.lang
                    var.set(ui_lang)
                    if ui_lang != self.lang:
                        self.lang = ui_lang
                        self._apply_language()
                else:
                    raw_val = s.get(key)
                    if raw_val is None or (isinstance(raw_val, str) and not raw_val.strip() and key in defaults):
                        var.set(defaults.get(key, ""))
                    else:
                        var.set(str(raw_val))

        self.bridge.send_cmd("getSettings", callback=_done)

    def _cmd_save_settings(self):
        if not self.settings_loaded:
            self._toast(self.t("toast_wait_settings"), COLORS["warn"])
            return
        payload = {}
        for key, var in self.set_vars.items():
            if key in ("autoTranslateSubs", "cleanSubs", "autoMirrorVoeToVidara", "autoMirrorVidaraToVoe"):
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
                d = resp.get("data") or {}
                if d.get("state"):
                    self._apply_state(d["state"])
                self.current_out_dir = payload.get("outDir") or SCRIPT_DIR
                self._cmd_refresh_db_info()
                self.settings_msg.configure(text=self.t("settings_saved"), fg=COLORS["ok"])
                self._toast(self.t("toast_saved_settings"), COLORS["ok"])
            else:
                self.settings_msg.configure(text="✕ " + str(resp.get("error")), fg=COLORS["err"])

        self.bridge.send_cmd("saveSettings", payload, callback=_done)

    def _save_settings_patch(self, patch, status_lbl=None, ok_text=None, toast_msg=None):
        if status_lbl is not None:
            status_lbl.configure(text=self.t("rd_checking"), fg=COLORS["muted"])

        def _saved(sresp):
            if sresp.get("ok"):
                sd = sresp.get("data") or {}
                if sd.get("state"):
                    self._apply_state(sd["state"])
                self._cmd_refresh_db_info()
                msg_lbl = ok_text if ok_text is not None else self.t("saved_inline")
                if status_lbl is not None:
                    status_lbl.configure(text=msg_lbl, fg=COLORS["ok"])
                self.settings_msg.configure(text=self.t("settings_saved"), fg=COLORS["ok"])
                self._toast(toast_msg if toast_msg is not None else self.t("toast_saved_settings"), COLORS["ok"])
            else:
                err_txt = "✕ " + str(sresp.get("error"))[:80]
                if status_lbl is not None:
                    status_lbl.configure(text=err_txt, fg=COLORS["err"])
                self.settings_msg.configure(text=err_txt, fg=COLORS["err"])
                self._toast(err_txt, COLORS["err"])

        self.bridge.send_cmd("saveSettings", patch, callback=_saved)

    def _cmd_save_vidara(self):
        patch = {
            "vidaraApiKey": self.set_vars["vidaraApiKey"].get().strip(),
            "vidaraApiBase": self.set_vars["vidaraApiBase"].get().strip(),
            "vidaraFolderId": self.set_vars["vidaraFolderId"].get().strip(),
        }
        self._save_settings_patch(patch, status_lbl=self.vidara_test_lbl)

    def _cmd_save_voe(self):
        key = self.set_vars["voeApiKey"].get().strip()
        patch = {
            "voeApiKey": key,
            "voeApiBase": self.set_vars["voeApiBase"].get().strip(),
            "voeFolderId": self.set_vars["voeFolderId"].get().strip(),
            "uploadHostMode": self.set_vars["uploadHostMode"].get() or "auto",
            "autoMirrorVoeToVidara": bool(self.set_vars["autoMirrorVoeToVidara"].get()),
            "autoMirrorVidaraToVoe": bool(self.set_vars["autoMirrorVidaraToVoe"].get()),
        }
        toast_msg = self.t("toast_voe_saved_ok") if key else self.t("toast_saved_settings")
        self._save_settings_patch(patch, status_lbl=self.voe_test_lbl, toast_msg=toast_msg)

    def _cmd_save_aflam(self):
        patch = {
            "aflamSiteUrl": self.set_vars["aflamSiteUrl"].get().strip(),
            "aflamIngestKey": self.set_vars["aflamIngestKey"].get().strip(),
            "aflamStatus": self.set_vars["aflamStatus"].get() or "published",
        }
        self._save_settings_patch(patch, status_lbl=self.aflam_test_lbl)

    def _cmd_save_telegram(self):
        patch = {
            "telegramBotToken": self.set_vars["telegramBotToken"].get().strip(),
            "telegramChatId": self.set_vars["telegramChatId"].get().strip(),
        }
        self._save_settings_patch(patch, status_lbl=self.tg_test_lbl)

    def _cmd_test_vidara(self):
        self.vidara_test_lbl.configure(text=self.t("rd_checking"), fg=COLORS["muted"])
        params = {
            "apiKey": self.set_vars["vidaraApiKey"].get().strip(),
            "apiBase": self.set_vars["vidaraApiBase"].get().strip(),
        }

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                label_txt = "✓ " + self.t("rd_connected", d.get("username") or "ok")
                self._save_settings_patch(
                    {
                        "vidaraApiKey": params["apiKey"],
                        "vidaraApiBase": params["apiBase"],
                        "vidaraFolderId": self.set_vars["vidaraFolderId"].get().strip(),
                    },
                    status_lbl=self.vidara_test_lbl,
                    ok_text=label_txt + " · " + self.t("saved_inline"),
                )
            else:
                self.vidara_test_lbl.configure(text="✕ " + str(resp.get("error"))[:80], fg=COLORS["err"])

        self.bridge.send_cmd("testVidara", params, callback=_done)

    def _cmd_test_voe(self):
        self.voe_test_lbl.configure(text=self.t("rd_checking"), fg=COLORS["muted"])
        params = {
            "apiKey": self.set_vars["voeApiKey"].get().strip(),
            "apiBase": self.set_vars["voeApiBase"].get().strip(),
        }

        def _done(resp):
            if resp.get("ok"):
                d = resp.get("data") or {}
                conn_txt = "✓ " + self.t("rd_connected", d.get("email") or "ok")
                self._save_settings_patch(
                    {
                        "voeApiKey": params["apiKey"],
                        "voeApiBase": params["apiBase"],
                        "voeFolderId": self.set_vars["voeFolderId"].get().strip(),
                        "uploadHostMode": self.set_vars["uploadHostMode"].get() or "auto",
                        "autoMirrorVoeToVidara": bool(self.set_vars["autoMirrorVoeToVidara"].get()),
                        "autoMirrorVidaraToVoe": bool(self.set_vars["autoMirrorVidaraToVoe"].get()),
                    },
                    status_lbl=self.voe_test_lbl,
                    ok_text=conn_txt + " · " + self.t("saved_inline"),
                    toast_msg=self.t("toast_voe_saved_ok"),
                )
            else:
                self.voe_test_lbl.configure(text="✕ " + str(resp.get("error"))[:80], fg=COLORS["err"])

        self.bridge.send_cmd("testVoe", params, callback=_done)

    def _cmd_test_aflam(self):
        self.aflam_test_lbl.configure(text=self.t("rd_checking"), fg=COLORS["muted"])
        params = {
            "siteUrl": self.set_vars["aflamSiteUrl"].get().strip(),
            "ingestKey": self.set_vars["aflamIngestKey"].get().strip(),
        }

        def _done(resp):
            if not resp.get("ok"):
                self.aflam_test_lbl.configure(text="✕ " + str(resp.get("error"))[:80], fg=COLORS["err"])
                return
            d = resp.get("data") or {}
            if d.get("ok"):
                h = d.get("health") or {}
                af_mode = str(h.get("storageMode") or "")
                af_tag = f"{h.get('seriesCount', 0)} · Cloudflare D1" if af_mode.startswith("cloudflare") else str(h.get("seriesCount", 0))
                conn_txt = "✓ " + self.t("rd_aflam_ok", af_tag)
                self._save_settings_patch(
                    {
                        "aflamSiteUrl": params["siteUrl"],
                        "aflamIngestKey": params["ingestKey"],
                        "aflamStatus": self.set_vars["aflamStatus"].get() or "published",
                    },
                    status_lbl=self.aflam_test_lbl,
                    ok_text=conn_txt + " · " + self.t("saved_inline"),
                )
            else:
                self.aflam_test_lbl.configure(text="✕ " + str(d.get("error") or "Connection failed")[:80], fg=COLORS["err"])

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
        if messagebox.askyesno(self.t("dlg_exit_t"), self.t("dlg_exit_m")):
            self._force_manual_shutdown(write_marker=True)

    def _on_close(self):
        choice = messagebox.askyesnocancel(self.t("dlg_close_t"), self.t("dlg_close_m"))
        if choice is True:
            self.root.iconify()
            self._toast(self.t("toast_minimized"), COLORS["ok"])
        elif choice is False:
            self._force_manual_shutdown(write_marker=True)


def main():
    try:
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
        parser.add_argument("--lang", choices=["en", "ar"], default=None, help="UI language (en or ar, default: en)")
        args = parser.parse_args()

        auto_resume = bool(args.resume and not args.no_resume)
        resolved_db = os.path.abspath(args.db_path) if args.db_path else None
        initial_lang = args.lang if args.lang in ("en", "ar") else "en"

        if not os.path.exists(BRIDGE_PATH):
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror("Error", "Bridge file not found:\n%s" % BRIDGE_PATH)
            sys.exit(1)

        node_bin = find_node_binary()
        if not node_bin:
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror(
                "Node.js 20+ Required",
                "Node.js 20 or newer was not found.\n"
                "On Ubuntu install it with:\n"
                "curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -\n"
                "sudo apt-get install -y nodejs",
            )
            sys.exit(1)

        stop_background_web_gui_if_running()

        root = tk.Tk()
        app = DesktopHubApp(root, node_bin, db_path=resolved_db, auto_resume=auto_resume, initial_lang=initial_lang)
        if args.lang in ("en", "ar"):
            app.lang_explicit_cli = True
        root.mainloop()
    except SystemExit:
        raise
    except Exception:
        err_tb = traceback.format_exc()
        _write_error_log(err_tb)
        try:
            err_root = tk.Tk()
            err_root.withdraw()
            messagebox.showerror("Deep Drama Desktop Hub — Error", "Unexpected error (saved to desktop-gui-error.log):\n\n" + err_tb[-900:])
            err_root.destroy()
        except Exception:
            pass
        sys.exit(1)


if __name__ == "__main__":
    main()
