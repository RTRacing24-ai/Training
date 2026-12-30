@echo off
rem Starts the TrainLog wallpaper helper and tells you whether it works.
rem To start it with Windows: press Win+R, type shell:startup, and put a shortcut to this file there.
title TrainLog wallpaper helper
cd /d "%~dp0"
set "PY="
py -3 -c "import sys" >nul 2>&1 && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>&1 && set "PY=python"
if not defined PY goto nopython
%PY% wallpaper_server.py --background
if errorlevel 1 goto failed
echo.
echo  It works. Open TrainLog and turn on Live PC wallpaper. This window closes by itself.
timeout /t 6 >nul
exit /b 0
:nopython
echo Python was not found on this computer.> helper_log.txt
echo.
echo  Python was not found on this computer, so the helper cannot start.
echo.
pause
exit /b 1
:failed
echo.
echo  The helper did not start. The reason is shown above and saved in helper_log.txt
echo.
pause
exit /b 1
