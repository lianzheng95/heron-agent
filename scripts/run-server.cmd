@echo off
rem AlwaysOn background server (started by Windows Task Scheduler).
cd /d "%~dp0.."
if not defined PORT set PORT=8787
if not defined DATA_DIR set DATA_DIR=%~dp0..\data
if not exist logs mkdir logs
node dist\server\index.js >> logs\service.log 2>&1