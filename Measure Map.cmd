@echo off
rem Double-click to start Measure Map, or drop a Power BI file on it. Close this window to stop it.
title Measure Map
cd /d "%~dp0"
".venv\Scripts\python.exe" -m app.web %*
if errorlevel 1 pause
