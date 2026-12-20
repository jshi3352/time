#!/usr/bin/env sh
# 동네톡 홈서버 실행 스크립트 (Linux / macOS)
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js(18+)를 먼저 설치해 주세요: https://nodejs.org"; exit 1; }
if [ ! -d node_modules/sql.js ]; then
  echo "[1/2] 필요한 패키지를 설치하고 있어요..."
  npm install --no-audit --no-fund || { echo "npm install 실패 — 인터넷 연결을 확인해 주세요"; exit 1; }
fi
echo "[2/2] 동네톡 홈서버를 시작합니다. (Ctrl+C 로 멈춤)"
exec node server.js
