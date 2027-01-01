package com.echat.app.capacitor;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /** Echat is on screen now (then Echat rings calls itself; otherwise the native full-screen call rings). */
    private static volatile boolean onScreen = false;
    public static boolean isOnScreen() { return onScreen; }

    // Asks the website what Back should do: "handled" (it closed something or went one step back, e.g.
    // Messages -> Home), "exit" (already on Home). Any other answer (older website, Echat Chat, login page):
    // go back in the page history, and close only when there is nothing to go back to.
    private static final String ASK_WEBSITE =
        "(function(){try{return window.echatNativeBack?String(window.echatNativeBack()):'none'}catch(e){return 'none'}})()";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EchatPrivacyPlugin.class); // before super.onCreate, as Capacitor requires
        registerPlugin(EchatSystemBarsPlugin.class);
        registerPlugin(EchatBiometricPlugin.class);
        registerPlugin(EchatFilesPlugin.class);
        registerPlugin(EchatCallsPlugin.class);
        super.onCreate(savedInstanceState);
        CallNotifier.ensureChannel(this);
        takeOpenUrl(getIntent());

        // Light theme by default: dark clock / battery icons (the website switches them for its dark theme).
        EchatSystemBarsPlugin.apply(this, true);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge == null ? null : bridge.getWebView();
                if (webView == null) {
                    moveTaskToBack(true);
                    return;
                }
                webView.evaluateJavascript(ASK_WEBSITE, result -> {
                    String answer = result == null ? "" : result.replace("\"", "");
                    if (answer.equals("handled")) return;
                    if (answer.equals("exit")) {
                        moveTaskToBack(true);
                        return;
                    }
                    if (webView.canGoBack()) webView.goBack();
                    else moveTaskToBack(true);
                });
            }
        });
    }

    @Override
    public void onResume() { super.onResume(); onScreen = true; }

    @Override
    public void onPause() { onScreen = false; super.onPause(); }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeOpenUrl(intent);
    }

    /** A call notification (Answer / missed call) asked to open a screen: hand it to the website. */
    private void takeOpenUrl(Intent intent) {
        String url = intent == null ? null : intent.getStringExtra(CallNotifier.EXTRA_OPEN_URL);
        if (url == null || !url.startsWith("/")) return;
        intent.removeExtra(CallNotifier.EXTRA_OPEN_URL);
        EchatCallsPlugin.setPendingOpen(url);
        WebView webView = bridge == null ? null : bridge.getWebView();
        if (webView != null) webView.post(() -> webView.evaluateJavascript("window.dispatchEvent(new Event('echat:native-pending-open'))", null));
    }
}
