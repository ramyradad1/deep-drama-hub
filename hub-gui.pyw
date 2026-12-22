#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hub-gui.pyw — مشغّل واجهة سطح المكتب الخفيفة بدون نافذة CMD سوداء على Windows.
يمكن فتحه مباشرة بدبل كليك!
"""
import importlib.util
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(SCRIPT_DIR, "hub-gui.py")

spec = importlib.util.spec_from_file_location("hub_gui_main", TARGET)
if spec is None or spec.loader is None:
    sys.stderr.write("Could not load %s\n" % TARGET)
    sys.exit(1)

module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

if __name__ == "__main__":
    module.main()
