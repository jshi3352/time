#!/usr/bin/env node
'use strict';

/*
 * 홈서버 원격 배포 에이전트 (deploy-agent)
 * ------------------------------------------------------------
 * - 포트: 기본 3004 (PORT 환경변수)
 * - 관리 범위: BASE_DIR (기본값: 이 폴더의 상위 폴더 = C:\my_servers)
 * - 인증: Authorization: Bearer <DEPLOY_TOKEN>  (GET /health 제외)
 * - 첫 실행 시 .env 에 DEPLOY_TOKEN(32바이트 랜덤 hex) 자동 생성
 * - 외부 의존성: adm-zip 하나 (나머지는 Node 내장 모듈)
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

const APP_DIR = path.resolve(__dirname);
const ENV_FILE = path.join(APP_DIR, '.env');
const PKG_VERSION = require('./package.json').version;

// ---------------------------------------------------------------------------
// .env 로드 / 자동 생성
// ---------------------------------------------------------------------------
function parseEnvContent(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function upsertEnvValue(key, value) {
  let text = '';
  try {
    text = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (_) {
    text = '';
  }
  const lines = text.split(/\r?\n/);
  const re = new RegExp('^\\s*' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=');
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) {
      lines[i] = key + '=' + value;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    // 끝의 빈 줄 정리 후 한 줄 추가
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(key + '=' + value);
  }
  fs.writeFileSync(ENV_FILE, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(ENV_FILE, 0o600);
  } catch (_) {
    /* Windows에서는 의미 없음 */
  }
}

const fileEnv = fs.existsSync(ENV_FILE) ? parseEnvContent(fs.readFileSync(ENV_FILE, 'utf8')) : {};
for (const [k, v] of Object.entries(fileEnv)) {
  if (process.env[k] === undefined) process.env[k] = v;
}

let TOKEN = process.env.DEPLOY_TOKEN || '';
let tokenCreated = false;
if (!TOKEN) {
  TOKEN = crypto.randomBytes(32).toString('hex');
  tokenCreated = true;
  upsertEnvValue('DEPLOY_TOKEN', TOKEN);
  process.env.DEPLOY_TOKEN = TOKEN;
}

const PORT = Number(process.env.PORT) || 3004;
const HOST = process.env.HOST || undefined; // 기본: 지정 안 함(기존 홈서버처럼 모든 인터페이스)
const BASE_DIR = path.resolve(process.env.BASE_DIR || path.join(APP_DIR, '..'));
const MAX_ZIP_BYTES = Number(process.env.MAX_ZIP_BYTES) || 100 * 1024 * 1024;
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES) || Math.ceil(MAX_ZIP_BYTES * 1.4) + 1024 * 1024;
const MAX_READ_BYTES = Number(process.env.MAX_READ_BYTES) || 5 * 1024 * 1024;
const MAX_WRITE_BYTES = Number(process.env.MAX_WRITE_BYTES) || 20 * 1024 * 1024;
const NPM_INSTALL_TIMEOUT_MS = Number(process.env.NPM_INSTALL_TIMEOUT_MS) || 300000;
const PM2_TIMEOUT_MS = Number(process.env.PM2_TIMEOUT_MS) || 60000;
const LOGS_TIMEOUT_MS = Number(process.env.LOGS_TIMEOUT_MS) || 20000;
const ALLOW_PRIVATE_ZIP_URL = process.env.DEPLOY_ALLOW_PRIVATE_ZIP_URL === '1';

const SELF_APP_NAME = 'deploy-agent';
const DEFAULT_PRESERVE = ['data', '.env', 'node_modules'];
const SAFE_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const PM2_ACTIONS = ['restart', 'stop', 'start', 'delete'];
const MAX_ZIP_ENTRIES = 20000;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 512 * 1024 * 1024;
const MAX_ZIP_FILE_UNCOMPRESSED = 256 * 1024 * 1024;

try {
  fs.mkdirSync(BASE_DIR, { recursive: true });
} catch (e) {
  console.error('[deploy-agent] BASE_DIR 을 만들지 못했습니다:', BASE_DIR, e.message);
}

// ---------------------------------------------------------------------------
// 공통 유틸
// ---------------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

