package com.jshi.fileview;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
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

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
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
 * 파일뷰 — Tos_docviewer/dist (index.html + assets + vendor) 를 그대로 담는 안드로이드 WebView 래퍼.
 *
 * - 자산은 https://appassets.androidplatform.net (가상 오리진) 으로 서빙해
 *   localStorage·동적 import·pdf.js 워커가 일반 웹처럼 동작한다.
 * - 카톡·파일앱에서 "다른 앱으로 열기 / 공유하기" 로 들어온 파일(ACTION_VIEW / ACTION_SEND)을
 *   JS 브리지(AndroidBridge.hasPendingFile / takePendingFile)로 페이지에 넘겨 즉시 열어 준다.
 * - <a download>(blob:, data:) 저장 요청은 Downloads 폴더(MediaStore)에 저장하고 공유를 제안한다.
 * - 파일 선택(도면·문서 아무거나 / 사진 여러 장 / PDF)은 문서 선택기로, 사진 한 장은 카메라 촬영도 지원한다.
 */
public class MainActivity extends Activity {

    private static final String TAG = "FileView";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/index.html";
    private static final int REQUEST_PICK_IMAGE = 4111;
    private static final int REQUEST_PICK_FILE = 4112;

    /** 첫 화면에서 뒤로가기를 두 번 눌러야 종료되는 시간 간격. */
    private static final long EXIT_CONFIRM_WINDOW_MS = 2000L;

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private Uri cameraOutputUri;

    /** 다른 앱에서 넘어온 파일(JSON: {name, mime, base64}) — JS 가 takePendingFile 로 가져간다. */
    private final Object pendingLock = new Object();
    private String pendingFileJson = null;

    /** API 33+ 의 뒤로가기 콜백(있으면). 예전 기기에서는 null. */
    private Object backInvokedCallback;
    private boolean backDispatchPending;
    private long backDispatchStartedAt;
    private long lastExitHintAt;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        setContentView(root);
        applySystemBars(root);

