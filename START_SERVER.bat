@echo off
rem ===========================================================================
rem  MAPL - Digital Shift Communication           START_SERVER.bat (Windows)
rem ---------------------------------------------------------------------------
rem  Double-click to start the server. Keep the black window open (minimise).
rem  Looks for Python in this order:
rem    1. portable Python in the "python" sub-folder (no admin rights needed)
rem    2. the Python launcher "py"
rem    3. "python" on the PATH
rem  Any extra arguments are passed on, e.g.  START_SERVER.bat --no-browser
rem ===========================================================================
title MAPL Shift Communication Server - KEEP THIS WINDOW OPEN
cd /d "%~dp0"

if exist "python\python.exe" (
  "python\python.exe" server.py %*
  goto stopped
)
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py %*
  goto stopped
)
where python >nul 2>nul
if %errorlevel%==0 (
  python server.py %*
  goto stopped
)

echo.
echo   Python 3 was not found on this PC.
echo   Ask IT to install Python 3.8 or newer, or unzip the portable
echo   "Windows embeddable" Python into the "python" sub-folder.
echo   See static\guide.html section 3.2
echo.
pause
exit /b 1

:stopped
echo.
echo Server stopped.
pause
