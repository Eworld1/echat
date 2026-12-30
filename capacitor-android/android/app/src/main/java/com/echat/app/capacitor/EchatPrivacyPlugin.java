package com.echat.app.capacitor;

import android.view.WindowManager;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Echat screen privacy: Android FLAG_SECURE on the app window. While it is on, screenshots and screen
 * recordings show black instead of Echat, and the app switcher shows a blank card.
 *
 * The website (src/services/nativePrivacy.ts) switches it on only while a protected screen is open:
 * someone else's full-screen profile picture, a view-once photo / voice note, and chats when
 * "Block screenshots in chats" is on. Every new page load starts unprotected, so a reload can't leave it stuck.
 */
@CapacitorPlugin(name = "EchatPrivacy")
public class EchatPrivacyPlugin extends Plugin {

    @Override
    public void load() {
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                apply(false);
            }
        });
    }

    @PluginMethod
    public void setSecure(PluginCall call) {
        final boolean secure = Boolean.TRUE.equals(call.getBoolean("secure", false));
        getActivity().runOnUiThread(() -> {
            apply(secure);
            JSObject result = new JSObject();
            result.put("secure", secure);
            call.resolve(result);
        });
    }

    private void apply(boolean secure) {
        getActivity().runOnUiThread(() -> {
            if (secure) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
    }
}
