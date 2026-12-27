@echo off
cd /d "%~dp0" && powershell -NoProfile -Command "$z = Get-ChildItem \"$env:USERPROFILE\Downloads\video-downloader*.zip\" | Sort-Object LastWriteTime | Select-Object -Last 1; if (-not $z) { Write-Host \"No video-downloader zip in Downloads.\"; exit 1 }; Expand-Archive $z.FullName -DestinationPath . -Force" && python install.py & pause & exit /b
