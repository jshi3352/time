package com.wolgeuptong.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * 월급통 — Tos_wolgeuptong/index.html 을 그대로 담는 안드로이드 WebView 래퍼.
 *
 * - 자산은 https://appassets.androidplatform.net (가상 오리진) 으로 서빙해
 *   localStorage 가 영구 저장되도록 한다.
 * - 페이지의 <a download> (CSV/이미지) 는 저장소/갤러리에 저장되도록 JS 브리지로 처리한다.
 * - 사진 선택/촬영, 클립보드 복사, 뒤로가기(시트·서랍·정산 화면을 한 단계씩 닫기) 를 네이티브에서 지원한다.
 */
public class MainActivity extends Activity {

    private static final String TAG = "Wolgeuptong";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/index.html";
    private static final int REQUEST_PICK_IMAGE = 4111;
    private static final int REQUEST_PICK_FILE = 4112;

    /** 첫 화면에서 뒤로가기를 두 번 눌러야 종료되는 시간 간격. */
    private static final long EXIT_CONFIRM_WINDOW_MS = 2000L;

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private Uri cameraOutputUri;

    /** API 33+ 의 뒤로가기 콜백(있으면). 예전 기기에서는 null. */
    private Object backInvokedCallback;
    /** 뒤로가기 한 번을 JS로 처리하는 동안 들어온 중복 입력을 막는다. */
    private boolean backDispatchPending;
    /** 위 중복 입력 차단이 걸린 시각. JS 응답이 영영 오지 않아도 1초 뒤에는 풀어 준다. */
    private long backDispatchStartedAt;
    /** 마지막으로 '한 번 더 누르면 종료' 안내를 보여준 시각. */
    private long lastExitHintAt;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 화면 루트를 먼저 붙여 둔다. 아래 초기화가 어떤 이유로 실패해도 앱이 곧바로 종료되는 대신
        // 원인을 화면에 보여줄 수 있다.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        setContentView(root);

        // 상태바/내비바 스타일은 setContentView 이후, 화면이 그려진 뒤에 적용한다.
        applySystemBars(root);

