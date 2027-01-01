package com.echat.app.capacitor;

import android.content.pm.PackageManager;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Echat App Lock: unlock with the phone's own fingerprint or face (Android BiometricPrompt). Android checks the
 * finger / face itself; Echat only learns "verified" or not. Nothing is stored here.
 */
@CapacitorPlugin(name = "EchatBiometric")
public class EchatBiometricPlugin extends Plugin {
    private static final int AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_WEAK;

    /** Can this phone check a fingerprint / face now (hardware present and at least one enrolled)? */
    @PluginMethod
    public void isAvailable(PluginCall call) {
        int status = BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS);
        PackageManager pm = getContext().getPackageManager();
        JSObject result = new JSObject();
        result.put("available", status == BiometricManager.BIOMETRIC_SUCCESS);
        result.put("reason", status == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "none_enrolled"
            : status == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE ? "no_hardware"
            : status == BiometricManager.BIOMETRIC_SUCCESS ? "" : "unavailable");
        result.put("fingerprint", pm.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT));
        result.put("face", pm.hasSystemFeature(PackageManager.FEATURE_FACE));
        call.resolve(result);
    }

    /** Show Android's fingerprint / face prompt. Resolves { verified: true } only when Android confirmed it. */
    @PluginMethod
    public void verify(PluginCall call) {
        FragmentActivity activity = getActivity();
        if (activity == null) { call.reject("No screen"); return; }
        if (BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS) != BiometricManager.BIOMETRIC_SUCCESS) {
            JSObject result = new JSObject();
            result.put("verified", false);
            result.put("reason", "unavailable");
            call.resolve(result);
            return;
        }
        String title = call.getString("title", "Unlock Echat");
        String subtitle = call.getString("subtitle", "Use your fingerprint or face");
        String cancel = call.getString("cancel", "Use PIN");
        activity.runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult authResult) {
                    JSObject result = new JSObject();
                    result.put("verified", true);
                    call.resolve(result);
                }

                @Override
                public void onAuthenticationError(int code, CharSequence message) {
                    // Cancelled, "Use PIN", too many tries, or not possible now: not verified.
                    JSObject result = new JSObject();
                    result.put("verified", false);
                    result.put("reason", code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_CANCELED ? "cancelled" : code == BiometricPrompt.ERROR_LOCKOUT || code == BiometricPrompt.ERROR_LOCKOUT_PERMANENT ? "lockout" : "error");
                    call.resolve(result);
                }
                // onAuthenticationFailed (a finger not recognised): Android keeps the prompt open to try again.
            });
            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setNegativeButtonText(cancel)
                .setAllowedAuthenticators(AUTHENTICATORS)
                .setConfirmationRequired(false)
                .build();
            prompt.authenticate(info);
        });
    }
}
