/* DXF 도면 파서 · 렌더러 (dxf-parser + Canvas 2D)
   - 한글(EUC-KR/CP949, \U+XXXX) 깨짐 방지
   - 레이어 ON/OFF, 다크/라이트 배경, 선·원·호·타원·스플라인·폴리라인·블록(INSERT)·치수(DIMENSION)·문자(TEXT/MTEXT)
   - 화면/내보내기 모두 같은 렌더러를 쓰고, 좌표 변환은 2D 행렬(content→px)로 통일한다. */

export const mat = {
  identity: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  mul: (m1, m2) => ({
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  }),
  translate: (x, y) => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y }),
  rotate: (rad) => ({ a: Math.cos(rad), b: Math.sin(rad), c: -Math.sin(rad), d: Math.cos(rad), e: 0, f: 0 }),
  scale: (sx, sy) => ({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }),
  apply: (m, x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f],
  scaleFactor: (m) => Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)),
};

export function dxfTheme(bg) {
  if (bg === 'light') return { bg: '#FFFFFF', fg: '#0B1424', grid: '#E8EDF4', minor: '#F2F5F9', other: '#334155' };
  return { bg: '#0B1220', fg: '#DCE7F7', grid: '#15233C', minor: '#0F1A2E', other: '#C7D5EA' };
}

/* ───────────── 텍스트 인코딩 (한글 깨짐 방지) ───────────── */
export function decodeDxfText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 6000)));
  if (/^AutoCAD Binary DXF/.test(head)) {
    throw new Error('바이너리 DXF는 열 수 없어요. CAD에서 ASCII DXF로 다시 저장해 주세요.');
  }
  let enc = null;
  const m = /\$DWGCODEPAGE[\r\n\s]+3[\r\n\s]+([A-Za-z0-9_]+)/.exec(head);
  if (m) {
    const cp = m[1].toUpperCase();
    if (/949|KSC|KOREAN|EUCKR/.test(cp)) enc = 'euc-kr';
    else if (/1252|ANSI_1252/.test(cp)) enc = 'windows-1252';
    else if (/936|GB2312/.test(cp)) enc = 'gbk';
    else if (/932|SJIS/.test(cp)) enc = 'shift_jis';
    else if (/65001|UTF/.test(cp)) enc = 'utf-8';
  }
  let text = null;
  if (enc) {
    try { text = new TextDecoder(enc).decode(bytes); } catch (e) { text = null; }
  }
  if (text == null) {
    // BOM 이거나 UTF-8 로 유효하면 UTF-8, 아니면 EUC-KR(CP949, 한글 DXF 기본) 로 읽는다.
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
      try { text = new TextDecoder('euc-kr').decode(bytes); }
      catch (e2) { text = new TextDecoder('utf-8').decode(bytes); }
    }
  }
  return text;
}

function decodeDxfStr(s) {
  if (s == null) return '';
  let t = String(s);
  t = t.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  t = t.replace(/%%d/gi, '°').replace(/%%p/gi, '±').replace(/%%c/gi, '⌀').replace(/%%%/g, '%');
  return t;
}

