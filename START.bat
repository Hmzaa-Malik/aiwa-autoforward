@echo off
title AIWA Auto-Forward
color 0A
echo.
echo  ========================================
echo   AIWA Auto-Forward - Starting...
echo  ========================================
echo.

:: Check if Node.js is installed
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo  [ERROR] Node.js not installed!
    echo  Download from: https://nodejs.org
    pause
    exit
)

:: Check if node_modules exists
if not exist "node_modules" (
    echo  Installing dependencies...
    npm install
    echo.
)

echo  Starting AIWA...
echo  Scan QR code with WhatsApp to connect
echo  Press Ctrl+C to stop
echo.
node index.js
pause
