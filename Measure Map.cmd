@echo off
rem Double-click to start Measure Map. Close this window to stop it.
rem It takes no file name: Windows would run parts of a badly named file as a command.
title Measure Map
cd /d "%~dp0"
".venv\Scripts\python.exe" -m app.web
if errorlevel 1 pause
