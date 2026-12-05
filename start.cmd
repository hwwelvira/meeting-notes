@echo off
cd /d "%~dp0"
node tools\start.cjs
if errorlevel 1 pause
