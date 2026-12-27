package com.jshi.dongnetalk;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * 동네톡 — 홈서버 https://dtalk.apexscalping.com/ 을 그대로 담는 안드로이드 WebView 래퍼.
 *
 * - 웹은 원격 URL 을 직접 불러오므로 서버에 업데이트를 배포하면 APK 재설치 없이 바로 반영된다.
 * - 위치(GPS): ACCESS_FINE/COARSE_LOCATION 런타임 권한 요청 →
 *   WebChromeClient.onGeolocationPermissionsShowPrompt 에서 승인한다.
 * - 공유: Android WebView 에는 navigator.share 가 없어서, 페이지 로드 후 JS 브리지(AndroidBridge.share)로
 *   navigator.share / navigator.canShare 를 채워 넣는다. 동네톡의 '공유하기'·'방 공유하기'를 누르면
 *   안드로이드 기본 공유 창(ACTION_SEND)이 열린다. (dtalk-server/public/ 웹 코드는 건드리지 않는다)
 * - 문자(SMS)·전화·메일·카톡·intent: 링크는 WebView 안이 아니라 안드로이드 기본 앱으로 연다.
 * - 외부 http(s) 도메인 링크는 기본 브라우저로 연다.
 * - Google 로그인(v1.0.2~): WebView 안 Google 계정 화면은 Google 이 차단(400 disallowed_useragent)하므로,
 *   /api/auth/google 를 외부 브라우저로 열고(?client=android) 로그인 뒤 dongnetalk://auth?code=... 딥링크로
 *   돌아와 /api/auth/app-exchange 로 1회용 교환 코드를 세션 쿠키로 바꾼다. (WebView·브라우저 쿠키 저장소 분리 대응)
 * - 파일 선택(v1.0.3): onShowFileChooser 콜백을 항상 정확히 1회 호출하고, accept(image/* · .pdf/.hwp…)에 맞는 선택기를 연다.
 *   WebView 캐시는 LOAD_NO_CACHE — 서버만 배포해도 앱을 열면 최신 app.js/CSS 를 받는다.
 * - 하드웨어 뒤로가기: 웹의 시트/방 닫기(__dtalkHandleBack) → WebView 뒤로가기 → 한 번 더 누르면 종료.
 * - 백그라운드 알림(v1.0.1): 로그인 세션 쿠키(dt_sid)를 NotificationService 에 넘겨
 *   100% 자체 홈서버 WebSocket(wss://dtalk.apexscalping.com/ws)으로 새 메시지를 받아
 *   안드로이드 시스템 알림을 띄운다. 앱이 화면에 보이고 그 방을 보고 있으면 중복 알림은 생략한다.
 * - usesCleartextTraffic="false" (HTTPS 전용).
 */
public class MainActivity extends Activity {

    private static final String TAG = "DongneTalk";
    private static final String HOME_HOST = "dtalk.apexscalping.com";
    private static final String HOME_URL = "https://" + HOME_HOST + "/";
    private static final String APP_VERSION = "1.0.3";
    /** 외부 브라우저 로그인 후 돌아오는 딥링크: dongnetalk://auth?code=... */
    private static final String AUTH_SCHEME = "dongnetalk";
    private static final String AUTH_HOST = "auth";
    private static final Pattern APP_EXCHANGE_CODE_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{20,128}$");
    /** 1회용 교환 코드를 /api/auth/app-exchange 로 불러오는 중인지 (성공 후 뒤로가기 기록을 지우기 위해) */
    private boolean pendingExchange;

    private static final int REQUEST_LOCATION_PERMISSION = 4201;
    private static final int REQUEST_NOTIFICATION_PERMISSION = 4202;
    private static final int REQUEST_PICK_FILE = 4113;
    private static final long ROOM_POLL_MS = 1200L;

    /** 첫 화면에서 뒤로가기를 두 번 눌러야 종료되는 시간 간격. */
    private static final long EXIT_CONFIRM_WINDOW_MS = 2000L;

    private FrameLayout rootView;
    private WebView webView;
    private View errorView;
    private ValueCallback<Uri[]> fileChooserCallback;
    /** 파일 선택 Activity 를 띄우고 결과를 기다리는 중인지 */
    private boolean filePickerAwaitingResult;
    /** 기다리는 동안 우리 Activity 가 한 번이라도 onPause 되었는지(결과 없이 돌아온 경우 정리용) */
    private boolean filePickerPausedWhileAwaiting;

    /** 위치 권한 요청 결과를 기다리는 WebView 지오로케이션 콜백들. */
    private final List<PendingGeo> pendingGeo = new ArrayList<>();
    private boolean geoPermissionRequestInFlight = false;

    /** API 33+ 의 뒤로가기 콜백(있으면). 예전 기기에서는 null. */
    private Object backInvokedCallback;
    private boolean backDispatchPending;
    private long backDispatchStartedAt;
    private long lastExitHintAt;

    /** 백그라운드 알림 중복 방지용 — 현재 화면에 보이는지/어느 방을 보고 있는지 */
    private volatile boolean resumed;
    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private final Runnable roomPollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!resumed) return;
            updateVisibleRoomFromWeb();
            uiHandler.postDelayed(this, ROOM_POLL_MS);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        rootView = new FrameLayout(this);
        rootView.setBackgroundColor(Color.WHITE);
        setContentView(rootView);
        applySystemBars();

        try {
            webView = new WebView(this);
            webView.setBackgroundColor(Color.WHITE);
            rootView.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            // Android 15(API 35)+ 엣지-투-엣지: 인셋은 부모(root) padding 으로 적용해
            // WebView 의 실제 높이(100vh·하단 고정 버튼)를 상태바·내비바·키보드 위로 줄인다.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    rootView.setOnApplyWindowInsetsListener((v, insets) -> {
                        try {
                            android.graphics.Insets bars = insets.getInsets(
                                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                            int bottom = Math.max(bars.bottom, ime.bottom);
                            if (v.getPaddingLeft() != bars.left || v.getPaddingTop() != bars.top
                                    || v.getPaddingRight() != bars.right || v.getPaddingBottom() != bottom) {
                                v.setPadding(bars.left, bars.top, bars.right, bottom);
                            }
                            if (webView != null && (webView.getPaddingTop() != 0
                                    || webView.getPaddingBottom() != 0)) {
                                webView.setPadding(0, 0, 0, 0);
                            }
                        } catch (Throwable t) {
                            Log.w(TAG, "윈도우 인셋 적용 실패", t);
                        }
                        return insets;
                    });
                    try {
                        getWindow().setDecorFitsSystemWindows(false);
                    } catch (Throwable ignored) {
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "윈도우 인셋 리스너를 붙이지 못했습니다", t);
                }
            }

            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setGeolocationEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setSupportMultipleWindows(false);
            settings.setLoadWithOverviewMode(false);
            settings.setUseWideViewPort(true);
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            // 서버가 정적 파일을 no-store 로 내려주고 서비스워커도 코드는 네트워크에서만 읽으므로,
            // WebView HTTP 캐시까지 항상 새로 받는다 — 서버만 배포해도 APK 에 옛 app.js 가 남지 않는다
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            settings.setMediaPlaybackRequiresUserGesture(false);

            // 앱 식별용 접미사. 다만 Google OAuth 는 WebView 의 'wv' UA 를 차단(403 disallowed_useragent)하므로
            // '; wv'·'Version/4.0' 표시만 빼고 Chrome 모바일 UA 처럼 보이게 한다.
            String ua = settings.getUserAgentString();
            if (ua != null) {
                ua = ua.replace("; wv", "").replace(" Version/4.0", "");
                settings.setUserAgentString(ua + " DongneTalkAndroid/" + APP_VERSION);
            }

            boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(debuggable);

            // 세션 쿠키(Google 로그인) 유지 + accounts.google.com 리다이렉트에서 쓰는 서드파티 쿠키 허용
            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);

            webView.addJavascriptInterface(new NativeBridge(), "AndroidBridge");

            webView.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return handleNavigation(request == null ? null : request.getUrl());
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    hideErrorOverlay();
                    view.evaluateJavascript(BRIDGE_JS, null);
                    // 로그인 교환 주소가 뒤로가기 기록에 남으면 1회용 코드를 다시 열게 되므로 성공 후 정리한다
                    if (pendingExchange && url != null && url.indexOf("/api/auth/app-exchange") == -1) {
                        pendingExchange = false;
                        try { view.clearHistory(); } catch (Throwable ignored) {}
                    }
                    // 로그인 후 dt_sid 쿠키가 생기면 백그라운드 알림 서비스 시작·토큰 갱신
                    syncSessionAndService();
                    updateVisibleRoomFromWeb();
                }

                @Override
                public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    super.onReceivedError(view, request, error);
                    if (request != null && request.isForMainFrame()) {
                        Log.w(TAG, "본문 로드 실패: " + (error != null ? error.getDescription() : ""));
                        showErrorOverlay();
                    }
                }
            });

            webView.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                    Log.d(TAG, "console: " + consoleMessage.message()
                            + " @" + consoleMessage.sourceId() + ":" + consoleMessage.lineNumber());
                    return true;
                }

                @Override
                public void onGeolocationPermissionsShowPrompt(String origin,
                                                               GeolocationPermissions.Callback callback) {
                    handleGeoPrompt(origin, callback);
                }

                @Override
                public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                 FileChooserParams params) {
                    if (callback == null) return false;
                    // 이전 요청의 콜백이 남아 있으면 반드시 null 로 끝내야 다음 파일 선택기 요청이 들어온다
                    cancelPendingFileChooser();
                    fileChooserCallback = callback;
                    if (!launchFilePicker(params)) {
                        // 열지 못했으면 null 로 취소한다(취소도 콜백을 반드시 한 번 호출해야 다음부터 열린다)
                        cancelPendingFileChooser();
                        return true;
                    }
                    filePickerAwaitingResult = true;
                    return true;
                }
            });

            if (savedInstanceState != null) {
                webView.restoreState(savedInstanceState);
            } else {
                String deepLink = deepLinkFromIntent(getIntent());
                webView.loadUrl(deepLink != null ? deepLink : HOME_URL);
            }

            try {
                rootView.requestApplyInsets();
            } catch (Throwable ignored) {
            }

            registerBackCallback();

            // 이전에 로그인해 둔 세션이 있으면 앱을 여는 즉시 백그라운드 알림 서비스를 깨운다
            syncSessionAndService();
        } catch (Throwable t) {
            Log.e(TAG, "앱 초기화에 실패했습니다", t);
            showStartupError(t);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String deepLink = deepLinkFromIntent(intent);
        if (deepLink != null && webView != null) {
            hideErrorOverlay();
            webView.loadUrl(deepLink);
        }
    }

    // ────────────────────────────── URL 처리 ──────────────────────────────

    private static String lower(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT);
    }

    private static boolean isHomeHost(String host) {
        String h = lower(host);
        return HOME_HOST.equals(h) || ("www." + HOME_HOST).equals(h);
    }

    /**
     * WebView 안에서 계속 열지(true = 가로채 외부로 보냄) 결정.
     * - 동네톡 도메인(https) → WebView (단 /api/auth/google 로그인 시작은 외부 브라우저로)
     * - 그 밖의 http(s) → 기본 브라우저 (Google 계정 화면 포함 — WebView 안에서는 Google 이 로그인을 막는다)
     * - sms:·tel:·mailto:·kakaotalk:·intent: 등 → 해당 기본 앱
     */
    private boolean handleNavigation(Uri url) {
        if (url == null) return false;
        String scheme = lower(url.getScheme());
        String host = lower(url.getHost());

        if ("http".equals(scheme) || "https".equals(scheme)) {
            if (isHomeHost(host)) {
                if (isGoogleLoginStart(url.getPath())) {
                    // Google OAuth 는 WebView 안에서 열면 Google 이 차단한다(400 disallowed_useragent).
                    // 외부 브라우저로 ?client=android 를 붙여 열고, 로그인 뒤 dongnetalk://auth?code=... 로 돌아온다.
                    openGoogleLoginInBrowser(url);
                    return true;
                }
                return false;
            }
            openExternal(url);
            return true;
        }

        // javascript:·about:·blob:·data: 등은 WebView 기본 처리에 맡긴다
        if ("javascript".equals(scheme) || "about".equals(scheme)
                || "blob".equals(scheme) || "data".equals(scheme)) {
            return false;
        }

        openExternal(url);
        return true;
    }

    /** Android 기본 앱으로 링크 열기 (sms:·tel:·mailto:·kakaotalk:·intent:·http(s) 등) */
    private void openExternal(Uri uri) {
        if (uri == null) return;
        String scheme = lower(uri.getScheme());
        try {
            Intent intent;
            if ("sms".equals(scheme) || "smsto".equals(scheme)
                    || "mms".equals(scheme) || "mmsto".equals(scheme)) {
                // sms:?body=... → smsto:?body=... 로 보내 문자 앱의 '보내기' 화면을 연다
                String smsUrl = uri.toString().replaceFirst("(?i)^sms:", "smsto:");
                try {
                    intent = new Intent(Intent.ACTION_SENDTO, Uri.parse(smsUrl));
                    startActivity(intent);
                    return;
                } catch (ActivityNotFoundException first) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return;
                }
            } else if ("tel".equals(scheme)) {
                intent = new Intent(Intent.ACTION_DIAL, uri);
            } else if ("mailto".equals(scheme)) {
                intent = new Intent(Intent.ACTION_SENDTO, uri);
            } else if ("intent".equals(scheme)) {
                Intent parsed = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
                String fallback = parsed.getStringExtra("browser_fallback_url");
                parsed.addCategory(Intent.CATEGORY_BROWSABLE);
                parsed.setComponent(null);
                parsed.setSelector(null);
                try {
                    startActivity(parsed);
                } catch (ActivityNotFoundException e) {
                    if (fallback != null && !fallback.isEmpty()) openExternal(Uri.parse(fallback));
                    else toast("열 수 있는 앱이 없어요");
                }
                return;
            } else {
                intent = new Intent(Intent.ACTION_VIEW, uri);
            }
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "열 수 있는 앱이 없음: " + uri, e);
            toast("열 수 있는 앱이 없어요");
        } catch (Exception e) {
            Log.w(TAG, "외부 링크 열기 실패: " + uri, e);
            toast("링크를 열지 못했어요");
        }
    }

    /** Google 로그인 시작 주소인지 — /api/auth/google (콜백 /api/auth/google/callback 은 제외) */
    private static boolean isGoogleLoginStart(String path) {
        if (path == null) return false;
        String p = path;
        if (p.length() > 1 && p.endsWith("/")) p = p.substring(0, p.length() - 1);
        return "/api/auth/google".equals(p);
    }

    /** Google 로그인을 외부 브라우저로 연다 — 콜백 뒤 dongnetalk://auth?code=... 딥링크로 앱에 돌아온다. */
    private void openGoogleLoginInBrowser(Uri url) {
        Uri target = url.getQueryParameter("client") == null
                ? url.buildUpon().appendQueryParameter("client", "android").build()
                : url;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, target);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "Google 로그인을 열 브라우저가 없음", e);
            toast("브라우저가 없어 Google 로그인을 열 수 없어요");
        } catch (Exception e) {
            Log.w(TAG, "Google 로그인 브라우저 열기 실패", e);
            toast("브라우저를 열지 못했어요");
        }
    }

    private String deepLinkFromIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        Uri data = intent.getData();
        if (data == null) return null;
        String scheme = lower(data.getScheme());
        // 외부 브라우저 Google 로그인을 마치고 돌아오는 딥링크: dongnetalk://auth?code=... 또는 ?error=...
        if (AUTH_SCHEME.equals(scheme) && AUTH_HOST.equals(lower(data.getHost()))) {
            String code = data.getQueryParameter("code");
            if (code != null && APP_EXCHANGE_CODE_PATTERN.matcher(code).matches()) {
                pendingExchange = true;
                return HOME_URL + "api/auth/app-exchange?code=" + Uri.encode(code);
            }
            String error = data.getQueryParameter("error");
            if (error != null && !error.isEmpty()) {
                return HOME_URL + "?auth_error=" + Uri.encode(error);
            }
            return null;
        }
        if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
        if (!isHomeHost(data.getHost())) return null;
        if ("http".equals(scheme)) {
            data = data.buildUpon().scheme("https").build();
        }
        return data.toString();
    }

    // ────────────────────────────── 위치 권한 ──────────────────────────────

    private static final class PendingGeo {
        final String origin;
        final GeolocationPermissions.Callback callback;

        PendingGeo(String origin, GeolocationPermissions.Callback callback) {
            this.origin = origin;
            this.callback = callback;
        }
    }

    private boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void handleGeoPrompt(String origin, GeolocationPermissions.Callback callback) {
        if (callback == null) return;
        if (hasLocationPermission()) {
            callback.invoke(origin, true, false);
            return;
        }
        synchronized (pendingGeo) {
            pendingGeo.add(new PendingGeo(origin, callback));
        }
        if (!geoPermissionRequestInFlight) {
            geoPermissionRequestInFlight = true;
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
            }, REQUEST_LOCATION_PERMISSION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_NOTIFICATION_PERMISSION) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                NotificationService.startOrRefresh(this, true);
                toast("백그라운드 알림이 켜졌어요");
            } else {
                toast("알림 권한을 허용해야 새 메시지 알림이 와요");
            }
            return;
        }
        if (requestCode != REQUEST_LOCATION_PERMISSION) return;
        geoPermissionRequestInFlight = false;

        boolean granted = false;
        if (grantResults != null) {
            for (int r : grantResults) {
                if (r == PackageManager.PERMISSION_GRANTED) {
                    granted = true;
                    break;
                }
            }
        }

        List<PendingGeo> waiting;
        synchronized (pendingGeo) {
            waiting = new ArrayList<>(pendingGeo);
            pendingGeo.clear();
        }
        for (PendingGeo p : waiting) {
            try {
                p.callback.invoke(p.origin, granted, false);
            } catch (Throwable t) {
                Log.w(TAG, "위치 권한 콜백 전달 실패", t);
            }
        }

        if (!granted) {
            toast("위치 권한을 허용해야 GPS로 내 동네를 찾을 수 있어요");
        }
    }

    // ────────────────────────────── 사진·파일 선택 (아바타 · 채팅 첨부) ──────────────────────────────

    /** 이전/실패한 파일 선택 요청을 null 로 끝낸다 — ValueCallback 은 정확히 한 번 호출해야 다음 요청이 열린다. */
    private void cancelPendingFileChooser() {
        ValueCallback<Uri[]> cb = fileChooserCallback;
        fileChooserCallback = null;
        filePickerAwaitingResult = false;
        filePickerPausedWhileAwaiting = false;
        if (cb != null) {
            try {
                cb.onReceiveValue(null);
            } catch (Throwable t) {
                Log.w(TAG, "파일 선택 콜백 정리 실패", t);
            }
        }
    }

    /** WebChromeClient 의 accept 정보(image/* · image/jpeg,png… · .pdf,.hwp…)를 Android 선택기 Intent 로 바꾼다 */
    private Intent buildPickerIntent(WebChromeClient.FileChooserParams params) {
        boolean multiple = false;
        List<String> mimes = new ArrayList<>();
        try {
            if (params != null) {
                multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
                String[] accept = params.getAcceptTypes();
                if (accept != null) {
                    for (String raw : accept) {
                        if (raw == null) continue;
                        for (String token : raw.split(",")) {
                            String t = token.trim().toLowerCase(Locale.ROOT);
                            if (t.isEmpty()) continue;
                            String m = acceptTokenToMime(t);
                            if (m != null && !mimes.contains(m)) mimes.add(m);
                        }
                    }
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "accept 정보를 읽지 못했습니다", t);
        }

        Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (multiple) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

        if (mimes.isEmpty()) {
            pick.setType("*/*");
        } else {
            boolean allImages = true;
            for (String m : mimes) {
                if (!m.startsWith("image/")) { allImages = false; break; }
            }
            if (allImages) {
                // 아바타·사진 첨부는 갤러리/포토피커가 잘 붙도록 image/* 하나로 연다
                pick.setType("image/*");
            } else if (mimes.size() == 1) {
                pick.setType(mimes.get(0));
            } else {
                // .hwp/.hwpx 는 안드로이드가 MIME 을 잘 모르므로 octet-stream 도 함께 허용한다
                List<String> out = new ArrayList<>(mimes);
                if (out.contains("application/x-hwp") || out.contains("application/vnd.hancom.hwpx")) {
                    if (!out.contains("application/octet-stream")) out.add("application/octet-stream");
                }
                pick.setType("*/*");
                pick.putExtra(Intent.EXTRA_MIME_TYPES, out.toArray(new String[0]));
            }
        }
        return pick;
    }

    private static String acceptTokenToMime(String t) {
        if (t.startsWith(".")) {
            switch (t) {
                case ".pdf": return "application/pdf";
                case ".txt": return "text/plain";
                case ".csv": return "text/csv";
                case ".zip": return "application/zip";
                case ".hwp": return "application/x-hwp";
                case ".hwpx": return "application/vnd.hancom.hwpx";
                case ".doc": return "application/msword";
                case ".docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                case ".xls": return "application/vnd.ms-excel";
                case ".xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                case ".ppt": return "application/vnd.ms-powerpoint";
                case ".pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                default: return null;
            }
        }
        if (t.contains("/")) return t;
        return null;
    }

    private boolean launchFilePicker(WebChromeClient.FileChooserParams params) {
        try {
            Intent pick = buildPickerIntent(params);
            String type = pick.getType();
            String title = (type != null && type.startsWith("image/")) ? "사진 선택" : "파일 선택";
            startActivityForResult(Intent.createChooser(pick, title), REQUEST_PICK_FILE);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "파일 선택기를 열 수 없음", e);
            toast("사진·파일 선택기를 열 수 없어요");
            return false;
        }
    }

    private static Uri[] parsePickerResult(Intent data) {
        if (data == null) return null;
        // 여러 장 선택(clipData)을 먼저 보고, 없으면 단일 data URI 를 쓴다
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            List<Uri> uris = new ArrayList<>();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
            if (!uris.isEmpty()) return uris.toArray(new Uri[0]);
        }
        Uri single = data.getData();
        return single != null ? new Uri[]{single} : null;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_PICK_FILE) return;
        ValueCallback<Uri[]> cb = fileChooserCallback;
        fileChooserCallback = null;
        filePickerAwaitingResult = false;
        filePickerPausedWhileAwaiting = false;
        if (cb == null) return;
        Uri[] result = null;
        try {
            if (resultCode == RESULT_OK && data != null) result = parsePickerResult(data);
        } catch (Throwable t) {
            Log.w(TAG, "선택 결과를 읽지 못했습니다", t);
            result = null;
        }
        try {
            cb.onReceiveValue(result);
        } catch (Throwable t) {
            Log.w(TAG, "파일 선택 콜백 전달 실패", t);
        }
    }

    // ────────────────────────────── JS 브리지 ──────────────────────────────

    private class NativeBridge {
        /** navigator.share 대체 — 안드로이드 기본 공유 창(ACTION_SEND)을 연다. */
        @JavascriptInterface
        public void share(final String title, final String text, final String url) {
            runOnUiThread(() -> {
                try {
                    String body = text == null ? "" : text;
                    if (url != null && !url.isEmpty() && !body.contains(url)) {
                        body = body.isEmpty() ? url : body + "\n" + url;
                    }
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    if (title != null && !title.isEmpty()) {
                        send.putExtra(Intent.EXTRA_SUBJECT, title);
                    }
                    send.putExtra(Intent.EXTRA_TEXT, body);
                    startActivity(Intent.createChooser(send, "공유하기"));
                } catch (Exception e) {
                    Log.w(TAG, "공유 창 열기 실패", e);
                    toast("공유 창을 열지 못했어요");
                }
            });
        }

        @JavascriptInterface
        public void openExternal(final String url) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(() -> MainActivity.this.openExternal(Uri.parse(url)));
        }

        @JavascriptInterface
        public void copyText(final String text) {
            runOnUiThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("동네톡", text == null ? "" : text));
                        toast("복사했어요");
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "클립보드 복사 실패", t);
                }
            });
        }

        @JavascriptInterface
        public void toast(final String message) {
            if (message == null) return;
            runOnUiThread(() -> MainActivity.this.toast(message));
        }

        @JavascriptInterface
        public String appVersion() {
            return APP_VERSION;
        }

        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        /** 웹 앱이 방 이동 시(history.pushState) 알려 주는 현재 방 ID */
        @JavascriptInterface
        public void setCurrentRoom(final String roomId) {
            String r = (roomId == null || roomId.trim().isEmpty()) ? null : roomId.trim();
            NotificationService.updateUiState(resumed, r);
        }

        /** 자체 홈서버 백그라운드 알림 상태: on / off / permission_denied / logged_out */
        @JavascriptInterface
        public String notifyState() {
            if (!NotificationService.hasNotificationPermission(MainActivity.this)) return "permission_denied";
            if (NotificationService.readToken(MainActivity.this) == null) return "logged_out";
            return NotificationService.isRunning() ? "on" : "off";
        }

        /** AndroidBridge.isNativePushActive() — 자체 백그라운드 알림이 실제로 켜져 있는지 */
        @JavascriptInterface
        public boolean isNativePushActive() {
            return NotificationService.isRunning()
                    && NotificationService.hasNotificationPermission(MainActivity.this);
        }
    }

    // ────────────────────────────── 백그라운드 알림 연동 ──────────────────────────────

    /** CookieManager 에서 dtalk.apexscalping.com 의 dt_sid 세션 쿠키를 읽는다. */
    private String readSessionCookie() {
        try {
            String cookies = CookieManager.getInstance().getCookie(HOME_URL);
            if (cookies == null || cookies.isEmpty()) return null;
            for (String part : cookies.split(";")) {
                String p = part.trim();
                int eq = p.indexOf('=');
                if (eq <= 0) continue;
                if ("dt_sid".equals(p.substring(0, eq).trim())) {
                    String v = p.substring(eq + 1).trim();
                    return v.isEmpty() ? null : v;
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "세션 쿠키 확인 실패", t);
        }
        return null;
    }

    /**
     * 웹뷰 로그인 상태와 NotificationService 토큰을 맞춘다.
     *  - dt_sid 가 생기면 SharedPreferences 에 저장하고 서비스 시작/토큰 갱신
     *  - dt_sid 가 사라지면(로그아웃) 저장 토큰을 지우고 서비스 중지
     *  - Android 13+ 알림 권한이 없으면 로그인 후 1회만 권한 창을 띄운다
     */
    private void syncSessionAndService() {
        try {
            String sid = readSessionCookie();
            if (sid != null && !sid.isEmpty()) {
                boolean changed = NotificationService.storeToken(this, sid);
                if (NotificationService.hasNotificationPermission(this)) {
                    NotificationService.startOrRefresh(this, changed);
                } else {
                    maybeRequestNotificationPermission();
                }
            } else {
                if (NotificationService.clearTokenIfAny(this)) {
                    NotificationService.stop(this);
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "세션·알림 서비스 동기화 실패", t);
        }
    }

    private void maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        try {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED) return;
            SharedPreferences sp = getSharedPreferences(NotificationService.PREFS, MODE_PRIVATE);
            if (sp.getBoolean(NotificationService.KEY_NOTIF_ASKED, false)) return;
            sp.edit().putBoolean(NotificationService.KEY_NOTIF_ASKED, true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    REQUEST_NOTIFICATION_PERMISSION);
        } catch (Throwable t) {
            Log.w(TAG, "알림 권한 요청 실패", t);
        }
    }

    /** 웹 앱의 현재 열린 방 ID(history.state.room)를 읽어 서비스에 공유한다. */
    private void updateVisibleRoomFromWeb() {
        final WebView view = webView;
        if (view == null) return;
        try {
            view.evaluateJavascript(ROOM_STATE_JS, value -> {
                if (!resumed) return;
                String room = null;
                if (value != null) {
                    String v = value.trim();
                    if ("null".equals(v) || "undefined".equals(v) || v.isEmpty()) {
                        room = null;
                    } else {
                        if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
                            v = v.substring(1, v.length() - 1);
                        }
                        v = v.replace("\\\"", "\"").replace("\\\\", "\\").trim();
                        room = v.isEmpty() ? null : v;
                    }
                }
                NotificationService.updateUiState(true, room);
            });
        } catch (Throwable ignored) {
        }
    }

    private void toast(final String message) {
        try {
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
        } catch (Throwable ignored) {
        }
    }

    // ────────────────────────────── 오류 화면 / 시스템바 ──────────────────────────────

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void showErrorOverlay() {
        if (rootView == null) return;
        try {
            if (errorView == null) {
                LinearLayout box = new LinearLayout(this);
                box.setOrientation(LinearLayout.VERTICAL);
                box.setGravity(Gravity.CENTER);
                box.setBackgroundColor(Color.WHITE);
                box.setPadding(dp(28), dp(28), dp(28), dp(28));

                TextView msg = new TextView(this);
                msg.setText("동네톡에 연결하지 못했어요.\n인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
                msg.setTextSize(15f);
                msg.setTextColor(Color.rgb(40, 44, 70));
                msg.setGravity(Gravity.CENTER);
                box.addView(msg);

                Button retry = new Button(this);
                retry.setText("다시 시도");
                retry.setOnClickListener(v -> {
                    hideErrorOverlay();
                    if (webView != null) webView.reload();
                });
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.topMargin = dp(20);
                box.addView(retry, lp);
                errorView = box;
            }
            if (errorView.getParent() == null) {
                rootView.addView(errorView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }
        } catch (Throwable t) {
            Log.w(TAG, "오류 화면 표시 실패", t);
        }
    }

    private void hideErrorOverlay() {
        try {
            if (errorView != null && errorView.getParent() != null) {
                ((ViewGroup) errorView.getParent()).removeView(errorView);
            }
        } catch (Throwable ignored) {
        }
    }

    private void applySystemBars() {
        try {
            rootView.post(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowInsetsController controller = getWindow().getInsetsController();
                        if (controller != null) {
                            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                            controller.setSystemBarsAppearance(mask, mask);
                        }
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                    }
                } catch (Throwable ignored) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private void showStartupError(Throwable t) {
        try {
            webView = null;
            rootView.removeAllViews();
            TextView view = new TextView(this);
            view.setText("앱을 시작하지 못했어요.\n\n"
                    + t.getClass().getSimpleName()
                    + (t.getMessage() != null ? ": " + t.getMessage() : ""));
            view.setTextSize(14f);
            view.setTextColor(Color.rgb(180, 0, 0));
            view.setTextIsSelectable(true);
            view.setPadding(48, 120, 48, 48);
            rootView.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } catch (Throwable ignored) {
        }
    }

    // ────────────────────────────── 뒤로가기 / 생명주기 ──────────────────────────────

    private void registerBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        try {
            OnBackInvokedDispatcher dispatcher = getOnBackInvokedDispatcher();
            if (dispatcher == null) return;
            OnBackInvokedCallback callback = this::handleNativeBack;
            dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            backInvokedCallback = callback;
        } catch (Throwable t) {
            Log.w(TAG, "뒤로가기 콜백을 등록하지 못했습니다", t);
        }
    }

    private void unregisterBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        Object callback = backInvokedCallback;
        if (callback == null) return;
        try {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) callback);
        } catch (Throwable ignored) {
        }
        backInvokedCallback = null;
    }

    @Override
    public void onBackPressed() {
        handleNativeBack();
    }

    private void handleNativeBack() {
        WebView view = webView;
        if (view == null) {
            finish();
            return;
        }
        if (backDispatchPending) {
            if (SystemClock.elapsedRealtime() - backDispatchStartedAt < 1000L) return;
        }
        backDispatchPending = true;
        backDispatchStartedAt = SystemClock.elapsedRealtime();
        try {
            view.evaluateJavascript(BACK_JS, value -> {
                backDispatchPending = false;
                String result = value == null ? "" : value.replace("\"", "").trim();
                if (BACK_RESULT_HANDLED.equals(result)) return;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                requestExit();
            });
        } catch (Throwable t) {
            backDispatchPending = false;
            Log.w(TAG, "뒤로가기 처리 실패", t);
            requestExit();
        }
    }

    private void requestExit() {
        long now = SystemClock.elapsedRealtime();
        if (lastExitHintAt > 0L && now - lastExitHintAt <= EXIT_CONFIRM_WINDOW_MS) {
            lastExitHintAt = 0L;
            finish();
            return;
        }
        lastExitHintAt = now;
        toast("한 번 더 누르면 앱이 종료돼요");
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
        if (filePickerAwaitingResult) filePickerPausedWhileAwaiting = true;
        uiHandler.removeCallbacks(roomPollRunnable);
        NotificationService.updateUiState(false, null);
        if (webView != null) webView.onPause();
        try {
            CookieManager.getInstance().flush();
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        // 파일 선택기를 뒤로가기로 닫을 때 일부 기기에서 onActivityResult 없이 돌아오면 콜백이 남아
        // 다음부터 파일 선택기가 안 열리므로 여기서 정리한다 (onActivityResult 가 먼저 오면 이미 null)
        if (filePickerAwaitingResult && filePickerPausedWhileAwaiting && fileChooserCallback != null) {
            cancelPendingFileChooser();
        }
        if (webView != null) webView.onResume();
        NotificationService.updateUiState(true, null);
        syncSessionAndService();
        updateVisibleRoomFromWeb();
        uiHandler.removeCallbacks(roomPollRunnable);
        uiHandler.postDelayed(roomPollRunnable, ROOM_POLL_MS);
    }

    @Override
    protected void onDestroy() {
        resumed = false;
        cancelPendingFileChooser();
        uiHandler.removeCallbacks(roomPollRunnable);
        NotificationService.updateUiState(false, null);
        unregisterBackCallback();
        if (webView != null) {
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ───────────────────────────── 주입 스크립트 ─────────────────────────────

    private static final String BACK_RESULT_HANDLED = "handled";

    /** 웹 앱이 연 채팅방 ID — app.js 가 방을 열 때 history.pushState({room:id}) 로 남긴다. */
    private static final String ROOM_STATE_JS =
            "(function(){try{return (window.history&&history.state&&history.state.room)?String(history.state.room):'';}catch(e){return '';}})()";

    /** 동네톡 웹(app.js)의 window.__dtalkHandleBack 으로 시트·채팅방을 먼저 닫는다. */
    private static final String BACK_JS =
            "(function(){" +
            "  try {" +
            "    if (typeof window.__dtalkHandleBack === 'function') {" +
            "      var r = window.__dtalkHandleBack();" +
            "      if (r === 'handled') return 'handled';" +
            "    }" +
            "  } catch (e) {}" +
            "  return 'exit';" +
            "})()";

    /**
     * 페이지 로드 후 한 번 주입 (dtalk-server/public/ 은 수정하지 않음):
     * - navigator.share / canShare → AndroidBridge.share (ACTION_SEND 공유 창)
     * - sms:·tel:·mailto:·kakaotalk:·intent: 링크 클릭 → AndroidBridge.openExternal
     * - navigator.clipboard.writeText → AndroidBridge.copyText
     */
    private static final String BRIDGE_JS =
            "(function(){" +
            "  if (window.__dtalkAndroidBridge) return;" +
            "  window.__dtalkAndroidBridge = true;" +
            "  var B = window.AndroidBridge;" +
            "  if (!B) return;" +
            "  try { window.__DONGNETALK_ANDROID_APP__ = true; } catch (e) {}" +
            "  try {" +
            "    if (history && typeof history.pushState === 'function') {" +
            "      var _push = history.pushState.bind(history);" +
            "      history.pushState = function(s, t, u) {" +
            "        var ret = _push(s, t, u);" +
            "        try { if (typeof B.setCurrentRoom === 'function') B.setCurrentRoom((s && s.room) ? String(s.room) : ''); } catch (e) {}" +
            "        return ret;" +
            "      };" +
            "      window.addEventListener('popstate', function() {" +
            "        setTimeout(function() {" +
            "          try { if (typeof B.setCurrentRoom === 'function') B.setCurrentRoom((history.state && history.state.room) ? String(history.state.room) : ''); } catch (e) {}" +
            "        }, 60);" +
            "      });" +
            "    }" +
            "  } catch (e) {}" +
            "  var shareFn = function(data) {" +
            "    return new Promise(function(resolve, reject) {" +
            "      try {" +
            "        if (typeof B.share !== 'function') {" +
            "          reject(new DOMException('Share is not supported', 'NotSupportedError')); return;" +
            "        }" +
            "        var d = data || {};" +
            "        B.share(d.title == null ? '' : String(d.title)," +
            "                d.text == null ? '' : String(d.text)," +
            "                d.url == null ? '' : String(d.url));" +
            "        resolve();" +
            "      } catch (err) { reject(err); }" +
            "    });" +
            "  };" +
            "  try {" +
            "    if (typeof navigator.share !== 'function') {" +
            "      Object.defineProperty(navigator, 'share', { value: shareFn, configurable: true, writable: true });" +
            "    }" +
            "  } catch (e) { try { navigator.share = shareFn; } catch (e2) {} }" +
            "  try {" +
            "    if (typeof navigator.canShare !== 'function') {" +
            "      Object.defineProperty(navigator, 'canShare', {" +
            "        value: function(d) { return !!(d && (d.title || d.text || d.url)); }," +
            "        configurable: true, writable: true" +
            "      });" +
            "    }" +
            "  } catch (e) {}" +
            "  document.addEventListener('click', function(ev) {" +
            "    try {" +
            "      var el = ev.target;" +
            "      while (el && el !== document && el.nodeType === 1 && el.tagName !== 'A') el = el.parentNode;" +
            "      if (!el || el.nodeType !== 1 || el.tagName !== 'A') return;" +
            "      var href = el.getAttribute('href') || '';" +
            "      if (/^(sms|smsto|mms|mmsto|tel|mailto|kakaotalk|intent|market|whatsapp):/i.test(href)) {" +
            "        ev.preventDefault();" +
            "        if (typeof B.openExternal === 'function') B.openExternal(href);" +
            "      }" +
            "    } catch (e) {}" +
            "  }, true);" +
            "  if (typeof B.copyText === 'function') {" +
            "    try {" +
            "      Object.defineProperty(navigator, 'clipboard', {" +
            "        value: { writeText: function(t) { B.copyText(String(t == null ? '' : t)); return Promise.resolve(); } }," +
            "        configurable: true" +
            "      });" +
            "    } catch (e) {}" +
            "  }" +
            "})();";
}
