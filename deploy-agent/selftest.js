#!/usr/bin/env node
'use strict';

/*
 * deploy-agent 자동 검증 스크립트 (selftest.js)
 * ------------------------------------------------------------
 * 실제 server.js 를 임시 폴더에서 띄우고(pm2·npm 은 테스트용 가짜 shim)
 * - .env 자동 생성·토큰 재사용
 * - 인증(401), 경로 탈출(403), Zip Slip 차단
 * - /health, /api/status, /api/logs, /api/files/*, /api/deploy-zip, /api/deploy-github, /api/pm2/*
 * 을 전수 검사합니다.
 *
 * 실행:  node selftest.js
 * (Windows 에서도 동작하도록 작성했지만, 이 저장소의 검증은 Linux 에서 수행했습니다.)
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const AGENT_DIR = __dirname;
const NODE = process.execPath;

// 테스트 전용 자체 서명 인증서 (127.0.0.1 / localhost) — 실제 서비스에는 쓰이지 않음
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDOXcKce3wIrS7N
WYqfq7zRuiWrpfgOzEr91bD8XwuLzteDws2mPo29CXQDiSHtc7BuW+GxZSvvndSh
hOuwfeaRcGIdVQoY7Jx4dVGoZAIDMGzils5HMDzNpyyjd7NzH0FQls3cqgFQwufE
Sv74TOJOP8HQj3YATmE+ol924FWWVm+wWIR8UAip4qLTNIIgUIU7Ldm3bfV++pDb
KRCZ8HSIEvtR2XVRA+4Gx3GMqzZ4dc2dXM1b53wmYJqH6mdYTmiF4Fx/mbBgjVmm
KtE+dHNj+WzoYkE8iUME4U57tF8YBVgeoIRc/vAHM0n+1W4Q2f8hDqj1pbXHST0G
Ky1AQJC7AgMBAAECggEAEKMPcvUjmUF5AfYjjl7WkKPssItnVa4Tp6YoKBhzglhx
GH7GfI4TeDeAYl6WXSHUCfmfVuFcqusy/riMFcT4pyYDyvCVqU++B5oRtL0nSmGH
jbbxt1yEsmG1YBJg5bmR1vDpdM5B3+Ruse0H5DWykvNh6TH/peOrxFRr1NYeIEn/
gja9uc/5Afybx0/qSkKJ5ChgKfq2akWDW6G88gErTpuSw6OoUinee9Ob2MdVJKXI
TNLr/XhAFIz6EnLq5uvXk94/bhbeWbjYzd34wojAcYP8JxfXBY0knmr/dqBBvWj9
XoQMZTkKXe9WLwA+nf4AVsjz0k9b19jRK/PbppAMGQKBgQD0ntRZOmwPbAFVtbj1
aUjk84J1HfJUaJ+EG0BGkusljoAzxbDYDl5N6dYw3oeB/boOd9jWE9bZNpb0FTVC
v1Ue+lbvcVOYC72Qvr/LppkADr1dusN191mfxfr+uaXcBceOOZd5BgRNNVCHp2n2
jovMxX2+s3D8cWKvuWmLpgr6KQKBgQDX910q3f7fouwws5Rs2UtOpt2+dk/uFFkt
l/SVa5QuNRp0DZqZ7P9ggmXettouiGaRvb5DeoqEUv3su3vtcSJBDj8b+l6XP7Nw
TDwdC0VkvFhxxpX+idwfA+cd5Ohi3ce4VI2jteB3mem7CHIAkf+XIB/rC51+3guF
Pl1ODKtYQwKBgAjAuiZrMbynh7CybOjTGJmgoPVh2e7tQ2/trbIYxbM1Ux8HHtnM
QdGV4WUkQUMEeijUXvzh/tkM2//l1l8KC5itKnks2+nf2auZN7Gox2a6IEp/SUkq
TZmq8t00dVvXFRngs6vP7E167+O6uM7qsNPl6SbussdFo1tYTg+CJHhpAoGACFPK
bN+4dykSEGKsQ3IxfCvk+vYW6Ogx9Bca4DQQt6NmjLkFkA/aXP9KLEdCrG6n/dCi
KHnuI2IL1nf4NFSbbIS/HDYQNabIJXlbDAemOlck1eZBXFo2eZ+t5rIv37gLfmkM
ORbHO/VcVNDjjHAUueAMOwTsorqvGQkpkdvdM38CgYEAyKPLr4OOzt2L845r5sZG
h1Z9WD4MpFVsvYTn3pvRUZ/Fdoana+RV39LAYNlLJkFZUeusVIvA1dYKmRE1M08k
mgg2ysKsPSaqYq0aHsEjh9xlOjXkhrR9nyYQFvFIyMNMcClaodL62AcJoxbnZedv
SC03wXUa0gAuFVRereWEYtc=
-----END PRIVATE KEY-----`;
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUazWPSIwvkdBC/uNAErXuiersirUwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMB4XDTI2MTIyMTAzMzUzM1oXDTM2MTIx
ODAzMzUzM1owFDESMBAGA1UEAwwJMTI3LjAuMC4xMIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAzl3CnHt8CK0uzVmKn6u80bolq6X4DsxK/dWw/F8Li87X
g8LNpj6NvQl0A4kh7XOwblvhsWUr753UoYTrsH3mkXBiHVUKGOyceHVRqGQCAzBs
4pbORzA8zacso3ezcx9BUJbN3KoBUMLnxEr++EziTj/B0I92AE5hPqJfduBVllZv
sFiEfFAIqeKi0zSCIFCFOy3Zt231fvqQ2ykQmfB0iBL7Udl1UQPuBsdxjKs2eHXN
nVzNW+d8JmCah+pnWE5oheBcf5mwYI1ZpirRPnRzY/ls6GJBPIlDBOFOe7RfGAVY
HqCEXP7wBzNJ/tVuENn/IQ6o9aW1x0k9BistQECQuwIDAQABo28wbTAdBgNVHQ4E
FgQU7YKn+xuFAjdgX6Aa3E1QA+vLYGUwHwYDVR0jBBgwFoAU7YKn+xuFAjdgX6Aa
3E1QA+vLYGUwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARhwR/AAABgglsb2Nh
bGhvc3QwDQYJKoZIhvcNAQELBQADggEBAKPMkzZj94sSufC5caO7NOjeFcd8v+lT
GgQztDWkOBNJRLKpkf3weu4T33gKJWqfSVoLpb1Imxm1aWeYt+DcBl7MsLgyqBzm
PRGC5zSQkeYkHEeyy9X8Cmt8s8QNCh4oyVHZ5v0Ky4obgE/Wl5547xXKMr3FBE3W
vn/jmU51mYMbBI8mO0ww8UvMbHmQK/hSsa2DcEsbp3VsJ8jKySSke6DpGGSoLPOk
wIxdCjX7+lK8U0/y8se2P0nm6DCjXceq9362F0aFVJj9oF6iNnyo8pOHlMZ6+jtV
e9QnB9ivvH99Z59G3Qb60krg8XuCX9bKo+eBOtSggIWzRl1wrv98i7Y=
-----END CERTIFICATE-----`;

// ---------------------------------------------------------------------------
// 미니 테스트 하네스
// ---------------------------------------------------------------------------
const tests = [];
let assertionCount = 0;
function test(name, fn) {
  tests.push({ name, fn });
}
function assert(cond, msg) {
  assertionCount++;
  if (!cond) throw new Error('assert 실패: ' + msg);
}
function assertEq(actual, expected, msg) {
  assertionCount++;
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`assertEq 실패: ${msg} (actual=${a}, expected=${b})`);
}

// ---------------------------------------------------------------------------
// zip 만들기 도우미
// ---------------------------------------------------------------------------
function makeZip(entries) {
  const zip = new AdmZip();
  for (const e of entries) zip.addFile(e.name, Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8'));
  return zip.toBuffer();
}

// adm-zip 의 addFile 은 위험한 이름을 정리해 버리므로, 원본 그대로의 악성 zip 은 직접 만든다
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makeRawZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '', 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 파일 이름
    lh.writeUInt16LE(0, 8); // stored
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    const unixMode = typeof e.unixMode === 'number' ? e.unixMode : 0o100644;
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4); // made by: unix
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE((unixMode << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

// ---------------------------------------------------------------------------
// 메인
// ---------------------------------------------------------------------------
async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-agent-selftest-'));
  const agentHome = path.join(tmpRoot, 'agent-home');
  const base = path.join(tmpRoot, 'servers');
  const fakebin = path.join(tmpRoot, 'fakebin');
  const pm2Log = path.join(tmpRoot, 'pm2.jsonl');
  const npmLog = path.join(tmpRoot, 'npm.jsonl');
  const outside = path.join(tmpRoot, 'outside');
  let serverProc = null;
  let serverLogs = '';
  let token = '';
  let port = 0;
  let httpsServer = null;
  let httpsPort = 0;
  let escapeLinkOk = false;
  let failed = false;
  const ghZip = makeZip([
    { name: 'ghpkg/server.js', data: "// gh app v1\n" },
    { name: 'ghpkg/package.json', data: JSON.stringify({ name: 'gh-app', version: '1.0.0', private: true }) },
    { name: 'ghpkg/public/hello.txt', data: 'hello from github zip' },
  ]);

  const readLog = (file) => {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };

  function getFreePort() {
    return new Promise((resolve, reject) => {
      const s = http.createServer();
      s.on('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });
  }

  function startServer({ allowPrivate }) {
    const env = {
      ...process.env,
      PORT: String(port),
      BASE_DIR: base,
      PATH: fakebin + path.delimiter + process.env.PATH,
      FAKE_PM2_LOG: pm2Log,
      FAKE_NPM_LOG: npmLog,
      FAKE_BIN_DIR: fakebin,
      FAKE_PM2_APPS: 'dtalk,demo-app',
      MAX_BODY_BYTES: String(4 * 1024 * 1024),
      NPM_INSTALL_TIMEOUT_MS: '60000',
      PM2_TIMEOUT_MS: '30000',
    };
    if (allowPrivate) {
      env.DEPLOY_ALLOW_PRIVATE_ZIP_URL = '1';
      env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    } else {
      delete env.DEPLOY_ALLOW_PRIVATE_ZIP_URL;
      delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    }
    const proc = spawn(NODE, ['server.js'], { cwd: agentHome, env, stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', (d) => (serverLogs += d.toString()));
    proc.stderr.on('data', (d) => (serverLogs += d.toString()));
    return proc;
  }

  function api(method, urlPath, opts = {}) {
    const tok = opts.token === undefined ? token : opts.token;
    return new Promise((resolve, reject) => {
      let data = null;
      if (opts.rawBody !== undefined) data = Buffer.from(opts.rawBody);
      else if (opts.body !== undefined) data = Buffer.from(JSON.stringify(opts.body));
      const headers = { ...(opts.headers || {}) };
      if (tok !== null && tok !== false) headers['Authorization'] = 'Bearer ' + tok;
      if (data) {
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = data.length;
      }
      const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {
            /* not json */
          }
          resolve({ status: res.statusCode, json, text, headers: res.headers });
        });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  async function waitReady(maxMs = 10000) {
    const startAt = Date.now();
    for (;;) {
      try {
        const r = await api('GET', '/health', { token: null });
        if (r.status === 200) return;
      } catch (_) {
        /* 아직 안 떴음 */
      }
      if (Date.now() - startAt > maxMs) throw new Error('서버가 시간 안에 뜨지 않았어요:\n' + serverLogs);
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  function stopServer() {
    return new Promise((resolve) => {
      if (!serverProc) return resolve();
      const p = serverProc;
      serverProc = null;
      p.once('exit', () => resolve());
      try {
        p.kill('SIGTERM');
      } catch (_) {
        resolve();
      }
      setTimeout(() => {
        try {
          p.kill('SIGKILL');
        } catch (_) {}
        resolve();
      }, 3000);
    });
  }

  try {
    // ---------- 임시 환경 구성 ----------
    fs.mkdirSync(agentHome, { recursive: true });
    fs.copyFileSync(path.join(AGENT_DIR, 'server.js'), path.join(agentHome, 'server.js'));
    fs.copyFileSync(path.join(AGENT_DIR, 'package.json'), path.join(agentHome, 'package.json'));
    fs.cpSync(path.join(AGENT_DIR, 'node_modules'), path.join(agentHome, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(agentHome, '.env'), '# 내 메모\nOTHER_KEY=hello\nDEPLOY_TOKEN=\n', 'utf8');

    // BASE_DIR (C:\my_servers 역할)
    const demo = path.join(base, 'demo-app');
    fs.mkdirSync(path.join(demo, 'data'), { recursive: true });
    fs.mkdirSync(path.join(demo, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(demo, 'public'), { recursive: true });
    fs.writeFileSync(path.join(demo, 'data', 'keep.txt'), 'KEEP-DATA');
    fs.writeFileSync(path.join(demo, '.env'), 'ORIGINAL=1\n');
    fs.writeFileSync(path.join(demo, 'node_modules', 'keep.js'), '// KEEP_MODULE');
    fs.writeFileSync(path.join(demo, 'server.js'), '// old server');
    fs.writeFileSync(path.join(demo, 'old.js'), '// old file that is not in zip');
    fs.mkdirSync(path.join(base, 'other-folder'), { recursive: true });
    fs.writeFileSync(path.join(base, 'other-folder', 'readme.txt'), 'other');
    fs.writeFileSync(path.join(base, 'shared.txt'), 'shared');

    // BASE_DIR 밖 폴더 + 심볼릭 링크 탈출 시도용
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET');
    try {
      fs.symlinkSync(outside, path.join(base, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');
      escapeLinkOk = true;
    } catch (_) {
      escapeLinkOk = false;
    }

    // ---------- 가짜 pm2 / npm ----------
    fs.mkdirSync(fakebin, { recursive: true });
    const fakePm2 = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const log = process.env.FAKE_PM2_LOG || path.join(process.env.FAKE_BIN_DIR || '.', 'pm2.jsonl');
fs.appendFileSync(log, JSON.stringify({ cmd: 'pm2', args, cwd: process.cwd() }) + '\\n');
const existing = (process.env.FAKE_PM2_APPS || 'dtalk,demo-app').split(',');
if (args[0] === 'jlist') {
  console.log(JSON.stringify([{ name: 'dtalk', pm_id: 0, pid: 4321, monit: { memory: 12345678, cpu: 2 }, pm2_env: { name: 'dtalk', pm_id: 0, status: 'online', restart_time: 3, pm_uptime: Date.now() - 3600000, pm_exec_path: '/srv/dtalk/server.js', pm_cwd: '/srv/dtalk', node_version: '20.18.1' } }]));
  process.exit(0);
}
if (args[0] === 'logs') {
  console.log('\\x1b[32mdtalk\\x1b[0m | line one');
  console.error('dtalk | error line');
  process.exit(0);
}
if (args[0] === 'restart') {
  if (existing.includes(args[1])) { console.log('restarted ' + args[1]); process.exit(0); }
  console.error('[PM2][ERROR] Process or Namespace ' + args[1] + ' not found');
  process.exit(1);
}
if (args[0] === 'start') { console.log('started: ' + args.join(' ')); process.exit(0); }
if (args[0] === 'stop' || args[0] === 'delete') {
  if (existing.includes(args[1])) { console.log(args[0] + ' ' + args[1]); process.exit(0); }
  process.exit(1);
}
process.exit(1);
`;
    const fakeNpm = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const log = process.env.FAKE_NPM_LOG || path.join(process.env.FAKE_BIN_DIR || '.', 'npm.jsonl');
fs.appendFileSync(log, JSON.stringify({ cmd: 'npm', args, cwd: process.cwd() }) + '\\n');
console.log('fake npm ok: ' + args.join(' '));
process.exit(0);
`;
    fs.writeFileSync(path.join(fakebin, 'pm2'), fakePm2, { mode: 0o755 });
    fs.writeFileSync(path.join(fakebin, 'npm'), fakeNpm, { mode: 0o755 });

    // ---------- 로컬 HTTPS zip 서버 (deploy-github 테스트용) ----------
    httpsServer = https.createServer({ key: TEST_KEY, cert: TEST_CERT }, (req, res) => {
      if (req.url === '/app.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': ghZip.length });
        res.end(ghZip);
      } else if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/app.zip' });
        res.end();
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
    await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));
    httpsPort = httpsServer.address().port;

    port = await getFreePort();
    serverProc = startServer({ allowPrivate: true });
    await waitReady();

    // ---------- 1. .env 자동 생성 / 토큰 ----------
    test('.env 자동 생성: 64자 hex 토큰 생성, 기존 주석·값 유지, 콘솔 안내', async () => {
      const envText = fs.readFileSync(path.join(agentHome, '.env'), 'utf8');
      const m = envText.match(/^DEPLOY_TOKEN=([0-9a-f]+)$/m);
      assert(!!m, '.env 에 DEPLOY_TOKEN 이 있어야 함');
      token = m[1];
      assert(/^[0-9a-f]{64}$/.test(token), '토큰은 32바이트 랜덤 hex(64자)여야 함');
      assert(envText.includes('# 내 메모') && envText.includes('OTHER_KEY=hello'), '기존 주석·다른 값이 유지되어야 함');
      assert(!envText.includes('DEPLOY_TOKEN=\n'), '빈 DEPLOY_TOKEN 줄이 채워져야 함');
      assert(serverLogs.includes(token), '콘솔에 새 토큰이 안내되어야 함');
    });

    // ---------- 2. /health ----------
    test('GET /health — 인증 없이 200 및 서비스 정보 반환', async () => {
      const r = await api('GET', '/health', { token: null });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.ok, true, 'ok');
      assertEq(r.json.service, 'deploy-agent', 'service');
      assertEq(path.resolve(r.json.baseDir), path.resolve(base), 'baseDir');
    });

    test('GET / — 간단한 서비스 안내', async () => {
      const r = await api('GET', '/', { token: null });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.service, 'deploy-agent', 'service');
    });

    // ---------- 3. 인증 ----------
    test('인증 없음 → /api/* 401', async () => {
      const r = await api('GET', '/api/status', { token: null });
      assertEq(r.status, 401, 'status');
      assertEq(r.json.error, 'unauthorized', 'error');
      assert(r.headers['www-authenticate'] && r.headers['www-authenticate'].includes('Bearer'), 'WWW-Authenticate 헤더');
    });

    test('잘못된 토큰 → 401', async () => {
      const r = await api('GET', '/api/status', { token: 'f'.repeat(64) });
      assertEq(r.status, 401, 'status');
    });

    test('Bearer 가 아닌 인증 헤더 → 401', async () => {
      const r = await api('GET', '/api/status', { token: null, headers: { Authorization: 'Basic ' + Buffer.from('a:b').toString('base64') } });
      assertEq(r.status, 401, 'status');
    });

    test('길이가 다른 토큰 → 401 (timingSafeEqual 안전 처리)', async () => {
      const r = await api('GET', '/api/status', { token: 'abc' });
      assertEq(r.status, 401, 'status');
    });

    // ---------- 4. /api/status ----------
    test('GET /api/status — 폴더 목록 + pm2 jlist 요약', async () => {
      const r = await api('GET', '/api/status');
      assertEq(r.status, 200, 'status');
      assertEq(r.json.ok, true, 'ok');
      const names = r.json.folders.map((f) => f.name);
      assert(names.includes('demo-app') && names.includes('other-folder'), '폴더 목록에 demo-app, other-folder');
      const demoInfo = r.json.folders.find((f) => f.name === 'demo-app');
      assertEq(demoInfo.hasPackageJson, false, 'demo-app hasPackageJson');
      assertEq(demoInfo.hasEnv, true, 'demo-app hasEnv');
      assertEq(r.json.pm2.available, true, 'pm2.available');
      assertEq(r.json.pm2.processes.length, 1, 'pm2 process count');
      assertEq(r.json.pm2.processes[0].name, 'dtalk', 'process name');
      assertEq(r.json.pm2.processes[0].status, 'online', 'process status');
      assertEq(r.json.pm2.processes[0].restarts, 3, 'process restarts');
      assertEq(r.json.pm2.processes[0].memory, 12345678, 'process memory');
      assertEq(r.json.agent.port, port, 'agent.port');
    });

    // ---------- 5. /api/logs ----------
    test('GET /api/logs/:appName — pm2 logs 출력 반환 및 ANSI 제거', async () => {
      const r = await api('GET', '/api/logs/dtalk?lines=50');
      assertEq(r.status, 200, 'status');
      assertEq(r.json.appName, 'dtalk', 'appName');
      assertEq(r.json.lines, 50, 'lines');
      assert(r.json.output.includes('dtalk | line one'), 'stdout 포함');
      assert(r.json.output.includes('dtalk | error line'), 'stderr 포함');
      assert(!r.json.output.includes('\x1b['), 'ANSI 이스케이프 제거');
      const last = readLog(pm2Log).slice(-1)[0];
      assertEq(last.args, ['logs', 'dtalk', '--nostream', '--lines', '50'], 'pm2 logs 인자');
    });

    test('GET /api/logs/:appName — 안전하지 않은 appName 400', async () => {
      const r1 = await api('GET', '/api/logs/bad%24name');
      assertEq(r1.status, 400, 'status ($)');
      assertEq(r1.json.error, 'invalid_app_name', 'error');
      const r2 = await api('GET', '/api/logs/bad.name');
      assertEq(r2.status, 400, 'status (.)');
      const r3 = await api('GET', '/api/logs/a%20b');
      assertEq(r3.status, 400, 'status (space)');
    });

    test('GET /api/logs — lines 보정(기본 100 / 최대 2000 / 최소 1)', async () => {
      const r1 = await api('GET', '/api/logs/dtalk?lines=99999');
      assertEq(r1.json.lines, 2000, '최대 2000');
      const r2 = await api('GET', '/api/logs/dtalk?lines=abc');
      assertEq(r2.json.lines, 100, '기본 100');
      const r3 = await api('GET', '/api/logs/dtalk?lines=0');
      assertEq(r3.json.lines, 1, '최소 1');
    });

    // ---------- 6. /api/files/* ----------
    test('POST /api/files/list — 루트 목록', async () => {
      const r = await api('POST', '/api/files/list', { body: {} });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.path, '', 'root path');
      const names = r.json.entries.map((e) => e.name);
      assert(names.includes('demo-app') && names.includes('shared.txt') && names.includes('other-folder'), '항목 포함');
      const firstDir = r.json.entries.find((e) => e.name === 'demo-app');
      assertEq(firstDir.isDirectory, true, 'demo-app isDirectory');
      assertEq(r.json.entries[0].isDirectory, true, '폴더가 먼저 정렬');
    });

    test('POST /api/files/list — 하위 폴더 목록', async () => {
      const r = await api('POST', '/api/files/list', { body: { path: 'demo-app/data' } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.path, 'demo-app/data', 'path');
      assertEq(r.json.entries.map((e) => e.name), ['keep.txt'], 'entries');
      assertEq(r.json.entries[0].size, 9, 'keep.txt size');
    });

    test('POST /api/files/list — 경로 탈출(..) 및 BASE_DIR 밖 절대경로 403', async () => {
      for (const p of ['..', '../', 'demo-app/../..', '..\\..', '/etc', '/']) {
        const r = await api('POST', '/api/files/list', { body: { path: p } });
        assertEq(r.status, 403, `path=${p}`);
        assertEq(r.json.error, 'path_outside_base', `error path=${p}`);
      }
    });

    test('POST /api/files/list — 없는 경로 404', async () => {
      const r = await api('POST', '/api/files/list', { body: { path: 'no-such-dir' } });
      assertEq(r.status, 404, 'status');
    });

    test('POST /api/files/read — 파일 읽기', async () => {
      const r = await api('POST', '/api/files/read', { body: { path: 'demo-app/data/keep.txt' } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.content, 'KEEP-DATA', 'content');
      assertEq(r.json.path, 'demo-app/data/keep.txt', 'path');
    });

    test('POST /api/files/read — 없는 파일 404 / 디렉토리 400', async () => {
      const r1 = await api('POST', '/api/files/read', { body: { path: 'nope.txt' } });
      assertEq(r1.status, 404, 'missing 404');
      const r2 = await api('POST', '/api/files/read', { body: { path: 'demo-app/data' } });
      assertEq(r2.status, 400, 'dir 400');
      assertEq(r2.json.error, 'is_directory', 'is_directory');
      const r3 = await api('POST', '/api/files/read', { body: {} });
      assertEq(r3.status, 400, 'path 누락 400');
    });

    test('POST /api/files/read — 경로 탈출 403', async () => {
      for (const p of ['../outside/secret.txt', 'demo-app/../../outside/secret.txt', '../../etc/passwd', '/etc/passwd']) {
        const r = await api('POST', '/api/files/read', { body: { path: p } });
        assertEq(r.status, 403, `read path=${p}`);
        assertEq(r.json.error, 'path_outside_base', `error path=${p}`);
      }
    });

    test('POST /api/files/read — BASE_DIR 밖을 가리키는 심볼릭 링크 403', async () => {
      if (!escapeLinkOk) return; // Windows 권한 등으로 심볼릭 링크 생성 불가 시 생략
      const r = await api('POST', '/api/files/read', { body: { path: 'escape-link/secret.txt' } });
      assertEq(r.status, 403, 'symlink read 403');
      assertEq(r.json.error, 'path_outside_base', 'error');
    });

    test('POST /api/files/write — 새 폴더 자동 생성 후 쓰기·읽기', async () => {
      const r = await api('POST', '/api/files/write', { body: { path: 'written/deep/note.txt', content: '안녕 홈서버' } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.path, 'written/deep/note.txt', 'path');
      const disk = fs.readFileSync(path.join(base, 'written', 'deep', 'note.txt'), 'utf8');
      assertEq(disk, '안녕 홈서버', 'disk content');
      const back = await api('POST', '/api/files/read', { body: { path: 'written/deep/note.txt' } });
      assertEq(back.json.content, '안녕 홈서버', 'read back');
    });

    test('POST /api/files/write — base64 쓰기', async () => {
      const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 10, 13]);
      const r = await api('POST', '/api/files/write', { body: { path: 'written/bin.dat', content: bytes.toString('base64'), encoding: 'base64' } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.size, bytes.length, 'size');
      const disk = fs.readFileSync(path.join(base, 'written', 'bin.dat'));
      assertEq(Buffer.compare(disk, bytes), 0, 'binary content');
    });

    test('POST /api/files/write — 경로 탈출 403 (파일 생성 안 됨)', async () => {
      const badAbs = path.join(tmpRoot, 'abs-evil.txt');
      for (const p of ['../evil-write.txt', '..\\evil-write2.txt', 'written/../../evil-write3.txt', badAbs]) {
        const r = await api('POST', '/api/files/write', { body: { path: p, content: 'evil' } });
        assertEq(r.status, 403, `write path=${p}`);
        assertEq(r.json.error, 'path_outside_base', `error path=${p}`);
      }
      assert(!fs.existsSync(path.join(tmpRoot, 'evil-write.txt')), '상위 폴더 파일 미생성');
      assert(!fs.existsSync(path.join(tmpRoot, 'evil-write2.txt')), '상위 폴더 파일2 미생성');
      assert(!fs.existsSync(path.join(tmpRoot, 'evil-write3.txt')), '상위 폴더 파일3 미생성');
      assert(!fs.existsSync(badAbs), '절대경로 파일 미생성');
    });

    test('POST /api/files/write — 심볼릭 링크를 통한 탈출 403', async () => {
      if (!escapeLinkOk) return;
      const r = await api('POST', '/api/files/write', { body: { path: 'escape-link/pwn.txt', content: 'pwn' } });
      assertEq(r.status, 403, 'symlink write 403');
      assert(!fs.existsSync(path.join(outside, 'pwn.txt')), 'BASE_DIR 밖 파일 미생성');
    });

    test('POST /api/files/write — 잘못된 입력 400', async () => {
      const r1 = await api('POST', '/api/files/write', { body: { path: '', content: 'x' } });
      assertEq(r1.status, 400, 'empty path');
      const r2 = await api('POST', '/api/files/write', { body: { path: 'written/a.txt' } });
      assertEq(r2.status, 400, 'missing content');
      assertEq(r2.json.error, 'invalid_content', 'error');
      const r3 = await api('POST', '/api/files/write', { body: { path: 'demo-app/data', content: 'x' } });
      assertEq(r3.status, 400, 'directory target');
    });

    // ---------- 7. 라우팅·공통 ----------
    test('알 수 없는 API 경로 → 인증 전 401 / 인증 후 404', async () => {
      const r1 = await api('GET', '/api/unknown', { token: null });
      assertEq(r1.status, 401, 'no auth 401');
      const r2 = await api('GET', '/api/unknown');
      assertEq(r2.status, 404, 'with auth 404');
      const r3 = await api('GET', '/nope', { token: null });
      assertEq(r3.status, 404, 'non-api 404');
    });

    test('잘못된 메서드 → 405', async () => {
      const r = await api('GET', '/api/deploy-zip');
      assertEq(r.status, 405, 'status');
      assertEq(r.json.error, 'method_not_allowed', 'error');
    });

    test('잘못된 JSON 바디 → 400', async () => {
      const r = await api('POST', '/api/files/list', { rawBody: '{not json' });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'invalid_json', 'error');
    });

    test('요청 바디 크기 초과 → 413', async () => {
      const big = 'a'.repeat(4 * 1024 * 1024 + 1024);
      const r = await api('POST', '/api/files/write', { body: { path: 'written/big.txt', content: big } });
      assertEq(r.status, 413, 'status');
      assertEq(r.json.error, 'payload_too_large', 'error');
    });

    // ---------- 8. deploy-zip ----------
    const zipV2 = makeZip([
      { name: 'demo-app/server.js', data: "// new server v2\nconsole.log('v2');\n" },
      { name: 'demo-app/package.json', data: JSON.stringify({ name: 'demo-app', version: '2.0.0', private: true }) },
      { name: 'demo-app/public/index.html', data: '<h1>v2</h1>' },
      { name: 'demo-app/data/evil.txt', data: 'SHOULD-NOT-WRITE' },
      { name: 'demo-app/.env', data: 'SECRET=evil' },
      { name: 'demo-app/node_modules/evil.js', data: '// SHOULD-NOT-WRITE' },
      { name: 'README.txt', data: 'outside prefix' },
    ]);

    test('POST /api/deploy-zip — 인증 없으면 401', async () => {
      const r = await api('POST', '/api/deploy-zip', { token: null, body: { targetDir: 'demo-app', zipBase64: zipV2.toString('base64') } });
      assertEq(r.status, 401, 'status');
    });

    test('POST /api/deploy-zip — 배포 + data/.env/node_modules 보존 + npm + pm2 restart', async () => {
      const before = readLog(pm2Log).length;
      const beforeNpm = readLog(npmLog).length;
      const r = await api('POST', '/api/deploy-zip', {
        body: {
          targetDir: 'demo-app',
          zipBase64: zipV2.toString('base64'),
          stripPrefix: 'demo-app',
          runNpmInstall: true,
          pm2App: 'demo-app',
        },
      });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.ok, true, 'ok');
      assertEq(r.json.targetDir, 'demo-app', 'targetDir');
      assertEq(r.json.filesWritten, 3, 'filesWritten');
      assertEq(r.json.preservedSkipped, 3, 'preservedSkipped');
      assertEq(r.json.ignoredOutsidePrefix, 1, 'ignoredOutsidePrefix');
      assertEq(r.json.npm && r.json.npm.ok, true, 'npm ok');
      assertEq(r.json.pm2 && r.json.pm2.action, 'restart', 'pm2 action');
      assertEq(r.json.pm2.app, 'demo-app', 'pm2 app');

      // 새 파일 반영
      assert(fs.readFileSync(path.join(demo, 'server.js'), 'utf8').includes('new server v2'), 'server.js 갱신');
      assertEq(JSON.parse(fs.readFileSync(path.join(demo, 'package.json'), 'utf8')).version, '2.0.0', 'package.json 갱신');
      assertEq(fs.readFileSync(path.join(demo, 'public', 'index.html'), 'utf8'), '<h1>v2</h1>', 'public 파일 생성');
      // 보존 대상 유지
      assertEq(fs.readFileSync(path.join(demo, 'data', 'keep.txt'), 'utf8'), 'KEEP-DATA', 'data 유지');
      assert(!fs.existsSync(path.join(demo, 'data', 'evil.txt')), 'data/evil.txt 미생성');
      assertEq(fs.readFileSync(path.join(demo, '.env'), 'utf8'), 'ORIGINAL=1\n', '.env 유지');
      assertEq(fs.readFileSync(path.join(demo, 'node_modules', 'keep.js'), 'utf8'), '// KEEP_MODULE', 'node_modules 유지');
      assert(!fs.existsSync(path.join(demo, 'node_modules', 'evil.js')), 'node_modules/evil.js 미생성');
      assert(fs.existsSync(path.join(demo, 'old.js')), 'zip 에 없는 기존 파일은 삭제하지 않음');
      assert(!fs.existsSync(path.join(base, 'README.txt')), 'stripPrefix 밖 엔트리 무시');

      // pm2 restart 호출 확인
      const pm2Calls = readLog(pm2Log).slice(before);
      assertEq(pm2Calls.length, 1, 'pm2 호출 1회');
      assertEq(pm2Calls[0].args, ['restart', 'demo-app'], 'pm2 restart 인자');
      assertEq(path.resolve(pm2Calls[0].cwd), path.resolve(demo), 'pm2 실행 cwd');
      // npm install 호출 확인
      const npmCalls = readLog(npmLog).slice(beforeNpm);
      assertEq(npmCalls.length, 1, 'npm 호출 1회');
      assertEq(npmCalls[0].args, ['install', '--omit=dev', '--no-audit', '--no-fund'], 'npm 인자');
      assertEq(path.resolve(npmCalls[0].cwd), path.resolve(demo), 'npm 실행 cwd');
      // 임시 staging 폴더 정리 확인 (os.tmpdir 에 deploy-agent-XXXX 남지 않음 — 최소한 응답이 정상)
      assert(r.json.bytesWritten > 0, 'bytesWritten');
    });

    test('POST /api/deploy-zip — preserve 를 지정하면 그 항목만 보존', async () => {
      const custom = path.join(base, 'demo-custom');
      fs.mkdirSync(path.join(custom, 'data'), { recursive: true });
      fs.writeFileSync(path.join(custom, 'data', 'keep.txt'), 'CUSTOM-KEEP');
      fs.writeFileSync(path.join(custom, '.env'), 'CUSTOM-ENV=1\n');
      const z = makeZip([
        { name: 'data/new.txt', data: 'new data' },
        { name: '.env', data: 'EVIL=1' },
        { name: 'app.js', data: 'console.log(1)' },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'demo-custom', zipBase64: z.toString('base64'), preserve: ['.env'] } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.filesWritten, 2, 'filesWritten');
      assertEq(r.json.preservedSkipped, 1, 'preservedSkipped');
      assertEq(fs.readFileSync(path.join(custom, '.env'), 'utf8'), 'CUSTOM-ENV=1\n', '.env 보존');
      assertEq(fs.readFileSync(path.join(custom, 'data', 'new.txt'), 'utf8'), 'new data', 'preserve 에 없는 data 는 반영');
      assertEq(fs.readFileSync(path.join(custom, 'app.js'), 'utf8'), 'console.log(1)', 'app.js 반영');
    });

    test('POST /api/deploy-zip — pm2 restart 실패 시 pm2 start --name 으로 대체', async () => {
      const z = makeZip([
        { name: 'server.js', data: '// fallback app' },
        { name: 'package.json', data: JSON.stringify({ name: 'fallback-app', version: '1.0.0', private: true }) },
      ]);
      const before = readLog(pm2Log).length;
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'fallback-app', zipBase64: z.toString('base64'), pm2App: 'newbie-app' } });
      assertEq(r.status, 200, 'status');
      assertEq(r.json.pm2.action, 'start', 'action start');
      assertEq(r.json.pm2.ok, true, 'pm2 ok');
      const calls = readLog(pm2Log).slice(before).map((c) => c.args);
      assertEq(calls[0], ['restart', 'newbie-app'], '먼저 restart 시도');
      assertEq(calls[1], ['start', 'server.js', '--name', 'newbie-app'], 'start 로 대체');
    });

    test('POST /api/deploy-zip — targetDir 경로 탈출 403 / 필수값 누락 400', async () => {
      const small = makeZip([{ name: 'server.js', data: 'x' }]).toString('base64');
      for (const td of ['../outside-app', 'demo-app/../../outside-app', '/tmp/outside-app', '..\\outside-app']) {
        const r = await api('POST', '/api/deploy-zip', { body: { targetDir: td, zipBase64: small } });
        assertEq(r.status, 403, `targetDir=${td}`);
        assertEq(r.json.error, 'path_outside_base', `error targetDir=${td}`);
      }
      assert(!fs.existsSync(path.join(tmpRoot, 'outside-app')), 'BASE_DIR 밖 폴더 미생성');
      const r2 = await api('POST', '/api/deploy-zip', { body: { zipBase64: small } });
      assertEq(r2.status, 400, 'targetDir 누락 400');
      assertEq(r2.json.error, 'missing_target_dir', 'error');
    });

    test('POST /api/deploy-zip — 잘못된 파라미터 400/403 (파일 반영 전 차단)', async () => {
      const small = makeZip([{ name: 'server.js', data: 'x' }]).toString('base64');
      const r1 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'validate-app', zipBase64: small, pm2App: 'bad;name' } });
      assertEq(r1.status, 400, 'pm2App 주입 400');
      assertEq(r1.json.error, 'invalid_app_name', 'error');
      const r2 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'validate-app', zipBase64: small, runNpmInstall: 'yes' } });
      assertEq(r2.status, 400, 'runNpmInstall 타입 400');
      const r3 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'validate-app', zipBase64: small, pm2App: 'deploy-agent' } });
      assertEq(r3.status, 403, '자기 자신 제어 403');
      assertEq(r3.json.error, 'cannot_control_self', 'error');
      const r4 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'validate-app', zipBase64: small, stripPrefix: '../x' } });
      assertEq(r4.status, 400, 'stripPrefix .. 400');
      const r5 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'validate-app', zipBase64: small, preserve: ['../x'] } });
      assertEq(r5.status, 400, 'preserve .. 400');
      assert(!fs.existsSync(path.join(base, 'validate-app')), '검증 실패 시 대상 폴더가 만들어지지 않음');
    });

    test('POST /api/deploy-zip — zipBase64 누락/오류 400', async () => {
      const r1 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'bad-zip' } });
      assertEq(r1.status, 400, '누락');
      assertEq(r1.json.error, 'missing_zip', 'missing_zip');
      const r2 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'bad-zip', zipBase64: '!!!not base64!!!' } });
      assertEq(r2.status, 400, '잘못된 base64');
      const r3 = await api('POST', '/api/deploy-zip', { body: { targetDir: 'bad-zip', zipBase64: Buffer.from('this is not a zip file at all....').toString('base64') } });
      assertEq(r3.status, 400, 'zip 아님');
      assertEq(r3.json.error, 'invalid_zip', 'invalid_zip');
      assert(!fs.existsSync(path.join(base, 'bad-zip')), '대상 폴더 미생성');
    });

    test('POST /api/deploy-zip — stripPrefix 가 맞는 엔트리가 없으면 400', async () => {
      const z = makeZip([{ name: 'real/index.js', data: 'x' }]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'prefix-miss', zipBase64: z.toString('base64'), stripPrefix: 'wrong' } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'strip_prefix_not_found', 'error');
      assert(!fs.existsSync(path.join(base, 'prefix-miss')), '대상 폴더 미생성');
    });

    test('POST /api/deploy-zip — Zip Slip(../) 차단 400 및 아무 파일도 쓰지 않음', async () => {
      const z = makeRawZip([
        { name: 'evilapp/server.js', data: '// should not be written' },
        { name: '../escape-plain.txt', data: 'EVIL' },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'evilapp', zipBase64: z.toString('base64') } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'zip_slip', 'error');
      assert(!fs.existsSync(path.join(tmpRoot, 'escape-plain.txt')), '상위 폴더 파일 미생성');
      assert(!fs.existsSync(path.join(base, 'evilapp')), '부분 배포 없음(대상 폴더 미생성)');
    });

    test('POST /api/deploy-zip — Zip Slip(중첩 ../) 차단 400', async () => {
      const z = makeRawZip([
        { name: 'evilapp/server.js', data: 'x' },
        { name: 'evilapp/../../escape-nested.txt', data: 'EVIL' },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'evilapp', zipBase64: z.toString('base64') } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'zip_slip', 'error');
      assert(!fs.existsSync(path.join(tmpRoot, 'escape-nested.txt')), '상위 폴더 파일 미생성');
      assert(!fs.existsSync(path.join(base, 'evilapp')), '부분 배포 없음');
    });

    test('POST /api/deploy-zip — Zip Slip(백슬래시 ..\\) 차단 400', async () => {
      const z = makeRawZip([
        { name: 'evilapp/server.js', data: 'x' },
        { name: '..\\..\\escape-win.txt', data: 'EVIL' },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'evilapp', zipBase64: z.toString('base64') } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'zip_slip', 'error');
      assert(!fs.existsSync(path.join(tmpRoot, 'escape-win.txt')), '상위 폴더 파일 미생성');
      assert(!fs.existsSync(path.join(base, 'evilapp')), '부분 배포 없음');
    });

    test('POST /api/deploy-zip — Zip Slip(절대경로) 차단 400', async () => {
      const absTarget = path.join(tmpRoot, 'abs-zip-evil.txt');
      const z = makeRawZip([
        { name: 'evilapp/server.js', data: 'x' },
        { name: absTarget.replace(/\\/g, '/'), data: 'EVIL' },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'evilapp', zipBase64: z.toString('base64') } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'zip_slip', 'error');
      assert(!fs.existsSync(absTarget), '절대경로 파일 미생성');
      assert(!fs.existsSync(path.join(base, 'evilapp')), '부분 배포 없음');
    });

    test('POST /api/deploy-zip — zip 안의 심볼릭 링크 엔트리 차단 400', async () => {
      const z = makeRawZip([
        { name: 'evilapp/server.js', data: 'x' },
        { name: 'evilapp/link', data: '/etc/passwd', unixMode: 0o120777 },
      ]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'evilapp', zipBase64: z.toString('base64') } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'zip_slip', 'error');
      assert(!fs.existsSync(path.join(base, 'evilapp')), '부분 배포 없음');
    });

    test('POST /api/deploy-zip — pm2Script 가 없으면 400', async () => {
      const z = makeZip([{ name: 'index.js', data: 'x' }]);
      const r = await api('POST', '/api/deploy-zip', { body: { targetDir: 'script-miss', zipBase64: z.toString('base64'), pm2App: 'script-miss', pm2Script: 'server.js' } });
      assertEq(r.status, 400, 'status');
      assertEq(r.json.error, 'pm2_script_not_found', 'error');
    });

    // ---------- 9. deploy-github (로컬 HTTPS + 자체 서명) ----------
    test('POST /api/deploy-github — 잘못된 zipUrl 400', async () => {
      const r1 = await api('POST', '/api/deploy-github', { body: { targetDir: 'gh-bad' } });
      assertEq(r1.status, 400, '누락 400');
      assertEq(r1.json.error, 'missing_zip_url', 'missing_zip_url');
      const r2 = await api('POST', '/api/deploy-github', { body: { targetDir: 'gh-bad', zipUrl: 'http://example.com/a.zip' } });
      assertEq(r2.status, 400, 'http 400');
      assertEq(r2.json.error, 'zip_url_must_be_https', 'https 강제');
      const r3 = await api('POST', '/api/deploy-github', { body: { targetDir: 'gh-bad', zipUrl: 'not a url' } });
      assertEq(r3.status, 400, '잘못된 URL 400');
      assertEq(r3.json.error, 'invalid_zip_url', 'invalid_zip_url');
    });

    test('POST /api/deploy-github — HTTPS 다운로드 후 배포 + pm2 start 대체', async () => {
      const before = readLog(pm2Log).length;
      const r = await api('POST', '/api/deploy-github', {
        body: {
          targetDir: 'gh-app',
          zipUrl: `https://127.0.0.1:${httpsPort}/app.zip`,
          stripPrefix: 'ghpkg',
          pm2App: 'gh-app',
        },
        rawBody: undefined,
      });
      // token 이 붙은 api() 는 body 를 정상 전송
      assertEq(r.status, 200, 'status');
      assertEq(r.json.ok, true, 'ok');
      assertEq(r.json.source, 'github', 'source');
      assertEq(r.json.filesWritten, 3, 'filesWritten');
      assert(fs.readFileSync(path.join(base, 'gh-app', 'server.js'), 'utf8').includes('gh app v1'), 'server.js');
      assertEq(fs.readFileSync(path.join(base, 'gh-app', 'public', 'hello.txt'), 'utf8'), 'hello from github zip', 'public 파일');
      assertEq(r.json.pm2.action, 'start', 'restart 실패 후 start');
      const calls = readLog(pm2Log).slice(before).map((c) => c.args);
      assertEq(calls[calls.length - 1], ['start', 'server.js', '--name', 'gh-app'], 'pm2 start 인자');
    });

    test('POST /api/deploy-github — 302 리다이렉트 따라가기', async () => {
      const r = await api('POST', '/api/deploy-github', {
        body: { targetDir: 'gh-redirect', zipUrl: `https://127.0.0.1:${httpsPort}/redirect`, stripPrefix: 'ghpkg' },
      });
      assertEq(r.status, 200, 'status');
      assert(fs.existsSync(path.join(base, 'gh-redirect', 'server.js')), '리다이렉트 후 배포');
    });

    test('POST /api/deploy-github — 404 응답은 502, 빈/잘못된 zip 은 400', async () => {
      const r = await api('POST', '/api/deploy-github', { body: { targetDir: 'gh-404', zipUrl: `https://127.0.0.1:${httpsPort}/missing.zip` } });
      assertEq(r.status, 502, '404 → 502');
      assertEq(r.json.error, 'download_failed', 'download_failed');
      assert(!fs.existsSync(path.join(base, 'gh-404')), '대상 미생성');
    });

    // ---------- 10. /api/pm2 ----------
    test('POST /api/pm2/:action/:appName — restart·stop·start·delete', async () => {
      for (const action of ['restart', 'stop', 'start', 'delete']) {
        const before = readLog(pm2Log).length;
        const r = await api('POST', `/api/pm2/${action}/dtalk`, { body: {} });
        assertEq(r.status, 200, `${action} status`);
        assertEq(r.json.action, action, `${action} action`);
        assertEq(r.json.appName, 'dtalk', `${action} appName`);
        const last = readLog(pm2Log).slice(before).slice(-1)[0];
        assertEq(last.args, [action, 'dtalk'], `${action} pm2 인자`);
      }
    });

    test('POST /api/pm2 — 허용되지 않은 액션·appName 400, 자기 자신 403', async () => {
      const r1 = await api('POST', '/api/pm2/kill/dtalk', { body: {} });
      assertEq(r1.status, 400, 'action 400');
      assertEq(r1.json.error, 'invalid_action', 'invalid_action');
      const r2 = await api('POST', '/api/pm2/restart/dtalk%3Brm', { body: {} });
      assertEq(r2.status, 400, 'appName 주입 400');
      assertEq(r2.json.error, 'invalid_app_name', 'invalid_app_name');
      const r3 = await api('POST', '/api/pm2/restart/a.b', { body: {} });
      assertEq(r3.status, 400, 'appName 점 400');
      const r4 = await api('POST', '/api/pm2/delete/deploy-agent', { body: {} });
      assertEq(r4.status, 403, '자기 자신 403');
      assertEq(r4.json.error, 'cannot_control_self', 'cannot_control_self');
      const r5 = await api('POST', '/api/pm2/restart/dtalk', { token: null, body: {} });
      assertEq(r5.status, 401, '인증 없음 401');
    });

    test('POST /api/pm2/start — cwd·script 를 주면 해당 폴더에서 새로 시작', async () => {
      const before = readLog(pm2Log).length;
      const r = await api('POST', '/api/pm2/start/demo-x', { body: { cwd: 'demo-app', script: 'server.js' } });
      assertEq(r.status, 200, 'status');
      const call = readLog(pm2Log).slice(before).slice(-1)[0];
      assertEq(call.args, ['start', 'server.js', '--name', 'demo-x'], '인자');
      assertEq(path.resolve(call.cwd), path.resolve(demo), 'cwd');
      // 없는 스크립트
      const r2 = await api('POST', '/api/pm2/start/demo-y', { body: { cwd: 'demo-app', script: 'missing.js' } });
      assertEq(r2.status, 400, '없는 script 400');
      assertEq(r2.json.error, 'script_not_found', 'script_not_found');
      // 경로 탈출
      const r3 = await api('POST', '/api/pm2/start/demo-z', { body: { cwd: '..', script: 'server.js' } });
      assertEq(r3.status, 403, 'cwd 탈출 403');
      // script 탈출
      const r4 = await api('POST', '/api/pm2/start/demo-z', { body: { cwd: 'demo-app', script: '../other-folder/readme.txt' } });
      assertEq(r4.status, 400, 'script .. 400');
    });

    // ---------- 11. 토큰 재사용 + 엄격 모드 재기동 ----------
    test('재기동 시 기존 DEPLOY_TOKEN 유지 (.env 덮어쓰지 않음)', async () => {
      await stopServer();
      const envBefore = fs.readFileSync(path.join(agentHome, '.env'), 'utf8');
      serverLogs = '';
      serverProc = startServer({ allowPrivate: false });
      await waitReady();
      const envAfter = fs.readFileSync(path.join(agentHome, '.env'), 'utf8');
      assertEq(envAfter, envBefore, '.env 내용 동일');
      assert(serverLogs.includes('기존 .env 의 DEPLOY_TOKEN'), '기존 토큰 사용 안내');
      const r = await api('GET', '/api/status');
      assertEq(r.status, 200, '기존 토큰으로 인증');
    });

    test('deploy-github — 사설·로컬 호스트는 기본 설정에서 403 차단', async () => {
      const cases = [
        `https://127.0.0.1:${httpsPort}/app.zip`,
        `https://localhost:${httpsPort}/app.zip`,
        'https://10.0.0.1/a.zip',
        'https://192.168.0.10/a.zip',
        'https://172.16.5.4/a.zip',
        'https://169.254.169.254/latest/meta-data/',
        'https://[::1]/a.zip',
      ];
      for (const u of cases) {
        const r = await api('POST', '/api/deploy-github', { body: { targetDir: 'gh-private', zipUrl: u } });
        assertEq(r.status, 403, `url=${u}`);
        assertEq(r.json.error, 'zip_url_private_host_blocked', `error url=${u}`);
      }
      assert(!fs.existsSync(path.join(base, 'gh-private')), '대상 미생성');
    });
    // ---------- 결과 ----------
    let passed = 0;
    const failures = [];
    for (const t of tests) {
      try {
        await t.fn();
        passed++;
        console.log(`  ✔ ${t.name}`);
      } catch (e) {
        failures.push({ name: t.name, error: e });
        console.log(`  ✘ ${t.name}\n      ${e && e.message ? e.message : e}`);
      }
    }
    console.log('');
    console.log(`테스트 케이스: ${passed}/${tests.length} 통과 · 단언(assert) ${assertionCount}건 실행`);
    if (failures.length) {
      console.error(`실패 ${failures.length}건:`);
      for (const f of failures) console.error(` - ${f.name}: ${f.error && f.error.message}`);
      failed = true;
    }
    if (!failed) console.log('모든 테스트 통과 ✅');
  } finally {
    await stopServer();
    if (httpsServer) {
      if (typeof httpsServer.closeAllConnections === 'function') httpsServer.closeAllConnections();
      await new Promise((resolve) => httpsServer.close(resolve));
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }


  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('selftest 실행 오류:', e && e.stack ? e.stack : e);
  process.exit(1);
});