function stripAnsi(s) {
  return String(s || '').replace(/\x1B\[[0-?]*[ -\/]*[@-~]/g, '');
}

function tailText(s, max) {
  const t = String(s || '');
  if (t.length <= max) return t;
  return '…(앞부분 생략)…\n' + t.slice(t.length - max);
}

function normCompare(p) {
  const r = path.resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isWithinDir(parent, child) {
  const p = normCompare(parent);
  const c = normCompare(child);
  if (c === p) return true;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(prefix);
}

function relFromBase(absPath) {
  return path.relative(path.resolve(BASE_DIR), absPath).split(path.sep).join('/');
}

function realBaseDir() {
  try {
    return normCompare(fs.realpathSync(BASE_DIR));
  } catch (_) {
    return normCompare(BASE_DIR);
  }
}

// 실제 파일 시스템 기준(심볼릭 링크·정션 추적)으로 BASE_DIR 안인지 확인
function realInsideExisting(absPath) {
  let cur = path.resolve(absPath);
  for (;;) {
    try {
      const real = fs.realpathSync(cur);
      const rn = process.platform === 'win32' ? real.toLowerCase() : real;
      const rb = realBaseDir();
      if (rn === rb) return true;
      const prefix = rb.endsWith(path.sep) ? rb : rb + path.sep;
      return rn.startsWith(prefix);
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return false;
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  }
}

function normalizeUserPath(input) {
  if (typeof input !== 'string') return null;
  if (input.includes('\0')) return null;
  if (process.platform !== 'win32') return input.replace(/\\/g, '/');
  return input;
}

/**
 * BASE_DIR 기준으로 안전한 절대 경로를 반환.
 * - 상대 경로는 BASE_DIR 기준으로 해석
 * - 절대 경로는 BASE_DIR 내부일 때만 허용
 * - `..` 등으로 BASE_DIR 밖이면 403
 * - 심볼릭 링크가 BASE_DIR 밖을 가리키면 403
 */
function resolveSafe(input, { allowRoot = true, what = 'path' } = {}) {
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_path', `${what} must be a string`);
  if (input.length > 1000) throw new HttpError(400, 'invalid_path', `${what} is too long`);
  const norm = normalizeUserPath(input);
  if (norm === null) throw new HttpError(400, 'invalid_path', `${what} contains an invalid character`);
  const resolved = path.resolve(BASE_DIR, norm);
  if (!isWithinDir(BASE_DIR, resolved)) {
    throw new HttpError(403, 'path_outside_base', `${what} is outside BASE_DIR`);
  }
  const baseAbs = path.resolve(BASE_DIR);
  if (!allowRoot && normCompare(resolved) === normCompare(baseAbs)) {
    throw new HttpError(400, 'invalid_path', `${what} cannot be the BASE_DIR root`);
  }
  if (!realInsideExisting(resolved)) {
    throw new HttpError(403, 'path_outside_base', `${what} resolves outside BASE_DIR`);
  }
  return resolved;
}

function validateAppName(name, field = 'appName') {
  if (typeof name !== 'string' || !SAFE_NAME_RE.test(name)) {
    throw new HttpError(400, 'invalid_app_name', `${field} must match [a-zA-Z0-9_-]{1,64}`);
  }
  return name;
}

function validatePm2Script(script) {
  if (script === undefined || script === null || script === '') return null;
  if (typeof script !== 'string' || script.length > 200) {
    throw new HttpError(400, 'invalid_script', 'pm2Script must be a short relative path');
  }
  const norm = script.replace(/\\/g, '/').trim();
  if (!norm || norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.includes('\0')) {
    throw new HttpError(400, 'invalid_script', 'pm2Script must be a relative path inside the project');
  }
  if (norm.split('/').includes('..')) {
    throw new HttpError(400, 'invalid_script', 'pm2Script must not contain ..');
  }
  if (!/^[A-Za-z0-9._\-\/]+$/.test(norm)) {
    throw new HttpError(400, 'invalid_script', 'pm2Script contains unsupported characters');
  }
  return norm;
}

// ---------------------------------------------------------------------------
// 명령 실행 (pm2 / npm)
// ---------------------------------------------------------------------------
function runCommand(command, args, { cwd = BASE_DIR, timeoutMs = 30000, env = process.env, maxBuffer = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer = null;
    try {
      if (isWin) {
        const file = /\.(cmd|bat|exe)$/i.test(command) ? command : command + '.cmd';
        child = spawn(file, args, {
          cwd,
          env,
          windowsHide: true,
          shell: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        child = spawn(command, args, {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }
    } catch (e) {
      return finish({ exitCode: -1, timedOut: false, stdout: '', stderr: String(e.message || e), error: String(e.message || e) });
    }

    const append = (which, chunk) => {
      const s = chunk.toString('utf8');
      if (which === 'out') {
        if (stdout.length < maxBuffer) stdout += s.slice(0, maxBuffer - stdout.length);
      } else if (stderr.length < maxBuffer) {
        stderr += s.slice(0, maxBuffer - stderr.length);
      }
    };
    child.stdout.on('data', (c) => append('out', c));
    child.stderr.on('data', (c) => append('err', c));

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          if (isWin) {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          } else {
            child.kill('SIGKILL');
          }
        } catch (_) {
          /* ignore */
        }
        // close 이벤트가 오지 않는 경우를 대비
        setTimeout(() => finish({ exitCode: -1, timedOut: true, stdout, stderr, error: 'timeout' }), 1500);
      }, timeoutMs);
    }

    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      finish({ exitCode: -1, timedOut, stdout, stderr, error: String(e.message || e) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      finish({ exitCode: typeof code === 'number' ? code : -1, timedOut, stdout, stderr });
    });
  });
}

const NPM_CMD = 'npm';
const PM2_CMD = 'pm2';

async function npmInstall(targetDir) {
  const r = await runCommand(NPM_CMD, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: targetDir,
    timeoutMs: NPM_INSTALL_TIMEOUT_MS,
  });
  return {
    ran: true,
    ok: !r.error && !r.timedOut && r.exitCode === 0,
    exitCode: r.exitCode,
    timedOut: !!r.timedOut,
    output: tailText(stripAnsi(r.stdout + (r.stderr ? '\n' + r.stderr : '')), 4000),
  };
}

async function pm2Run(args, cwd) {
  const r = await runCommand(PM2_CMD, args, { cwd, timeoutMs: PM2_TIMEOUT_MS });
  return {
    ok: !r.error && !r.timedOut && r.exitCode === 0,
    exitCode: r.exitCode,
    timedOut: !!r.timedOut,
    output: tailText(stripAnsi(r.stdout + (r.stderr ? '\n' + r.stderr : '')).trim(), 4000),
  };
}

async function pm2Jlist() {
  const r = await runCommand(PM2_CMD, ['jlist'], { cwd: BASE_DIR, timeoutMs: PM2_TIMEOUT_MS });
  if (r.error || r.timedOut || !r.stdout.trim()) {
    return {
      available: false,
      error: r.timedOut ? 'pm2_timeout' : r.error || r.stderr.trim() || `pm2 exited with code ${r.exitCode}`,
      processes: [],
    };
  }
  let list;
  try {
    const text = r.stdout;
    // pm2 가 첫 데몬 기동 시 `[PM2] ...` 안내 문구를 먼저 출력할 수 있으므로 JSON 배열 시작을 찾는다.
    let start = text.indexOf('[{');
    if (start < 0) {
      const nl = text.lastIndexOf('\n[');
      if (nl >= 0) start = nl + 1;
    }
    if (start < 0) start = text.indexOf('[');
    list = JSON.parse(start >= 0 ? text.slice(start) : text);
    if (!Array.isArray(list)) throw new Error('not an array');
  } catch (e) {
    return { available: false, error: 'invalid_pm2_output', processes: [] };
  }
  const processes = list.map((p) => {
    const env = p.pm2_env || {};
    const started = typeof env.pm_uptime === 'number' ? env.pm_uptime : null;
    return {
      name: env.name || p.name || null,
      id: typeof env.pm_id === 'number' ? env.pm_id : p.pm_id ?? null,
      pid: p.pid || null,
      status: env.status || null,
      restarts: typeof env.restart_time === 'number' ? env.restart_time : null,
      startedAt: started ? new Date(started).toISOString() : null,
      uptimeMs: started ? Math.max(0, Date.now() - started) : null,
      script: env.pm_exec_path || env.pm_entry || null,
      cwd: env.pm_cwd || null,
      memory: p.monit && typeof p.monit.memory === 'number' ? p.monit.memory : null,
      cpu: p.monit && typeof p.monit.cpu === 'number' ? p.monit.cpu : null,
      nodeVersion: env.node_version || null,
    };
  });
  return { available: true, processes };
}

async function pm2Logs(appName, lines) {
  const r = await runCommand(PM2_CMD, ['logs', appName, '--nostream', '--lines', String(lines)], {
    cwd: BASE_DIR,
    timeoutMs: LOGS_TIMEOUT_MS,
  });
  const output = tailText(stripAnsi(r.stdout + (r.stderr ? (r.stdout ? '\n' : '') + r.stderr : '')), 200000);
  return { ...r, output };
}

// ---------------------------------------------------------------------------
// 파일 목록·읽기·쓰기
// ---------------------------------------------------------------------------
async function filesList(body) {
  const target = resolveSafe(body.path === undefined ? '' : body.path, { allowRoot: true, what: 'path' });
  let st;
  try {
    st = await fsp.stat(target);
  } catch (e) {
    if (e.code === 'ENOENT') throw new HttpError(404, 'not_found', 'path does not exist');
    throw e;
  }
  if (!st.isDirectory()) throw new HttpError(400, 'not_a_directory', 'path is not a directory');
  const dirents = await fsp.readdir(target, { withFileTypes: true });
  const entries = [];
  for (const d of dirents) {
    const full = path.join(target, d.name);
    let info = null;
    try {
      info = await fsp.lstat(full);
    } catch (_) {
      /* ignore */
    }
    let isDir = d.isDirectory();
    let isSymlink = d.isSymbolicLink();
    if (isSymlink) {
      try {
        const s = await fsp.stat(full);
        isDir = s.isDirectory();
      } catch (_) {
        /* broken symlink */
      }
    }
    entries.push({
      name: d.name,
      type: isDir ? 'directory' : 'file',
      isDirectory: isDir,
      isFile: !isDir,
      isSymbolicLink: isSymlink,
      size: info && !isDir ? info.size : null,
      mtime: info ? info.mtime.toISOString() : null,
    });
  }
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return { ok: true, path: relFromBase(target), entries };
}

async function filesRead(body) {
  if (typeof body.path !== 'string' || !body.path) throw new HttpError(400, 'invalid_path', 'path is required');
  const target = resolveSafe(body.path, { allowRoot: false, what: 'path' });
  let st;
  try {
    st = await fsp.stat(target);
  } catch (e) {
    if (e.code === 'ENOENT') throw new HttpError(404, 'not_found', 'file does not exist');
    throw e;
  }
  if (st.isDirectory()) throw new HttpError(400, 'is_directory', 'path is a directory');
  if (st.size > MAX_READ_BYTES) {
    throw new HttpError(413, 'file_too_large', `file is larger than ${MAX_READ_BYTES} bytes`);
  }
  const buf = await fsp.readFile(target);
  const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
  return {
    ok: true,
    path: relFromBase(target),
    size: st.size,
    mtime: st.mtime.toISOString(),
    encoding,
    content: buf.toString(encoding),
  };
}

async function filesWrite(body) {
  if (typeof body.path !== 'string' || !body.path) throw new HttpError(400, 'invalid_path', 'path is required');
  if (typeof body.content !== 'string') throw new HttpError(400, 'invalid_content', 'content must be a string');
  const target = resolveSafe(body.path, { allowRoot: false, what: 'path' });
  const baseAbs = path.resolve(BASE_DIR);
  if (normCompare(target) === normCompare(baseAbs)) throw new HttpError(400, 'invalid_path', 'path must point to a file');
  if (/[\\/]$/.test(body.path)) throw new HttpError(400, 'invalid_path', 'path must point to a file, not a directory');

  const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
  const data = Buffer.from(body.content, encoding);
  if (data.length > MAX_WRITE_BYTES) {
    throw new HttpError(413, 'content_too_large', `content is larger than ${MAX_WRITE_BYTES} bytes`);
  }

  // 기존 대상이 디렉토리·심볼릭 링크면 거부
  try {
    const lst = await fsp.lstat(target);
    if (lst.isDirectory()) throw new HttpError(400, 'is_directory', 'path is a directory');
    if (lst.isSymbolicLink()) throw new HttpError(403, 'symlink_not_allowed', 'refusing to write through a symbolic link');
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e.code !== 'ENOENT') throw e;
  }

  await fsp.mkdir(path.dirname(target), { recursive: true });
  if (!realInsideExisting(path.dirname(target))) {
    throw new HttpError(403, 'path_outside_base', 'destination resolves outside BASE_DIR');
  }
  await fsp.writeFile(target, data);
  return { ok: true, path: relFromBase(target), size: data.length, bytes: data.length, encoding };
}

