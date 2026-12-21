@echo off
title Lyrics (close this window to stop)
cd /d "%~dp0"
rem Open the page once the server has had a moment to start.
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:4455"
node server.js
if errorlevel 1 timeout /t 5
