'use strict';

/**
 * 비서톡 v3 — 아웃바운드 주소(웹훅 · 웹 푸시 endpoint) 안전 검증 (SSRF 차단)
 *  · https:// 만 허용 · 자격 증명(user:pass@) 금지
 *  · localhost · *.local · *.internal · 사설/루프백/링크로컬/메타데이터 IP 차단
 *  · 실제 전송 직전 DNS 조회로 사설 IP 로 풀리는 호스트(리바인딩)도 차단
 */
const net = require('net');
const dns = require('dns');

function isPrivateIPv4(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local · 클라우드 메타데이터
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (p[2] === 0 || p[2] === 2)) return true; // 192.0.0.0/24 · 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && p[2] === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && p[2] === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 멀티캐스트 · 예약 · 브로드캐스트
  return false;
}

function isPrivateIP(ipRaw) {
  let ip = String(ipRaw || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) {
    if (ip.startsWith('::ffff:')) {
      const tail = ip.slice(7);
      if (net.isIPv4(tail)) return isPrivateIPv4(tail);
      const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (m) {
        const hi = parseInt(m[1], 16);
        const lo = parseInt(m[2], 16);
        return isPrivateIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
      }
      return true;
    }
    if (ip === '::' || ip === '::1') return true;
    const first = parseInt(ip.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 멀티캐스트
    if (ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8:')) return true; // NAT64 · 문서용
    return false;
  }
  return true; // IP 형식이 아니면 사설로 간주(호출부에서 먼저 걸러야 함)
}

const BLOCKED_HOSTNAMES = ['localhost', 'metadata', 'metadata.google.internal', 'instance-data'];
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.localdomain', '.lan', '.intranet'];

/**
 * 공개 https URL 인지 동기 검사.
 * @returns {{ok:boolean, url?:string, reason?:string}}
 */
function validatePublicHttpsUrl(raw, opts) {
  const o = opts || {};
  const max = o.maxLength || 1000;
  if (typeof raw !== 'string') return { ok: false, reason: 'bad_type' };
  const s = raw.trim();
  if (!s) return { ok: false, reason: 'empty' };
  if (s.length > max) return { ok: false, reason: 'too_long' };
  if (/[\u0000-\u001F\u007F\s]/.test(s)) return { ok: false, reason: 'bad_chars' };
  let u;
  try { u = new URL(s); } catch (e) { return { ok: false, reason: 'bad_url' }; }
  if (u.protocol !== 'https:') return { ok: false, reason: 'bad_scheme' };
  if (u.username || u.password) return { ok: false, reason: 'credentials' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, reason: 'bad_host' };
  if (BLOCKED_HOSTNAMES.includes(host) || BLOCKED_SUFFIXES.some((suf) => host.endsWith(suf))) return { ok: false, reason: 'private_host' };
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare)) {
    if (isPrivateIP(bare)) return { ok: false, reason: 'private_host' };
  } else if (!host.includes('.')) {
    return { ok: false, reason: 'bad_host' };
  }
  if (u.port && (Number(u.port) < 1 || Number(u.port) > 65535)) return { ok: false, reason: 'bad_port' };
  if (o.maxPathLength && (u.pathname.length + u.search.length) > o.maxPathLength) return { ok: false, reason: 'too_long' };
  return { ok: true, url: u.toString() };
}

/**
 * DNS 조회로 호스트가 공인 IP 로만 풀리는지 확인 (DNS 리바인딩 차단).
 * lookup 을 주입하면 테스트에서 모의 조회를 쓸 수 있다.
 * @returns {Promise<{ok:boolean, addresses?:string[], reason?:string}>}
 */
async function resolvePublicHost(hostname, lookup) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, reason: 'bad_host', addresses: [] };
  if (net.isIP(host)) {
    return isPrivateIP(host) ? { ok: false, reason: 'private_host', addresses: [host] } : { ok: true, addresses: [host] };
  }
  const fn = typeof lookup === 'function'
    ? lookup
    : (h) => dns.promises.lookup(h, { all: true, family: 0 });
  let res;
  try { res = await fn(host); } catch (e) { return { ok: false, reason: 'dns_failed', addresses: [] }; }
  const list = Array.isArray(res) ? res : [res];
  const addresses = list.map((x) => (typeof x === 'string' ? x : (x && x.address) || '')).filter(Boolean);
  if (!addresses.length) return { ok: false, reason: 'dns_no_result', addresses: [] };
  if (addresses.some((a) => isPrivateIP(a))) return { ok: false, reason: 'private_address', addresses };
  return { ok: true, addresses };
}

module.exports = { isPrivateIP, isPrivateIPv4, validatePublicHttpsUrl, resolvePublicHost };
