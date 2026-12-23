package com.jshi.dongnetalk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * 동네톡 100% 자체 홈서버 백그라운드 알림 서비스 (Firebase/FCM 없음).
 *
 * 동작 구조:
 *  - 웹뷰 로그인 세션 쿠키(dt_sid)를 MainActivity 가 SharedPreferences 에 보관한다.
 *  - 이 서비스는 wss://dtalk.apexscalping.com/ws?token=<dt_sid> 에 직접 연결해
 *    홈서버가 보내 주는 room_activity / message / room_invite 이벤트를 받는다.
 *  - 25초마다 {"type":"ping"} 을 보내 연결을 유지하고, 끊어지면 5s → 10s → 30s → 60s
 *    지수 백오프로 재연결한다.
 *  - 새 메시지가 오면 '동네톡 · <방 이름> / <닉네임>: <메시지>' 시스템 알림을 띄우고,
 *    누르면 https://dtalk.apexscalping.com/?room=<roomId> 로 바로 이동한다.
 *  - 앱이 화면에 보이면서(Foreground) 그 방을 보고 있으면 중복 알림을 생략하고,
 *    본인이 보낸 메시지(mine/uid=me/myUserId)와 방별 15초 쿨다운은 제외한다.
 */
public class NotificationService extends Service {

    private static final String TAG = "DongneTalkNotif";

    static final String PREFS = "dongnetalk_native";
    static final String KEY_SID = "dt_sid";
    static final String KEY_MY_ID = "my_user_id";
    static final String KEY_MY_NICK = "my_nick";
    static final String KEY_ROOM_TITLES = "room_titles";
    static final String KEY_NOTIF_ASKED = "notif_permission_asked";

    public static final String ACTION_TOKEN_UPDATED = "com.jshi.dongnetalk.ACTION_TOKEN_UPDATED";

    private static final String HOME_HOST = "dtalk.apexscalping.com";
    private static final String HOME_URL = "https://" + HOME_HOST + "/";
    private static final String WS_URL = "wss://" + HOME_HOST + "/ws?token=";
    private static final String API_BASE = "https://" + HOME_HOST;

    private static final String CHANNEL_BG = "dongnetalk_bg";
    private static final String CHANNEL_MSG = "dongnetalk_msg";
    private static final int BG_NOTIFICATION_ID = 1001;
    private static final int ROOM_NOTIFICATION_BASE = 2000;
    private static final int INVITE_NOTIFICATION_BASE = 30000;

    private static final long PING_INTERVAL_MS = 25_000L;
    private static final long ROOM_COOLDOWN_MS = 15_000L;
    private static final long INVITE_COOLDOWN_MS = 60_000L;
    private static final long[] BACKOFF_SEC = {5L, 10L, 30L, 60L};

    /* 앱 화면 상태 — MainActivity 가 onResume/onPause/방 이동 시 갱신 */
    private static volatile boolean appInForeground = false;
    private static volatile String visibleRoomId = null;
    private static volatile boolean serviceRunning = false;

    public static void updateUiState(boolean foreground, String roomId) {
        appInForeground = foreground;
        visibleRoomId = roomId;
    }

    public static boolean isRunning() {
        return serviceRunning;
    }

    /* ── 세션 토큰 / 서비스 시작 도우미 (MainActivity·BootReceiver 공용) ── */

    public static String readToken(Context ctx) {
        try {
            SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String s = p.getString(KEY_SID, "");
            return (s == null || s.isEmpty()) ? null : s;
        } catch (Throwable t) {
            return null;
        }
    }

