@echo off
cd /d "%~dp0.."
call npm install
if errorlevel 1 goto failed
if not exist .venv\Scripts\python.exe python -m venv .venv
if errorlevel 1 goto failed
.venv\Scripts\python.exe -m pip install -r requirements.txt
if errorlevel 1 goto failed
.venv\Scripts\python.exe tools\setup_models.py
if errorlevel 1 goto failed
echo Setup complete. Double-click start.cmd to launch.
pause
exit /b 0
:failed
echo Setup failed. See the error above.
pause
exit /b 1
