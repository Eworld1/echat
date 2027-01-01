package com.echat.app.capacitor;

import android.os.Bundle;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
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
        super.onCreate(savedInstanceState);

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
}
