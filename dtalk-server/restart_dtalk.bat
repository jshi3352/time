@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 동네톡 서버 재시작 (포트 3001)

where pm2 >nul 2>nul
if errorlevel 1 (
  echo.
  echo [안내] pm2 명령을 찾을 수 없어요.
  echo        명령창에서  npm install -g pm2  를 먼저 실행해 주세요.
  echo        또는 start.bat 을 더블클릭해서 서버를 켤 수 있어요.
  echo.
  pause
  exit /b 1
)

echo [1/2] 동네톡 서버(dtalk)를 재시작하고 있어요...
call pm2 restart dtalk
if errorlevel 1 (
  echo [2/2] 등록된 dtalk 서버가 없어 새로 시작해요...
  call pm2 start server.js --name dtalk
)

echo.
echo [pm2 상태]
call pm2 status dtalk
echo.
echo 동네톡 서버 재시작을 마쳤어요.
echo 브라우저에서 https://dtalk.apexscalping.com 을 새로고침해서 확인해 보세요.
echo.
pause