// ---------------------------------------------------------------------------
// 배포 (zip)
// ---------------------------------------------------------------------------
function normalizeStripPrefix(stripPrefix) {
  if (stripPrefix === undefined || stripPrefix === null || stripPrefix === '') return '';
  if (typeof stripPrefix !== 'string') throw new HttpError(400, 'invalid_strip_prefix', 'stripPrefix must be a string');
  let sp = stripPrefix.replace(/\\/g, '/').trim();
  sp = sp.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!sp) return '';
  if (sp.includes('\0') || sp.split('/').includes('..')) {
    throw new HttpError(400, 'invalid_strip_prefix', 'stripPrefix must not contain ..');
  }
  return sp + '/';
}

function normalizePreserve(preserve) {
  if (preserve === undefined || preserve === null) return DEFAULT_PRESERVE.slice();
  if (!Array.isArray(preserve) || preserve.some((x) => typeof x !== 'string')) {
    throw new HttpError(400, 'invalid_preserve', 'preserve must be an array of strings');
  }
  const out = [];
  for (const raw of preserve) {
    let p = raw.replace(/\\/g, '/').trim();
    p = p.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!p) continue;
    if (p.includes('\0') || p.split('/').includes('..')) {
      throw new HttpError(400, 'invalid_preserve', 'preserve entries must not contain ..');
    }
    out.push(p);
  }
  return out;
}

