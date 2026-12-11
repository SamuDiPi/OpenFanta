@echo off
chcp 65001 >nul
title Asta FantaSchifido - Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo  [!] Node.js non e' installato.
    echo      Scaricalo da https://nodejs.org  ^(versione LTS^), installalo e riapri questo file.
    echo.
    start https://nodejs.org/it
    pause
    exit /b
)

if not exist "node_modules\socket.io" (
    echo  Prima volta: installo le librerie necessarie...
    call npm install
)

start "" http://localhost:3000/tabellone.html
node server.js
pause
