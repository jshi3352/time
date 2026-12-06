/* 내 홈페이지 등록 폼 */
(function () {
  'use strict';

  var form = document.getElementById('registerForm');
  var nameEl = document.getElementById('appName');
  var taglineEl = document.getElementById('tagline');
  var categoryEl = document.getElementById('category');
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

  var COLORS = ['#4f46e5', '#db2777', '#ea580c', '#0d9488', '#1d4ed8', '#7c3aed', '#059669', '#0f172a'];
  var EMOJIS = ['🏠', '🍜', '☕', '💇', '🏋️', '🧺', '🛍️', '🎂', '🐶', '💊', '🏥', '🚗', '✂️', '📚', '🎨', '🧾'];
  var state = { color: COLORS[0], iconImg: '' };

  /* ── 색상·이모지 선택 ── */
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
    return {
      id: PW.newId(),
      name: name,
      tagline: tagline,
      category: categoryEl.value,
      url: url,
      emoji: emoji,
      color: state.color,
      iconImg: state.iconImg || '',
      recommended: !!recoEl.checked,
      custom: true,
      sample: false,
      createdAt: new Date().toISOString(),
      guideIntro: '“' + tagline + '”를 내세운 ' + name + ' 홈페이지입니다. ' +
        '이 페이지에서 설치 안내에 따라 홈 화면에 추가하면, 주소창 없이 앱처럼 바로 열립니다. ' +
        '원본 홈페이지(' + host + ')의 내용은 그대로 유지되며, 스토어는 설치 페이지와 QR코드만 제공합니다.',
      guidePoints: [
        'QR코드를 손님께 보여 주면 카메라로 스캔해 이 설치 페이지로 바로 이동합니다.',
        '안드로이드 크롬은 설치 팝업, 아이폰 사파리는 공유 → 홈 화면에 추가로 설치할 수 있습니다.',
        '앱 아이콘을 누르면 ' + host + '가 열리고, 브라우저 주소창 없이 전체 화면으로 보입니다.',
        '원본 홈페이지를 수정하면 앱에서도 항상 최신 내용이 보입니다.'
      ],
      guideTarget: name + PW.josa(name, '을', '를') + ' 자주 찾는 손님이 홈 화면에 두고 한 번에 열 수 있도록 만든 구성입니다.'
    };
  }

  /* ── 약관 모달 ── */
  var policyModal = document.getElementById('policyModal');
  var policyInner = document.getElementById('policyInner');
  document.getElementById('openPolicy').addEventListener('click', function () {
    policyInner.innerHTML = '' +
      '<h2>서비스 이용약관 · 개인정보·쿠키 정책 (데모)</h2>' +
      '<h3>1. 원본 홈페이지의 책임</h3>' +
      '<p>스토어에 등록되는 것은 <strong>등록자가 운영하는 홈페이지의 주소</strong>입니다. 그 홈페이지에 게시된 내용, 개인정보 수집·이용, 쿠키 사용, 제3자 제공에 대한 책임과 고지 의무는 <strong>등록자 본인</strong>에게 있습니다. 스토어는 원본 홈페이지를 복제하거나 수정하지 않습니다.</p>' +
      '<h3>2. 스토어가 저장하는 정보</h3>' +
      '<p>데모 버전은 앱 이름, 한 줄 설명, 카테고리, 홈페이지 주소, 아이콘 설정을 이용자 브라우저의 <strong>localStorage</strong>에만 저장합니다. 서버로 전송되는 개인정보는 없습니다.</p>' +
      '<h3>3. 쿠키</h3>' +
      '<p>이 데모는 자체 쿠키를 사용하지 않습니다. 실제 서비스에서 로그인·통계·광고를 위해 쿠키를 사용할 경우, 사전에 쿠키 동의를 받고 정책을 게시합니다.</p>' +
      '<h3>4. 광고</h3>' +
      '<p>스토어·소개 페이지에 구글 애드센스 광고가 게재될 수 있으며, 이 경우 Google의 광고 쿠키 정책이 함께 적용됩니다.</p>' +
      '<h3>5. 게재 제한</h3>' +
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

  updatePreview();
})();