function parseDeployParams(body) {
  if (typeof body.targetDir !== 'string' || !body.targetDir.trim()) {
    throw new HttpError(400, 'missing_target_dir', 'targetDir is required');
  }
  const targetRoot = resolveSafe(body.targetDir, { allowRoot: false, what: 'targetDir' });
  // 에이전트 자기 자신(또는 그 하위)으로의 배포는 막는다 — 실행 중인 에이전트가 통째로 바뀌는 사고 방지
  if (isWithinDir(APP_DIR, targetRoot)) {
    throw new HttpError(403, 'cannot_deploy_into_agent', 'targetDir cannot be the deploy-agent folder itself');
  }

  const stripPrefixRaw = typeof body.stripPrefix === 'string' ? body.stripPrefix : '';
  const prefix = normalizeStripPrefix(body.stripPrefix);
  const preserve = normalizePreserve(body.preserve);

  if (body.runNpmInstall !== undefined && typeof body.runNpmInstall !== 'boolean') {
    throw new HttpError(400, 'invalid_runNpmInstall', 'runNpmInstall must be a boolean');
  }
  const runNpmInstall = body.runNpmInstall === true;

  let pm2App = null;
  if (body.pm2App !== undefined && body.pm2App !== null && body.pm2App !== '') {
    validateAppName(body.pm2App, 'pm2App');
    if (body.pm2App === SELF_APP_NAME) {
      throw new HttpError(403, 'cannot_control_self', 'pm2App cannot be deploy-agent itself');
    }
    pm2App = body.pm2App;
  }
  let pm2Script = null;
  if (body.pm2Script !== undefined && body.pm2Script !== null && body.pm2Script !== '') {
    pm2Script = validatePm2Script(body.pm2Script);
  }

  return { targetRoot, targetRel: relFromBase(targetRoot), prefix, stripPrefixRaw, preserve, runNpmInstall, pm2App, pm2Script };
}

function isPreserved(relName, preserve) {
  for (const p of preserve) {
    if (relName === p || relName.startsWith(p + '/')) return true;
  }
  return false;
}

