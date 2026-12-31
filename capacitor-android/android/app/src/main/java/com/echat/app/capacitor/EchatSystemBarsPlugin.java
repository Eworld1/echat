package com.echat.app.capacitor;

import android.app.Activity;
import android.view.Window;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Status bar / navigation bar icon colour. The website calls setStyle({ dark }) whenever its theme changes:
 * light theme -> dark clock and battery icons, dark theme -> white icons. Nothing else.
 */
@CapacitorPlugin(name = "EchatSystemBars")
public class EchatSystemBarsPlugin extends Plugin {

    /** Dark icons for a light page (true), white icons for a dark page (false). */
    static void apply(Activity activity, boolean darkIcons) {
        if (activity == null) return;
        Window window = activity.getWindow();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(darkIcons);
        controller.setAppearanceLightNavigationBars(darkIcons);
    }

    @PluginMethod
    public void setStyle(PluginCall call) {
        boolean darkPage = Boolean.TRUE.equals(call.getBoolean("dark", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No screen");
            return;
        }
        activity.runOnUiThread(() -> {
            apply(activity, !darkPage);
            call.resolve();
        });
    }
}
