@echo off
title AIWA - Background Mode
color 0B
echo.
echo  ========================================
echo   AIWA Auto-Forward - Background Mode
echo  ========================================
echo.

:: Check Node.js
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo  [ERROR] Node.js not installed!
    echo  Download from: https://nodejs.org
    pause
    exit
)

:: Install node_modules if missing
if not exist "node_modules" (
    echo  Installing dependencies...
    npm install
    echo.
)

:: Check if pm2 is installed
pm2 --version >nul 2>&1
if %errorlevel% neq 0 (
    echo  Installing pm2 (background manager)...
    npm install -g pm2
    echo.
)

:: Stop existing instance if running
pm2 stop aiwa >nul 2>&1
pm2 delete aiwa >nul 2>&1

:: Start in background
echo  Starting AIWA in background...
pm2 start index.js --name aiwa
pm2 save

echo.
echo  ========================================
echo   AIWA is now running in background!
echo   It will auto-start on PC restart too.
echo  ========================================
echo.
echo  To check status: pm2 status
echo  To see logs:     pm2 logs aiwa
echo  To stop:         run STOP.bat
echo.
pause