export function cleanMText(s) {
  let t = decodeDxfStr(s);
  t = t.replace(/\\P/g, '\n').replace(/\\~/g, ' ');
  t = t.replace(/\\S([^;]+);/g, (m, g) => g.replace(/[\^#]/g, '/'));
  t = t.replace(/\\[fF][^;]*;/g, '');
  t = t.replace(/\\[HhCcTtWwQqAaOoKkLl][^;]*;/g, '');
  t = t.replace(/\\[LlOoKk]/g, '');
  for (let i = 0; i < 4; i++) t = t.replace(/\{([^{}]*)\}/g, '$1');
  t = t.replace(/[{}]/g, '');
  return t;
}

/* ───────────── ACI 색 ───────────── */
const ACI_FALLBACK = { 1: 0xFF0000, 2: 0xFFFF00, 3: 0x00FF00, 4: 0x00FFFF, 5: 0x0000FF, 6: 0xFF00FF, 7: 0xFFFFFF, 8: 0x808080, 9: 0xC0C0C0 };
function rgbHexFromInt(v) {
  v = v >>> 0;
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  return `rgb(${r},${g},${b})`;
}
export function aciColor(idx, theme) {
  idx = Math.abs(parseInt(idx, 10) || 0);
  if (idx === 7 || idx === 0) return theme.fg;
  let v = null;
  try {
    if (window.DxfParserLib && typeof window.DxfParserLib.getAcadColor === 'function') v = window.DxfParserLib.getAcadColor(idx);
  } catch (e) { /* ignore */ }
  if (v == null) v = ACI_FALLBACK[idx] ?? null;
  if (v == null) return theme.fg;
  return rgbHexFromInt(v);
}

export function layerColor(layer, theme) {
  if (!layer) return theme.fg;
  if (layer.color != null && layer.colorIndex == null) return rgbHexFromInt(layer.color);
  return aciColor(layer.colorIndex, theme);
}

/* ───────────── 모델 만들기 ───────────── */
export function parseDxfBuffer(buffer) {
  const text = decodeDxfText(buffer);
  if (typeof window.DxfParserLib === 'undefined') throw new Error('DXF 해석 모듈을 불러오지 못했어요');
  const parser = new window.DxfParserLib.DxfParser();
  let dxf = null;
  try { dxf = parser.parseSync(text); }
  catch (e) { throw new Error('DXF 파일을 해석하지 못했어요. 손상되었거나 지원하지 않는 형식일 수 있어요. (' + (e && e.message ? e.message : e) + ')'); }
  if (!dxf || !Array.isArray(dxf.entities)) throw new Error('DXF 도면에서 도형(ENTITIES)을 찾지 못했어요.');

  const layers = {};
  const lt = dxf.tables && dxf.tables.layer && dxf.tables.layer.layers;
  if (lt) {
    for (const key of Object.keys(lt)) {
      const L = lt[key] || {};
      const name = L.name || key;
      const colorIndex = L.colorIndex != null ? Math.abs(L.colorIndex) : 7;
      layers[name] = {
        name,
        colorIndex,
        rawColorIndex: L.colorIndex,
        frozen: !!L.frozen,
        visible: L.visible !== false && !L.frozen && !(L.colorIndex < 0),
        count: 0,
      };
    }
  }
  if (!layers['0']) layers['0'] = { name: '0', colorIndex: 7, frozen: false, visible: true, count: 0 };

  const blocks = dxf.blocks || {};
  const entities = dxf.entities || [];

  // 레이어별 도형 수 세기 (블록 내부 포함)
  const countEntity = (e, inheritedLayer) => {
    const layerName = e.layer || inheritedLayer || '0';
    if (!layers[layerName]) layers[layerName] = { name: layerName, colorIndex: 7, frozen: false, visible: true, count: 0 };
    layers[layerName].count++;
    if (e.type === 'INSERT') {
      const b = blocks[e.name];
      if (b && b.entities) for (const ce of b.entities) countEntity(ce, b.layer || layerName);
    } else if (e.type === 'DIMENSION' && e.block) {
      const b = blocks[e.block];
      if (b && b.entities) for (const ce of b.entities) countEntity(ce, layerName);
    }
  };
  // 무한 재귀 방지
  const countGuarded = (e, depth) => {
    if (depth > 8) return;
    const layerName = e.layer || '0';
    if (!layers[layerName]) layers[layerName] = { name: layerName, colorIndex: 7, frozen: false, visible: true, count: 0 };
    layers[layerName].count++;
    if (e.type === 'INSERT') {
      const b = blocks[e.name];
      if (b && b.entities) for (const ce of b.entities) countGuarded({ ...ce, layer: ce.layer || e.layer }, depth + 1);
    } else if (e.type === 'DIMENSION' && e.block) {
      const b = blocks[e.block];
      if (b && b.entities) for (const ce of b.entities) countGuarded({ ...ce, layer: ce.layer || e.layer }, depth + 1);
    }
  };
  for (const e of entities) countGuarded(e, 0);

  const insunits = dxf.header && dxf.header.$INSUNITS != null ? Number(dxf.header.$INSUNITS) : null;
  const model = { dxf, entities, blocks, layers, insunits, bounds: null };
  model.bounds = computeDxfBounds(model);
  return model;
}

/* ───────────── 경계 상자 ───────────── */
function insertMatrices(ins, block) {
  const out = [];
  const base = (block && block.position) || { x: 0, y: 0 };
  const pos = ins.position || { x: 0, y: 0 };
  const rot = ((ins.rotation || 0) * Math.PI) / 180;
  const sx = ins.xScale == null ? 1 : ins.xScale;
  const sy = ins.yScale == null ? 1 : ins.yScale;
  const cols = Math.max(1, ins.columnCount || 1);
  const rows = Math.max(1, ins.rowCount || 1);
  const csp = ins.columnSpacing || 0, rsp = ins.rowSpacing || 0;
  for (let r = 0; r < Math.min(rows, 60); r++) {
    for (let c = 0; c < Math.min(cols, 60); c++) {
      let m = mat.translate(pos.x, pos.y);
      m = mat.mul(m, mat.rotate(rot));
      m = mat.mul(m, mat.translate(c * csp, r * rsp));
      m = mat.mul(m, mat.scale(sx, sy));
      m = mat.mul(m, mat.translate(-base.x, -base.y));
      out.push(m);
    }
  }
  return out;
}

function ellipsePoints(e, n = 48) {
  const cx = e.center.x, cy = e.center.y;
  const mx = e.majorAxisEndPoint.x, my = e.majorAxisEndPoint.y;
  const ratio = e.axisRatio == null ? 1 : e.axisRatio;
  const minorX = -my * ratio, minorY = mx * ratio;
  const a0 = e.startAngle == null ? 0 : e.startAngle;
  const a1 = e.endAngle == null ? Math.PI * 2 : e.endAngle;
  let sweep = a1 - a0;
  if (sweep <= 0) sweep += Math.PI * 2;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sweep * i) / n;
    pts.push({ x: cx + mx * Math.cos(t) + minorX * Math.sin(t), y: cy + my * Math.cos(t) + minorY * Math.sin(t) });
  }
  return pts;
}

function arcPoints(e, n = 40) {
  const a0 = e.startAngle || 0, a1 = e.endAngle || 0;
  let sweep = a1 - a0;
  if (sweep <= 0) sweep += Math.PI * 2;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sweep * i) / n;
    pts.push({ x: e.center.x + e.radius * Math.cos(t), y: e.center.y + e.radius * Math.sin(t) });
  }
  return pts;
}