        try {
            webView = new WebView(this);
            webView.setBackgroundColor(Color.WHITE);
            root.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            // Android 15(API 35)+ 는 엣지-투-엣지가 기본이다. 상태바/내비바/키보드에 가리지 않게 처리한다.
            //
            // 주의: WebView 자체에 padding 을 주면 화면만 안쪽으로 밀릴 뿐 WebView 의 뷰포트 높이
            // (window.innerHeight, 100vh, position:fixed;bottom:0)는 줄지 않는다. 그래서 하단 탭바와
            // 시트 하단 버튼이 안드로이드 내비게이션 바(뒤로/홈/최근앱) 뒤로 숨어 눌리지 않았다.
            // → 부모(root)에 인셋만큼 padding 을 주어 WebView 의 실제 높이가 상태바 아래 ~
            //   내비바(또는 키보드) 위로 정확히 줄어들게 한다. root 배경이 흰색이라 여백도 자연스럽다.
            boolean insetListenerReady = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    root.setOnApplyWindowInsetsListener((v, insets) -> {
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
                                // WebView 는 padding 없이 부모의 안쪽 영역을 그대로 채운다.
                                webView.setPadding(0, 0, 0, 0);
                            }
                        } catch (Throwable t) {
                            Log.w(TAG, "윈도우 인셋 적용 실패", t);
                        }
                        return insets;
                    });
                    insetListenerReady = true;
                } catch (Throwable t) {
                    Log.w(TAG, "윈도우 인셋 리스너를 붙이지 못했습니다", t);
                }
            }
            if (insetListenerReady) {
                try {
                    getWindow().setDecorFitsSystemWindows(false);
                } catch (Throwable ignored) {
                }
            }

            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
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
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setUserAgentString(
                    settings.getUserAgentString() + " WolgeuptongAndroid/1.0.0");

            boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(debuggable);

            webView.addJavascriptInterface(new NativeBridge(), "AndroidBridge");

            webView.setWebViewClient(new WebViewClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    if (url != null && APP_HOST.equals(url.getHost())) {
                        return serveAsset(url.getPath());
                    }
                    return null;
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    if (url != null && APP_HOST.equals(url.getHost())) {
                        return false;
                    }
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url));
                    } catch (Exception e) {
                        Log.w(TAG, "외부 링크를 열 수 없음: " + url, e);
                    }
                    return true;
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    view.evaluateJavascript(BRIDGE_JS, null);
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
                public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                 FileChooserParams params) {
                    if (fileChooserCallback != null) {
                        fileChooserCallback.onReceiveValue(null);
                    }
                    fileChooserCallback = callback;
                    // 백업 파일(.json) 선택은 문서 선택기로, 사진 입력은 기존 갤러리/카메라로 연다.
                    if (wantsDocument(params)) {
                        return launchDocumentPicker();
                    }
                    return launchImagePicker();
                }
            });

            if (savedInstanceState != null) {
                webView.restoreState(savedInstanceState);
            } else {
                webView.loadUrl(APP_URL);
            }

            // 리스너를 붙이기 전에 이미 인셋이 배포됐을 수 있으므로 한 번 더 요청한다.
            try {
                root.requestApplyInsets();
            } catch (Throwable ignored) {
            }

            // Android 13(API 33)+ 의 새 뒤로가기 API에도 같은 핸들러를 붙인다.
            // 매니페스트의 enableOnBackInvokedCallback="false" 로 기존 onBackPressed 경로를 쓰지만,
            // 이후 안드로이드 버전에서 옵트아웃이 없어져도 뒤로가기가 앱 종료로 이어지지 않게 한다.
            registerBackCallback();
        } catch (Throwable t) {
            Log.e(TAG, "앱 초기화에 실패했습니다", t);
            showStartupError(root, t);
        }
    }

    /** Android 13+ 의 OnBackInvokedDispatcher 에 뒤로가기 처리를 등록한다. 실패해도 앱 동작에는 영향이 없어야 한다. */
    private void registerBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        try {
            OnBackInvokedDispatcher dispatcher = getOnBackInvokedDispatcher();
            if (dispatcher == null) return;
            OnBackInvokedCallback callback = this::handleNativeBack;
            dispatcher.registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            backInvokedCallback = callback;
        } catch (Throwable t) {
            Log.w(TAG, "뒤로가기 콜백을 등록하지 못했습니다", t);
        }
    }

    /** 등록한 뒤로가기 콜백을 해제한다. */
    private void unregisterBackCallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        Object callback = backInvokedCallback;
        if (callback == null) return;
        try {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(
                    (OnBackInvokedCallback) callback);
        } catch (Throwable ignored) {
        }
        backInvokedCallback = null;
    }

    /** 상태바/내비바 아이콘 색상을 밝은 배경에 맞춘다. 실패해도 앱 동작에는 영향이 없어야 한다. */
    private void applySystemBars(final FrameLayout root) {
        try {
            root.post(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowInsetsController controller = getWindow().getInsetsController();
                        if (controller != null) {
                            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                            controller.setSystemBarsAppearance(mask, mask);
                        }
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        getWindow().getDecorView().setSystemUiVisibility(
                                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                    }
                } catch (Throwable ignored) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

    /** 초기화가 실패했을 때 앱이 종료되지 않고 원인을 화면에 보여준다. */
    private void showStartupError(FrameLayout root, Throwable t) {
        try {
            webView = null;
            root.removeAllViews();
            TextView view = new TextView(this);
            view.setText("앱을 시작하지 못했어요.\n\n"
                    + t.getClass().getSimpleName()
                    + (t.getMessage() != null ? ": " + t.getMessage() : ""));
            view.setTextSize(14f);
            view.setTextColor(Color.rgb(180, 0, 0));
            view.setTextIsSelectable(true);
            view.setPadding(48, 120, 48, 48);
            root.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } catch (Throwable ignored) {
        }
    }

    // ────────────────────────────── 자산 서빙 ──────────────────────────────

    private WebResourceResponse serveAsset(String path) {
        try {
            if (path == null || path.equals("/") || path.isEmpty()) {
                path = "/index.html";
            }
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            String assetPath = "www" + path;

            InputStream stream;
            try {
                stream = getAssets().open(assetPath);
            } catch (Exception notFound) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Access-Control-Allow-Origin", "*");
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                        headers, new ByteArrayInputStream(new byte[0]));
            }

            String mime = guessMime(path);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-cache");
            String charset = null;
            if (mime.startsWith("text/") || mime.equals("application/javascript")
                    || mime.equals("application/json") || mime.equals("image/svg+xml")) {
                charset = "utf-8";
            }
            return new WebResourceResponse(mime, charset, 200, "OK", headers, stream);
        } catch (Exception e) {
            Log.e(TAG, "자산 서빙 실패: " + path, e);
            return null;
        }
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".gz")) return "application/gzip";
        if (lower.endsWith(".traineddata")) return "application/octet-stream";
        String ext = MimeTypeMap.getFileExtensionFromUrl(path);
        String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mime == null ? "application/octet-stream" : mime;
    }

    // ────────────────────────────── 사진 선택/촬영 ──────────────────────────────

    /** accept 에 json 이 들어 있으면 백업 파일 선택으로 본다. */
    private boolean wantsDocument(WebChromeClient.FileChooserParams params) {
        try {
            String[] accepts = params.getAcceptTypes();
            if (accepts == null || accepts.length == 0) return false;
            for (String accept : accepts) {
                if (accept == null) continue;
                String value = accept.toLowerCase(Locale.ROOT);
                if (value.contains("json")) return true;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private boolean launchDocumentPicker() {
        try {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/json", "text/plain", "application/octet-stream"
            });
            pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(Intent.createChooser(pick, "백업 파일 선택"), REQUEST_PICK_FILE);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "파일 선택기를 열 수 없음", e);
            fileChooserCallback = null;
            Toast.makeText(this, "백업 파일을 열 수 없어요", Toast.LENGTH_SHORT).show();
            return false;
        }
    }

    private boolean launchImagePicker() {
        try {
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("image/*");

            Intent chooser = Intent.createChooser(pick, "사진 선택");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                cameraOutputUri = createCameraOutputUri();
                if (cameraOutputUri != null) {
                    Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    capture.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutputUri);
                    capture.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{capture});
                }
            }
            startActivityForResult(chooser, REQUEST_PICK_IMAGE);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "사진 선택기를 열 수 없음", e);
            fileChooserCallback = null;
            Toast.makeText(this, "사진을 열 수 없어요", Toast.LENGTH_SHORT).show();
            return false;
        }
    }

    private Uri createCameraOutputUri() {
        try {
            String name = "WOLGUP_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(new Date()) + ".jpg";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/월급통");
            return getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        } catch (Exception e) {
            Log.w(TAG, "카메라 출력 URI 생성 실패", e);
            return null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_PICK_IMAGE && requestCode != REQUEST_PICK_FILE) return;

        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            if (data != null && data.getClipData() != null) {
                ClipData clip = data.getClipData();
                result = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) {
                    result[i] = clip.getItemAt(i).getUri();
                }
            } else if (data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            } else if (cameraOutputUri != null) {
                result = new Uri[]{cameraOutputUri};
            }
        }

        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(result);
            fileChooserCallback = null;
        }
        cameraOutputUri = null;
    }

    // ────────────────────────────── JS 브리지 ──────────────────────────────

    private class NativeBridge {
        /** 페이지의 <a download>(blob:, data:) 저장 요청을 받아 저장소/갤러리에 쓴다. */
        @JavascriptInterface
        public void saveFile(final String fileName, final String dataUrl) {
            if (dataUrl == null || dataUrl.isEmpty()) return;
            try {
                final String mime;
                final String base64;
                if (dataUrl.startsWith("data:")) {
                    int comma = dataUrl.indexOf(',');
                    String header = comma > 5 ? dataUrl.substring(5, comma) : "application/octet-stream";
                    int semi = header.indexOf(';');
                    mime = (semi >= 0 ? header.substring(0, semi) : header).trim();
                    base64 = comma > 0 ? dataUrl.substring(comma + 1) : "";
                } else {
                    mime = "application/octet-stream";
                    base64 = dataUrl;
                }
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                String safeName = sanitizeFileName(fileName);
                if (!safeName.contains(".")) {
                    String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                    safeName = safeName + (ext != null ? "." + ext : "");
                }

                final String finalName = safeName;
                final Uri savedUri;
                final String locationLabel;
                if (mime.startsWith("image/")) {
                    savedUri = writeToGallery(finalName, mime, bytes);
                    locationLabel = "갤러리 > Pictures/월급통";
                } else {
                    savedUri = writeToDownloads(finalName, mime, bytes);
                    locationLabel = "다운로드 폴더";
                }

                runOnUiThread(() -> {
                    if (mime.startsWith("image/") && savedUri != null) {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("이미지 저장 완료")
                                .setMessage(locationLabel + "에 저장했어요.\n카카오톡 등으로 바로 공유할까요?")
                                .setPositiveButton("공유하기", (d, w) -> shareUri(savedUri, mime))
                                .setNegativeButton("닫기", null)
                                .show();
                    } else {
                        Toast.makeText(MainActivity.this,
                                locationLabel + "에 저장했어요 (" + finalName + ")",
                                Toast.LENGTH_LONG).show();
                    }
                });
            } catch (Exception e) {
                Log.e(TAG, "파일 저장 실패", e);
                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "파일을 저장하지 못했어요", Toast.LENGTH_SHORT).show());
            }
        }

        @JavascriptInterface
        public void copyText(final String text) {
            if (text == null) return;
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("월급통", text));
                }
            });
        }

        @JavascriptInterface
        public void shareText(final String text) {
            if (text == null) return;
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(send, "공유"));
            });
        }

        @JavascriptInterface
        public void toast(final String message) {
            if (message == null) return;
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public String appVersion() {
            return "1.0.0";
        }
    }

    private static String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) return "wolgeuptong_file";
        String cleaned = name.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        if (cleaned.length() > 120) {
            int dot = cleaned.lastIndexOf('.');
            String ext = dot > 0 ? cleaned.substring(dot) : "";
            cleaned = cleaned.substring(0, 120 - ext.length()) + ext;
        }
        return cleaned;
    }

    private Uri writeToGallery(String name, String mime, byte[] bytes) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime);
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/월급통");
            Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IllegalStateException("MediaStore insert 실패");
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("출력 스트림 없음");
                out.write(bytes);
            }
            return uri;
        }
        File dir = new File(getExternalFilesDir(Environment.DIRECTORY_PICTURES), "");
        if (!dir.exists()) dir.mkdirs();
        File file = new File(dir, name);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return Uri.fromFile(file);
    }

    private Uri writeToDownloads(String name, String mime, byte[] bytes) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IllegalStateException("MediaStore insert 실패");
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("출력 스트림 없음");
                out.write(bytes);
            }
            return uri;
        }
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir != null && !dir.exists()) dir.mkdirs();
        File file = new File(dir != null ? dir : getFilesDir(), name);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return Uri.fromFile(file);
    }

    private void shareUri(Uri uri, String mime) {
        try {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(send, "공유"));
        } catch (Exception e) {
            Log.w(TAG, "공유 실패", e);
            Toast.makeText(this, "공유할 앱을 찾지 못했어요", Toast.LENGTH_SHORT).show();
        }
    }

    // ────────────────────────────── 뒤로가기 / 생명주기 ──────────────────────────────

    /**
     * 뒤로가기는 항상 이 핸들러로 모은다.
     * (targetSdk 36에서는 매니페스트 옵트아웃이 없으면 onBackPressed 가 아예 불리지 않고 시스템이 앱을 끝내 버린다.)
     */
    @Override
    public void onBackPressed() {
        handleNativeBack();
    }

    /**
     * 화면 안에서 한 단계씩 되돌린다. 더 되돌릴 화면이 없을 때만 종료를 물어본다.
     * JS(window.__handleAndroidBack)가 'handled' 를 주면 아무것도 하지 않고,
     * 'exit' 이면 "한 번 더 누르면 종료돼요" 안내 후 2초 안에 다시 눌렀을 때만 끝낸다.
     */
    private void handleNativeBack() {
        WebView view = webView;
        if (view == null) {
            finish();
            return;
        }
        if (backDispatchPending) {
            // JS 응답이 오지 않아 플래그가 남아 있어도 1초가 지나면 새 입력을 받는다.
            if (SystemClock.elapsedRealtime() - backDispatchStartedAt < 1000L) return;
        }
        backDispatchPending = true;
        backDispatchStartedAt = SystemClock.elapsedRealtime();
        try {
            view.evaluateJavascript(BACK_JS, value -> {
                backDispatchPending = false;
                String result = value == null ? "" : value.replace("\"", "").trim();
                if (BACK_RESULT_HANDLED.equals(result)) return;
                requestExit();
            });
        } catch (Throwable t) {
            backDispatchPending = false;
            Log.w(TAG, "뒤로가기 처리 실패", t);
            requestExit();
        }
    }

    /** 첫 화면에서 뒤로가기를 두 번 눌렀을 때만 앱을 끝낸다. */
    private void requestExit() {
        long now = SystemClock.elapsedRealtime();
        if (lastExitHintAt > 0L && now - lastExitHintAt <= EXIT_CONFIRM_WINDOW_MS) {
            lastExitHintAt = 0L;
            finish();
            return;
        }
        lastExitHintAt = now;
        try {
            Toast.makeText(this, "한 번 더 누르면 앱이 종료돼요", Toast.LENGTH_SHORT).show();
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        unregisterBackCallback();
        if (webView != null) {
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ───────────────────────────── 주입 스크립트 ──────────────────────────────

    private static final String BACK_RESULT_HANDLED = "handled";

    /**
     * 페이지의 window.__handleAndroidBack() 을 부른다.
     * 함수가 없거나(아직 로딩 중) 오류가 나면 'exit' 로 본다.
     */
    private static final String BACK_JS =
            "(function(){" +
            "  try {" +
            "    if (typeof window.__handleAndroidBack === 'function') {" +
            "      return window.__handleAndroidBack() === 'handled' ? 'handled' : 'exit';" +
            "    }" +
            "  } catch (e) {}" +
            "  return 'exit';" +
            "})()";

    private static final String BRIDGE_JS =
            "(function(){" +
            "  if (window.__wolgeuptongNative) return;" +
            "  window.__wolgeuptongNative = true;" +
            "  var B = window.AndroidBridge;" +
            "  if (!B) return;" +
            "  var origClick = HTMLAnchorElement.prototype.click;" +
            "  HTMLAnchorElement.prototype.click = function() {" +
            "    try {" +
            "      var href = this.href || '';" +
            "      if (B.saveFile && (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0)) {" +
            "        var name = this.download || 'wolgeuptong_file';" +
            "        fetch(href).then(function(r){ return r.blob(); }).then(function(b){" +
            "          var fr = new FileReader();" +
            "          fr.onload = function(){ B.saveFile(name, fr.result); };" +
            "          fr.readAsDataURL(b);" +
            "        }).catch(function(e){ if (B.toast) B.toast('저장 오류: ' + e); });" +
            "        return;" +
            "      }" +
            "    } catch (e) {}" +
            "    return origClick.apply(this, arguments);" +
            "  };" +
            "  if (B.copyText) {" +
            "    var copyViaNative = function(t){ B.copyText(String(t == null ? '' : t)); return Promise.resolve(); };" +
            "    try {" +
            "      if (!navigator.clipboard || !navigator.clipboard.writeText) {" +
            "        Object.defineProperty(navigator, 'clipboard', { value: { writeText: copyViaNative }, configurable: true });" +
            "      }" +
            "    } catch (e) {}" +
            "  }" +
            "  document.addEventListener('contextmenu', function(e){ e.preventDefault(); }, false);" +
            "})();";
}
