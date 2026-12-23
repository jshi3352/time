package com.jshi.dongnetalk;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * 기기 재부팅 또는 앱 업데이트 후, 로그인 세션(dt_sid)이 남아 있으면
 * 자체 홈서버 백그라운드 알림 서비스(NotificationService)를 다시 시작한다.
 * (Android 15+ 에서는 dataSync 포그라운드 서비스 제한으로 시작이 거부될 수 있으며,
 *  그 경우는 조용히 넘어가고 앱을 열 때 MainActivity 가 다시 시작한다.)
 */
public class BootReceiver extends BroadcastReceiver {
    private static final String TAG = "DongneTalkBoot";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        try {
            NotificationService.startOrRefresh(context, false);
        } catch (Throwable t) {
            Log.w(TAG, "부팅 후 백그라운드 알림 서비스 시작 실패: " + t);
        }
    }
}