function writeStagedFile(stagingDir, relName, data) {
  const out = path.resolve(stagingDir, relName);
  if (!isWithinDir(stagingDir, out)) throw new HttpError(400, 'zip_slip', `unsafe zip entry: ${relName}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, data);
  return out;
}

async function deployFromZipBuffer({ zipBuffer, params, source }) {
  const startedAt = Date.now();
  const { targetRoot, targetRel, prefix, stripPrefixRaw, preserve, runNpmInstall, pm2App, pm2Script } = params;

  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new HttpError(400, 'invalid_zip', 'zip data is empty or too small');
  }
  if (zipBuffer.length > MAX_ZIP_BYTES) {
    throw new HttpError(413, 'zip_too_large', `zip is larger than ${MAX_ZIP_BYTES} bytes`);
  }
  if (zipBuffer[0] !== 0x50 || zipBuffer[1] !== 0x4b) {
    throw new HttpError(400, 'invalid_zip', 'data is not a zip archive');
  }

  let zip;
  let entries;
  try {
    zip = new AdmZip(zipBuffer);
    entries = zip.getEntries();
  } catch (e) {
    throw new HttpError(400, 'invalid_zip', 'failed to read zip archive: ' + (e.message || e));
  }
  if (!Array.isArray(entries)) throw new HttpError(400, 'invalid_zip', 'zip archive has no entries');
  if (entries.length > MAX_ZIP_ENTRIES) throw new HttpError(413, 'too_many_zip_entries', `zip has too many entries (>${MAX_ZIP_ENTRIES})`);

  // ---- 1단계: 모든 엔트리 이름을 먼저 검증 (하나라도 위험하면 아무것도 쓰지 않음) ----
  const planned = []; // { relName, entry }
  let totalUncompressed = 0;
  let matchedBeforePrefix = 0;
  let ignoredOutsidePrefix = 0;
  let skippedPreserved = 0;
  let directoryEntries = 0;

  for (const entry of entries) {
    const rawName = String(entry.entryName || '');
    const name = rawName.replace(/\\/g, '/');

    // Zip Slip 차단
    if (!name || name.includes('\0')) throw new HttpError(400, 'zip_slip', 'zip contains an entry with an invalid name');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
      throw new HttpError(400, 'zip_slip', `zip contains an absolute path entry: ${rawName}`);
    }
    const parts = name.split('/');
    if (parts.includes('..') || parts.includes('.')) {
      throw new HttpError(400, 'zip_slip', `zip contains a path traversal entry: ${rawName}`);
    }
    // 심볼릭 링크 엔트리 차단 (유닉스 모드 비트 S_IFLNK)
    const unixMode = ((entry.header && entry.header.attr) || 0) >>> 16;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new HttpError(400, 'zip_slip', `zip contains a symbolic link entry: ${rawName}`);
    }

    const isDir = name.endsWith('/') || entry.isDirectory;
    if (isDir) {
      // 디렉토리 엔트리는 파일 경로를 만들 때 자동 생성되므로 개수만 확인
      directoryEntries++;
      continue;
    }

    // stripPrefix 적용
    let rel = name;
    if (prefix) {
      if (!name.startsWith(prefix)) {
        ignoredOutsidePrefix++;
        continue;
      }
      rel = name.slice(prefix.length);
      if (!rel) continue;
    }
    matchedBeforePrefix++;

    // 보존 대상(preserve)은 건드리지 않음
    if (isPreserved(rel, preserve)) {
      skippedPreserved++;
      continue;
    }

    // 대상 경로 최종 확인 (이중 방어)
    const destCheck = path.resolve(targetRoot, rel);
    if (!isWithinDir(targetRoot, destCheck) || normCompare(destCheck) === normCompare(targetRoot)) {
      throw new HttpError(400, 'zip_slip', `zip entry escapes the target folder: ${rawName}`);
    }

    const size = entry.header && typeof entry.header.size === 'number' ? entry.header.size : NaN;
    if (Number.isFinite(size)) {
      if (size > MAX_ZIP_FILE_UNCOMPRESSED) throw new HttpError(413, 'zip_entry_too_large', `zip entry is too large: ${rawName}`);
      totalUncompressed += size;
      if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED) throw new HttpError(413, 'zip_too_large', 'zip expands to too much data');
    }

    planned.push({ rel, entry, rawName });
  }

  if (prefix && matchedBeforePrefix === 0) {
    throw new HttpError(400, 'strip_prefix_not_found', `no zip entries start with stripPrefix "${stripPrefixRaw}"`);
  }

  // ---- 2단계: 임시 폴더에 안전하게 풀기 ----
  const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'deploy-agent-'));
  const staged = []; // { rel, srcPath, size }
  let bytesWritten = 0;
  try {
    for (const item of planned) {
      let data;
      try {
        data = item.entry.getData();
      } catch (e) {
        throw new HttpError(400, 'invalid_zip', `failed to extract zip entry "${item.rawName}": ${e.message || e}`);
      }
      if (data.length > MAX_ZIP_FILE_UNCOMPRESSED) throw new HttpError(413, 'zip_entry_too_large', `zip entry is too large: ${item.rawName}`);
      bytesWritten += data.length;
      if (bytesWritten > MAX_ZIP_TOTAL_UNCOMPRESSED) throw new HttpError(413, 'zip_too_large', 'zip expands to too much data');
      const srcPath = writeStagedFile(staging, item.rel, data);
      staged.push({ rel: item.rel, srcPath, size: data.length });
    }

    // ---- 3단계: 대상 폴더에 덮어쓰기 (기존 preserve 항목은 그대로 둠) ----
    await fsp.mkdir(targetRoot, { recursive: true });
    if (!realInsideExisting(targetRoot)) throw new HttpError(403, 'path_outside_base', 'targetDir resolves outside BASE_DIR');

    let filesWritten = 0;
    for (const f of staged) {
      const dest = path.resolve(targetRoot, f.rel);
      if (!isWithinDir(targetRoot, dest)) throw new HttpError(400, 'zip_slip', `unsafe destination: ${f.rel}`);

      // 기존 대상이 심볼릭 링크면 거부 (밖으로 쓰기 방지)
      try {
        const lst = await fsp.lstat(dest);
        if (lst.isSymbolicLink()) throw new HttpError(403, 'symlink_not_allowed', `refusing to overwrite symbolic link: ${f.rel}`);
        if (lst.isDirectory()) throw new HttpError(400, 'is_directory', `cannot overwrite directory with file: ${f.rel}`);
      } catch (e) {
        if (e instanceof HttpError) throw e;
        if (e.code !== 'ENOENT') throw e;
      }

      await fsp.mkdir(path.dirname(dest), { recursive: true });
      if (!realInsideExisting(path.dirname(dest))) {
        throw new HttpError(403, 'path_outside_base', `destination resolves outside BASE_DIR: ${f.rel}`);
      }
      await fsp.copyFile(f.srcPath, dest);
      filesWritten++;
    }

    // ---- 4단계: npm install (요청한 경우) ----
    let npmResult = null;
    if (runNpmInstall) {
      npmResult = await npmInstall(targetRoot);
      if (!npmResult.ok) {
        throw new HttpError(500, 'npm_install_failed', 'npm install --omit=dev failed', {
          details: { targetDir: targetRel, filesWritten, preservedSkipped: skippedPreserved, npm: npmResult },
        });
      }
    }

    // ---- 5단계: pm2 restart (없으면 start) ----
    let pm2Result = null;
    if (pm2App) {
      const scriptRel = pm2Script || 'server.js';
      const scriptAbs = path.resolve(targetRoot, scriptRel);
      if (!isWithinDir(targetRoot, scriptAbs) || !fs.existsSync(scriptAbs)) {
        throw new HttpError(400, 'pm2_script_not_found', `pm2Script "${scriptRel}" was not found in ${targetRel}`);
      }
      let r = await pm2Run(['restart', pm2App], targetRoot);
      let action = 'restart';
      if (!r.ok) {
        action = 'start';
        r = await pm2Run(['start', scriptRel, '--name', pm2App], targetRoot);
      }
      pm2Result = { action, app: pm2App, script: scriptRel, ok: r.ok, exitCode: r.exitCode, output: r.output };
      if (!r.ok) {
        throw new HttpError(500, 'pm2_failed', `pm2 ${action} ${pm2App} failed`, {
          details: { targetDir: targetRel, filesWritten, preservedSkipped: skippedPreserved, npm: npmResult, pm2: pm2Result },
        });
      }
    }

    return {
      ok: true,
      source: source || 'zip',
      targetDir: targetRel,
      stripPrefix: stripPrefixRaw || null,
      filesWritten,
      preservedSkipped: skippedPreserved,
      ignoredOutsidePrefix,
      directoryEntries,
      bytesWritten,
      npm: npmResult,
      pm2: pm2Result,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    try {
      await fsp.rm(staging, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

function decodeZipBase64(b64) {
  if (typeof b64 !== 'string' || !b64.trim()) {
    throw new HttpError(400, 'missing_zip', 'zipBase64 is required');
  }
  // data URL 접두사도 허용
  const cleaned = b64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(cleaned)) {
    throw new HttpError(400, 'invalid_zip', 'zipBase64 is not valid base64');
  }
  const buf = Buffer.from(cleaned.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!buf.length) throw new HttpError(400, 'invalid_zip', 'zipBase64 decoded to an empty buffer');
  return buf;
}

// ---------------------------------------------------------------------------
// deploy-github (HTTPS zip 다운로드)
// ---------------------------------------------------------------------------
function isPrivateHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.startsWith('::ffff:')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (h.includes(':')) {
    return h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd');
  }
  return false;
}

function validateZipUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'missing_zip_url', 'zipUrl is required');
  let u;
  try {
    u = new URL(raw.trim());
  } catch (_) {
    throw new HttpError(400, 'invalid_zip_url', 'zipUrl is not a valid URL');
  }
  if (u.protocol !== 'https:') throw new HttpError(400, 'zip_url_must_be_https', 'zipUrl must use https://');
  if (!ALLOW_PRIVATE_ZIP_URL && isPrivateHostname(u.hostname)) {
    throw new HttpError(403, 'zip_url_private_host_blocked', 'zipUrl host must be a public https host');
  }
  return u;
}

function downloadZipUrl(urlObj, redirects = 0, maxBytes = MAX_ZIP_BYTES) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    let req;
    try {
      req = https.get(
        urlObj,
        {
          headers: {
            'User-Agent': 'deploy-agent/' + PKG_VERSION,
            Accept: 'application/zip, application/octet-stream, */*',
          },
          timeout: 120000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirects >= 5) return done(reject, new HttpError(502, 'too_many_redirects', 'too many redirects'));
            let next;
            try {
              next = new URL(res.headers.location, urlObj);
            } catch (_) {
              return done(reject, new HttpError(502, 'download_failed', 'invalid redirect location'));
            }
            if (next.protocol !== 'https:') return done(reject, new HttpError(400, 'zip_url_must_be_https', 'redirected to a non-https URL'));
            if (!ALLOW_PRIVATE_ZIP_URL && isPrivateHostname(next.hostname)) {
              return done(reject, new HttpError(403, 'zip_url_private_host_blocked', 'redirected to a private host'));
            }
            downloadZipUrl(next, redirects + 1, maxBytes).then(
              (buf) => done(resolve, buf),
              (err) => done(reject, err)
            );
            return;
          }
          if (status !== 200) {
            res.resume();
            return done(reject, new HttpError(502, 'download_failed', `zip download returned HTTP ${status}`));
          }
          const lenHeader = Number(res.headers['content-length']);
          if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
            res.destroy();
            return done(reject, new HttpError(413, 'zip_too_large', `zip is larger than ${maxBytes} bytes`));
          }
          const chunks = [];
          let total = 0;
          res.on('data', (c) => {
            total += c.length;
            if (total > maxBytes) {
              res.destroy();
              done(reject, new HttpError(413, 'zip_too_large', `zip is larger than ${maxBytes} bytes`));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            if (total === 0) return done(reject, new HttpError(502, 'download_failed', 'downloaded zip was empty'));
            done(resolve, Buffer.concat(chunks));
          });
          res.on('error', (e) => done(reject, new HttpError(502, 'download_failed', 'download stream error: ' + (e.message || e))));
        }
      );
    } catch (e) {
      return done(reject, new HttpError(502, 'download_failed', String(e.message || e)));
    }
    req.on('timeout', () => {
      req.destroy();
      done(reject, new HttpError(504, 'download_timeout', 'zip download timed out'));
    });
    req.on('error', (e) => done(reject, new HttpError(502, 'download_failed', 'download failed: ' + (e.message || e))));
  });
}

// ---------------------------------------------------------------------------
// HTTP 서버
// ---------------------------------------------------------------------------
function sendJson(res, status, obj, extraHeaders) {
  if (res.headersSent) return;
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(new HttpError(413, 'payload_too_large', `request body exceeds ${MAX_BODY_BYTES} bytes`));
      if (size === 0) return resolve({});
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (_) {
        return reject(new HttpError(400, 'invalid_json', 'request body must be valid JSON'));
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new HttpError(400, 'invalid_json', 'request body must be a JSON object'));
      }
      resolve(parsed);
    });
    req.on('error', (e) => reject(new HttpError(400, 'request_error', String(e.message || e))));
  });
}

function tokenMatches(authHeader) {
  if (typeof authHeader !== 'string') return false;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const provided = m[1].trim();
  if (!provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(TOKEN, 'utf8').digest();
  try {
    return crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

async function handleStatus() {
  const baseAbs = path.resolve(BASE_DIR);
  let dirents = [];
  try {
    dirents = await fsp.readdir(baseAbs, { withFileTypes: true });
  } catch (_) {
    dirents = [];
  }
  const folders = [];
  for (const d of dirents) {
    const full = path.join(baseAbs, d.name);
    let st = null;
    try {
      st = await fsp.stat(full);
    } catch (_) {
      continue;
    }
    if (!st.isDirectory()) continue;
    folders.push({
      name: d.name,
      hasPackageJson: fs.existsSync(path.join(full, 'package.json')),
      hasServerJs: fs.existsSync(path.join(full, 'server.js')),
      hasEnv: fs.existsSync(path.join(full, '.env')),
      mtime: st.mtime.toISOString(),
    });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  const pm2 = await pm2Jlist();
  return {
    ok: true,
    baseDir: BASE_DIR,
    folders,
    pm2,
    agent: { version: PKG_VERSION, port: PORT, node: process.version, uptimeSec: Math.round(process.uptime()) },
  };
}

async function route(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  let segments;
  try {
    segments = pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch (_) {
    throw new HttpError(400, 'invalid_url', 'invalid URL encoding');
  }

  // 인증 없이 허용되는 엔드포인트
  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { ok: true, service: 'deploy-agent', baseDir: BASE_DIR });
  }
  if (method === 'GET' && pathname === '/') {
    return sendJson(res, 200, {
      ok: true,
      service: 'deploy-agent',
      version: PKG_VERSION,
      auth: 'Bearer token required for /api/* (see README.md)',
    });
  }

  // /api/* 는 모두 인증 필수
  if (segments[0] === 'api') {
    if (!tokenMatches(req.headers['authorization'])) {
      return sendJson(res, 401, { ok: false, error: 'unauthorized', message: 'Authorization: Bearer <DEPLOY_TOKEN> required' }, { 'WWW-Authenticate': 'Bearer realm="deploy-agent"' });
    }

    // GET /api/status
    if (method === 'GET' && segments.length === 2 && segments[1] === 'status') {
      return sendJson(res, 200, await handleStatus());
    }

    // GET /api/logs/:appName?lines=100
    if (method === 'GET' && segments.length === 3 && segments[1] === 'logs') {
      const appName = validateAppName(segments[2], 'appName');
      const rawLines = url.searchParams.get('lines');
      let lines = parseInt(rawLines === null ? '100' : rawLines, 10);
      if (!Number.isFinite(lines)) lines = 100;
      lines = Math.min(2000, Math.max(1, lines));
      const r = await pm2Logs(appName, lines);
      if (!r.ok && !r.output.trim()) {
        throw new HttpError(400, 'pm2_logs_failed', r.timedOut ? 'pm2 logs timed out' : r.error || `pm2 logs exited with code ${r.exitCode}`);
      }
      return sendJson(res, 200, { ok: true, appName, lines, timedOut: !!r.timedOut, output: r.output });
    }

    // POST /api/deploy-zip
    if (segments.length === 2 && segments[1] === 'deploy-zip') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'use POST');
      const body = await readJsonBody(req);
      const params = parseDeployParams(body);
      const zipBuffer = decodeZipBase64(body.zipBase64);
      const result = await deployFromZipBuffer({ zipBuffer, params, source: 'zipBase64' });
      return sendJson(res, 200, result);
    }

    // POST /api/deploy-github
    if (segments.length === 2 && segments[1] === 'deploy-github') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'use POST');
      const body = await readJsonBody(req);
      const params = parseDeployParams(body);
      const urlObj = validateZipUrl(body.zipUrl);
      const zipBuffer = await downloadZipUrl(urlObj);
      const result = await deployFromZipBuffer({ zipBuffer, params, source: 'github' });
      return sendJson(res, 200, result);
    }

    // POST /api/pm2/:action/:appName
    if (segments.length === 4 && segments[1] === 'pm2') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'use POST');
      const action = segments[2];
      const appName = validateAppName(segments[3], 'appName');
      if (!PM2_ACTIONS.includes(action)) {
        throw new HttpError(400, 'invalid_action', `action must be one of: ${PM2_ACTIONS.join(', ')}`);
      }
      if (appName === SELF_APP_NAME) {
        throw new HttpError(403, 'cannot_control_self', 'deploy-agent cannot control itself; use start_deploy_agent.bat on the server PC');
      }
      const body = await readJsonBody(req);
      let args;
      let cwd = BASE_DIR;
      if (action === 'start' && (body.script || body.cwd)) {
        const script = validatePm2Script(body.script) || 'server.js';
        cwd = resolveSafe(body.cwd === undefined ? '' : body.cwd, { allowRoot: false, what: 'cwd' });
        const scriptAbs = path.resolve(cwd, script);
        if (!isWithinDir(cwd, scriptAbs) || !fs.existsSync(scriptAbs)) {
          throw new HttpError(400, 'script_not_found', `script "${script}" was not found in ${relFromBase(cwd) || '.'}`);
        }
        args = ['start', script, '--name', appName];
      } else {
        args = [action, appName];
      }
      const r = await pm2Run(args, cwd);
      if (!r.ok) {
        throw new HttpError(400, 'pm2_failed', `pm2 ${action} ${appName} failed`, { details: { action, appName, exitCode: r.exitCode, output: r.output } });
      }
      return sendJson(res, 200, { ok: true, action, appName, exitCode: r.exitCode, output: r.output });
    }

    // POST /api/files/list | read | write
    if (method === 'POST' && segments.length === 3 && segments[1] === 'files') {
      const op = segments[2];
      const body = await readJsonBody(req);
      if (op === 'list') return sendJson(res, 200, await filesList(body));
      if (op === 'read') return sendJson(res, 200, await filesRead(body));
      if (op === 'write') return sendJson(res, 200, await filesWrite(body));
      throw new HttpError(404, 'not_found', `unknown files endpoint: ${op}`);
    }

    throw new HttpError(404, 'not_found', 'unknown API endpoint');
  }

  throw new HttpError(404, 'not_found', 'not found');
}

const server = http.createServer((req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'invalid_url' }));
    return;
  }
  res.on('finish', () => {
    const ms = Date.now() - started;
    console.log(`[deploy-agent] ${new Date().toISOString()} ${req.method} ${url.pathname} -> ${res.statusCode} (${ms}ms)`);
  });

  Promise.resolve()
    .then(() => route(req, res, url))
    .catch((err) => {
      const isHttp = err instanceof HttpError;
      const status = isHttp ? err.status : 500;
      const code = isHttp ? err.code : 'internal_error';
      const message = isHttp ? err.message : 'internal server error';
      if (!isHttp) console.error('[deploy-agent] 오류:', err && err.stack ? err.stack : err);
      else if (status >= 500) console.error(`[deploy-agent] ${code}: ${message}`);
      if (res.headersSent) {
        try {
          res.end();
        } catch (_) {
          /* ignore */
        }
        return;
      }
      const payload = { ok: false, error: code, message };
      if (isHttp && err.extra && err.extra.details) payload.details = err.extra.details;
      sendJson(res, status, payload, status === 413 ? { Connection: 'close' } : undefined);
    });
});

server.on('clientError', (err, socket) => {
  try {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  } catch (_) {
    /* ignore */
  }
});

server.listen(PORT, HOST, () => {
  console.log('[deploy-agent] ================================================');
  console.log(`[deploy-agent] 홈서버 원격 배포 에이전트 v${PKG_VERSION} 실행 중`);
  console.log(`[deploy-agent] 주소     : http://localhost:${PORT}`);
  console.log(`[deploy-agent] BASE_DIR : ${BASE_DIR}`);
  console.log(`[deploy-agent] .env     : ${ENV_FILE}`);
  if (tokenCreated) {
    console.log('[deploy-agent] ----------------------------------------------------------------');
    console.log('[deploy-agent] .env 에 DEPLOY_TOKEN 이 없어 새 토큰을 생성했습니다.');
    console.log('[deploy-agent] 이 토큰은 다시 표시되지 않으니 .env 파일에서 복사해 보관하세요.');
    console.log('');
    console.log(`    DEPLOY_TOKEN = ${TOKEN}`);
    console.log(`    Authorization: Bearer ${TOKEN}`);
    console.log('');
    console.log('[deploy-agent] ----------------------------------------------------------------');
  } else {
    console.log('[deploy-agent] 기존 .env 의 DEPLOY_TOKEN 을 사용합니다.');
  }
  console.log('[deploy-agent] ================================================');
});

server.on('error', (err) => {
  console.error('[deploy-agent] 서버 오류:', err && err.message ? err.message : err);
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[deploy-agent] 포트 ${PORT} 이(가) 이미 사용 중입니다. PORT 환경변수로 다른 포트를 지정하세요.`);
  }
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[deploy-agent] unhandledRejection:', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[deploy-agent] uncaughtException:', err && err.stack ? err.stack : err);
});
