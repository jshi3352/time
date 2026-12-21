@echo off
chcp 65001 >nul
cd /d "%~dp0"
pm2 restart gongsu --update-env 2>nul
if errorlevel 1 pm2 start server.js --name gongsu
pm2 save
pm2 status gongsu
pause
