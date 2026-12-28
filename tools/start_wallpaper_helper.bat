@echo off
rem Starts the TrainLog wallpaper helper hidden in the background.
rem To start it with Windows: press Win+R, type shell:startup, and put a shortcut to this file there.
cd /d "%~dp0"
start "" pythonw wallpaper_server.py
