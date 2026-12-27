#!/usr/bin/env python3
"""Installs the yt-dlp helper for the extension (current user only).  Run: python install.py"""
import json, os, shutil, sys
from pathlib import Path

HOST = "com.uvd.helper"
EXTENSION_ID = "gnafkpcobmhmlhocdepgonjnildogjnc"

target = Path.home() / ".uvd-helper"
target.mkdir(exist_ok=True)
script = target / "host.py"
shutil.copy(Path(__file__).with_name("host.py"), script)

if os.name == "nt":
    launcher = target / "host.bat"
    launcher.write_text(f'@echo off\nchcp 65001 >nul\n"{sys.executable}" "{script}" %*\n', encoding="utf-8")
else:
    launcher = target / "host.sh"
    launcher.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n', encoding="utf-8")
    launcher.chmod(0o755)

manifest = json.dumps({
    "name": HOST,
    "description": "yt-dlp helper",
    "path": str(launcher),
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{EXTENSION_ID}/"],
}, indent=2)

if os.name == "nt":
    import winreg
    path = target / f"{HOST}.json"
    path.write_text(manifest, encoding="utf-8")
    for browser in (r"Google\Chrome", r"Microsoft\Edge", "Chromium"):
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\{browser}\NativeMessagingHosts\{HOST}") as key:
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(path))
else:
    if sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
        browsers = ("Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser")
    else:
        base = Path.home() / ".config"
        browsers = ("google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser")
    for browser in browsers:
        folder = base / browser / "NativeMessagingHosts"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{HOST}.json").write_text(manifest, encoding="utf-8")

print("Helper installed.")
sys.dont_write_bytecode = True
sys.path.insert(0, str(target))
import host
host.add_winget_folders()
for tool, found in (("yt-dlp", host.ytdlp()), ("ffmpeg", shutil.which("ffmpeg")), ("deno", shutil.which("deno"))):
    print(f"  {tool}: {'found' if found else 'MISSING - install it'}")
print("Restart the browser now.")
