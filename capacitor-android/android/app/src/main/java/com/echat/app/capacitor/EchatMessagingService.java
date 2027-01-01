package com.echat.app.capacitor;

import androidx.annotation.NonNull;

import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * Every Echat push arrives here first. Call pushes ("echat": "call_ring" / "call_end") ring / stop natively
 * (full-screen incoming call) when Echat is not on screen; when it is on screen, Echat itself rings.
 * Everything else goes to the Capacitor push plugin exactly as before.
 */
public class EchatMessagingService extends MessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        String kind = data.get("echat");
        if ("call_ring".equals(kind)) {
            if (!MainActivity.isOnScreen()) { CallNotifier.ring(this, data); return; }
        } else if ("call_end".equals(kind)) {
            CallNotifier.stop(this, data.get("callId"));
            if ("1".equals(data.get("missed")) && !MainActivity.isOnScreen()) CallNotifier.missed(this, data);
            return;
        }
        super.onMessageReceived(message);
    }
}
