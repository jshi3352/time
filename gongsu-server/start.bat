@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js(18 이상)를 먼저 설치해 주세요: https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo 필요한 패키지(sql.js, ws)를 설치하고 있어요...
  call npm install --omit=dev --no-audit --no-fund
)
node server.js
pause
