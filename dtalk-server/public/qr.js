/*
 * qr.js — 의존성 없는 순수 JavaScript QR 코드 생성기
 * 바이트 모드 / 오류정정 M / 버전 1~15 자동 선택
 * 사용: QRCode.get(text) -> {size, modules: [[0|1, ...], ...]}
 *       QRCode.svg(text, {size: 240, quiet: 4, dark:'#111827', light:'#fff'}) -> SVG 문자열
 */
(function (global) {
  'use strict';

  // ISO/IEC 18004 오류정정 M — [블록 수, 블록 전체 코드워드, 블록 데이터 코드워드]
  var EC_M = {
    1: [[1, 26, 16]], 2: [[1, 44, 28]], 3: [[1, 70, 44]], 4: [[2, 50, 32]],
    5: [[2, 67, 43]], 6: [[4, 43, 27]], 7: [[4, 49, 31]], 8: [[2, 60, 38], [2, 61, 39]],
    9: [[3, 58, 36], [2, 59, 37]], 10: [[4, 69, 43], [1, 70, 44]],
    11: [[1, 80, 50], [4, 81, 51]], 12: [[6, 58, 36], [2, 59, 37]],
    13: [[8, 59, 37], [1, 60, 38]], 14: [[4, 64, 40], [5, 65, 41]],
    15: [[5, 65, 41], [5, 66, 42]]
  };

  // 정렬 패턴 중심 좌표
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
    11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66],
    15: [6, 26, 48, 70]
  };

  // ---- GF(256) ----
  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  /* 생성 다항식 ∏(x + α^i), 최고차항이 앞에 오는 순서로 돌려준다 */
  function generatorPoly(n) {
    var g = [1];
    for (var i = 0; i < n; i++) {
      var a = EXP[i];
      var next = new Array(g.length + 1);
      for (var k = 0; k <= g.length; k++) {
        var v = 0;
        if (k < g.length) v ^= g[k];
        if (k > 0) v ^= gfMul(a, g[k - 1]);
        next[k] = v;
      }
      g = next;
    }
    return g;
  }

  function reedSolomon(data, eccLen) {
    var gen = generatorPoly(eccLen);
    var rem = new Array(data.length + eccLen);
    for (var i = 0; i < rem.length; i++) rem[i] = 0;
    for (var d = 0; d < data.length; d++) rem[d] = data[d];
    for (var p = 0; p < data.length; p++) {
      var factor = rem[p];
      if (factor !== 0) {
        for (var j = 0; j < gen.length; j++) rem[p + j] ^= gfMul(gen[j], factor);
      }
    }
    return rem.slice(data.length);
  }

  function utf8Bytes(text) {
    var bytes = [];
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
        var c2 = text.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
                   0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return bytes;
  }

  function dataCodewordCount(version) {
    var total = 0;
    var groups = EC_M[version];
    for (var i = 0; i < groups.length; i++) total += groups[i][0] * groups[i][2];
    return total;
  }

  function buildCodewords(bytes, version) {
    var bits = [];
    function push(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    push(4, 4); // 바이트 모드
    push(bytes.length, version < 10 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) push(bytes[i], 8);

    var capacity = dataCodewordCount(version) * 8;
    if (bits.length > capacity) return null;
    var term = Math.min(4, capacity - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var words = [];
    for (var b = 0; b < bits.length; b += 8) {
      var v = 0;
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
      words.push(v);
    }
    var pads = [0xec, 0x11];
    var n = 0;
    while (words.length < dataCodewordCount(version)) words.push(pads[n++ % 2]);
    return words;
  }

  function interleave(words, version) {
    var groups = EC_M[version];
    var blocks = [];
    var offset = 0;
    var maxData = 0;
    var maxEcc = 0;
    for (var g = 0; g < groups.length; g++) {
      var count = groups[g][0], total = groups[g][1], dat = groups[g][2];
      var ecc = total - dat;
      for (var i = 0; i < count; i++) {
        var data = words.slice(offset, offset + dat);
        offset += dat;
        blocks.push({ data: data, ecc: reedSolomon(data, ecc) });
        if (dat > maxData) maxData = dat;
        if (ecc > maxEcc) maxEcc = ecc;
      }
    }
    var out = [];
    for (var c = 0; c < maxData; c++) {
      for (var b = 0; b < blocks.length; b++) {
        if (c < blocks[b].data.length) out.push(blocks[b].data[c]);
      }
    }
    for (var e = 0; e < maxEcc; e++) {
      for (var b2 = 0; b2 < blocks.length; b2++) {
        if (e < blocks[b2].ecc.length) out.push(blocks[b2].ecc[e]);
      }
    }
    return out;
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
    return false;
  }

  function makeMatrix(version, codewords, mask) {
    var size = version * 4 + 17;
    var mod = [], fn = [];
    var r, c;
    for (r = 0; r < size; r++) {
      mod.push(new Array(size).fill(0));
      fn.push(new Array(size).fill(false));
    }

    function setFn(row, col, dark) {
      if (row < 0 || row >= size || col < 0 || col >= size) return;
      mod[row][col] = dark ? 1 : 0;
      fn[row][col] = true;
    }

    // 파인더 패턴 + 분리자
    function finder(row, col) {
      for (var dy = -1; dy <= 7; dy++) {
        for (var dx = -1; dx <= 7; dx++) {
          var rr = row + dy, cc = col + dx;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
          var dark = (dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6) &&
            (dy === 0 || dy === 6 || dx === 0 || dx === 6 ||
             (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4));
          setFn(rr, cc, dark);
        }
      }
    }
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    // 타이밍 패턴
    for (var i = 8; i < size - 8; i++) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }

    // 정렬 패턴
    var pos = ALIGN[version];
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        var ar = pos[a], ac = pos[b];
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) ||
            (ar === size - 7 && ac === 6)) continue;
        for (var dy2 = -2; dy2 <= 2; dy2++) {
          for (var dx2 = -2; dx2 <= 2; dx2++) {
            var d = Math.max(Math.abs(dy2), Math.abs(dx2));
            setFn(ar + dy2, ac + dx2, d !== 1);
          }
        }
      }
    }

    // 포맷 정보 영역 예약
    for (var k = 0; k < 9; k++) {
      if (!fn[8][k]) setFn(8, k, false);
      if (!fn[k][8]) setFn(k, 8, false);
    }
    for (var k2 = 0; k2 < 8; k2++) {
      if (!fn[8][size - 1 - k2]) setFn(8, size - 1 - k2, false);
      if (!fn[size - 1 - k2][8]) setFn(size - 1 - k2, 8, false);
    }

    // 버전 정보 영역 예약 (v7 이상)
    if (version >= 7) {
      for (var v = 0; v < 18; v++) {
        var aa = size - 11 + (v % 3), bb = Math.floor(v / 3);
        setFn(aa, bb, false);
        setFn(bb, aa, false);
      }
    }

    // 데이터 배치 (오른쪽 아래에서 위로, 2열씩)
    var bitIndex = 0;
    var totalBits = codewords.length * 8;
    function nextBit() {
      if (bitIndex >= totalBits) return 0;
      var byteVal = codewords[bitIndex >> 3];
      var bit = (byteVal >> (7 - (bitIndex & 7))) & 1;
      bitIndex++;
      return bit;
    }
    var upward = true;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (var step = 0; step < size; step++) {
        var row = upward ? size - 1 - step : step;
        for (var cc2 = 0; cc2 < 2; cc2++) {
          var target = col - cc2;
          if (!fn[row][target]) mod[row][target] = nextBit();
        }
      }
      upward = !upward;
    }

    // 마스크 적용
    for (var mr = 0; mr < size; mr++) {
      for (var mc = 0; mc < size; mc++) {
        if (!fn[mr][mc] && maskBit(mask, mr, mc)) mod[mr][mc] ^= 1;
      }
    }

    // 포맷 정보 (오류정정 M = 00)
    var formatData = (0 << 3) | mask;
    var fmt = formatData << 10;
    for (var f = 14; f >= 10; f--) {
      if ((fmt >>> f) & 1) fmt ^= 0x537 << (f - 10);
    }
    fmt = ((formatData << 10) | fmt) ^ 0x5412;
    for (var fi = 0; fi < 15; fi++) {
      var bit = (fmt >>> fi) & 1;
      if (fi < 6) mod[fi][8] = bit;
      else if (fi < 8) mod[fi + 1][8] = bit;
      else mod[size - 15 + fi][8] = bit;

      if (fi < 8) mod[8][size - 1 - fi] = bit;
      else if (fi < 9) mod[8][15 - fi] = bit;
      else mod[8][15 - fi - 1] = bit;
    }
    mod[size - 8][8] = 1; // 다크 모듈

    // 버전 정보 (v7 이상)
    if (version >= 7) {
      var rem = version;
      for (var vi = 0; vi < 12; vi++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var vbits = (version << 12) | rem;
      for (var vv = 0; vv < 18; vv++) {
        var vbit = (vbits >>> vv) & 1;
        var pa = size - 11 + (vv % 3), pb = Math.floor(vv / 3);
        mod[pa][pb] = vbit;
        mod[pb][pa] = vbit;
      }
    }

    return mod;
  }

  // ---- 페널티 점수 ----
  function penalty(mod) {
    var size = mod.length;
    var score = 0;
    var r, c, i;

    // 규칙 1: 같은 색 5개 이상 연속
    for (r = 0; r < size; r++) {
      var runColor = mod[r][0], runLen = 1;
      for (c = 1; c < size; c++) {
        if (mod[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = mod[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (c = 0; c < size; c++) {
      var runColor2 = mod[0][c], runLen2 = 1;
      for (r = 1; r < size; r++) {
        if (mod[r][c] === runColor2) {
          runLen2++;
        } else {
          if (runLen2 >= 5) score += 3 + (runLen2 - 5);
          runColor2 = mod[r][c];
          runLen2 = 1;
        }
      }
      if (runLen2 >= 5) score += 3 + (runLen2 - 5);
    }

    // 규칙 2: 2x2 같은 색 블록
    for (r = 0; r < size - 1; r++) {
      for (c = 0; c < size - 1; c++) {
        var v = mod[r][c];
        if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) score += 3;
      }
    }

    // 규칙 3: 1:1:3:1:1 패턴 (양옆 밝은 4칸)
    var pat = [1, 0, 1, 1, 1, 0, 1];
    function matches(arr, start) {
      for (var k = 0; k < 7; k++) if (arr[start + k] !== pat[k]) return false;
      return true;
    }
    function lightRun(arr, end, dir) {
      var count = 0, idx = end;
      while (idx >= 0 && idx < arr.length && count < 4 && arr[idx] === 0) {
        count++; idx += dir;
      }
      return count >= 4;
    }
    for (r = 0; r < size; r++) {
      var rowArr = mod[r];
      for (c = 0; c + 6 < size; c++) {
        if (matches(rowArr, c)) {
          var before = c === 0 ? true : lightRun(rowArr, c - 1, -1);
          var after = c + 7 >= size ? true : lightRun(rowArr, c + 7, 1);
          if (before || after) score += 40;
        }
      }
    }
    for (c = 0; c < size; c++) {
      var colArr = [];
      for (r = 0; r < size; r++) colArr.push(mod[r][c]);
      for (i = 0; i + 6 < size; i++) {
        if (matches(colArr, i)) {
          var before2 = i === 0 ? true : lightRun(colArr, i - 1, -1);
          var after2 = i + 7 >= size ? true : lightRun(colArr, i + 7, 1);
          if (before2 || after2) score += 40;
        }
      }
    }

    // 규칙 4: 검은 모듈 비율
    var dark = 0;
    for (r = 0; r < size; r++) for (c = 0; c < size; c++) dark += mod[r][c];
    var ratio = Math.abs((dark * 100 / (size * size)) - 50);
    score += Math.floor(ratio / 5) * 10;

    return score;
  }

  function get(text) {
    var bytes = utf8Bytes(String(text));
    var version = 0;
    var words = null;
    for (var v = 1; v <= 15; v++) {
      var candidate = buildCodewords(bytes, v);
      if (candidate) { version = v; words = candidate; break; }
    }
    if (!version) throw new Error('QR 데이터가 너무 깁니다 (최대 약 400바이트)');

    var codewords = interleave(words, version);
    var best = null, bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var matrix = makeMatrix(version, codewords, mask);
      var s = penalty(matrix);
      if (s < bestScore) { bestScore = s; best = matrix; }
    }
    return { size: best.length, version: version, modules: best };
  }

  function svg(text, opts) {
    opts = opts || {};
    var qr = get(text);
    var quiet = opts.quiet === undefined ? 4 : opts.quiet;
    var px = opts.size || 240;
    var dim = qr.size + quiet * 2;
    var dark = opts.dark || '#111827';
    var light = opts.light || '#ffffff';
    var parts = [];
    parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + px + '" height="' + px +
      '" viewBox="0 0 ' + dim + ' ' + dim + '" shape-rendering="crispEdges" role="img" aria-label="QR 코드">');
    parts.push('<rect width="' + dim + '" height="' + dim + '" fill="' + light + '"/>');
    var d = [];
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) d.push('M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z');
      }
    }
    parts.push('<path fill="' + dark + '" d="' + d.join('') + '"/>');
    parts.push('</svg>');
    return parts.join('');
  }

  global.QRCode = { get: get, svg: svg };
})(window);
