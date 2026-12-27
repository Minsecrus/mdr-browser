@echo off
setlocal
start "" "D:\Projects\mdr-browser\chromium\src\out\Official\chrome.exe" --user-data-dir="D:\Projects\mdr-browser\profile" --no-default-browser-check %*
