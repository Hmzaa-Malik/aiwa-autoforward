@echo off
title AIWA - Live Logs
color 0E
echo.
echo  ========================================
echo   AIWA Auto-Forward - Live Logs
echo  ========================================
echo.
echo  Press Ctrl+C to stop viewing logs
echo.
pm2 logs aiwa --lines 50
pause
