package com.echat.app.capacitor;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EchatPrivacyPlugin.class); // before super.onCreate, as Capacitor requires
        super.onCreate(savedInstanceState);
    }
}
