@echo off
cd /d "%~dp0"
call npm install
if errorlevel 1 goto failed
echo Setup complete. Double-click start.cmd to launch.
pause
exit /b 0
:failed
echo Setup failed. See the error above.
pause
exit /b 1
