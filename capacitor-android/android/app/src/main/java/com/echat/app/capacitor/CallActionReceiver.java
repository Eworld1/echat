package com.echat.app.capacitor;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import java.util.HashMap;
import java.util.Map;

/** Answer / Decline buttons on the ringing call notification. */
public class CallActionReceiver extends BroadcastReceiver {
    static final String ANSWER = "com.echat.app.CALL_ANSWER";
    static final String DECLINE = "com.echat.app.CALL_DECLINE";

    static Map<String, String> dataOf(Intent intent) {
        Map<String, String> data = new HashMap<>();
        Bundle extras = intent.getExtras();
        if (extras == null) return data;
        for (String key : extras.keySet()) {
            Object value = extras.get(key);
            if (value instanceof String) data.put(key, (String) value);
        }
        return data;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        Map<String, String> data = dataOf(intent);
        if (ANSWER.equals(intent.getAction())) CallNotifier.answer(context, data);
        else if (DECLINE.equals(intent.getAction())) CallNotifier.decline(context, data);
    }
}