function catmullRom(points, closed, seg = 10) {
  if (!points || points.length < 3) return points || [];
  const pts = closed ? points.concat([points[0]]) : points;
  const out = [];
  const P = (i) => (i < 0 ? (closed ? pts[pts.length - 2] : pts[0]) : i >= pts.length ? (closed ? pts[1] : pts[pts.length - 1]) : pts[i]);
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    for (let j = 0; j < seg; j++) {
      const t = j / seg, t2 = t * t, t3 = t2 * t;
      out.push({
        x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function entityPoints(e) {
  // 로컬 좌표 기준 경계에 쓰일 점 목록
  switch (e.type) {
    case 'LINE': return e.vertices || [];
    case 'LWPOLYLINE': case 'POLYLINE': return e.vertices || [];
    case 'CIRCLE': {
      const r = e.radius || 0; const c = e.center;
      return [{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r }, { x: c.x - r, y: c.y + r }, { x: c.x + r, y: c.y - r }];
    }
    case 'ARC': return arcPoints(e, 12);
    case 'ELLIPSE': return ellipsePoints(e, 24);
    case 'SPLINE': return (e.fitPoints && e.fitPoints.length > 1) ? e.fitPoints : (e.controlPoints || []);
    case 'SOLID': case '3DFACE': return e.vertices || e.points || [];
    case 'POINT': return [e.position];
    case 'TEXT': {
      const p = e.startPoint || e.endPoint || { x: 0, y: 0 };
      const h = e.textHeight || 1;
      const rot = ((e.rotation || 0) * Math.PI) / 180;
      const w = Math.max(1, String(e.text || '').length) * h * 0.65;
      const dx = Math.cos(rot), dy = Math.sin(rot);
      return [p, { x: p.x + dx * w, y: p.y + dy * w }, { x: p.x - dy * h, y: p.y + dx * h }, { x: p.x + dx * w - dy * h, y: p.y + dy * w + dx * h }];
    }
    case 'MTEXT': {
      const p = e.position || { x: 0, y: 0 };
      const h = e.height || 1;
      const lines = cleanMText(e.text || '').split('\n');
      const len = Math.max(1, ...lines.map(l => l.length));
      const w = e.width && e.width > 0 ? e.width : len * h * 0.7;
      const hh = lines.length * h * 1.35;
      return [p, { x: p.x + w, y: p.y + hh }, { x: p.x, y: p.y + hh }, { x: p.x, y: p.y - hh }];
    }
    case 'ATTDEF': {
      const p = e.startPoint || { x: 0, y: 0 };
      const h = e.textHeight || 1;
      return [p, { x: p.x + String(e.text || '').length * h * 0.65, y: p.y + h }];
    }
    default: return [];
  }
}

function accumulateBounds(model, entities, M, box, depth) {
  if (depth > 8) return;
  for (const e of entities) {
    if (!e) continue;
    if (e.type === 'INSERT') {
      const b = model.blocks[e.name];
      if (b && b.entities) for (const im of insertMatrices(e, b)) accumulateBounds(model, b.entities, mat.mul(M, im), box, depth + 1);
      continue;
    }
    if (e.type === 'DIMENSION' && e.block) {
      const b = model.blocks[e.block];
      if (b && b.entities) {
        const base = b.position || { x: 0, y: 0 };
        const dm = mat.mul(M, mat.translate(-base.x, -base.y));
        accumulateBounds(model, b.entities, dm, box, depth + 1);
      }
      continue;
    }
    const pts = entityPoints(e);
    for (const p of pts) {
      if (!p || !isFinite(p.x) || !isFinite(p.y)) continue;
      const [x, y] = mat.apply(M, p.x, p.y);
      if (x < box.minX) box.minX = x;
      if (x > box.maxX) box.maxX = x;
      if (y < box.minY) box.minY = y;
      if (y > box.maxY) box.maxY = y;
    }
  }
}

export function computeDxfBounds(model) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  accumulateBounds(model, model.entities, mat.identity(), box, 0);
  if (!isFinite(box.minX) || box.maxX - box.minX < 1e-9 || box.maxY - box.minY < 1e-9) {
    return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  }
  const w = box.maxX - box.minX, h = box.maxY - box.minY;
  // 여백 3%
  return { minX: box.minX - w * 0.03, minY: box.minY - h * 0.03, maxX: box.maxX + w * 0.03, maxY: box.maxY + h * 0.03 };
}

/* ───────────── 렌더링 ───────────── */
function strokePolyline(ctx, pts, M) {
  if (!pts || !pts.length) return;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = mat.apply(M, pts[i].x, pts[i].y);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function resolveStroke(e, model, opts, inheritedLayer) {
  const theme = opts.theme;
  const layerName = e.layer || inheritedLayer || '0';
  const layer = model.layers[layerName];
  let color = theme.fg;
  if (e.color != null && e.colorIndex == null) color = rgbHexFromInt(e.color);
  else {
    let idx = e.colorIndex;
    if (idx == null || idx === 256 || idx === 0) idx = layer ? layer.colorIndex : 7;
    color = aciColor(idx, theme);
  }
  if (opts.mono) color = theme.fg;
  return { color, layerName };
}

function drawEntity(ctx, e, M, model, opts, inheritedLayer, depth) {
  if (!e || !e.type) return;
  const layerName = e.layer || inheritedLayer || '0';
  if (opts.layerVisible && !opts.layerVisible(layerName)) return;
  const { color } = resolveStroke(e, model, opts, inheritedLayer);
  const lw = opts.lw || 1.2;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  switch (e.type) {
    case 'LINE': {
      const v = e.vertices || [];
      if (v.length >= 2) strokePolyline(ctx, v, M);
      break;
    }
    case 'LWPOLYLINE': case 'POLYLINE': {
      const v = e.vertices || [];
      if (!v.length) break;
      const closed = !!(e.shape || (e.type === 'POLYLINE' && e.shape));
      ctx.beginPath();
      for (let i = 0; i < v.length; i++) {
        const [x, y] = mat.apply(M, v[i].x, v[i].y);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      if (closed) ctx.closePath();
      ctx.stroke();
      break;
    }
    case 'CIRCLE': {
      const [cx, cy] = mat.apply(M, e.center.x, e.center.y);
      const r = e.radius * mat.scaleFactor(M);
      if (r < 0.4) break;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'ARC': {
      const pts = arcPoints(e, 40);
      strokePolyline(ctx, pts, M);
      break;
    }
    case 'ELLIPSE': {
      const closed = Math.abs((e.endAngle || 0) - (e.startAngle || 0)) >= Math.PI * 2 - 0.001;
      const pts = ellipsePoints(e, closed ? 64 : 40);
      strokePolyline(ctx, pts, M);
      break;
    }
    case 'SPLINE': {
      let pts = (e.fitPoints && e.fitPoints.length > 1) ? e.fitPoints : (e.controlPoints || []);
      if (!pts.length) break;
      if (pts.length > 2) pts = catmullRom(pts, !!e.closed, 8);
      strokePolyline(ctx, pts, M);
      break;
    }
    case 'TEXT': {
      const raw = decodeDxfStr(e.text);
      if (!raw) break;
      const p = e.startPoint || e.endPoint || { x: 0, y: 0 };
      const k = mat.scaleFactor(M);
      const size = (e.textHeight || 1) * Math.abs(M.d) < 0 ? (e.textHeight || 1) * k : (e.textHeight || 1) * k;
      if (size < 3) break;
      const [sx, sy] = mat.apply(M, p.x, p.y);
      const mRot = Math.atan2(M.b, M.a);
      const rot = mRot - ((e.rotation || 0) * Math.PI) / 180;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(rot);
      ctx.font = `600 ${size}px ${opts.fontFamily || 'sans-serif'}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(raw, 0, 0);
      ctx.restore();
      break;
    }
    case 'MTEXT': {
      const raw = cleanMText(e.text);
      if (!raw.trim()) break;
      const k = mat.scaleFactor(M);
      const h = (e.height || 1) * k;
      if (h < 3) break;
      const lines = raw.split('\n');
      const lineH = h * 1.35;
      const p = e.position || { x: 0, y: 0 };
      const [sx, sy] = mat.apply(M, p.x, p.y);
      const mRot = Math.atan2(M.b, M.a);
      const rot = mRot - ((e.rotation || 0) * Math.PI) / 180;
      const attach = e.attachmentPoint || 1;
      const col = ((attach - 1) % 3);
      const row = Math.floor((attach - 1) / 3); // 0=top,1=middle,2=bottom
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(rot);
      ctx.font = `600 ${h}px ${opts.fontFamily || 'sans-serif'}`;
      ctx.textAlign = col === 1 ? 'center' : col === 2 ? 'right' : 'left';
      ctx.textBaseline = 'alphabetic';
      let y0;
      if (row === 0) y0 = 0;
      else if (row === 1) y0 = -((lines.length - 1) * lineH) / 2;
      else y0 = -(lines.length - 1) * lineH;
      for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], 0, y0 + i * lineH);
      ctx.restore();
      break;
    }
    case 'INSERT': {
      if (depth > 8) break;
      const b = model.blocks[e.name];
      if (!b || !b.entities) break;
      for (const im of insertMatrices(e, b)) {
        const nm = mat.mul(M, im);
        for (const ce of b.entities) drawEntity(ctx, ce, nm, model, opts, e.layer || inheritedLayer, depth + 1);
      }
      break;
    }
    case 'DIMENSION': {
      if (depth > 8) break;
      const b = e.block ? model.blocks[e.block] : null;
      if (b && b.entities) {
        const base = b.position || { x: 0, y: 0 };
        const dm = mat.mul(M, mat.translate(-base.x, -base.y));
        for (const ce of b.entities) drawEntity(ctx, ce, dm, model, opts, e.layer || inheritedLayer, depth + 1);
      }
      break;
    }
    case 'SOLID': case '3DFACE': {
      const v = e.vertices || e.points || [];
      if (v.length >= 3) {
        ctx.beginPath();
        v.forEach((p, i) => { const [x, y] = mat.apply(M, p.x, p.y); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
        ctx.closePath();
        ctx.stroke();
      }
      break;
    }
    case 'POINT': {
      const p = e.position || { x: 0, y: 0 };
      const [x, y] = mat.apply(M, p.x, p.y);
      ctx.beginPath();
      ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y); ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3);
      ctx.stroke();
      break;
    }
    default: break;
  }
}

/**
 * DXF 전체를 canvas ctx 에 그린다.
 * M: 월드 좌표 → 대상 픽셀(또는 CSS px) 행렬. opts: { theme, lw, layerVisible(name), fontFamily, mono }
 */
export function drawDxf(ctx, model, M, opts = {}) {
  const o = { theme: opts.theme || dxfTheme('dark'), lw: opts.lw || 1.2, layerVisible: opts.layerVisible, fontFamily: opts.fontFamily, mono: opts.mono };
  for (const e of model.entities) drawEntity(ctx, e, M, model, o, '0', 0);
}
