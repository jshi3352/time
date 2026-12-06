/* 홍보 포스터 · 스티커 생성기 (canvas → PNG)
   install.html · mypage.html 에서 [🖼️ 홍보 포스터·스티커] 버튼으로 엽니다.
   디자인 3종: A4 안내 포스터 / 미니 스티커(정사각) / 테이블 텐트(세로)
   안내 문구는 앱에 저장된 프리셋을 기본값으로 쓰고, 모달에서 직접 고칠 수 있습니다. */
window.PWPoster = (function () {
  'use strict';

  var INK = '#0B0F19';
  var INK_2 = '#141A28';
  var GOLD = '#C0A062';
  var GOLD_SOFT = '#E9DCC0';
  var GOLD_DEEP = '#8A6A2C';
  var WHITE = '#FFFFFF';
  var BODY = '#B9BEC9';
  var MUTED = '#7E8797';

  var DESIGNS = [
    { id: 'a4', label: 'A4 안내 포스터', w: 1240, h: 1754, note: 'A4 인쇄용 · 150dpi' },
    { id: 'sticker', label: '미니 스티커', w: 1080, h: 1080, note: '정사각 · 카운터·테이블' },
    { id: 'tent', label: '테이블 텐트', w: 1050, h: 1500, note: '세로형 · 테이블 위' }
  ];

  var FONT = '"Pretendard", "Pretendard Variable", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif';
  var EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Segoe UI Symbol", sans-serif';

  var state = {
    app: null,
    design: 'a4',
    phrase: '',
    phrasePreset: '',
    modal: null,
    canvas: null,
    imgCache: {},
    imgLoading: {},
    renderToken: 0,
    savedOverflow: ''
  };

  function esc(v) { return PW.esc(v); }

  function designOf(id) {
    for (var i = 0; i < DESIGNS.length; i++) if (DESIGNS[i].id === id) return DESIGNS[i];
    return DESIGNS[0];
  }

  /* ── 그리기 도우미 ── */
  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    var paragraphs = String(text || '').split(/\n/);
    var lines = [];
    paragraphs.forEach(function (para) {
      var words = para.split(/\s+/).filter(Boolean);
      if (!words.length) return;
      var line = '';
      words.forEach(function (word) {
        var test = line ? line + ' ' + word : word;
        if (ctx.measureText(test).width <= maxWidth || !line) {
          line = test;
        } else {
          lines.push(line);
          line = word;
        }
      });
      if (line) lines.push(line);
    });
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      lines[maxLines - 1] = last + '…';
    }
    return lines;
  }

  function drawLines(ctx, lines, x, y, lineHeight, align) {
    ctx.textAlign = align || 'center';
    lines.forEach(function (line, i) {
      ctx.fillText(line, x, y + i * lineHeight);
    });
    return y + (lines.length - 1) * lineHeight;
  }

  /* 긴 이름도 한 줄에 들어가도록 글자 크기를 줄입니다. */
  function fitFont(ctx, text, maxWidth, baseSize, minSize, weight) {
    var size = baseSize;
    while (size > minSize) {
      ctx.font = (weight || 800) + ' ' + size + 'px ' + FONT;
      if (ctx.measureText(text).width <= maxWidth) break;
      size -= 2;
    }
    ctx.font = (weight || 800) + ' ' + size + 'px ' + FONT;
    return size;
  }

  function hostOf(app) {
    try { return new URL(app.url, location.href).host; } catch (e) { return 'homepage'; }
  }

  function loadImage(src) {
    if (state.imgCache[src]) return Promise.resolve(state.imgCache[src]);
    if (state.imgLoading[src]) return state.imgLoading[src];
    var p = new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { state.imgCache[src] = img; resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
    state.imgLoading[src] = p;
    return p;
  }

  function absoluteIcon(app) {
    if (!app.iconImg) return '';
    try { return new URL(app.iconImg, location.href).href; } catch (e) { return app.iconImg; }
  }

  function drawIcon(ctx, app, x, y, size, radius) {
    return new Promise(function (resolve) {
      var src = absoluteIcon(app);
      function finish(img) {
        ctx.save();
        roundRect(ctx, x, y, size, size, radius);
        ctx.clip();
        if (img) {
          var iw = img.naturalWidth || img.width;
          var ih = img.naturalHeight || img.height;
          var side = Math.min(iw, ih);
          ctx.fillStyle = WHITE;
          ctx.fillRect(x, y, size, size);
          ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, x, y, size, size);
        } else {
          ctx.fillStyle = app.color || INK_2;
          ctx.fillRect(x, y, size, size);
          ctx.fillStyle = WHITE;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = Math.round(size * 0.52) + 'px ' + EMOJI_FONT;
          ctx.fillText(app.emoji || '🏠', x + size / 2, y + size / 2 + size * 0.03);
        }
        ctx.restore();
        roundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, radius);
        ctx.strokeStyle = 'rgba(192,160,98,.55)';
        ctx.lineWidth = 2;
        ctx.stroke();
        resolve();
      }
      if (!src) { finish(null); return; }
      loadImage(src).then(finish).catch(function () { finish(null); });
    });
  }

  function drawQr(ctx, text, x, y, size, opts) {
    opts = opts || {};
    var card = opts.card === true;
    var pad = opts.pad == null ? 28 : opts.pad;
    if (card) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.35)';
      ctx.shadowBlur = 40;
      ctx.shadowOffsetY = 18;
      roundRect(ctx, x, y, size, size, opts.radius || 32);
      ctx.fillStyle = WHITE;
      ctx.fill();
      ctx.restore();
    }
    var qr = QRCode.get(text);
    var quiet = 3;
    var n = qr.size + quiet * 2;
    var area = size - pad * 2;
    var cell = Math.floor(area / n);
    var drawn = cell * n;
    var ox = x + (size - drawn) / 2;
    var oy = y + (size - drawn) / 2;
    ctx.fillStyle = opts.dark || INK;
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
        }
      }
    }
    return { modules: qr.size };
  }

  function bg(ctx, w, h) {
    var grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0B0F19');
    grad.addColorStop(0.6, '#0D1220');
    grad.addColorStop(1, '#131A2B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    /* 은은한 금색 광원 */
    var glow = ctx.createRadialGradient(w * 0.5, h * 0.16, 0, w * 0.5, h * 0.16, w * 0.7);
    glow.addColorStop(0, 'rgba(192,160,98,.16)');
    glow.addColorStop(1, 'rgba(192,160,98,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  }

  function frame(ctx, w, h, inset) {
    roundRect(ctx, inset, inset, w - inset * 2, h - inset * 2, 12);
    ctx.strokeStyle = 'rgba(192,160,98,.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function brandLine(ctx, w, y, small) {
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + (small ? 18 : 22) + 'px ' + FONT;
    ctx.fillStyle = GOLD;
    ctx.textAlign = 'center';
    letterText(ctx, 'P W A  S T O R E', w / 2, y, small ? 4 : 6);
  }

  /* 자간이 있는 글자를 한 글자씩 그립니다. */
  function letterText(ctx, text, cx, y, spacing) {
    var widths = [];
    var total = 0;
    for (var i = 0; i < text.length; i++) {
      var cw = ctx.measureText(text[i]).width;
      widths.push(cw);
      total += cw + (i < text.length - 1 ? spacing : 0);
    }
    var x = cx - total / 2;
    ctx.textAlign = 'left';
    for (var j = 0; j < text.length; j++) {
      ctx.fillText(text[j], x, y);
      x += widths[j] + spacing;
    }
    ctx.textAlign = 'center';
  }

  function hairline(ctx, cx, y, width) {
    var g = ctx.createLinearGradient(cx - width / 2, 0, cx + width / 2, 0);
    g.addColorStop(0, 'rgba(192,160,98,0)');
    g.addColorStop(0.5, 'rgba(192,160,98,.9)');
    g.addColorStop(1, 'rgba(192,160,98,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - width / 2, y, width, 2);
  }

  function installSummary(ctx, w, y, size) {
    var half = w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + size + 'px ' + FONT;
    ctx.fillStyle = GOLD_SOFT;
    ctx.fillText('안드로이드', half * 0.55, y);
    ctx.fillText('아이폰', half * 1.45, y);
    ctx.font = '400 ' + (size * 0.82) + 'px ' + FONT;
    ctx.fillStyle = BODY;
    ctx.fillText('크롬 ⋮ 메뉴 → 앱 설치', half * 0.55, y + size * 1.5);
    ctx.fillText('사파리 공유 → 홈 화면에 추가', half * 1.45, y + size * 1.5);
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w / 2, y - size * 0.9);
    ctx.lineTo(w / 2, y + size * 1.9);
    ctx.stroke();
  }

  function extrasLine(ctx, app, cx, y, size) {
    var ex = PW.storeExtras(app);
    if (!ex.enabled) return 0;
    var parts = [];
    if (ex.phone) parts.push('📞 ' + ex.phone);
    if (ex.orderUrl) {
      var host = '';
      try { host = new URL(ex.orderUrl).host; } catch (e) { host = '예약·주문'; }
      parts.push('📝 ' + host);
    }
    if (!parts.length) return 0;
    ctx.font = '600 ' + size + 'px ' + FONT;
    var text = parts.join('     ');
    var tw = ctx.measureText(text).width;
    var padX = size * 0.9;
    var h = size * 2.1;
    roundRect(ctx, cx - tw / 2 - padX, y, tw + padX * 2, h, h / 2);
    ctx.fillStyle = 'rgba(192,160,98,.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(192,160,98,.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = GOLD_SOFT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, y + h / 2);
    ctx.textBaseline = 'alphabetic';
    return h;
  }

  /* ── A4 포스터 ── */
  function drawA4(ctx, app, phrase) {
    var W = 1240, H = 1754;
    bg(ctx, W, H);
    frame(ctx, W, H, 56);

    ctx.textBaseline = 'alphabetic';
    brandLine(ctx, W, 136, false);
    ctx.font = '600 16px ' + FONT;
    ctx.fillStyle = 'rgba(233,220,192,.55)';
    ctx.textAlign = 'center';
    ctx.fillText('SMART HOMEPAGE APP', W / 2, 172);
    hairline(ctx, W / 2, 202, 210);

    drawIcon(ctx, app, W / 2 - 100, 246, 200, 44);

    ctx.textAlign = 'center';
    ctx.fillStyle = WHITE;
    fitFont(ctx, app.name, W - 300, 62, 34, 800);
    ctx.fillText(app.name, W / 2, 542);

    ctx.fillStyle = BODY;
    ctx.font = '400 26px ' + FONT;
    var tagLines = wrapLines(ctx, app.tagline || '', W - 380, 2);
    drawLines(ctx, tagLines, W / 2, 580, 34);

    /* 안내 문구 */
    var phraseTop = 720;
    ctx.fillStyle = GOLD_SOFT;
    ctx.font = '800 44px ' + FONT;
    var phraseLines = wrapLines(ctx, '“' + phrase + '”', W - 300, 3);
    drawLines(ctx, phraseLines, W / 2, phraseTop, 58);

    /* QR 카드 */
    var qrSize = 520;
    var qrY = 880;
    drawQr(ctx, installUrlWithQr(app), (W - qrSize) / 2, qrY, qrSize, { card: true, pad: 34, radius: 36 });
    ctx.fillStyle = MUTED;
    ctx.font = '600 22px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('휴대폰 카메라로 스캔', W / 2, qrY + qrSize + 50);

    /* 매장 부가 기능 (켜진 경우만) */
    var exH = extrasLine(ctx, app, W / 2, qrY + qrSize + 72, 20);

    /* 설치 요약 */
    var summaryY = 1540 + (exH ? 44 : 0);
    installSummary(ctx, W, summaryY, 22);

    ctx.font = '400 18px ' + FONT;
    ctx.fillStyle = 'rgba(233,220,192,.5)';
    ctx.textAlign = 'center';
    ctx.fillText(hostOf(app) + '  ·  PWA 스토어 설치 페이지', W / 2, H - 96);
  }

  /* ── 미니 스티커 (정사각) ── */
  function drawSticker(ctx, app, phrase) {
    var W = 1080, H = 1080;
    bg(ctx, W, H);
    frame(ctx, W, H, 40);

    brandLine(ctx, W, 108, true);
    hairline(ctx, W / 2, 136, 160);

    drawIcon(ctx, app, W / 2 - 82, 196, 164, 38);

    ctx.textAlign = 'center';
    ctx.fillStyle = WHITE;
    fitFont(ctx, app.name, W - 200, 48, 28, 800);
    ctx.fillText(app.name, W / 2, 450);

    ctx.fillStyle = GOLD_SOFT;
    ctx.font = '700 30px ' + FONT;
    var phraseLines = wrapLines(ctx, '“' + phrase + '”', W - 200, 2);
    drawLines(ctx, phraseLines, W / 2, 512, 40);

    var qrSize = 420;
    var qrY = 618;
    drawQr(ctx, installUrlWithQr(app), (W - qrSize) / 2, qrY, qrSize, { card: true, pad: 26, radius: 30 });

    ctx.fillStyle = MUTED;
    ctx.font = '600 20px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('카메라로 스캔 · 홈 화면에 앱처럼', W / 2, qrY + qrSize + 40);

    extrasLine(ctx, app, W / 2, qrY + qrSize + 64, 18);
  }

  /* ── 테이블 텐트 (세로) ── */
  function drawTent(ctx, app, phrase) {
    var W = 1050, H = 1500;
    bg(ctx, W, H);
    frame(ctx, W, H, 44);

    brandLine(ctx, W, 116, true);
    hairline(ctx, W / 2, 146, 190);

    drawIcon(ctx, app, W / 2 - 88, 190, 176, 40);

    ctx.textAlign = 'center';
    ctx.fillStyle = WHITE;
    fitFont(ctx, app.name, W - 240, 54, 28, 800);
    ctx.fillText(app.name, W / 2, 470);

    ctx.fillStyle = BODY;
    ctx.font = '400 24px ' + FONT;
    drawLines(ctx, wrapLines(ctx, app.tagline || '', W - 300, 2), W / 2, 522, 33);

    ctx.fillStyle = GOLD_SOFT;
    ctx.font = '800 38px ' + FONT;
    drawLines(ctx, wrapLines(ctx, '“' + phrase + '”', W - 260, 3), W / 2, 664, 50);

    var qrSize = 440;
    var qrY = 850;
    drawQr(ctx, installUrlWithQr(app), (W - qrSize) / 2, qrY, qrSize, { card: true, pad: 28, radius: 32 });
    ctx.fillStyle = MUTED;
    ctx.font = '600 20px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('휴대폰 카메라로 스캔', W / 2, qrY + qrSize + 42);

    extrasLine(ctx, app, W / 2, qrY + qrSize + 66, 18);

    installSummary(ctx, W, H - 176, 20);
    ctx.font = '400 16px ' + FONT;
    ctx.fillStyle = 'rgba(233,220,192,.5)';
    ctx.textAlign = 'center';
    ctx.fillText(hostOf(app), W / 2, H - 64);
  }

  function installUrlWithQr(app) {
    return PW.installUrl(app) + '&src=qr';
  }

  /* ── 모달 ── */
  function presetOptions(selected) {
    var opts = PW.PHRASES.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === selected ? ' selected' : '') + '>' + esc(p.label) + '</option>';
    }).join('');
    return opts + '<option value="custom"' + (selected === 'custom' ? ' selected' : '') + '>직접 입력</option>';
  }

  function modalHtml(app) {
    var ex = PW.storeExtras(app);
    return '' +
      '<div class="modal-backdrop open poster-backdrop" id="posterModal" aria-hidden="false">' +
        '<div class="modal poster-modal" role="dialog" aria-modal="true" aria-label="홍보 포스터 만들기">' +
          '<button class="modal-close" type="button" id="posterClose" aria-label="닫기">✕</button>' +
          '<div class="poster-inner">' +
            '<div class="poster-controls">' +
              '<p class="eyebrow">Poster Studio</p>' +
              '<h2 class="poster-title">홍보 포스터 · 스티커 만들기</h2>' +
              '<p class="poster-sub">매장·테이블·명함에 붙일 QR 이미지를 지금 바로 만들어 저장하세요. 디자인과 문구를 바꾸면 미리보기가 즉시 바뀝니다.</p>' +

              '<div class="poster-field">' +
                '<span class="poster-label">① 디자인</span>' +
                '<div class="poster-designs" role="radiogroup" aria-label="포스터 디자인">' +
                  DESIGNS.map(function (d) {
                    return '<button class="poster-design' + (d.id === state.design ? ' is-active' : '') + '" type="button" role="radio"' +
                      ' aria-checked="' + (d.id === state.design ? 'true' : 'false') + '" data-poster-design="' + d.id + '">' +
                      '<strong>' + esc(d.label) + '</strong><span>' + esc(d.note) + '</span>' +
                      '<span class="type-tick">✓</span></button>';
                  }).join('') +
                '</div>' +
              '</div>' +

              '<div class="poster-field">' +
                '<label class="poster-label" for="posterPreset">② 안내 문구 프리셋</label>' +
                '<select class="select" id="posterPreset">' + presetOptions(state.phrasePreset || 'custom') + '</select>' +
              '</div>' +
              '<div class="poster-field">' +
                '<label class="poster-label" for="posterPhrase">③ 문구 직접 수정</label>' +
                '<textarea class="input poster-phrase" id="posterPhrase" rows="2" maxlength="60">' + esc(state.phrase) + '</textarea>' +
                '<div class="hint">40자 안팎이 가장 잘 보입니다. (최대 60자)</div>' +
              '</div>' +

              '<div class="poster-meta" id="posterMeta">' + esc(designOf(state.design).w) + ' × ' + esc(designOf(state.design).h) + ' px · ' + esc(designOf(state.design).note) + '</div>' +

              '<div class="poster-actions">' +
                '<button class="btn btn-primary" type="button" id="posterSave">⬇ PNG 이미지 저장</button>' +
                '<button class="btn btn-ghost" type="button" id="posterCloseBtn">닫기</button>' +
              '</div>' +
              '<p class="poster-note">' +
                (ex.enabled
                  ? '이 앱은 <strong>매장 부가 기능</strong>이 켜져 있어 포스터에 예약·주문/전화 안내가 함께 들어갑니다.'
                  : '이 앱은 <strong>일반 사이트</strong> 설정입니다. 예약·주문·전화 버튼 없이 앱 설치 안내만 깔끔하게 들어갑니다.') +
                '<br>저장한 PNG는 인쇄소·현수막·메뉴판에 그대로 쓸 수 있어요. (데모: 브라우저에서 바로 생성)' +
              '</p>' +
            '</div>' +
            '<div class="poster-preview">' +
              '<div class="poster-preview-head"><span>미리보기</span><span id="posterDims"></span></div>' +
              '<div class="poster-canvas-wrap"><canvas id="posterCanvas" aria-label="포스터 미리보기"></canvas></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function currentDesign() { return designOf(state.design); }

  function render() {
    var canvas = state.canvas;
    if (!canvas) return;
    var d = currentDesign();
    canvas.width = d.w;
    canvas.height = d.h;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, d.w, d.h);
    var phrase = (state.phrase || '').trim() || PW.phraseFor(state.app);
    if (d.id === 'sticker') drawSticker(ctx, state.app, phrase);
    else if (d.id === 'tent') drawTent(ctx, state.app, phrase);
    else drawA4(ctx, state.app, phrase);
    var dims = document.getElementById('posterDims');
    if (dims) dims.textContent = d.w + ' × ' + d.h + 'px';
    var meta = document.getElementById('posterMeta');
    if (meta) meta.textContent = d.w + ' × ' + d.h + ' px · ' + d.note;
  }

  function scheduleRender() {
    var token = ++state.renderToken;
    requestAnimationFrame(function () {
      if (token !== state.renderToken) return;
      render();
    });
  }

  function safeFileName(app, design) {
    var base = String(app.name || 'app').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
    return base + '-' + design + '-poster.png';
  }

  function savePng() {
    var canvas = state.canvas;
    if (!canvas) return;
    function done(url) {
      var a = document.createElement('a');
      a.href = url;
      a.download = safeFileName(state.app, state.design);
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (url.indexOf('blob:') === 0) setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      if (PWStore && PWStore.bumpStat) PWStore.bumpStat(state.app.id, 'posterSaves');
      PW.toast('포스터 PNG를 저장했어요');
    }
    try {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (!blob) { done(canvas.toDataURL('image/png')); return; }
          done(URL.createObjectURL(blob));
        }, 'image/png');
      } else {
        done(canvas.toDataURL('image/png'));
      }
    } catch (e) {
      PW.toast('이미지를 저장하지 못했어요. 다른 이미지로 다시 시도해 주세요.');
    }
  }

  function close() {
    var modal = state.modal;
    if (!modal) return;
    modal.classList.remove('open');
    modal.remove();
    state.modal = null;
    state.canvas = null;
    document.body.style.overflow = state.savedOverflow || '';
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  function open(app, opts) {
    opts = opts || {};
    if (!app) return;
    close();
    state.app = app;
    state.design = opts.design || 'a4';
    state.phrase = (app.phrase && String(app.phrase).trim()) || PW.phraseFor(app);
    var preset = PW.PHRASES.filter(function (p) { return p.text === state.phrase; })[0];
    state.phrasePreset = preset ? preset.id : (app.phrasePreset || 'custom');

    var host = document.createElement('div');
    host.innerHTML = modalHtml(app);
    var modal = host.firstElementChild;
    document.body.appendChild(modal);
    state.modal = modal;
    state.canvas = modal.querySelector('#posterCanvas');
    state.savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    /* 폰트·아이콘 로딩 후 그리기 */
    var ready = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
    ready.then(function () {
      if (!state.imgCache[absoluteIcon(app)] && absoluteIcon(app)) {
        return loadImage(absoluteIcon(app)).then(function () { /* 캐시됨 */ });
      }
    }).catch(function () { /* noop */ }).then(function () {
      if (state.modal === modal) scheduleRender();
    });

    modal.addEventListener('click', function (e) {
      if (e.target === modal) close();
    });
    var closeBtn = modal.querySelector('#posterClose');
    var closeBtn2 = modal.querySelector('#posterCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (closeBtn2) closeBtn2.addEventListener('click', close);

    modal.querySelectorAll('[data-poster-design]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.design = btn.getAttribute('data-poster-design');
        modal.querySelectorAll('[data-poster-design]').forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        scheduleRender();
      });
    });

    var presetSel = modal.querySelector('#posterPreset');
    var phraseInput = modal.querySelector('#posterPhrase');
    if (presetSel) {
      presetSel.addEventListener('change', function () {
        var id = presetSel.value;
        state.phrasePreset = id;
        if (id !== 'custom') {
          var p = PW.phrasePreset(id);
          if (p) {
            state.phrase = p.text;
            if (phraseInput) phraseInput.value = p.text;
            scheduleRender();
          }
        } else if (phraseInput) {
          phraseInput.focus();
        }
      });
    }
    if (phraseInput) {
      phraseInput.addEventListener('input', function () {
        state.phrase = phraseInput.value.slice(0, 60);
        var match = PW.PHRASES.filter(function (p) { return p.text === state.phrase.trim(); })[0];
        state.phrasePreset = match ? match.id : 'custom';
        if (presetSel) presetSel.value = state.phrasePreset;
        scheduleRender();
      });
    }

    var saveBtn = modal.querySelector('#posterSave');
    if (saveBtn) saveBtn.addEventListener('click', savePng);

    document.addEventListener('keydown', onKey);

    /* 미리보기 캔버스는 CSS(max-width/max-height)로 비율을 유지해 축소합니다. */
    scheduleRender();
  }

  return {
    open: open,
    close: close,
    DESIGNS: DESIGNS
  };
})();
