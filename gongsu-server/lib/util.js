'use strict';

const crypto = require('crypto');

class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

function nid(prefix) {
  return prefix + crypto.randomBytes(8).toString('hex');
}

function now() {
  return Date.now();
}

function sha256Hex(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};

function applyCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Name');
  res.setHeader('Access-Control-Max-Age', '600');
}

function json(res, status, obj) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(obj));
  applyCors(res);
  for (const k of Object.keys(SECURITY_HEADERS)) res.setHeader(k, SECURITY_HEADERS[k]);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length
  });
  res.end(body);
}

function errorBody(code, message) {
  return { ok: false, error: code, message: message || '' };
}

function readBody(req, limit) {
  const max = limit || 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (c) => {
      if (done) return;
      total += c.length;
      if (total > max) {
        fail(new ApiError(413, 'payload_too_large', '보낸 데이터가 너무 커요'));
        try { req.resume(); } catch (e) {}
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (e) => fail(e));
  });
}

async function readJson(req, limit) {
  const limitBytes = limit || 1024 * 1024;
  const buf = await readBody(req, limitBytes);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      throw new ApiError(400, 'invalid_json', 'JSON 객체가 필요해요');
    }
    return v;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(400, 'invalid_json', 'JSON 형식을 읽을 수 없어요');
  }
}

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === s;
}

function validMonth(s) {
  return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

function monthRange(month) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

function toNonNegInt(v, dflt) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return dflt === undefined ? 0 : dflt;
  return Math.min(n, 2_000_000_000);
}

function str(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

function oneOf(v, list, dflt) {
  return list.indexOf(v) !== -1 ? v : dflt;
}

function isHttpUrl(v) {
  if (!v) return true;
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length || !ba.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

module.exports = {
  ApiError, nid, now, sha256Hex, json, errorBody, applyCors, readBody, readJson,
  validDate, validMonth, monthRange, toNonNegInt, str, oneOf, isHttpUrl, safeEqual,
  SECURITY_HEADERS
};
