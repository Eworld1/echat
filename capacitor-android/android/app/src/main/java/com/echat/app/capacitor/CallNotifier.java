package com.echat.app.capacitor;

import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * Incoming calls when Echat is closed or in the background: a ringing, full-screen call (like a phone call).
 * - The "Calls" channel rings with the phone's ringtone and keeps ringing (insistent) until answered, declined,
 *   ended by the caller, or 45 seconds pass.
 * - On a locked / idle phone Android opens IncomingCallActivity full screen; otherwise a heads-up call
 *   notification with Answer and Decline.
 * - Answer opens Echat on the call (it answers at once). Decline tells the Echat server (a one-time token from
 *   the push), so the caller sees "declined", without opening Echat.
 */
public final class CallNotifier {
    public static final String CHANNEL = "echat_calls";
    public static final String EXTRA_OPEN_URL = "echat_open_url";
    static final long RING_MS = 45_000;
    private static WeakReference<Activity> screen = new WeakReference<>(null);
    private static String screenCallId = "";

    private CallNotifier() { }

    static int idFor(String callId) { return ("call-" + callId).hashCode(); }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Calls", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Incoming voice and video calls");
        Uri ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        channel.setSound(ringtone, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        channel.enableVibration(true);
        channel.setVibrationPattern(new long[]{0, 800, 600, 800, 600});
        channel.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    /** Can Android show the full-screen call screen (Android 14+ asks the person to allow it)? */
    static boolean fullScreenAllowed(Context context) {
        if (Build.VERSION.SDK_INT < 34) return true;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        return manager != null && manager.canUseFullScreenIntent();
    }

    private static int flags() { return PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE; }

    static Intent openApp(Context context, String url) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra(EXTRA_OPEN_URL, url);
        return intent;
    }

    /** A call is ringing: the notification (and, where allowed, the full-screen call screen). */
    static void ring(Context context, Map<String, String> data) {
        String callId = data.get("callId");
        if (callId == null || callId.isEmpty()) return;
        ensureChannel(context);
        String caller = data.containsKey("callerName") ? data.get("callerName") : "Someone";
        boolean video = "video".equals(data.get("callType"));
        String kind = video ? "Incoming video call" : "Incoming voice call";

        Intent full = new Intent(context, IncomingCallActivity.class);
        full.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        for (Map.Entry<String, String> entry : data.entrySet()) full.putExtra(entry.getKey(), entry.getValue());
        PendingIntent fullScreen = PendingIntent.getActivity(context, idFor(callId), full, flags());

        Intent answer = new Intent(context, CallActionReceiver.class).setAction(CallActionReceiver.ANSWER);
        Intent decline = new Intent(context, CallActionReceiver.class).setAction(CallActionReceiver.DECLINE);
        for (Map.Entry<String, String> entry : data.entrySet()) { answer.putExtra(entry.getKey(), entry.getValue()); decline.putExtra(entry.getKey(), entry.getValue()); }
        PendingIntent answerIntent = PendingIntent.getBroadcast(context, idFor(callId) + 1, answer, flags());
        PendingIntent declineIntent = PendingIntent.getBroadcast(context, idFor(callId) + 2, decline, flags());

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher_monochrome)
            .setColor(0xFF0B5C3F)
            .setContentTitle(caller)
            .setContentText(kind)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setTimeoutAfter(RING_MS)
            .setContentIntent(fullScreen)
            .setFullScreenIntent(fullScreen, true)
            .addAction(0, "Decline", declineIntent)
            .addAction(0, "Answer", answerIntent);
        android.app.Notification notification = builder.build();
        notification.flags |= android.app.Notification.FLAG_INSISTENT; // keeps ringing until it's gone
        try { NotificationManagerCompat.from(context).notify(idFor(callId), notification); }
        catch (SecurityException ignored) { /* notifications are off for Echat */ }
    }

    /** The call stopped ringing (answered somewhere, declined, cancelled, missed): stop ringing, close the screen. */
    static void stop(Context context, String callId) {
        if (callId == null) return;
        NotificationManagerCompat.from(context).cancel(idFor(callId));
        Activity activity = screen.get();
        if (activity != null && callId.equals(screenCallId)) activity.finish();
    }

    static void attach(Activity activity, String callId) { screen = new WeakReference<>(activity); screenCallId = callId == null ? "" : callId; }
    static void detach(Activity activity) { if (screen.get() == activity) { screen = new WeakReference<>(null); screenCallId = ""; } }

    /** Answer: stop ringing and open Echat on this call (it answers at once). */
    static void answer(Context context, Map<String, String> data) {
        String callId = data.get("callId");
        stop(context, callId);
        String url = "/chat?answer=" + Uri.encode(callId == null ? "" : callId);
        context.startActivity(openApp(context, url));
    }

    /** Decline without opening Echat: the server marks the call declined (one-time token from the push). */
    static void decline(Context context, Map<String, String> data) {
        String callId = data.get("callId");
        stop(context, callId);
        String declineUrl = data.get("declineUrl");
        String token = data.get("declineToken");
        if (declineUrl == null || !declineUrl.startsWith("https://") || token == null) {
            context.startActivity(openApp(context, "/chat?decline=" + Uri.encode(callId == null ? "" : callId)));
            return;
        }
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(declineUrl).openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                String body = "{\"token\":\"" + token.replaceAll("[^A-Za-z0-9_-]", "") + "\"}";
                try (OutputStream out = connection.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
                connection.getResponseCode();
            } catch (Exception ignored) {
                // No internet: the call keeps ringing for the caller and ends as "no answer".
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    /** Missed call (nobody answered): a normal notification that opens Calls. */
    static void missed(Context context, Map<String, String> data) {
        String callId = data.get("callId");
        if (callId == null) return;
        String title = data.containsKey("title") ? data.get("title") : "Missed call";
        String body = data.containsKey("body") ? data.get("body") : "";
        PendingIntent open = PendingIntent.getActivity(context, idFor(callId) + 3, openApp(context, "/chat?tab=calls"), flags());
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, "echat_messages")
            .setSmallIcon(R.mipmap.ic_launcher_monochrome)
            .setColor(0xFF0B5C3F)
            .setContentTitle(title)
            .setContentText(body)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setAutoCancel(true)
            .setContentIntent(open);
        try { NotificationManagerCompat.from(context).notify(idFor(callId), builder.build()); }
        catch (SecurityException ignored) { /* notifications are off */ }
    }
}
