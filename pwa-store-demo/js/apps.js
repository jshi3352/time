/* 앱 데이터·공용 도우미 */
window.PW = (function () {
  'use strict';

  var BASE = location.origin + location.pathname.replace(/[^\/]*$/, '');
  var STORAGE_KEY = 'pwaStore.customApps.v1';

  /* 기본 카테고리 이름 → 관리자 데이터의 기본 카테고리 id (이름이 바뀌어도 앱이 따라가도록) */
  var DEFAULT_CAT_BY_NAME = {
    '도구·유틸': 'cat-tools',
    '맛집·카페': 'cat-food',
    '생활·편의': 'cat-life',
    '비즈니스': 'cat-biz'
  };

  function store() { return window.PWStore || null; }

  function categories() {
    var s = store();
    if (s) return s.categories();
    return [
      { id: 'cat-tools', name: '도구·유틸', icon: '🧰' },
      { id: 'cat-food', name: '맛집·카페', icon: '🍽️' },
      { id: 'cat-life', name: '생활·편의', icon: '🛍️' },
      { id: 'cat-biz', name: '비즈니스', icon: '💼' }
    ];
  }

  function categoryNames() {
    return ['전체'].concat(categories().map(function (c) { return c.name; }));
  }

  var BUILTIN = [
    {
      id: 'gongsudiary',
      name: '공수달력',
      tagline: '일용직 공수(일당)를 달력에 기록하고 정산·세금까지 한 번에',
      category: '도구·유틸',
      url: 'https://gongsudiary.com',
      iconImg: 'icons/app-gongsudiary-512.png',
      color: '#4f46e5',
      emoji: '🗓️',
      recommended: true,
      sample: false,
      real: true,
      guideIntro: '공수달력은 일용직으로 일하는 분들이 하루하루의 공수(일당)를 달력에 찍고, 월별 합계와 예상 세금까지 한 화면에서 확인할 수 있도록 만든 웹앱입니다. 종이 수첩에 적던 공수를 그대로 달력에 옮겨 적는 방식이라 처음 쓰는 분도 몇 분이면 익숙해집니다.',
      guidePoints: [
        '날짜를 누르고 일당과 현장 이름을 적으면 그 달의 공수와 총수입이 자동으로 합산됩니다.',
        '월별 정산 화면에서 일한 날짜 수, 총 공수, 예상 소득세를 함께 볼 수 있습니다.',
        '기록은 내 브라우저에 저장되고, 홈 화면에 추가하면 앱처럼 주소창 없이 열립니다.',
        '반장님 모드에서는 팀원들의 공수를 한 화면에서 확인할 수 있습니다.'
      ],
      guideTarget: '일당제로 일하는 건설·물류·서비스 현장 근로자, 그리고 팀 공수를 정리해야 하는 반장님에게 맞습니다.'
    },
    {
      id: 'happy-bunsik',
      name: '행복분식',
      tagline: '동네 분식집 메뉴판과 오늘의 특선을 한눈에',
      category: '맛집·카페',
      url: 'samples/happy-bunsik/',
      iconImg: 'icons/app-happy-bunsik-512.png',
      color: '#ea580c',
      emoji: '🍜',
      recommended: true,
      sample: true,
      guideIntro: '행복분식은 동네 분식집의 메뉴판을 손님 폰에 앱처럼 띄워 주는 예시 홈페이지입니다. 종이 메뉴판을 다시 인쇄하지 않아도 메뉴와 가격을 바로 고칠 수 있고, 매일 바뀌는 오늘의 특선을 맨 위에 올려 둘 수 있습니다.',
      guidePoints: [
        '메뉴 탭에서 분식·식사·음료를 나눠 보고, 오늘의 특선 메뉴를 확인할 수 있습니다.',
        '가게 위치와 영업시간, 전화 걸기 버튼이 한 화면에 정리되어 있습니다.',
        '홈 화면에 추가하면 앱 아이콘을 눌러 바로 메뉴판이 열립니다.',
        '손님이 즐겨찾기 해 두면 전화 주문도 한 번에 이어집니다.'
      ],
      guideTarget: '메뉴판을 자주 바꾸는 소규모 음식점, 분식집, 카페 사장님에게 맞는 구성입니다.'
    },
    {
      id: 'salon-bom',
      name: '헤어살롱 봄',
      tagline: '가격표와 예약 전화를 홈 화면에서 바로',
      category: '생활·편의',
      url: 'samples/salon-bom/',
      iconImg: 'icons/app-salon-bom-512.png',
      color: '#db2777',
      emoji: '💇',
      recommended: true,
      sample: true,
      guideIntro: '헤어살롱 봄은 미용실의 시술 가격표와 예약 안내를 손님이 바로 볼 수 있게 정리한 예시 홈페이지입니다. 손님은 앱을 설치해 두고 예약 전화를 누르기만 하면 되어, 전화번호를 매번 찾을 필요가 없습니다.',
      guidePoints: [
        '커트·펌·염색 시술별 가격을 표로 확인할 수 있습니다.',
        '영업시간과 휴무일, 주차 안내를 첫 화면에 정리했습니다.',
        '전화 예약 버튼을 누르면 휴대폰 통화 연결로 바로 이어집니다.',
        '자주 오는 손님은 홈 화면에 추가해 두고 한 번에 열 수 있습니다.'
      ],
      guideTarget: '예약 전화를 많이 받는 미용실·네일샵·피부관리실 사장님에게 잘 맞습니다.'
    },
    {
      id: 'today-workout',
      name: '오늘의 운동',
      tagline: '3분 인터벌 타이머로 집에서 하는 맨몸 운동',
      category: '생활·편의',
      url: 'samples/today-workout/',
      iconImg: 'icons/app-today-workout-512.png',
      color: '#0d9488',
      emoji: '🏃',
      recommended: true,
      sample: true,
      guideIntro: '오늘의 운동은 운동 시간과 휴식 시간을 번갈아 알려 주는 인터벌 타이머 예시 홈페이지입니다. 기구 없이 집에서 할 수 있는 맨몸 운동 순서를 함께 보여 주기 때문에, 운동을 처음 시작한 분도 화면만 보고 따라 할 수 있습니다.',
      guidePoints: [
        '운동 40초·휴식 20초로 진행되는 인터벌 타이머가 실제로 동작합니다.',
        '스쿼트, 런지, 플랭크 등 오늘의 운동 순서를 한눈에 볼 수 있습니다.',
        '진행한 세트 수와 남은 시간이 화면에 크게 표시됩니다.',
        '홈 화면에 추가하면 운동할 때 앱처럼 전체 화면으로 열립니다.'
      ],
      guideTarget: '집에서 짧게 운동하는 직장인, 운동 습관을 만들고 싶은 초보자에게 맞습니다.'
    },
    {
      id: 'store-self',
      name: 'PWA 스토어',
      tagline: '이 스토어 자체도 홈 화면에 설치되는 PWA입니다',
      category: '도구·유틸',
      url: './',
      iconImg: 'icons/store-512.png',
      color: '#0B0F19',
      emoji: '▦',
      recommended: false,
      sample: false,
      real: false,
      siteType: 'pwa',
      manifestUrl: 'manifest.webmanifest',
      guideIntro: 'PWA 스토어는 그 자체로 이미 홈 화면 설치(PWA)를 지원하는 사이트입니다. 이 카드는 “이미 PWA가 있는 사이트”를 어떻게 등록하는지 보여 주는 예시로, 새 설치 파일을 만들지 않고 원본 사이트의 설치 기능으로 연결합니다.',
      guidePoints: [
        '아래 [원본 사이트에서 바로 설치 열기]를 누르면 이 스토어가 새 창에서 열리고, 주소창 오른쪽의 설치 아이콘으로 홈 화면에 추가할 수 있습니다.',
        '아이폰 사파리는 공유 → 홈 화면에 추가를 이용합니다.',
        '설치된 앱의 이름·아이콘·시작 화면은 원본 사이트의 manifest 설정을 그대로 따릅니다.',
        '스토어를 고치면 설치된 앱에도 항상 최신 내용이 반영됩니다.'
      ],
      guideTarget: '이미 PWA로 만들어 둔 사이트를 스토어에 소개만 하고 싶은 사장님에게 맞는 방식입니다.'
    },
    {
      id: 'laundry',
      name: '세탁특공대',
      tagline: '사업장 세탁 수거·배송 신청과 요금표',
      category: '비즈니스',
      url: 'samples/laundry/',
      iconImg: 'icons/app-laundry-512.png',
      color: '#1d4ed8',
      emoji: '🧺',
      recommended: false,
      sample: true,
      guideIntro: '세탁특공대는 식당·카페·미용실 같은 사업장의 수건과 유니폼 세탁을 정기적으로 수거하고 배송하는 서비스의 예시 홈페이지입니다. 요금표와 수거 요일을 확인하고, 필요한 품목과 수량을 골라 신청서를 남길 수 있습니다.',
      guidePoints: [
        '품목별 단가표와 정기 계약 요금을 확인할 수 있습니다.',
        '수거 희망일과 품목·수량을 적어 신청서를 남기면 브라우저에 저장됩니다.',
        '담당자 연락처와 배송 가능 지역이 함께 정리되어 있습니다.',
        '사장님은 홈 화면에 추가해 두고 매주 같은 방식으로 신청하면 됩니다.'
      ],
      guideTarget: '수건·작업복 세탁을 정기적으로 맡겨야 하는 소상공인 사장님에게 맞습니다.'
    }
  ];

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function readCustom() {
    var list;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      list = raw ? JSON.parse(raw) : [];
    } catch (e) { list = []; }
    if (!Array.isArray(list)) list = [];
    return list.map(function (a) {
      var copy = {};
      Object.keys(a).forEach(function (k) { copy[k] = a[k]; });
      copy.custom = true;
      return copy;
    });
  }

  function writeCustom(list) {
    try {
      var clean = list.map(function (a) {
        var copy = {};
        Object.keys(a).forEach(function (k) { if (k !== 'custom' && k !== 'deleted') copy[k] = a[k]; });
        return copy;
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      return true;
    } catch (e) { return false; }
  }

  function removeApp(id) {
    var list = readCustom().filter(function (a) { return a.id !== id; });
    return writeCustom(list);
  }

  function decorate(app) {
    var s = store();
    var ov = s ? s.appOverride(app.id) : {};
    var out = {};
    Object.keys(app).forEach(function (k) { out[k] = app[k]; });
    out.categoryId = ov.categoryId || app.categoryId || DEFAULT_CAT_BY_NAME[app.category] ||
      (s ? s.categoryIdByName(app.category) : '') || '';
    out.category = s ? s.categoryName(out.categoryId, app.category) : app.category;
    if (typeof ov.recommended === 'boolean') out.recommended = ov.recommended;
    out.recoRank = ov.recoRank || 0;
    out.deleted = !!ov.deleted;
    return out;
  }

  function allApps() {
    return BUILTIN.concat(readCustom()).map(decorate).filter(function (a) { return !a.deleted; });
  }

  /* 관리자 화면용: 삭제 표시된 앱까지 포함 */
  function adminApps() {
    return BUILTIN.concat(readCustom()).map(decorate);
  }

  function findApp(id) {
    var list = allApps();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function isCustom(id) {
    return readCustom().some(function (a) { return a.id === id; });
  }

  /* 앱 삭제: 내가 등록한 앱은 목록에서 지우고, 기본 앱은 숨김 표시 */
  function deleteApp(id) {
    if (isCustom(id)) return removeApp(id);
    var s = store();
    if (!s) return false;
    s.setAppOverride(id, { deleted: true });
    return true;
  }

  function restoreApp(id) {
    var s = store();
    if (!s) return false;
    s.setAppOverride(id, { deleted: null });
    return true;
  }

  function setRecommended(id, value) {
    var s = store();
    if (!s) return false;
    s.setAppOverride(id, { recommended: !!value, recoRank: value ? Date.now() : null });
    return true;
  }

  function setCategory(id, categoryId) {
    if (!isCustom(id)) {
      var s = store();
      if (!s) return false;
      s.setAppOverride(id, { categoryId: categoryId });
      return true;
    }
    var list = readCustom();
    list.forEach(function (a) {
      if (a.id !== id) return;
      a.categoryId = categoryId;
      a.category = store() ? store().categoryName(categoryId, a.category) : a.category;
    });
    return writeCustom(list);
  }

  /* 예전에 이름만 저장된 내 앱에 카테고리 id를 붙여, 이름을 바꿔도 따라가게 합니다. */
  function attachCategoryName(name, categoryId) {
    var list = readCustom();
    var changed = false;
    list.forEach(function (a) {
      if (!a.categoryId && a.category === name) { a.categoryId = categoryId; changed = true; }
    });
    if (changed) writeCustom(list);
    return changed;
  }

  /* 카테고리 삭제 시 그 카테고리의 앱을 다른 카테고리로 옮깁니다. */
  function reassignCategory(fromId, toId) {
    var custom = readCustom();
    var changed = false;
    custom.forEach(function (a) {
      var catId = a.categoryId || DEFAULT_CAT_BY_NAME[a.category] || (store() ? store().categoryIdByName(a.category) : '');
      if (catId === fromId) {
        a.categoryId = toId;
        a.category = store() ? store().categoryName(toId, a.category) : a.category;
        changed = true;
      }
    });
    if (changed) writeCustom(custom);
    BUILTIN.forEach(function (a) {
      if (!store()) return;
      var ov = store().appOverride(a.id);
      var catId = ov.categoryId || DEFAULT_CAT_BY_NAME[a.category] || '';
      if (catId === fromId) store().setAppOverride(a.id, { categoryId: toId });
    });
    return true;
  }

  function iconHtml(app, cls) {
    var klass = 'app-icon' + (cls ? ' ' + cls : '');
    if (app.iconImg) {
      return '<span class="' + klass + '" style="background:' + esc(app.color || '#4f46e5') + '">' +
        '<img src="' + esc(app.iconImg) + '" alt="" loading="lazy"></span>';
    }
    return '<span class="' + klass + '" style="background:' + esc(app.color || '#4f46e5') + '">' +
      esc(app.emoji || '🏠') + '</span>';
  }

  function siteBase() {
    return BASE;
  }

  function installUrl(app) {
    return BASE + 'install.html?app=' + encodeURIComponent(app.id);
  }

  function hostOf(url) {
    try { return new URL(url, location.href).host || 'homepage'; }
    catch (e) { return 'homepage'; }
  }

  function absolute(url) {
    try { return new URL(url, location.href).href; } catch (e) { return url; }
  }

  function categoryCounts() {
    var counts = {};
    allApps().forEach(function (a) { counts[a.category] = (counts[a.category] || 0) + 1; });
    return counts;
  }

  var AD_POS_LABEL = { top: '상단', mid: '중간', bottom: '하단' };

  /* 관리자 > 구글 광고 설정을 따른 광고 자리.
     일반 화면은 아래 조건을 모두 만족할 때만 광고 영역을 그립니다.
       ① 전체 애드센스 광고 ON
       ② 게시자 ID(ca-pub-…) 입력됨
       ③ 해당 위치(상단/중간/하단) 노출 ON
       ④ 해당 위치 슬롯 ID 입력됨
     하나라도 빠지면 빈 문자열을 돌려 광고 박스와 여백이 화면에서 완전히 사라집니다. */
  function adSlot(position, variant) {
    position = AD_POS_LABEL[position] ? position : 'mid';
    var conf = store() ? store().adSlot(position) : { enabled: false, client: '', id: '' };
    if (!conf.enabled) return '';
    var client = String(conf.client || '').trim();
    var slotId = String(conf.id || '').trim();
    if (!client || !slotId) return '';
    var tall = variant === 'tall';
    return '<div class="ad-slot' + (tall ? ' tall' : '') + '" data-ad-position="' + position + '" role="complementary" aria-label="광고 영역">' +
      '<span class="ad-tag">AD</span>' +
      '<span class="ad-label">[Google AdSense · ' + AD_POS_LABEL[position] + ' 광고 영역]</span>' +
      '<span class="ad-sub">' + esc(client) + ' · 슬롯 ' + esc(slotId) + (tall ? ' (300×250)' : ' (반응형 가로 배너)') + '</span>' +
      '</div>';
  }

  function adsense(variant) {
    return adSlot('mid', variant);
  }

  var toastEl = null;
  var toastTimer = null;
  function toast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
  }

  /* 받침 여부에 따라 조사를 고릅니다. 예) josa('행복분식','은','는') -> '은' */
  function josa(word, withFinal, withoutFinal) {
    var text = String(word || '').trim();
    if (!text) return withoutFinal;
    var code = text.charCodeAt(text.length - 1);
    if (code < 0xac00 || code > 0xd7a3) return withoutFinal;
    return (code - 0xac00) % 28 > 0 ? withFinal : withoutFinal;
  }

  function newId() {
    return 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* 이미 PWA가 있는 사이트로 등록했는지 */
  function isPwa(app) {
    return !!app && app.siteType === 'pwa';
  }

  function siteTypeLabel(app) {
    return isPwa(app) ? '기존 PWA 사이트' : '일반 홈페이지';
  }

  return {
    BASE: BASE,
    get CATEGORIES() { return categoryNames(); },
    BUILTIN: BUILTIN,
    esc: esc,
    categories: categories,
    categoryNames: categoryNames,
    allApps: allApps,
    adminApps: adminApps,
    findApp: findApp,
    readCustom: readCustom,
    writeCustom: writeCustom,
    removeApp: removeApp,
    deleteApp: deleteApp,
    restoreApp: restoreApp,
    setRecommended: setRecommended,
    setCategory: setCategory,
    reassignCategory: reassignCategory,
    attachCategoryName: attachCategoryName,
    isCustom: isCustom,
    iconHtml: iconHtml,
    installUrl: installUrl,
    hostOf: hostOf,
    absolute: absolute,
    categoryCounts: categoryCounts,
    adsense: adsense,
    adSlot: adSlot,
    toast: toast,
    josa: josa,
    newId: newId,
    isPwa: isPwa,
    siteTypeLabel: siteTypeLabel
  };
})();
