'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * gongsu-server 를 테스트용 임시 폴더 + 임의 포트로 띄운다.
 * opts.env 로 환경변수 덮어쓰기, opts.tmp 로 기존 폴더 재사용(재시작 테스트).
 */
async function startServer(opts = {}) {
  const tmp = opts.tmp || fs.mkdtempSync(path.join(os.tmpdir(), 'gongsu-test-'));
  const port = opts.port || await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: opts.dataDir || path.join(tmp, 'data'),
    PRIVATE_DIR: opts.privateDir || path.join(tmp, 'priv'),
    AUTH_DEV_MODE: '1',
    NODE_ENV: 'test',
    TOSS_API_BASE: '',
    TOSS_MTLS_CERT_PATH: '',
    TOSS_MTLS_KEY_PATH: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    GOOGLE_REDIRECT_URI: '',
    ...(opts.env || {})
  };
  // 빈 문자열은 '미설정'으로 지운다
  Object.keys(env).forEach((k) => { if (env[k] === '') delete env[k]; });
  const child = spawn(NODE, [path.join(ROOT, 'server.js')], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const base = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 8000;
  let up = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + '/health');
      if (r.ok) { up = true; break; }
    } catch (e) {}
    await sleep(80);
  }
  if (!up) {
    try { child.kill(); } catch (e) {}
    throw new Error('server did not start: ' + out);
  }
  return {
    base,
    wsBase: 'ws://127.0.0.1:' + port,
    port,
    tmp,
    child,
    logs: () => out,
    async stop(keepTmp) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) {} resolve(); }, 1500);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
      if (!keepTmp && !opts.tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {} }
    }
  };
}

async function api(base, method, p, opt = {}) {
  const headers = { ...(opt.headers || {}) };
  if (opt.token) headers.Authorization = 'Bearer ' + opt.token;
  const init = { method, headers };
  if (opt.body !== undefined) {
    if (Buffer.isBuffer(opt.body)) {
      init.body = opt.body;
    } else if (typeof opt.body === 'string') {
      init.body = opt.body;
    } else {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      init.body = JSON.stringify(opt.body);
    }
  }
  const r = await fetch(base + p, init);
  const ct = r.headers.get('content-type') || '';
  let data = null;
  let buf = null;
  if (ct.indexOf('application/json') !== -1) {
    data = await r.json();
  } else {
    const ab = await r.arrayBuffer();
    buf = Buffer.from(ab);
  }
  return { status: r.status, data, buf, headers: r.headers };
}

async function devLogin(base, devKey, name) {
  const r = await api(base, 'POST', '/api/auth/dev', { body: { devKey, name: name || devKey } });
  if (r.status !== 200) throw new Error('dev login failed: ' + JSON.stringify(r.data));
  return r.data;
}

async function createTeam(base, token, name) {
  const r = await api(base, 'POST', '/api/teams', { token, body: { name } });
  if (r.status !== 200) throw new Error('create team failed: ' + JSON.stringify(r.data));
  return r.data.team;
}

async function joinTeam(base, token, inviteCode, displayName) {
  const r = await api(base, 'POST', '/api/teams/join', { token, body: { inviteCode, displayName } });
  if (r.status !== 200) throw new Error('join team failed: ' + JSON.stringify(r.data));
  return r.data.team;
}

/* 아주 작은 유효 PNG 1x1 (매직 바이트 검사 통과용) */
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex'
);

function makePdf(text) {
  return Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n% ' + (text || 'gongsu') + '\n', 'utf8');
}

module.exports = { startServer, api, devLogin, createTeam, joinTeam, sleep, freePort, PNG_1X1, makePdf };
