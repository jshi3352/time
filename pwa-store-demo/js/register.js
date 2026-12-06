/* 내 홈페이지 등록 폼 — 사이트 유형 선택 + PWA 자동 확인 */
(function () {
  'use strict';

  var form = document.getElementById('registerForm');
  var nameEl = document.getElementById('appName');
  var taglineEl = document.getElementById('tagline');
  var categoryEl = document.getElementById('category');
  var categoryHint = document.getElementById('categoryHint');
  var urlEl = document.getElementById('homepageUrl');
  var emojiEl = document.getElementById('emoji');
  var iconUrlEl = document.getElementById('iconUrl');
  var previewEl = document.getElementById('iconPreview');
  var swatchesEl = document.getElementById('swatches');
  var emojiSuggestEl = document.getElementById('emojiSuggest');
  var consentEl = document.getElementById('consent');
  var consentBox = document.getElementById('consentBox');
  var consentError = document.getElementById('consentError');
  var recoEl = document.getElementById('wantRecommended');
  var typeHintEl = document.getElementById('typeHint');
  var iconHintEl = document.getElementById('iconHint');
  var detectPanel = document.getElementById('detectPanel');
  var detectIco = document.getElementById('detectIco');
  var detectBody = document.getElementById('detectBody');

  var COLORS = ['#0B0F19', '#8A6A2C', '#4F46E5', '#0F7A5A', '#B03A48', '#1D4ED8', '#7C3AED', '#C2410C'];
  var EMOJIS = ['🏠', '🍜', '☕', '💇', '🏋️', '🧺', '🛍️', '🏥', '✂️', '📚', '🎨', '🧾'];

  var state = {
    color: COLORS[0],
    iconImg: '',
    siteType: 'web',
    userPickedType: false,
    detected: {},
    detectToken: 0,
    detectTimer: null,
    lastDetectUrl: ''
  };

  var TYPE_HINT = {
    web: '잘 모르겠다면 그대로 두세요. 스토어가 동적 manifest와 설치 페이지를 만들어 드립니다.',
    pwa: '원본 사이트의 manifest·서비스워커를 그대로 사용합니다. 설치 페이지에는 원본 사이트로 가는 버튼과 QR코드만 표시됩니다.'
  };
  var ICON_HINT = {
    web: '이미지 URL을 넣으면 이모지 대신 그 이미지가 아이콘으로 쓰입니다. (정사각형 512px 권장)',
    pwa: '설치된 앱의 아이콘은 원본 사이트 manifest를 따릅니다. 여기 아이콘은 스토어 카드에만 표시됩니다.'
  };

  /* ── 카테고리 목록은 관리자 설정에서 읽어 옵니다 ── */
  function fillCategories() {
    var cats = PW.categories();
    var prev = categoryEl.value;
    categoryEl.innerHTML = cats.map(function (c) {
      return '<option value="' + PW.esc(c.id) + '">' +
        (c.icon ? PW.esc(c.icon) + ' ' : '') + PW.esc(c.name) + '</option>';
    }).join('');
    var keep = cats.some(function (c) { return c.id === prev; });
    if (keep) categoryEl.value = prev;
    if (categoryHint) categoryHint.textContent = '관리자 페이지에서 카테고리를 바꾸면 이 목록도 바로 바뀝니다. (현재 ' + cats.length + '개)';
  }
  fillCategories();
  window.addEventListener('pwstore:change', fillCategories);

  /* ── 아이콘 색상·이모지 ── */
  swatchesEl.innerHTML = COLORS.map(function (c) {
    return '<button class="swatch" type="button" data-color="' + c + '" style="background:' + c +
      '" aria-label="색상 ' + c + '" aria-pressed="' + (c === state.color) + '"></button>';
  }).join('');

  swatchesEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.swatch');
    if (!btn) return;
    state.color = btn.getAttribute('data-color');
    swatchesEl.querySelectorAll('.swatch').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b === btn));
    });
    updatePreview();
  });

  emojiSuggestEl.innerHTML = EMOJIS.map(function (e2) {
    return '<button type="button" aria-label="이모지 ' + PW.esc(e2) + '">' + e2 + '</button>';
  }).join('');

  emojiSuggestEl.addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    emojiEl.value = btn.textContent.trim();
    state.iconImg = '';
    iconUrlEl.value = '';
    updatePreview();
  });

  emojiEl.addEventListener('input', function () {
    state.iconImg = '';
    if (iconUrlEl.value) iconUrlEl.value = '';
    updatePreview();
  });

  iconUrlEl.addEventListener('input', function () {
    var value = iconUrlEl.value.trim();
    state.iconImg = value;
    hideError('iconUrl', 'iconUrlError');
    updatePreview();
  });

  function updatePreview() {
    var emoji = (emojiEl.value || '🏠').trim() || '🏠';
    previewEl.style.background = state.color;
    previewEl.innerHTML = state.iconImg
      ? '<img src="' + PW.esc(state.iconImg) + '" alt="">'
      : PW.esc(emoji);
  }

  /* ── 오류 표시 ── */
  function showError(inputId, errorId, message) {
    var input = document.getElementById(inputId);
    var error = document.getElementById(errorId);
    if (input) input.classList.add('invalid');
    if (error) { error.textContent = message; error.classList.add('show'); }
  }
  function hideError(inputId, errorId) {
    var input = document.getElementById(inputId);
    var error = document.getElementById(errorId);
    if (input) input.classList.remove('invalid');
    if (error) { error.textContent = ''; error.classList.remove('show'); }
  }

  [['appName', 'appNameError'], ['tagline', 'taglineError'], ['homepageUrl', 'urlError']].forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    el.addEventListener('input', function () { hideError(pair[0], pair[1]); });
  });

  urlEl.addEventListener('blur', function () {
    var value = urlEl.value.trim();
    if (value && !/^https?:\/\//i.test(value)) {
      urlEl.value = 'https://' + value.replace(/^\/+/, '');
      hideError('homepageUrl', 'urlError');
    }
  });

  consentEl.addEventListener('change', function () {
    consentBox.classList.toggle('invalid', !consentEl.checked);
    consentError.classList.toggle('show', !consentEl.checked);
  });

  /* ── 사이트 유형 ── */
  function setSiteType(type, opts) {
    opts = opts || {};
    state.siteType = type === 'pwa' ? 'pwa' : 'web';
    if (opts.manual) state.userPickedType = true;

    document.getElementById('typeWeb').checked = state.siteType === 'web';
    document.getElementById('typePwa').checked = state.siteType === 'pwa';
    document.querySelectorAll('.type-option').forEach(function (el) {
      el.classList.toggle('is-active', el.getAttribute('data-type') === state.siteType);
    });
    typeHintEl.textContent = TYPE_HINT[state.siteType];
    iconHintEl.textContent = ICON_HINT[state.siteType];
  }

  document.querySelectorAll('input[name="siteType"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) setSiteType(radio.value, { manual: true });
    });
  });

  /* ── PWA 자동 확인 도우미 ── */
  var PANEL_IDLE = '주소를 입력하면 <strong>PWA(설치형 앱) 지원 여부</strong>를 자동으로 확인해 봅니다.';

  function setPanel(stateName, icoText, html) {
    detectPanel.setAttribute('data-state', stateName);
    detectIco.textContent = icoText;
    detectBody.innerHTML = html;
  }

  function fetchWithTimeout(url, ms) {
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, ms);
    return fetch(url, {
      mode: 'cors', credentials: 'omit', redirect: 'follow', cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function findManifestHref(doc) {
    var links = doc.querySelectorAll('link[rel]');
    for (var i = 0; i < links.length; i++) {
      var rel = (links[i].getAttribute('rel') || '').toLowerCase();
      if (rel.split(/\s+/).indexOf('manifest') >= 0) {
        var href = links[i].getAttribute('href');
        if (href) return href;
      }
    }
    return '';
  }

  function normalizeUrl() {
    var raw = (urlEl.value || '').trim().replace(/\s+/g, '');
    if (!/^https:\/\//i.test(raw)) return '';
    try {
      var u = new URL(raw);
      if (!u.hostname || u.hostname.indexOf('.') < 0) return '';
      return u.href;
    } catch (e) { return ''; }
  }

  function detectedNote() {
    return '<div class="hint" style="margin-top:8px">manifest는 설치 조건 중 하나입니다. 서비스워커 등록 여부는 다른 사이트에서 확인할 수 없어, 브라우저가 알려 주는 <strong>설치 아이콘</strong>으로 최종 확인해 주세요.</div>';
  }

  function foundPanel() {
    var d = state.detected;
    var html = '<strong>PWA 사이트로 보입니다.</strong> 이 페이지에서 manifest를 찾았습니다.';
    if (d.name) html += ' <span style="color:var(--muted)">· ' + PW.esc(d.name) + '</span>';
    html += '<div class="detect-actions">';
    if (state.siteType !== 'pwa') {
      html += '<button class="btn btn-sm btn-soft" type="button" data-detect="set-pwa">이미 PWA 사이트로 설정</button>';
    } else {
      html += '<span class="detect-status">✓ 이미 PWA 사이트로 설정됨</span>';
    }
    if (d.iconUrl) {
      html += '<button class="btn btn-sm btn-ghost" type="button" data-detect="use-icon">원본 사이트 아이콘 쓰기</button>';
    }
    html += '</div>' + detectedNote();
    setPanel('found', '✓', html);
  }

  function nonePanel() {
    var html = '<strong>manifest 링크를 찾지 못했어요.</strong> 설치 기능이 없는 일반 홈페이지로 보입니다. ' +
      '이대로 등록하면 스토어가 설치 페이지를 자동으로 만들어 드립니다.' +
      '<div class="hint" style="margin-top:6px">자바스크립트로 나중에 manifest를 넣는 사이트는 자동 확인이 어려울 수 있어요.</div>';
    if (state.siteType !== 'web') {
      html += '<div class="detect-actions"><button class="btn btn-sm btn-ghost" type="button" data-detect="set-web">일반 홈페이지로 설정</button></div>';
    }
    setPanel('none', '!', html);
  }

  function blockedPanel() {
    setPanel('blocked', '!',
      '<strong>자동 확인이 막혔어요.</strong> 외부 사이트의 보안 정책(CORS) 때문에 페이지 내용을 읽을 수 없습니다. ' +
      '<strong>사이트 유형을 직접 선택</strong>해 주세요.' +
      '<div class="hint" style="margin-top:6px">확인 방법: 크롬에서 그 사이트를 열었을 때 주소창 오른쪽에 <strong>설치 아이콘</strong>이 보이면 PWA입니다. ' +
      '(개발자도구 → Application → Manifest)' +
      '<div class="detect-actions"><button class="btn btn-sm btn-ghost" type="button" data-detect="set-pwa">이미 PWA 사이트로 설정</button>' +
      '<button class="btn btn-sm btn-ghost" type="button" data-detect="set-web">일반 홈페이지로 설정</button></div></div>');
  }

  function runDetect() {
    var url = normalizeUrl();
    if (!url) {
      state.detected = {};
      state.lastDetectUrl = '';
      setPanel('idle', 'i', PANEL_IDLE);
      return;
    }
    if (url === state.lastDetectUrl && state.detected.status) return;
    state.lastDetectUrl = url;
    state.detected = { status: 'loading', url: url };
    var token = ++state.detectToken;
    setPanel('loading', '', '주소를 확인하고 있습니다… <span style="color:var(--muted)">manifest와 설치 정보를 찾는 중</span>');

    fetchWithTimeout(url, 7000).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct && ct.indexOf('html') < 0) throw new Error('HTML이 아님');
      return res.text();
    }).then(function (html) {
      if (token !== state.detectToken) return;
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var href = findManifestHref(doc);
      if (!href) {
        state.detected = { status: 'none', url: url, manifestUrl: '' };
        if (!state.userPickedType) setSiteType('web');
        nonePanel();
        return;
      }
      var manifestUrl;
      try { manifestUrl = new URL(href, url).href; } catch (e) { manifestUrl = href; }
      state.detected = { status: 'found', url: url, manifestUrl: manifestUrl };

      fetchWithTimeout(manifestUrl, 6000).then(function (r) {
        if (!r.ok) return null;
        return r.json().catch(function () { return null; });
      }).catch(function () { return null; }).then(function (json) {
        if (token !== state.detectToken) return;
        if (json && typeof json === 'object') {
          state.detected.name = json.name || json.short_name || '';
          state.detected.display = json.display || '';
          if (Array.isArray(json.icons) && json.icons.length) {
            var best = null;
            json.icons.forEach(function (ic) {
              if (!ic || !ic.src) return;
              if (!best) best = ic;
              else if ((ic.sizes || '').indexOf('512') >= 0) best = ic;
            });
            if (best) {
              try { state.detected.iconUrl = new URL(best.src, manifestUrl).href; } catch (e) { state.detected.iconUrl = best.src; }
            }
          }
        }
        if (!state.userPickedType && state.siteType !== 'pwa') {
          setSiteType('pwa');
          state.detected.auto = true;
        }
        foundPanel();
        if (state.detected.auto) {
          detectBody.insertAdjacentHTML('beforeend',
            '<div class="hint" style="margin-top:6px">자동으로 <strong>이미 PWA가 있는 사이트</strong>로 선택했어요. 직접 바꿀 수 있습니다.</div>');
        }
      });
    }).catch(function () {
      if (token !== state.detectToken) return;
      state.detected = { status: 'blocked', url: url };
      blockedPanel();
    });
  }

  urlEl.addEventListener('input', function () {
    clearTimeout(state.detectTimer);
    var url = normalizeUrl();
    if (state.lastDetectUrl && url !== state.lastDetectUrl) {
      state.detected = {};
      state.lastDetectUrl = '';
      setPanel('idle', 'i', PANEL_IDLE);
    }
    state.detectTimer = setTimeout(runDetect, 750);
  });
  urlEl.addEventListener('blur', function () {
    clearTimeout(state.detectTimer);
    runDetect();
  });

  detectPanel.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-detect]');
    if (!btn) return;
    var act = btn.getAttribute('data-detect');
    if (act === 'set-pwa') {
      setSiteType('pwa', { manual: true });
      foundPanel();
    } else if (act === 'set-web') {
      setSiteType('web', { manual: true });
      if (state.detected.status === 'found') foundPanel();
      else if (state.detected.status === 'none') nonePanel();
      else blockedPanel();
    } else if (act === 'use-icon') {
      if (state.detected.iconUrl) {
        state.iconImg = state.detected.iconUrl;
        iconUrlEl.value = state.detected.iconUrl;
        hideError('iconUrl', 'iconUrlError');
        updatePreview();
        PW.toast('원본 사이트 아이콘을 사용합니다');
      }
    }
  });

  /* ── 제출 ── */
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var ok = true;

    var name = nameEl.value.trim();
    if (!name) { showError('appName', 'appNameError', '앱 이름을 입력해 주세요.'); ok = false; }
    else if (name.length > 20) { showError('appName', 'appNameError', '앱 이름은 20자 이내로 적어 주세요.'); ok = false; }

    var tagline = taglineEl.value.trim();
    if (!tagline) { showError('tagline', 'taglineError', '한 줄 설명을 입력해 주세요.'); ok = false; }
    else if (tagline.length > 60) { showError('tagline', 'taglineError', '한 줄 설명은 60자 이내로 적어 주세요.'); ok = false; }

    var raw = urlEl.value.trim().replace(/\s+/g, '');
    if (!raw) {
      showError('homepageUrl', 'urlError', '홈페이지 주소를 입력해 주세요.');
      ok = false;
    } else if (!/^https:\/\//i.test(raw)) {
      showError('homepageUrl', 'urlError', 'https://로 시작하는 주소만 등록할 수 있어요. (예: https://example.com)');
      ok = false;
    } else {
      try {
        var parsed = new URL(raw);
        if (!parsed.hostname || parsed.hostname.indexOf('.') < 0) {
          showError('homepageUrl', 'urlError', '주소 형식을 확인해 주세요. (예: https://example.com)');
          ok = false;
        }
      } catch (err) {
        showError('homepageUrl', 'urlError', '주소 형식을 확인해 주세요. (예: https://example.com)');
        ok = false;
      }
    }

    if (state.iconImg && !/^https?:\/\//i.test(state.iconImg)) {
      showError('iconUrl', 'iconUrlError', '이미지 URL은 https://로 시작해야 해요.');
      ok = false;
    }

    if (!consentEl.checked) {
      consentBox.classList.add('invalid');
      consentError.classList.add('show');
      consentBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      ok = false;
    }

    if (!ok) {
      var firstInvalid = form.querySelector('.input.invalid, .select.invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    var app = buildApp(name, tagline, raw);
    var list = PW.readCustom();
    list.push(app);
    if (!PW.writeCustom(list)) {
      PW.toast('저장 공간이 부족해 등록하지 못했어요');
      return;
    }
    location.href = PW.BASE + 'install.html?app=' + encodeURIComponent(app.id) + '&new=1';
  });

  function buildApp(name, tagline, url) {
    var host;
    try { host = new URL(url).host; } catch (e) { host = '홈페이지'; }
    var emoji = (emojiEl.value || '🏠').trim() || '🏠';
    var isPwa = state.siteType === 'pwa';
    var catId = categoryEl.value;
    var catName = '도구·유틸';
    PW.categories().forEach(function (c) { if (c.id === catId) catName = c.name; });
    var app = {
      id: PW.newId(),
      name: name,
      tagline: tagline,
      category: catName,
      categoryId: catId,
      url: url,
      emoji: emoji,
      color: state.color,
      iconImg: state.iconImg || '',
      recommended: !!recoEl.checked,
      custom: true,
      sample: false,
      siteType: isPwa ? 'pwa' : 'web',
      manifestUrl: (isPwa && state.detected.manifestUrl) || '',
      createdAt: new Date().toISOString()
    };

    if (isPwa) {
      app.guideIntro = name + PW.josa(name, '은', '는') + ' 이미 홈 화면 설치(PWA)를 지원하는 사이트입니다. ' +
        '스토어는 새 앱을 만들지 않고, 원본 사이트의 설치 기능으로 그대로 연결합니다. ' +
        '원본 홈페이지(' + host + ')의 내용도 그대로 유지됩니다.';
      app.guidePoints = [
        '아래 [원본 사이트에서 바로 설치]를 누르면 ' + host + '가 열리고, 크롬 주소창의 설치 아이콘 또는 설치 팝업으로 홈 화면에 추가할 수 있습니다.',
        '아이폰 사파리는 공유 → 홈 화면에 추가를 이용합니다.',
        '설치된 앱의 이름·아이콘·시작 화면은 원본 사이트의 manifest 설정을 그대로 따릅니다.',
        '원본 사이트를 수정하면 설치된 앱에도 항상 최신 내용이 반영됩니다.'
      ];
      app.guideTarget = name + PW.josa(name, '을', '를') + ' 이미 앱으로 쓰고 있는 손님에게 맞는 연결 방식입니다.';
    } else {
      app.guideIntro = '“' + tagline + '”를 내세운 ' + name + ' 홈페이지입니다. ' +
        '이 페이지에서 설치 안내에 따라 홈 화면에 추가하면, 주소창 없이 앱처럼 바로 열립니다. ' +
        '원본 홈페이지(' + host + ')의 내용은 그대로 유지되며, 스토어는 설치 페이지와 QR코드만 제공합니다.';
      app.guidePoints = [
        'QR코드를 손님께 보여 주면 카메라로 스캔해 이 설치 페이지로 바로 이동합니다.',
        '안드로이드 크롬은 설치 팝업, 아이폰 사파리는 공유 → 홈 화면에 추가로 설치할 수 있습니다.',
        '앱 아이콘을 누르면 ' + host + '가 열리고, 브라우저 주소창 없이 전체 화면으로 보입니다.',
        '원본 홈페이지를 수정하면 앱에서도 항상 최신 내용이 보입니다.'
      ];
      app.guideTarget = name + PW.josa(name, '을', '를') + ' 자주 찾는 손님이 홈 화면에 두고 한 번에 열 수 있도록 만든 구성입니다.';
    }
    return app;
  }

  /* ── 약관 모달 ── */
  var policyModal = document.getElementById('policyModal');
  var policyInner = document.getElementById('policyInner');
  document.getElementById('openPolicy').addEventListener('click', function () {
    policyInner.innerHTML = '' +
      '<h2>서비스 이용약관 · 개인정보·쿠키 정책 (데모)</h2>' +
      '<h3>1. 원본 홈페이지의 책임</h3>' +
      '<p>스토어에 등록되는 것은 <strong>등록자가 운영하는 홈페이지의 주소</strong>입니다. 그 홈페이지에 게시된 내용, 개인정보 수집·이용, 쿠키 사용, 제3자 제공에 대한 책임과 고지 의무는 <strong>등록자 본인</strong>에게 있습니다. 스토어는 원본 홈페이지를 복제하거나 수정하지 않습니다.</p>' +
      '<h3>2. 사이트 유형에 따른 처리</h3>' +
      '<p>PWA가 없는 일반 홈페이지는 스토어가 설치 페이지와 동적 manifest를 만들어 설치를 안내합니다. ' +
      '이미 PWA가 있는 사이트는 설치 페이지를 새로 만들지 않고, 원본 사이트의 manifest·서비스워커와 설치 기능으로 연결합니다. ' +
      '이 경우 설치된 앱의 이름·아이콘·동작은 원본 사이트의 설정을 따르며, 그에 대한 책임은 원본 사이트 운영자(등록자)에게 있습니다.</p>' +
      '<h3>3. 스토어가 저장하는 정보</h3>' +
      '<p>데모 버전은 앱 이름, 한 줄 설명, 카테고리, 홈페이지 주소, 사이트 유형, 아이콘 설정을 이용자 브라우저의 <strong>localStorage</strong>에만 저장합니다. 서버로 전송되는 개인정보는 없습니다.</p>' +
      '<h3>4. 쿠키</h3>' +
      '<p>이 데모는 자체 쿠키를 사용하지 않습니다. 실제 서비스에서 로그인·통계·광고를 위해 쿠키를 사용할 경우, 사전에 쿠키 동의를 받고 정책을 게시합니다.</p>' +
      '<h3>5. 광고</h3>' +
      '<p>스토어·소개 페이지에 구글 애드센스 광고가 게재될 수 있으며, 이 경우 Google의 광고 쿠키 정책이 함께 적용됩니다.</p>' +
      '<h3>6. 게재 제한</h3>' +
      '<p>법령을 위반하거나 타인의 권리를 침해하는 사이트, 설치 페이지로 위장한 피싱·도박·성인 사이트는 등록이 거절되거나 삭제될 수 있습니다.</p>';
    policyModal.classList.add('open');
    policyModal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    document.getElementById('policyClose').focus();
  });
  function closePolicy() {
    policyModal.classList.remove('open');
    policyModal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }
  document.getElementById('policyClose').addEventListener('click', closePolicy);
  policyModal.addEventListener('click', function (e) { if (e.target === policyModal) closePolicy(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && policyModal.classList.contains('open')) closePolicy();
  });

  /* ── 시작 ── */
  var params = new URLSearchParams(location.search);
  if (params.get('type') === 'pwa') {
    setSiteType('pwa', { manual: true });
    typeHintEl.textContent = TYPE_HINT.pwa;
  } else {
    setSiteType('web');
  }
  updatePreview();
})();