        try {
            webView = new WebView(this);
            webView.setBackgroundColor(Color.WHITE);
            root.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            // Android 15(API 35)+ 엣지-투-엣지: 인셋은 부모(root) padding 으로 적용해 WebView 의 실제 높이를 줄인다.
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
            settings.setUserAgentString(settings.getUserAgentString() + " FileViewAndroid/1.0.6");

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
                    // 외부 링크(도움말 등)는 기본 브라우저로
                    try {
                        if (url != null && ("http".equals(url.getScheme()) || "https".equals(url.getScheme()))) {
                            startActivity(new Intent(Intent.ACTION_VIEW, url));
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "외부 링크를 열 수 없음: " + url, e);
                    }
                    return true;
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    view.evaluateJavascript(BRIDGE_JS, null);
                    view.evaluateJavascript(INCOMING_JS, null);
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
                    boolean multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
                    boolean imagesOnly = wantsOnlyImages(params);
                    boolean pdfOnly = wantsPdf(params);
                    if (imagesOnly && !multiple) {
                        return launchImagePicker();
                    }
                    String mime = imagesOnly ? "image/*" : (pdfOnly ? "application/pdf" : "*/*");
                    return launchDocumentPicker(mime, multiple);
                }
            });

            if (savedInstanceState != null) {
                webView.restoreState(savedInstanceState);
            } else {
                webView.loadUrl(APP_URL);
            }

            // 다른 앱에서 "열기/공유" 로 실행된 경우 그 파일을 준비한다
            handleIncomingIntent(getIntent(), savedInstanceState == null);

            try {
                root.requestApplyInsets();
            } catch (Throwable ignored) {
            }

            registerBackCallback();
        } catch (Throwable t) {
            Log.e(TAG, "앱 초기화에 실패했습니다", t);
            showStartupError(root, t);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent, true);
    }

    // ────────────────────────────── 다른 앱에서 온 파일 ──────────────────────────────

    private void handleIncomingIntent(Intent intent, boolean allow) {
        if (!allow || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_VIEW.equals(action) && !Intent.ACTION_SEND.equals(action)
                && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }
        Uri uri = extractUri(intent);
        String text = null;
        if (uri == null && !Intent.ACTION_VIEW.equals(action)) {
            CharSequence cs = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (cs != null) text = cs.toString();
        }
        if (uri == null && text == null) return;
        final Uri srcUri = uri;
        final String srcText = text;
        new Thread(() -> {
            try {
                byte[] bytes;
                String name;
                String mime;
                if (srcUri != null) {
                    mime = getContentResolver().getType(srcUri);
                    name = queryDisplayName(srcUri);
                    try (InputStream in = getContentResolver().openInputStream(srcUri)) {
                        if (in == null) return;
                        bytes = readAll(in);
                    }
                    if (name == null || name.trim().isEmpty()) {
                        String seg = srcUri.getLastPathSegment();
                        name = (seg == null || seg.trim().isEmpty()) ? "공유한 파일" : seg;
                    }
                    if (MimeTypeMap.getFileExtensionFromUrl(name).isEmpty()) {
                        String ext = mime == null ? null : MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                        if (ext != null) name = name + "." + ext;
                    }
                    if (mime == null) mime = guessMimeByName(name);
                } else {
                    bytes = srcText.getBytes("UTF-8");
                    name = "공유한_메모.txt";
                    mime = "text/plain";
                }
                if (bytes == null || bytes.length == 0) return;
                JSONObject obj = new JSONObject();
                obj.put("name", name);
                obj.put("mime", mime == null ? "application/octet-stream" : mime);
                obj.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                synchronized (pendingLock) {
                    pendingFileJson = obj.toString();
                }
                runOnUiThread(this::notifyIncomingFile);
            } catch (Throwable t) {
                Log.w(TAG, "공유 파일을 읽지 못했습니다", t);
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "공유한 파일을 읽지 못했어요", Toast.LENGTH_SHORT).show());
            }
        }, "fileview-incoming").start();
    }

    private Uri extractUri(Intent intent) {
        try {
            if (Intent.ACTION_VIEW.equals(intent.getAction())) {
                return intent.getData();
            }
            if (intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                Uri u = intent.getClipData().getItemAt(0).getUri();
                if (u != null) return u;
            }
            if (intent.hasExtra(Intent.EXTRA_STREAM)) {
                if (Build.VERSION.SDK_INT >= 33) {
                    android.os.Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
                    if (p instanceof Uri) return (Uri) p;
                }
                Object p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (p instanceof Uri) return (Uri) p;
            }
            if (intent.getData() != null) return intent.getData();
        } catch (Throwable t) {
            Log.w(TAG, "인텐트 URI 추출 실패", t);
        }
        return null;
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return c.getString(idx);
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    private void notifyIncomingFile() {
        if (webView == null) return;
        try {
            webView.evaluateJavascript(INCOMING_JS, null);
        } catch (Throwable ignored) {
        }
    }

    private static String guessMimeByName(String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".csv")) return "text/csv";
        return "application/octet-stream";
    }

    // ────────────────────────────── 뒤로가기 ──────────────────────────────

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
                        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                    }
                } catch (Throwable ignored) {
                }
            });
        } catch (Throwable ignored) {
        }
    }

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
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".otf")) return "font/otf";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".gz")) return "application/gzip";
        if (lower.endsWith(".bcmap")) return "application/octet-stream";
        if (lower.endsWith(".pfb")) return "application/octet-stream";
        if (lower.endsWith(".traineddata")) return "application/octet-stream";
        String ext = MimeTypeMap.getFileExtensionFromUrl(path);
        String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mime == null ? "application/octet-stream" : mime;
    }

    // ────────────────────────────── 파일 선택 ──────────────────────────────

    private static String[] acceptTypes(WebChromeClient.FileChooserParams params) {
        try {
            String[] accepts = params.getAcceptTypes();
            if (accepts == null) return new String[0];
            return accepts;
        } catch (Throwable t) {
            return new String[0];
        }
    }

    /** accept 가 이미지 형식만 가리키는지 (사진 도구의 input accept="image/*") */
    private boolean wantsOnlyImages(WebChromeClient.FileChooserParams params) {
        boolean sawImage = false;
        for (String a : acceptTypes(params)) {
            if (a == null) continue;
            for (String raw : a.split(",")) {
                String v = raw.trim().toLowerCase(Locale.ROOT);
                if (v.isEmpty()) continue;
                if (v.startsWith("image/")) { sawImage = true; continue; }
                if (v.equals(".png") || v.equals(".jpg") || v.equals(".jpeg") || v.equals(".webp")
                        || v.equals(".gif") || v.equals(".bmp")) { sawImage = true; continue; }
                return false; // pdf·문서 등 다른 형식이 섞여 있으면 '아무 파일' 로 본다
            }
        }
        return sawImage;
    }

    private boolean wantsPdf(WebChromeClient.FileChooserParams params) {
        boolean sawPdf = false;
        for (String a : acceptTypes(params)) {
            if (a == null) continue;
            for (String raw : a.split(",")) {
                String v = raw.trim().toLowerCase(Locale.ROOT);
                if (v.isEmpty()) continue;
                if (v.equals("application/pdf") || v.equals(".pdf")) { sawPdf = true; continue; }
                return false;
            }
        }
        return sawPdf;
    }

    private boolean launchDocumentPicker(String mime, boolean multiple) {
        try {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType(mime);
            if (multiple) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(Intent.createChooser(pick, "파일 선택"), REQUEST_PICK_FILE);
            return true;
        } catch (Exception e) {
            Log.e(TAG, "파일 선택기를 열 수 없음", e);
            fileChooserCallback = null;
            Toast.makeText(this, "파일을 열 수 없어요", Toast.LENGTH_SHORT).show();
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
            String name = "FILEVIEW_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(new Date()) + ".jpg";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/파일뷰");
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
        /** 페이지의 <a download>(blob:, data:) 저장 요청을 받아 Downloads 폴더에 쓴다. */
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
                final Uri savedUri = writeToDownloads(finalName, mime, bytes);

                runOnUiThread(() -> {
                    try {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("다운로드 폴더에 저장했어요")
                                .setMessage(finalName + "\n\n카카오톡 등으로 바로 보낼까요?")
                                .setPositiveButton("공유하기", (d, w) -> shareUri(savedUri, mime))
                                .setNegativeButton("닫기", null)
                                .show();
                    } catch (Throwable ignored) {
                    }
                });
            } catch (Exception e) {
                Log.e(TAG, "파일 저장 실패", e);
                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "파일을 저장하지 못했어요", Toast.LENGTH_SHORT).show());
            }
        }

        @JavascriptInterface
        public boolean hasPendingFile() {
            synchronized (pendingLock) {
                return pendingFileJson != null;
            }
        }

        @JavascriptInterface
        public String takePendingFile() {
            synchronized (pendingLock) {
                String v = pendingFileJson;
                pendingFileJson = null;
                return v;
            }
        }

        @JavascriptInterface
        public void copyText(final String text) {
            if (text == null) return;
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("파일뷰", text));
            });
        }

        @JavascriptInterface
        public void toast(final String message) {
            if (message == null) return;
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public String appVersion() {
            return "1.0.6";
        }
    }

    private static String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) return "fileview_file";
        String cleaned = name.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        if (cleaned.length() > 120) {
            int dot = cleaned.lastIndexOf('.');
            String ext = dot > 0 ? cleaned.substring(dot) : "";
            cleaned = cleaned.substring(0, 120 - ext.length()) + ext;
        }
        return cleaned;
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
            send.setType(mime == null ? "*/*" : mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(send, "공유"));
        } catch (Exception e) {
            Log.w(TAG, "공유 실패", e);
            Toast.makeText(this, "공유할 앱을 찾지 못했어요", Toast.LENGTH_SHORT).show();
        }
    }

    // ────────────────────────────── 뒤로가기 / 생명주기 ──────────────────────────────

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

    private static final String BACK_JS =
            "(function(){" +
            "  try {" +
            "    if (typeof window.__handleAndroidBack === 'function') {" +
            "      return window.__handleAndroidBack() === 'handled' ? 'handled' : 'exit';" +
            "    }" +
            "  } catch (e) {}" +
            "  return 'exit';" +
            "})()";

    /** 페이지 로드 직후 또는 새 공유 인텐트가 들어왔을 때 JS 쪽에 알린다. */
    private static final String INCOMING_JS =
            "(function(){ try { if (typeof window.__androidIncomingFile === 'function') window.__androidIncomingFile(); } catch (e) {} })()";

    private static final String BRIDGE_JS =
            "(function(){" +
            "  if (window.__fileviewNative) return;" +
            "  window.__fileviewNative = true;" +
            "  var B = window.AndroidBridge;" +
            "  if (!B) return;" +
            "  var origClick = HTMLAnchorElement.prototype.click;" +
            "  HTMLAnchorElement.prototype.click = function() {" +
            "    try {" +
            "      var href = this.href || '';" +
            "      if (B.saveFile && (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0)) {" +
            "        var name = this.download || 'fileview_file';" +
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
