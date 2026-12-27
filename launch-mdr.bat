@echo off
setlocal EnableDelayedExpansion
set "OUT_DIR=Release"
if /I "%~1"=="--official" (
    set "OUT_DIR=Official"
    shift
)
set "EXTRA_ARGS="
:collect_args
if "%~1"=="" goto launch
set "EXTRA_ARGS=!EXTRA_ARGS! %1"
shift
goto collect_args

:launch
start "" "D:\Projects\mdr-browser\chromium\src\out\%OUT_DIR%\chrome.exe" --user-data-dir="D:\Projects\mdr-browser\profile" --no-default-browser-check !EXTRA_ARGS!
