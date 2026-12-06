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
  var phrasePresetsEl = document.getElementById('phrasePresets');
  var phraseTextEl = document.getElementById('phraseText');
  var phraseErrorEl = document.getElementById('phraseError');
  var storeExtrasOnEl = document.getElementById('storeExtrasOn');
  var storeExtrasFieldsEl = document.getElementById('storeExtrasFields');
  var orderUrlEl = document.getElementById('orderUrl');
  var storePhoneEl = document.getElementById('storePhone');
  var iconFileEl = document.getElementById('iconFile');
  var iconRemoveBtn = document.getElementById('iconRemoveBtn');
  var iconFileMeta = document.getElementById('iconFileMeta');
  var iconSizeBadge = document.getElementById('iconSizeBadge');
  var iconFileError = document.getElementById('iconFileError');
  var couponCodeEl = document.getElementById('couponCode');
  var couponApplyBtn = document.getElementById('couponApply');
  var couponResultEl = document.getElementById('couponResult');
  var couponHintEl = document.getElementById('couponHint');
  var payDiscountRow = document.getElementById('payDiscountRow');
  var payDiscountEl = document.getElementById('payDiscount');
  var payFinalEl = document.getElementById('payFinal');
  var typeHintEl = document.getElementById('typeHint');
  var iconHintEl = document.getElementById('iconHint');
  var detectPanel = document.getElementById('detectPanel');
  var detectIco = document.getElementById('detectIco');
  var detectBody = document.getElementById('detectBody');
  var planSection = document.getElementById('planSection');
  var planGrid = document.getElementById('planGrid');
  var planEmpty = document.getElementById('planEmpty');
  var optionSectionTitle = document.getElementById('optionSectionTitle');
  var submitBtn = document.getElementById('submitBtn');
  var payStep = document.getElementById('payStep');
  var payBackBtn = document.getElementById('payBackBtn');
  var payCompleteBtn = document.getElementById('payCompleteBtn');
  var donePanel = document.getElementById('donePanel');
  var doneBadge = document.getElementById('doneBadge');
  var doneTitle = document.getElementById('doneTitle');
  var doneText = document.getElementById('doneText');
  var doneRows = document.getElementById('doneRows');
  var doneInstall = document.getElementById('doneInstall');
  var doneNote = document.getElementById('doneNote');

  var COLORS = ['#0B0F19', '#8A6A2C', '#4F46E5', '#0F7A5A', '#B03A48', '#1D4ED8', '#7C3AED', '#C2410C'];
  var EMOJIS = ['🏠', '🍜', '☕', '💇', '🏋️', '🧺', '🛍️', '🏥', '✂️', '📚', '🎨', '🧾'];

  var state = {
    color: COLORS[0],
    iconImg: '',
    iconUpload: null,
    phrasePreset: 'general',
    siteType: 'web',
    userPickedType: false,
    detected: {},
    detectToken: 0,
    detectTimer: null,
    lastDetectUrl: '',
    planId: '',
    payMethod: 'card',
    coupon: null,
    draft: null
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

  /* ── 기간별 요금제 (관리자 설정을 실시간으로 따라갑니다) ── */
  function won(n) {
    return (parseInt(n, 10) || 0).toLocaleString('ko-KR') + '원';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function dateText(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function periodText(days) {
    var start = new Date();
    var end = new Date(start.getTime());
    end.setDate(end.getDate() + Math.max(1, days) - 1);
    return dateText(start) + ' ~ ' + dateText(end) + ' (' + days + '일)';
  }

  function selectedPlan() {
    var plan = state.planId ? PWStore.planById(state.planId) : null;
    return plan && plan.on !== false ? plan : null;
  }

  /* ── 쿠폰 ── */
  function currentCoupon(plan) {
    if (!state.couponCode || !plan) return null;
    var res = PWStore.couponDiscount(state.couponCode, plan.price);
    if (!res.ok) { state.couponCode = ''; return null; }
    return res;
  }

  function renderCouponResult(res, message, isError) {
    if (!couponResultEl) return;
    if (!res && !message) { couponResultEl.hidden = true; couponResultEl.innerHTML = ''; return; }
    couponResultEl.hidden = false;
    couponResultEl.className = 'coupon-result' + (isError ? ' is-error' : ' is-ok');
    if (isError) {
      couponResultEl.innerHTML = '<span>✕ ' + PW.esc(message) + '</span>';
      return;
    }
    var label = res.coupon.type === 'trial' ? '무료 체험 100%'
      : res.coupon.type === 'percent' ? res.coupon.value + '% 할인'
      : won(res.coupon.value) + ' 할인';
    couponResultEl.innerHTML = '<span>✓ <strong>' + PW.esc(res.coupon.code) + '</strong> · ' + label + ' 적용' +
      ' — <b>-' + won(res.discount) + '</b></span>' +
      '<button class="coupon-clear" type="button" data-coupon-clear>해제</button>';
  }

  function renderCouponHint() {
    if (!couponHintEl) return;
    var list = PWStore.coupons().filter(function (c) { return c.on !== false; });
    if (!list.length) {
      couponHintEl.textContent = '지금은 사용할 수 있는 쿠폰이 없습니다.';
      return;
    }
    couponHintEl.innerHTML = '사용 가능한 쿠폰: ' + list.map(function (c) {
      var label = c.type === 'trial' ? '무료 체험'
        : c.type === 'percent' ? c.value + '% 할인'
        : won(c.value) + ' 할인';
      return '<code>' + PW.esc(c.code) + '</code> ' + PW.esc(label);
    }).join(' · ');
  }

  function applyCoupon() {
    if (!couponCodeEl) return;
    var plan = selectedPlan();
    if (!plan) {
      renderCouponResult(null, '먼저 이용 요금제를 골라 주세요.', true);
      return;
    }
    var code = couponCodeEl.value.trim().toUpperCase();
    if (!code) {
      renderCouponResult(null, '쿠폰 코드를 입력해 주세요.', true);
      couponCodeEl.focus();
      return;
    }
    var res = PWStore.couponDiscount(code, plan.price);
    if (!res.ok) {
      renderCouponResult(null, res.reason === 'off'
        ? '지금은 사용할 수 없는 쿠폰이에요.'
        : '사용할 수 없는 쿠폰 코드예요. 다시 확인해 주세요.', true);
      return;
    }
    state.couponCode = res.coupon.code;
    couponCodeEl.value = res.coupon.code;
    renderCouponResult(res);
    renderPayTotals();
    PW.toast(res.final === 0 ? '쿠폰 적용 — 무료로 등록됩니다' : '쿠폰 적용 — ' + won(res.discount) + ' 할인');
  }

  function clearCoupon(silent) {
    state.couponCode = '';
    if (couponCodeEl) couponCodeEl.value = '';
    renderCouponResult(null);
    renderPayTotals();
    if (!silent) PW.toast('쿠폰을 해제했어요');
  }

  if (couponApplyBtn) {
    couponApplyBtn.addEventListener('click', applyCoupon);
  }
  renderCouponHint();
  window.addEventListener('pwstore:change', renderCouponHint);
  if (couponCodeEl) {
    couponCodeEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); applyCoupon(); }
    });
    couponCodeEl.addEventListener('input', function () {
      if (state.couponCode && couponCodeEl.value.trim().toUpperCase() !== state.couponCode) {
        clearCoupon(true);
      }
    });
  }
  if (couponResultEl) {
    couponResultEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-coupon-clear]')) clearCoupon();
    });
  }

  function planCardHtml(p) {
    var on = p.id === state.planId;
    var perDay = p.days ? Math.round(p.price / p.days) : p.price;
    return '<label class="plan-card' + (on ? ' is-active' : '') + '" data-plan-card="' + PW.esc(p.id) + '">' +
      '<input type="radio" name="plan" value="' + PW.esc(p.id) + '"' + (on ? ' checked' : '') + '>' +
      '<span class="plan-top">' +
        '<span class="plan-name">' + PW.esc(p.label) + '</span>' +
        (p.recommended ? '<span class="plan-reco">추천</span>' : '') +
      '</span>' +
      '<span class="plan-price">' + won(p.price) + '</span>' +
      '<span class="plan-unit">하루 ' + won(perDay) + ' · ' + p.days + '일</span>' +
      (p.desc ? '<span class="plan-desc">' + PW.esc(p.desc) + '</span>' : '') +
      '<span class="type-tick">✓</span>' +
    '</label>';
  }

  function renderPlans() {
    if (!planSection) return;
    var free = PWStore.isFreeMode();
    planSection.hidden = free;
    if (optionSectionTitle) optionSectionTitle.textContent = free ? '05 · 노출 옵션과 동의' : '06 · 노출 옵션과 동의';
    if (submitBtn) submitBtn.textContent = '등록 신청하기';

    if (free) {
      state.planId = '';
      return;
    }

    var plans = PWStore.activePlans();
    if (!state.planId || !plans.some(function (p) { return p.id === state.planId; })) {
      var preferred = plans.filter(function (p) { return p.recommended; })[0] || plans[1] || plans[0];
      state.planId = preferred ? preferred.id : '';
    }
    planGrid.innerHTML = plans.map(planCardHtml).join('');
    planGrid.hidden = plans.length === 0;
    if (planEmpty) planEmpty.hidden = plans.length > 0;
    if (submitBtn) {
      submitBtn.disabled = plans.length === 0;
      if (!plans.length) submitBtn.textContent = '요금제 준비 중';
    }
  }

  renderPlans();
  window.addEventListener('pwstore:change', renderPlans);

  if (planGrid) {
    planGrid.addEventListener('change', function (e) {
      var radio = e.target.closest('input[name="plan"]');
      if (!radio) return;
      state.planId = radio.value;
      planGrid.querySelectorAll('[data-plan-card]').forEach(function (card) {
        card.classList.toggle('is-active', card.getAttribute('data-plan-card') === state.planId);
      });
    });
  }

  /* 결제 수단 선택 */
  var payMethods = document.getElementById('payMethods');
  if (payMethods) {
    payMethods.addEventListener('change', function (e) {
      var radio = e.target.closest('input[name="payMethod"]');
      if (!radio) return;
      state.payMethod = radio.value === 'easy' ? 'easy' : 'card';
      payMethods.querySelectorAll('[data-pay-method]').forEach(function (el) {
        el.classList.toggle('is-active', el.getAttribute('data-pay-method') === state.payMethod);
      });
      var label = document.getElementById('payMethodLabel');
      if (label) label.textContent = state.payMethod === 'easy' ? '간편결제 (데모)' : '신용/체크카드 (데모)';
    });
  }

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
    state.iconUpload = null;
    iconUrlEl.value = '';
    if (iconRemoveBtn) iconRemoveBtn.hidden = true;
    if (iconSizeBadge) iconSizeBadge.hidden = true;
    updatePreview();
  });

  emojiEl.addEventListener('input', function () {
    state.iconImg = '';
    state.iconUpload = null;
    if (iconUrlEl.value) iconUrlEl.value = '';
    if (iconRemoveBtn) iconRemoveBtn.hidden = true;
    if (iconSizeBadge) iconSizeBadge.hidden = true;
    updatePreview();
  });

  iconUrlEl.addEventListener('input', function () {
    var value = iconUrlEl.value.trim();
    state.iconImg = value;
    state.iconUpload = null;
    if (iconFileEl) iconFileEl.value = '';
    if (iconRemoveBtn) iconRemoveBtn.hidden = !value;
    if (value) {
      if (iconSizeBadge) iconSizeBadge.hidden = true;
      if (iconFileMeta) iconFileMeta.innerHTML = 'URL 이미지를 사용합니다. 정사각형 512×512px 이미지를 권장해요.';
    } else {
      iconInfo('아무 크기나 올려도 <strong>PWA 표준 512×512px 정사각형</strong>으로 자동 맞춤됩니다.', '');
    }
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

  /* ── 안내 문구 프리셋 (목적·업종별 + 직접 입력) ── */
  function renderPhrasePresets() {
    if (!phrasePresetsEl) return;
    phrasePresetsEl.innerHTML = PW.PHRASES.map(function (p) {
      var on = state.phrasePreset === p.id;
      return '<button class="phrase-card' + (on ? ' is-active' : '') + '" type="button" role="radio"' +
        ' aria-checked="' + (on ? 'true' : 'false') + '" data-phrase="' + PW.esc(p.id) + '">' +
        '<span class="phrase-card-label">' + PW.esc(p.label) + '</span>' +
        '<span class="phrase-card-text">“' + PW.esc(p.text) + '”</span>' +
        '<span class="type-tick">✓</span>' +
      '</button>';
    }).join('');
  }

  function setPhrasePreset(id, keepText) {
    var preset = PW.phrasePreset(id);
    state.phrasePreset = preset ? preset.id : '';
    if (preset && !keepText) phraseTextEl.value = preset.text;
    hideError('phraseText', 'phraseError');
    renderPhrasePresets();
  }

  if (phrasePresetsEl) {
    phrasePresetsEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-phrase]');
      if (!btn) return;
      setPhrasePreset(btn.getAttribute('data-phrase'));
    });
  }
  if (phraseTextEl) {
    phraseTextEl.addEventListener('input', function () {
      var text = phraseTextEl.value.trim();
      var match = PW.PHRASES.filter(function (p) { return p.text === text; })[0];
      state.phrasePreset = match ? match.id : '';
      renderPhrasePresets();
      hideError('phraseText', 'phraseError');
    });
  }
  setPhrasePreset('general', true);
  if (phraseTextEl) phraseTextEl.value = PW.phrasePreset('general').text;

  /* ── 매장·쇼핑몰 부가 기능 (기본 OFF) ── */
  function syncStoreExtras() {
    if (!storeExtrasOnEl || !storeExtrasFieldsEl) return;
    storeExtrasFieldsEl.hidden = !storeExtrasOnEl.checked;
  }
  if (storeExtrasOnEl) {
    storeExtrasOnEl.addEventListener('change', syncStoreExtras);
    syncStoreExtras();
  }

  /* ── 아이콘 이미지 파일 업로드 → 중앙 정사각 크롭 + 512×512 자동 변환 ── */
  var ICON_MAX_BYTES = 10 * 1024 * 1024;

  function iconFail(msg) {
    if (iconFileError) { iconFileError.textContent = msg; iconFileError.classList.add('show'); }
  }

  function iconInfo(html, tone) {
    if (iconFileMeta) iconFileMeta.innerHTML = html;
    if (iconSizeBadge) {
      if (tone) {
        iconSizeBadge.hidden = false;
        iconSizeBadge.className = 'icon-size-badge is-' + tone;
        iconSizeBadge.textContent = tone === 'warn'
          ? '⚠️ 화질이 흐릴 수 있어요 (512×512px 권장)'
          : '✓ PWA 표준 512×512px 규격으로 맞췄어요';
      } else {
        iconSizeBadge.hidden = true;
      }
    }
  }

  function clearIconUpload(keepEmoji) {
    state.iconImg = '';
    state.iconUpload = null;
    if (iconFileEl) iconFileEl.value = '';
    if (iconRemoveBtn) iconRemoveBtn.hidden = true;
    if (!keepEmoji && iconUrlEl) iconUrlEl.value = '';
    iconInfo('아무 크기나 올려도 <strong>PWA 표준 512×512px 정사각형</strong>으로 자동 맞춤됩니다.', '');
    if (iconFileError) { iconFileError.textContent = ''; iconFileError.classList.remove('show'); }
    updatePreview();
  }

  function handleIconFile(file) {
    if (!file) return;
    if (iconFileError) { iconFileError.textContent = ''; iconFileError.classList.remove('show'); }
    var type = String(file.type || '').toLowerCase();
    var name = String(file.name || '').toLowerCase();
    var isImage = type.indexOf('image/') === 0 || /\.(png|jpe?g|webp|svg)$/.test(name);
    if (!isImage) { iconFail('이미지 파일(PNG · JPG · WEBP · SVG)만 올릴 수 있어요.'); return; }
    if (file.size > ICON_MAX_BYTES) { iconFail('10MB 이하 이미지를 올려 주세요. (지금 ' + Math.round(file.size / 1024 / 1024 * 10) / 10 + 'MB)'); return; }

    var objectUrl = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth || img.width;
      var h = img.naturalHeight || img.height;
      if (!w || !h) {
        /* SVG에 크기가 없으면 기본 512로 그립니다. */
        w = 512; h = 512;
      }
      var canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      var ctx = canvas.getContext('2d');
      if (!ctx) { iconFail('이 브라우저에서는 이미지를 변환할 수 없어요.'); URL.revokeObjectURL(objectUrl); return; }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      var side = Math.min(w, h);
      var sx = (w - side) / 2;
      var sy = (h - side) / 2;
      try {
        ctx.drawImage(img, sx, sy, side, side, 0, 0, 512, 512);
      } catch (e) {
        iconFail('이미지를 읽을 수 없어요. 다른 파일로 시도해 주세요.');
        URL.revokeObjectURL(objectUrl);
        return;
      }
      var dataUrl = '';
      try { dataUrl = canvas.toDataURL('image/png'); }
      catch (e) { dataUrl = ''; }
      URL.revokeObjectURL(objectUrl);
      if (!dataUrl) { iconFail('이미지 변환에 실패했어요. 다른 파일로 시도해 주세요.'); return; }

      state.iconImg = dataUrl;
      state.iconUpload = {
        originalName: String(file.name || 'icon').slice(0, 80),
        originalW: Math.round(w),
        originalH: Math.round(h),
        out: '512x512',
        bytes: dataUrl.length
      };
      iconUrlEl.value = '';
      if (iconRemoveBtn) iconRemoveBtn.hidden = false;
      updatePreview();

      var small = Math.min(w, h) < 192;
      var diff = (w !== 512 || h !== 512);
      iconInfo(
        '원본 <strong>' + Math.round(w) + '×' + Math.round(h) + 'px</strong> → PWA 표준 <strong>512×512px</strong> 규격으로 자동 맞춤' +
        (w !== h ? ' · 중앙 정사각 크롭' : '') +
        (diff ? '' : ' · 이미 표준 크기'),
        small ? 'warn' : 'ok'
      );
    };
    img.onerror = function () {
      URL.revokeObjectURL(objectUrl);
      iconFail('이미지를 열지 못했어요. PNG · JPG · WEBP · SVG 파일인지 확인해 주세요.');
    };
    img.src = objectUrl;
  }

  if (iconFileEl) {
    iconFileEl.addEventListener('change', function () {
      handleIconFile(iconFileEl.files && iconFileEl.files[0]);
    });
  }
  if (iconRemoveBtn) {
    iconRemoveBtn.addEventListener('click', function () {
      clearIconUpload(false);
      PW.toast('이미지를 지우고 이모지 아이콘으로 돌아갔어요');
    });
  }

  /* 드래그 앤 드롭으로도 올릴 수 있게 */
  if (previewEl) {
    ['dragover', 'dragenter'].forEach(function (ev) {
      previewEl.addEventListener(ev, function (e) { e.preventDefault(); previewEl.classList.add('is-drop'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      previewEl.addEventListener(ev, function (e) { e.preventDefault(); previewEl.classList.remove('is-drop'); });
    });
    previewEl.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleIconFile(f);
    });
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

  [['appName', 'appNameError'], ['tagline', 'taglineError'], ['homepageUrl', 'urlError'], ['orderUrl', 'orderUrlError'], ['storePhone', 'storePhoneError']].forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    if (el) el.addEventListener('input', function () { hideError(pair[0], pair[1]); });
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

    if (state.iconImg && !/^(https?:|data:image\/)/i.test(state.iconImg)) {
      showError('iconUrl', 'iconUrlError', '이미지 URL은 https://로 시작해야 해요.');
      ok = false;
    }

    var phrase = phraseTextEl ? phraseTextEl.value.trim() : '';
    if (!phrase) {
      showError('phraseText', 'phraseError', 'QR·설치 안내 문구를 입력하거나 프리셋을 골라 주세요.');
      ok = false;
    } else if (phrase.length > 60) {
      showError('phraseText', 'phraseError', '안내 문구는 60자 이내로 적어 주세요.');
      ok = false;
    }

    if (storeExtrasOnEl && storeExtrasOnEl.checked) {
      var orderVal = orderUrlEl.value.trim();
      if (orderVal && !/^https?:\/\//i.test(orderVal)) {
        showError('orderUrl', 'orderUrlError', '예약·주문 링크는 https://로 시작하는 주소로 넣어 주세요.');
        ok = false;
      }
      var phoneVal = storePhoneEl.value.trim();
      if (!orderVal && !phoneVal) {
        showError('orderUrl', 'orderUrlError', '매장 부가 기능을 켜려면 예약·주문 링크나 대표 전화번호 중 하나를 입력해 주세요.');
        ok = false;
      }
      if (phoneVal && !/^[0-9+()\-\s]{7,20}$/.test(phoneVal)) {
        showError('storePhone', 'storePhoneError', '전화번호는 숫자와 - 로 7~20자 안에서 입력해 주세요.');
        ok = false;
      }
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
    state.draft = app;

    if (PWStore.isFreeMode()) {
      finishRegistration();
      return;
    }
    showPayStep(app);
  });

  /* ── 결제 단계 ── */
  function renderPayTotals() {
    var plan = selectedPlan();
    if (!plan) return;
    var applied = currentCoupon(plan);
    var finalAmount = applied ? applied.final : plan.price;
    var priceEl = document.getElementById('payPlanPrice');
    if (priceEl) priceEl.textContent = won(plan.price);
    document.getElementById('payAmount').textContent = won(plan.price);
    if (applied && applied.discount > 0) {
      if (payDiscountRow) payDiscountRow.hidden = false;
      if (payDiscountEl) payDiscountEl.textContent = '-' + won(applied.discount);
    } else {
      if (payDiscountRow) payDiscountRow.hidden = true;
    }
    if (payFinalEl) payFinalEl.textContent = finalAmount === 0 ? '0원 · 무료 등록' : won(finalAmount);
    var completeBtn = document.getElementById('payCompleteBtn');
    if (completeBtn) completeBtn.textContent = finalAmount === 0 ? '무료로 등록 완료하기' : '결제 완료하기';
    return { plan: plan, applied: applied, discount: applied ? applied.discount : 0, final: finalAmount };
  }

  function showPayStep(app) {
    var plan = selectedPlan();
    if (!plan) { PW.toast('이용 요금제를 선택해 주세요'); return; }
    document.getElementById('payPlanBadge').textContent = plan.label;
    document.getElementById('payPlanName').textContent = plan.label + ' 이용권';
    document.getElementById('payPlanDesc').textContent = plan.desc || (plan.days + '일 동안 스토어에 게시됩니다.');
    document.getElementById('payAppName').textContent = app.name;
    document.getElementById('payPeriod').textContent = periodText(plan.days);
    document.getElementById('payMethodLabel').textContent = state.payMethod === 'easy' ? '간편결제 (데모)' : '신용/체크카드 (데모)';
    if (couponCodeEl) couponCodeEl.value = state.couponCode || '';
    renderCouponResult(currentCoupon(plan));
    renderPayTotals();
    form.hidden = true;
    donePanel.hidden = true;
    payStep.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  if (payBackBtn) payBackBtn.addEventListener('click', function () {
    payStep.hidden = true;
    form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  if (payCompleteBtn) payCompleteBtn.addEventListener('click', function () { finishRegistration(); });

  function row(label, value) {
    return '<div><dt>' + PW.esc(label) + '</dt><dd>' + value + '</dd></div>';
  }

  /* 등록 확정 — 앱 저장, (유료면) 결제 내역 기록, 완료 화면 */
  function finishRegistration() {
    var app = state.draft;
    if (!app) return;
    var paid = !PWStore.isFreeMode();
    var plan = paid ? selectedPlan() : null;
    if (paid && !plan) { PW.toast('이용 요금제를 선택해 주세요'); return; }
    if (payCompleteBtn) payCompleteBtn.disabled = true;

    var coupon = null;
    var listPrice = plan ? plan.price : 0;
    var finalPrice = listPrice;
    var discount = 0;
    if (plan && state.couponCode) {
      var applied = currentCoupon(plan);
      if (applied && applied.discount > 0) {
        coupon = { code: applied.coupon.code, type: applied.coupon.type, value: applied.coupon.value, discount: applied.discount };
        discount = applied.discount;
        finalPrice = applied.final;
      }
    }

    var approval = PWStore.approvalRequired();
    app.status = approval ? PW.APP_STATUS.PENDING : PW.APP_STATUS.PUBLISHED;
    app.planId = plan ? plan.id : '';
    app.planLabel = plan ? plan.label : '';
    app.planDays = plan ? plan.days : 0;
    app.planPrice = plan ? finalPrice : 0;
    app.planListPrice = plan ? listPrice : 0;
    app.planDiscount = discount;
    app.coupon = coupon;
    app.payMethod = plan ? (finalPrice === 0 && coupon ? '쿠폰' : (state.payMethod === 'easy' ? '간편결제' : '카드')) : '';
    app.paidAt = plan ? new Date().toISOString() : '';
    app.expiresAt = plan ? dateText(new Date(Date.now() + (plan.days - 1) * 86400000)) : '';

    var list = PW.readCustom();
    list.push(app);
    if (!PW.writeCustom(list)) {
      if (payCompleteBtn) payCompleteBtn.disabled = false;
      PW.toast('저장 공간이 부족해 등록하지 못했어요. 아이콘 이미지를 줄이거나 이모지로 바꿔 보세요.');
      return;
    }

    if (plan) {
      var memo = '등록 요금제 자동 결제 · ' + plan.label + ' · ' + app.payMethod;
      if (coupon) memo = '등록 요금제 · ' + plan.label + ' · 쿠폰 ' + coupon.code + ' (-' + won(discount) + ')' + (finalPrice === 0 ? ' · 무료 등록' : '');
      PWStore.addPayment({
        appId: app.id,
        product: plan.label + ' 이용권' + (finalPrice === 0 ? ' (쿠폰 무료)' : ''),
        amount: finalPrice,
        status: '결제 완료',
        method: app.payMethod,
        buyer: app.ownerName || app.name,
        date: PWStore.today(),
        memo: memo
      });
      if (coupon) PWStore.useCoupon(coupon.code);
    }

    showDone(app, plan, { coupon: coupon, discount: discount, listPrice: listPrice, finalPrice: finalPrice });
    state.couponCode = '';
  }

  function showDone(app, plan, pay) {
    var pending = app.status === PW.APP_STATUS.PENDING;
    form.hidden = true;
    payStep.hidden = true;
    donePanel.hidden = false;

    doneBadge.textContent = pending ? '승인 대기' : '게시 중';
    doneBadge.className = 'done-badge' + (pending ? ' is-wait' : ' is-ok');
    var freeByCoupon = !!(pay && pay.coupon && pay.finalPrice === 0);
    doneTitle.textContent = freeByCoupon
      ? '쿠폰 적용으로 무료 등록되었습니다'
      : (pending ? '등록 신청이 완료되었습니다' : '등록이 완료되었습니다');
    doneText.textContent = pending
      ? '관리자 승인 후 스토어에 게시됩니다. 마이페이지에서 상태와 만료일을 확인하세요.'
      : '스토어 홈에 바로 게시되었습니다.';

    var html = row('앱 이름', PW.esc(app.name));
    if (plan) {
      html += row('이용 요금제', PW.esc(plan.label) + ' · ' + won(pay.listPrice));
      if (pay.coupon) {
        html += row('쿠폰', '<strong>' + PW.esc(pay.coupon.code) + '</strong> · -' + won(pay.discount));
        html += row('최종 결제', pay.finalPrice === 0 ? '<strong>0원 (쿠폰 무료 등록)</strong>' : '<strong>' + won(pay.finalPrice) + '</strong>');
      }
      html += row('이용 기간', PW.esc(periodText(plan.days)));
      html += row('결제 수단', app.payMethod === '쿠폰' ? '쿠폰 적용 (결제 없음)' : (app.payMethod === '간편결제' ? '간편결제 (데모)' : '신용/체크카드 (데모)'));
      html += row('결제일', PWStore.today());
    }
    html += row('게시 상태', pending ? '승인 대기' : '게시 중');
    doneRows.innerHTML = html;

    doneInstall.href = PW.BASE + 'install.html?app=' + encodeURIComponent(app.id) + '&new=1';
    doneInstall.hidden = pending;
    doneNote.textContent = pending
      ? '승인이 완료되면 홈 화면에서 앱을 확인할 수 있습니다.'
      : '아래 설치 페이지에서 QR코드와 설치 안내를 확인할 수 있습니다.';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function buildApp(name, tagline, url) {
    var host;
    try { host = new URL(url).host; } catch (e) { host = '홈페이지'; }
    var emoji = (emojiEl.value || '🏠').trim() || '🏠';
    var isPwa = state.siteType === 'pwa';
    var catId = categoryEl.value;
    var catName = '도구·유틸';
    PW.categories().forEach(function (c) { if (c.id === catId) catName = c.name; });
    var session = PWStore.session();
    var extrasOn = !!(storeExtrasOnEl && storeExtrasOnEl.checked);
    var phrase = phraseTextEl ? phraseTextEl.value.trim() : '';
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
      iconUpload: state.iconUpload || null,
      phrase: phrase,
      phrasePreset: state.phrasePreset || '',
      storeExtras: extrasOn
        ? {
            enabled: true,
            orderUrl: orderUrlEl.value.trim(),
            phone: storePhoneEl.value.trim()
          }
        : { enabled: false, orderUrl: '', phone: '' },
      ownerLoginId: session && session.kind === 'member' ? session.loginId : '',
      ownerName: session ? (session.name || session.loginId) : '',
      demoStats: {
        views: 48 + Math.floor(Math.random() * 180),
        installs: 9 + Math.floor(Math.random() * 60),
        qrScans: 5 + Math.floor(Math.random() * 40)
      },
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
  if (params.get('category')) {
    var wanted = params.get('category');
    var found = PW.categories().filter(function (c) { return c.id === wanted || c.name === wanted; })[0];
    if (found) categoryEl.value = found.id;
  }
  var mpShortcut = document.getElementById('mypageShortcut');
  if (mpShortcut && PWStore.session()) mpShortcut.hidden = false;
  updatePreview();
})();
