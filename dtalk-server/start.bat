@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 동네톡 홈서버 (포트 3001)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [안내] Node.js 가 설치되어 있지 않아요.
  echo https://nodejs.org 에서 LTS 버전을 설치한 뒤 이 파일을 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\sql.js" (
  echo [1/2] 처음 실행이라 필요한 패키지를 설치하고 있어요. 잠시만 기다려 주세요...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [오류] npm install 에 실패했어요. 인터넷 연결을 확인한 뒤 다시 실행해 주세요.
    pause
    exit /b 1
  )
)

echo [2/2] 동네톡 홈서버를 시작합니다. 이 창을 닫으면 서버가 멈춰요.
echo.
node server.js
echo.
echo 서버가 멈췄어요. 위 메시지를 확인해 주세요.
pause
