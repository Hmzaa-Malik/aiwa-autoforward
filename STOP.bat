@echo off
title AIWA - Stop
color 0C
echo.
echo  ========================================
echo   AIWA Auto-Forward - Stopping...
echo  ========================================
echo.

:: Try pm2 first
pm2 stop aiwa >nul 2>&1
if %errorlevel% equ 0 (
    echo  [OK] AIWA stopped successfully
    echo.
    pause
    exit
)

:: Kill node process if pm2 not running
taskkill /f /im node.exe >nul 2>&1
if %errorlevel% equ 0 (
    echo  [OK] AIWA stopped successfully
) else (
    echo  [INFO] AIWA was not running
)
echo.
pause
