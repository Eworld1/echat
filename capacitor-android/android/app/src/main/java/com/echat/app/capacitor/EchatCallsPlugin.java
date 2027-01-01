package com.echat.app.capacitor;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Echat calls in the Android app:
 * - takePendingOpen: the screen a call notification asked Echat to open (e.g. "/chat?answer=<id>"), once.
 * - fullScreenStatus / openFullScreenSettings: Android 14+ asks people to allow full-screen incoming calls.
 */
@CapacitorPlugin(name = "EchatCalls")
public class EchatCallsPlugin extends Plugin {
    private static String pendingOpen = null;

    static void setPendingOpen(String url) { pendingOpen = url; }

    @PluginMethod
    public void takePendingOpen(PluginCall call) {
        JSObject result = new JSObject();
        result.put("url", pendingOpen == null ? "" : pendingOpen);
        pendingOpen = null;
        call.resolve(result);
    }

    @PluginMethod
    public void fullScreenStatus(PluginCall call) {
        CallNotifier.ensureChannel(getContext());
        JSObject result = new JSObject();
        result.put("allowed", CallNotifier.fullScreenAllowed(getContext()));
        result.put("canAsk", Build.VERSION.SDK_INT >= 34);
        call.resolve(result);
    }

    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        try {
            Intent intent = Build.VERSION.SDK_INT >= 34
                ? new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getContext().getPackageName()))
                : new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open the settings.");
        }
    }
}
