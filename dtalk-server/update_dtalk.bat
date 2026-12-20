@echo off
chcp 65001 >nul
setlocal
title 동네톡 자동 업데이트 (포트 3001)

rem 실행 중인 이 배치파일은 자기 자신을 안전하게 덮어쓸 수 없어서,
rem 임시 사본(%TEMP%\dtalk_update_runner.bat)으로 작업을 넘기고 이 원본은 여기서 끝납니다.
if "%~1"=="--run" goto :run
set "SELF_TMP=%TEMP%\dtalk_update_runner.bat"
copy /y "%~f0" "%SELF_TMP%" >nul
if errorlevel 1 goto :run_direct
"%SELF_TMP%" --run "%~dp0"
exit /b

:run
shift
cd /d "%~1"
goto :main

:run_direct
cd /d "%~dp0"

:main
set "DTALK_ZIP=https://raw.githubusercontent.com/jshi3352/time/main/dtalk-homeserver-3001.zip"
set "WORK=%TEMP%\dtalk_update_%RANDOM%%RANDOM%"
set "DTALK_WORK=%WORK%"
set "SRC=%WORK%\extract\dtalk-server"

echo.
echo [동네톡 자동 업데이트] 최신 버전을 내려받아 반영합니다.
echo   - 주소      : %DTALK_ZIP%
echo   - 보존 대상 : data 폴더, .env 파일
echo.

echo [1/3] 최신 패키지를 내려받아 압축을 풀고 있어요...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; try { [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12 } catch {}; $d=$env:DTALK_WORK; New-Item -ItemType Directory -Force -Path $d | Out-Null; $z=Join-Path $d 'dtalk.zip'; Invoke-WebRequest -UseBasicParsing -Uri $env:DTALK_ZIP -OutFile $z; Expand-Archive -LiteralPath $z -DestinationPath (Join-Path $d 'extract') -Force"
if errorlevel 1 (
  echo.
  echo [오류] 다운로드 또는 압축 해제에 실패했어요.
  echo        인터넷 연결을 확인한 뒤 다시 실행해 주세요.
  if exist "%WORK%" rd /s /q "%WORK%" >nul 2>nul
  echo.
  pause
  exit /b 1
)

if not exist "%SRC%\server.js" set "SRC=%WORK%\extract"
if not exist "%SRC%\server.js" (
  echo.
  echo [오류] 압축을 풀었는데 server.js 를 찾지 못했어요.
  if exist "%WORK%" rd /s /q "%WORK%" >nul 2>nul
  echo.
  pause
  exit /b 1
)
set "DTALK_SRC=%SRC%"

echo [2/3] 코드 파일을 복사하고 있어요 (data 폴더 · .env 보존)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $src=$env:DTALK_SRC; $dst=(Get-Location).Path; Get-ChildItem -LiteralPath $src -Force | Where-Object { $_.Name -ne 'data' -and $_.Name -ne '.env' } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $dst $_.Name) -Recurse -Force }"
if errorlevel 1 (
  echo.
  echo [오류] 파일을 복사하지 못했어요. 서버 창이 열려 있는지, 폴더 권한이 있는지 확인해 주세요.
  if exist "%WORK%" rd /s /q "%WORK%" >nul 2>nul
  echo.
  pause
  exit /b 1
)

if exist "%WORK%" rd /s /q "%WORK%" >nul 2>nul

if not exist "node_modules\sql.js" (
  echo · 필요한 패키지를 설치하고 있어요...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [오류] npm install 에 실패했어요. 인터넷 연결을 확인해 주세요.
    pause
    exit /b 1
  )
)

echo.
echo [3/3] 동네톡 서버를 재시작하고 있어요...
where pm2 >nul 2>nul
if errorlevel 1 (
  echo [안내] pm2 명령을 찾을 수 없어요. 파일은 최신 버전으로 업데이트됐어요.
  echo        start.bat 또는 restart_dtalk.bat 으로 서버를 다시 켜 주세요.
  echo.
  pause
  exit /b 1
)

call pm2 restart dtalk
if errorlevel 1 (
  echo 등록된 dtalk 서버가 없어 새로 시작해요...
  call pm2 start server.js --name dtalk
)

echo.
echo [pm2 상태]
call pm2 status dtalk
echo.
echo 동네톡 업데이트와 재시작을 마쳤어요.
echo 브라우저에서 https://dtalk.apexscalping.com 을 새로고침해서 확인해 보세요.
echo.
pause
exit /b 0
