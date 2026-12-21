@echo off
chcp 65001 >nul
setlocal EnableExtensions
title 홈서버 원격 배포 에이전트 (deploy-agent · 포트 3004)
cd /d "%~dp0"

echo ============================================================
echo   홈서버 원격 배포 에이전트 (deploy-agent)
echo   설치 폴더: %~dp0
echo   관리 범위: 상위 폴더 (기본 C:\my_servers)
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [오류] Node.js 를 찾을 수 없어요. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)
where pm2 >nul 2>nul
if errorlevel 1 (
  echo [오류] pm2 를 찾을 수 없어요. 명령 창에서 "npm install -g pm2" 를 실행한 뒤 다시 시도해 주세요.
  echo.
  pause
  exit /b 1
)

echo [1/4] 필요한 패키지(adm-zip)를 설치하고 있어요...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo [오류] npm install 에 실패했어요. 인터넷 연결을 확인한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

echo.
echo [2/4] 기존 deploy-agent 프로세스를 정리하고 있어요...
call pm2 delete deploy-agent >nul 2>nul
timeout /t 1 /nobreak >nul

echo [3/4] deploy-agent 를 pm2 에 등록해서 켜고 있어요...
call pm2 start server.js --name deploy-agent
if errorlevel 1 (
  echo.
  echo [오류] pm2 start 에 실패했어요. 위에 표시된 오류 내용을 확인해 주세요.
  echo.
  pause
  exit /b 1
)
call pm2 save >nul 2>nul

echo.
echo [4/4] .env 에 저장된 DEPLOY_TOKEN 을 확인하고 있어요...
set "DEPLOY_TOKEN="
set /a TRIES=0
:wait_token
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /i "%%~A"=="DEPLOY_TOKEN" set "DEPLOY_TOKEN=%%~B"
  )
)
if defined DEPLOY_TOKEN goto :token_ready
set /a TRIES+=1
if %TRIES% GEQ 20 goto :token_ready
timeout /t 1 /nobreak >nul
goto :wait_token

:token_ready
echo.
if not defined DEPLOY_TOKEN (
  echo [안내] .env 에서 DEPLOY_TOKEN 을 아직 읽지 못했어요.
  echo        잠시 뒤 "pm2 logs deploy-agent --lines 30" 으로 확인하거나 이 파일을 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)
echo ============================================================
echo.
echo   DEPLOY_TOKEN  (외부에 노출하지 말고 안전하게 보관하세요)
echo.
echo   %DEPLOY_TOKEN%
echo.
echo   요청 헤더 예:
echo   Authorization: Bearer %DEPLOY_TOKEN%
echo.
echo ============================================================
echo.
echo  · 서버 상태: http://localhost:3004/health
echo  · pm2 상태 : pm2 status deploy-agent
echo  · 이 창은 닫아도 됩니다. (pm2 가 계속 켜 둡니다)
echo.
echo  다음 순서: Cloudflare Tunnel 에서
echo    deploy.apexscalping.com  ->  http://localhost:3004  를 추가하세요.
echo  자세한 내용은 같은 폴더의 README.md 를 확인해 주세요.
echo.
pause
exit /b 0