    /** 토큰을 저장하고, 이전과 달라졌으면 true. */
    public static boolean storeToken(Context ctx, String sid) {
        if (sid == null || sid.isEmpty()) return false;
        try {
            SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String prev = p.getString(KEY_SID, "");
            if (sid.equals(prev)) return false;
            p.edit().putString(KEY_SID, sid).apply();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /** 저장된 토큰을 지우고, 지울 토큰이 있었으면 true. */
    public static boolean clearTokenIfAny(Context ctx) {
        try {
            SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String prev = p.getString(KEY_SID, "");
            if (prev == null || prev.isEmpty()) return false;
            p.edit().remove(KEY_SID).apply();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    public static boolean hasNotificationPermission(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33) {
            return ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    /** MainActivity·BootReceiver 에서 백그라운드 알림 서비스를 시작/토큰 갱신한다. */
    public static void startOrRefresh(Context ctx, boolean tokenUpdated) {
        if (readToken(ctx) == null) return;
        if (!hasNotificationPermission(ctx)) return;
        try {
            Intent i = new Intent(ctx, NotificationService.class);
            if (tokenUpdated) i.setAction(ACTION_TOKEN_UPDATED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Throwable t) {
            Log.w(TAG, "백그라운드 알림 서비스 시작 실패: " + t);
        }
    }

    public static void stop(Context ctx) {
        try {
            ctx.stopService(new Intent(ctx, NotificationService.class));
        } catch (Throwable ignored) {
        }
    }

    /* ── 서비스 상태 ───────────────────────────────────────────────── */

    private final Object lock = new Object();
    private SharedPreferences prefs;
    private OkHttpClient wsClient;
    private OkHttpClient apiClient;
    private ScheduledExecutorService scheduler;
    private ExecutorService notifyExecutor;

    private WebSocket webSocket;
    private boolean connecting = false;
    private String currentToken = null;
    private int backoffIndex = 0;
    private ScheduledFuture<?> pingFuture;
    private ScheduledFuture<?> reconnectFuture;

    private volatile String myUserId = "";
    private volatile String myNick = "";
    private final Map<String, String> roomTitles = new ConcurrentHashMap<>();
    /** notifyExecutor 단일 스레드에서만 접근 */
    private final Map<String, Long> roomCooldown = new HashMap<>();
    private final Map<String, Long> inviteSeen = new HashMap<>();

    @Override
    public void onCreate() {
        super.onCreate();
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        myUserId = prefs.getString(KEY_MY_ID, "");
        myNick = prefs.getString(KEY_MY_NICK, "");
        loadRoomTitles();
        createChannels();

        wsClient = new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(PING_INTERVAL_MS, TimeUnit.MILLISECONDS)
                .build();
        apiClient = wsClient.newBuilder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(8, TimeUnit.SECONDS)
                .writeTimeout(8, TimeUnit.SECONDS)
                .pingInterval(0, TimeUnit.MILLISECONDS)
                .build();

        scheduler = Executors.newSingleThreadScheduledExecutor();
        notifyExecutor = Executors.newSingleThreadExecutor();
        serviceRunning = true;

        startForegroundNotification();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // startForegroundService 로 다시 불려 올 때도 5초 규칙을 지키도록 항상 포그라운드 알림을 보장한다
        startForegroundNotification();
        String token = readToken(this);
        if (token == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        boolean force = intent != null && ACTION_TOKEN_UPDATED.equals(intent.getAction());
        connectOrUpdate(token, force);
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /* Android 15+ dataSync 포그라운드 서비스 시간 제한(24시간 중 6시간) 도달 시 */
    @Override
    public void onTimeout(int startId) {
        Log.w(TAG, "포그라운드 서비스 시간 제한 도달 — 중지");
        stopSelf();
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        Log.w(TAG, "포그라운드 서비스 시간 제한 도달(fgsType=" + fgsType + ") — 중지");
        stopSelf();
    }

    @Override
    public void onDestroy() {
        serviceRunning = false;
        synchronized (lock) {
            cancelReconnectLocked();
            stopPingLocked();
            WebSocket ws = webSocket;
            webSocket = null;
            connecting = false;
            if (ws != null) {
                try {
                    ws.close(1000, "destroy");
                } catch (Throwable ignored) {
                }
            }
        }
        try {
            scheduler.shutdownNow();
        } catch (Throwable ignored) {
        }
        try {
            notifyExecutor.shutdownNow();
        } catch (Throwable ignored) {
        }
        try {
            wsClient.dispatcher().executorService().shutdown();
            wsClient.connectionPool().evictAll();
            apiClient.connectionPool().evictAll();
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    /* ── 알림 채널 / 포그라운드 알림 ────────────────────────────────── */

    private Notification.Builder builder(String channelId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return new Notification.Builder(this, channelId);
        }
        return new Notification.Builder(this);
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            NotificationChannel bg = new NotificationChannel(
                    CHANNEL_BG, "동네톡 백그라운드 알림", NotificationManager.IMPORTANCE_LOW);
            bg.setDescription("새 메시지를 기다리는 동안 상단바에 조용히 표시돼요");
            bg.setSound(null, null);
            bg.enableVibration(false);
            bg.enableLights(false);
            bg.setShowBadge(false);
            bg.setLockscreenVisibility(Notification.VISIBILITY_SECRET);

            NotificationChannel msg = new NotificationChannel(
                    CHANNEL_MSG, "새 메시지 알림", NotificationManager.IMPORTANCE_HIGH);
            msg.setDescription("동네톡 채팅방에 새 메시지가 오면 소리·진동으로 알려드려요");
            msg.enableVibration(true);
            msg.enableLights(true);
            msg.setShowBadge(true);
            msg.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);

            nm.createNotificationChannel(bg);
            nm.createNotificationChannel(msg);
        } catch (Throwable t) {
            Log.w(TAG, "알림 채널 생성 실패", t);
        }
    }

    private void startForegroundNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setAction(Intent.ACTION_MAIN);
        open.addCategory(Intent.CATEGORY_LAUNCHER);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 9001, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = builder(CHANNEL_BG)
                .setSmallIcon(R.drawable.ic_stat_dtalk)
                .setContentTitle("동네톡 백그라운드 알림")
                .setContentText("새 메시지를 기다리는 중이에요")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setPriority(Notification.PRIORITY_LOW)
                .setContentIntent(pi);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            b.setSound(null);
            b.setVibrate(null);
        }
        Notification n = b.build();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(BG_NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(BG_NOTIFICATION_ID, n);
            }
        } catch (Throwable t) {
            Log.w(TAG, "포그라운드 알림 시작 실패", t);
        }
    }

    /* ── WebSocket 연결 ────────────────────────────────────────────── */

    private void connectOrUpdate(final String token, boolean force) {
        synchronized (lock) {
            if (!force && token.equals(currentToken) && (webSocket != null || connecting)) return;
            currentToken = token;
            cancelReconnectLocked();
            closeSocketLocked();
            connecting = true;
            final String tokenAtStart = token;
            final String url = WS_URL + Uri.encode(token);
            try {
                Request req = new Request.Builder().url(url).build();
                webSocket = wsClient.newWebSocket(req, new WebSocketListener() {
                    @Override
                    public void onOpen(WebSocket ws, Response response) {
                        synchronized (lock) {
                            if (webSocket == ws) connecting = false;
                        }
                        startPingLoop();
                        Log.d(TAG, "WS 연결됨");
                    }

                    @Override
                    public void onMessage(WebSocket ws, String text) {
                        handleServerMessage(ws, text, tokenAtStart);
                    }

                    @Override
                    public void onClosing(WebSocket ws, int code, String reason) {
                        try {
                            ws.close(1000, null);
                        } catch (Throwable ignored) {
                        }
                    }

                    @Override
                    public void onClosed(WebSocket ws, int code, String reason) {
                        onSocketLost(ws, code, reason);
                    }

                    @Override
                    public void onFailure(WebSocket ws, Throwable t, Response response) {
                        onSocketLost(ws, 0, t == null ? "failure" : t.getClass().getSimpleName());
                    }
                });
            } catch (Throwable t) {
                connecting = false;
                Log.w(TAG, "WS 연결 요청 실패: " + t);
                scheduleReconnectLocked(tokenAtStart, 5000L);
            }
        }
    }

    private void closeSocketLocked() {
        WebSocket ws = webSocket;
        webSocket = null;
        connecting = false;
        if (ws != null) {
            try {
                ws.close(1000, "reconnect");
            } catch (Throwable ignored) {
            }
        }
    }

    private void onSocketLost(WebSocket ws, int code, String reason) {
        synchronized (lock) {
            if (webSocket != ws) return;
            webSocket = null;
            connecting = false;
            stopPingLocked();
            String token = currentToken;
            if (token == null) return;
            if (code == 4401) {
                // 로그인 세션 만료/무효 — 토큰이 갱신되면 즉시 다시 연결한다
                Log.w(TAG, "WS 인증 실패(4401 " + reason + ") — 60초 후 토큰 재확인");
                scheduleReconnectLocked(token, 60_000L);
                return;
            }
            long delaySec = BACKOFF_SEC[Math.min(backoffIndex, BACKOFF_SEC.length - 1)];
            if (backoffIndex < BACKOFF_SEC.length - 1) backoffIndex++;
            Log.d(TAG, "WS 끊김(code=" + code + ", " + reason + ") — " + delaySec + "초 후 재연결");
            scheduleReconnectLocked(token, delaySec * 1000L);
        }
    }

    private void scheduleReconnectLocked(final String token, long delayMs) {
        cancelReconnectLocked();
        try {
            reconnectFuture = scheduler.schedule(new Runnable() {
                @Override
                public void run() {
                    synchronized (lock) {
                        if (token == null || !token.equals(currentToken)) return;
                        if (webSocket != null || connecting) return;
                    }
                    // 저장된 토큰이 지워졌으면 중지
                    String stored = readToken(NotificationService.this);
                    if (stored == null) {
                        stopSelf();
                        return;
                    }
                    connectOrUpdate(stored, false);
                }
            }, delayMs, TimeUnit.MILLISECONDS);
        } catch (Throwable t) {
            Log.w(TAG, "재연결 예약 실패", t);
        }
    }

    private void cancelReconnectLocked() {
        if (reconnectFuture != null) {
            try {
                reconnectFuture.cancel(false);
            } catch (Throwable ignored) {
            }
            reconnectFuture = null;
        }
    }

    private void startPingLoop() {
        synchronized (lock) {
            stopPingLocked();
            try {
                pingFuture = scheduler.scheduleAtFixedRate(new Runnable() {
                    @Override
                    public void run() {
                        WebSocket ws;
                        synchronized (lock) {
                            ws = webSocket;
                        }
                        if (ws != null) {
                            try {
                                ws.send("{\"type\":\"ping\"}");
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                }, PING_INTERVAL_MS, PING_INTERVAL_MS, TimeUnit.MILLISECONDS);
            } catch (Throwable t) {
                Log.w(TAG, "핑 예약 실패", t);
            }
        }
    }

    private void stopPingLocked() {
        if (pingFuture != null) {
            try {
                pingFuture.cancel(false);
            } catch (Throwable ignored) {
            }
            pingFuture = null;
        }
    }

    /* ── 서버 이벤트 처리 ──────────────────────────────────────────── */

    private void handleServerMessage(WebSocket ws, String text, String token) {
        try {
            JSONObject d = new JSONObject(text);
            String type = d.optString("type", "");

            if ("hello".equals(type)) {
                JSONObject u = d.optJSONObject("user");
                if (u != null) {
                    String id = u.optString("id", "");
                    String nick = u.optString("nickname", "");
                    if (!id.isEmpty()) {
                        myUserId = id;
                        myNick = nick;
                        prefs.edit().putString(KEY_MY_ID, id).putString(KEY_MY_NICK, nick).apply();
                    }
                }
                synchronized (lock) {
                    backoffIndex = 0;
                }
                final String tk = token;
                notifyExecutor.execute(new Runnable() {
                    @Override
                    public void run() {
                        fetchRoomTitles(tk);
                    }
                });
                return;
            }

            if ("room_update".equals(type) || "room_created".equals(type)) {
                JSONObject room = d.optJSONObject("room");
                if (room != null) {
                    cacheRoomTitle(room.optString("id", ""), room.optString("title", ""));
                }
                return;
            }

            if ("room_activity".equals(type) || "message".equals(type)) {
                final String roomId = d.optString("roomId", "");
                final JSONObject msg = d.optJSONObject("message");
                if (roomId.isEmpty() || msg == null) return;
                if (msg.optBoolean("hidden", false)) return;

                String uid = msg.optString("uid", "");
                String userId = msg.optString("userId", "");
                boolean mine = msg.optBoolean("mine", false)
                        || "me".equals(uid)
                        || (!myUserId.isEmpty() && myUserId.equals(userId));
                if (mine) return;

                String body = msg.optString("text", "");
                if (body.isEmpty()) {
                    String img = msg.optString("img", "");
                    if (img != null && !img.isEmpty() && !msg.isNull("img")) body = "사진을 보냈어요";
                }
                if (body.isEmpty()) return;

                final String nick = msg.optString("nick", "이웃");
                final String messageText = body;
                if (appInForeground && roomId.equals(visibleRoomId)) return;
                final String tk = token;
                notifyExecutor.execute(new Runnable() {
                    @Override
                    public void run() {
                        notifyRoomMessage(roomId, nick, messageText, tk);
                    }
                });
                return;
            }

            if ("room_invite".equals(type)) {
                JSONObject inv = d.optJSONObject("invite");
                if (inv == null) return;
                final String roomId = inv.optString("roomId", "");
                if (roomId.isEmpty()) return;
                final String roomTitle = inv.optString("roomTitle", "채팅방");
                final String fromNick = inv.optString("fromNick", "이웃");
                final String invId = inv.optString("id", roomId + ":" + fromNick);
                if (appInForeground && roomId.equals(visibleRoomId)) return;
                final String tk = token;
                notifyExecutor.execute(new Runnable() {
                    @Override
                    public void run() {
                        notifyRoomInvite(invId, roomId, roomTitle, fromNick, tk);
                    }
                });
            }
        } catch (Throwable t) {
            Log.w(TAG, "WS 메시지 처리 실패", t);
        }
    }

    /* ── 알림 표시 ─────────────────────────────────────────────────── */

    private void notifyRoomMessage(String roomId, String nick, String text, String token) {
        if (appInForeground && roomId.equals(visibleRoomId)) return;
        long now = SystemClock.elapsedRealtime();
        Long last = roomCooldown.get(roomId);
        if (last != null && now - last < ROOM_COOLDOWN_MS) return;
        roomCooldown.put(roomId, now);

        String roomTitle = resolveRoomTitle(roomId, token);
        String title = "동네톡 · " + roomTitle;
        String body = nick + ": " + oneLine(text, 140);
        postRoomNotification(roomId, title, body);
    }

    private void notifyRoomInvite(String invId, String roomId, String roomTitle, String fromNick, String token) {
        if (appInForeground && roomId.equals(visibleRoomId)) return;
        long now = SystemClock.elapsedRealtime();
        Long last = inviteSeen.get(invId);
        if (last != null && now - last < INVITE_COOLDOWN_MS) return;
        inviteSeen.put(invId, now);

        String title = "동네톡 · 방 초대";
        String body = fromNick + "님이 '" + roomTitle + "' 방에 초대했어요";
        postInviteNotification(invId, roomId, title, body);
    }

    private PendingIntent roomPendingIntent(String roomId, int requestCode) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setAction(Intent.ACTION_VIEW);
        intent.setData(Uri.parse(HOME_URL + "?room=" + Uri.encode(roomId)));
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void postRoomNotification(String roomId, String title, String body) {
        try {
            if (!hasNotificationPermission(this)) return;
            int id = ROOM_NOTIFICATION_BASE + (roomId.hashCode() & 0x3FFF);
            Notification.Builder b = builder(CHANNEL_MSG)
                    .setSmallIcon(R.drawable.ic_stat_dtalk)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setWhen(System.currentTimeMillis())
                    .setShowWhen(true)
                    .setContentIntent(roomPendingIntent(roomId, 10000 + (roomId.hashCode() & 0x3FFF)));
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                b.setDefaults(Notification.DEFAULT_ALL);
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, b.build());
        } catch (Throwable t) {
            Log.w(TAG, "메시지 알림 표시 실패", t);
        }
    }

    private void postInviteNotification(String invId, String roomId, String title, String body) {
        try {
            if (!hasNotificationPermission(this)) return;
            int id = INVITE_NOTIFICATION_BASE + (invId.hashCode() & 0x3FFF);
            Notification.Builder b = builder(CHANNEL_MSG)
                    .setSmallIcon(R.drawable.ic_stat_dtalk)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setCategory(Notification.CATEGORY_SOCIAL)
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setWhen(System.currentTimeMillis())
                    .setShowWhen(true)
                    .setContentIntent(roomPendingIntent(roomId, 20000 + (invId.hashCode() & 0x3FFF)));
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                b.setDefaults(Notification.DEFAULT_ALL);
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, b.build());
        } catch (Throwable t) {
            Log.w(TAG, "초대 알림 표시 실패", t);
        }
    }

    /* ── 방 이름 캐시 (HTTP API) ───────────────────────────────────── */

    private void loadRoomTitles() {
        try {
            String raw = prefs.getString(KEY_ROOM_TITLES, "");
            if (raw == null || raw.isEmpty()) return;
            JSONObject obj = new JSONObject(raw);
            Iterator<String> it = obj.keys();
            while (it.hasNext()) {
                String k = it.next();
                String v = obj.optString(k, "");
                if (!k.isEmpty() && !v.isEmpty()) roomTitles.put(k, v);
            }
        } catch (Throwable t) {
            Log.w(TAG, "방 이름 캐시 불러오기 실패", t);
        }
    }

    private void cacheRoomTitle(String roomId, String title) {
        if (roomId == null || roomId.isEmpty() || title == null || title.isEmpty()) return;
        if (title.equals(roomTitles.get(roomId))) return;
        roomTitles.put(roomId, title);
        try {
            JSONObject obj = new JSONObject();
            for (Map.Entry<String, String> e : roomTitles.entrySet()) {
                obj.put(e.getKey(), e.getValue());
            }
            prefs.edit().putString(KEY_ROOM_TITLES, obj.toString()).apply();
        } catch (Throwable ignored) {
        }
    }

    private String resolveRoomTitle(String roomId, String token) {
        String cached = roomTitles.get(roomId);
        if (cached != null && !cached.isEmpty()) return cached;
        String fetched = fetchRoomTitle(roomId, token);
        if (fetched != null && !fetched.isEmpty()) {
            cacheRoomTitle(roomId, fetched);
            return fetched;
        }
        return "채팅방";
    }

    private String fetchRoomTitle(String roomId, String token) {
        try {
            Request.Builder rb = new Request.Builder()
                    .url(API_BASE + "/api/rooms/" + Uri.encode(roomId))
                    .header("Accept", "application/json");
            if (token != null && !token.isEmpty()) {
                rb.header("Authorization", "Bearer " + token);
            }
            Response res = apiClient.newCall(rb.build()).execute();
            try {
                if (!res.isSuccessful() || res.body() == null) return null;
                JSONObject j = new JSONObject(res.body().string());
                JSONObject room = j.optJSONObject("room");
                return room == null ? null : room.optString("title", "");
            } finally {
                res.close();
            }
        } catch (Throwable t) {
            Log.w(TAG, "방 이름 조회 실패(" + roomId + "): " + t);
            return null;
        }
    }

    private void fetchRoomTitles(String token) {
        if (token == null || token.isEmpty()) return;
        try {
            Request req = new Request.Builder()
                    .url(API_BASE + "/api/rooms")
                    .header("Accept", "application/json")
                    .header("Authorization", "Bearer " + token)
                    .build();
            Response res = apiClient.newCall(req).execute();
            try {
                if (!res.isSuccessful() || res.body() == null) return;
                JSONObject j = new JSONObject(res.body().string());
                JSONArray rooms = j.optJSONArray("rooms");
                if (rooms == null) return;
                for (int i = 0; i < rooms.length(); i++) {
                    JSONObject r = rooms.optJSONObject(i);
                    if (r != null) cacheRoomTitle(r.optString("id", ""), r.optString("title", ""));
                }
            } finally {
                res.close();
            }
        } catch (Throwable t) {
            Log.w(TAG, "방 목록 조회 실패: " + t);
        }
    }

    private static String oneLine(String s, int max) {
        if (s == null) return "";
        String t = s.replace('\n', ' ').replace('\r', ' ').trim();
        if (t.length() > max) t = t.substring(0, max - 1) + "…";
        return t;
    }
}
