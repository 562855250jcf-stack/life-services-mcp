@echo off
setlocal
set "LIFE_NODE=node.exe"
if exist "%USERPROFILE%\nodejs\node.exe" set "LIFE_NODE=%USERPROFILE%\nodejs\node.exe"
"%LIFE_NODE%" "%~dp0scripts\enable-kuaidi100.mjs"
pause
endlocal
