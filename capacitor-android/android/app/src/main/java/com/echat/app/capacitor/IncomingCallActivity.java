package com.echat.app.capacitor;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Map;

/**
 * Full-screen incoming call (Echat green), shown over the lock screen when a call rings while Echat is closed.
 * The ringing itself comes from the call notification (it keeps ringing until answered / declined / ended).
 */
public class IncomingCallActivity extends Activity {
    private Map<String, String> data;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private int dp(int value) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()); }

    private Button round(String label, int colour) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextColor(Color.WHITE);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable shape = new GradientDrawable();
        shape.setShape(GradientDrawable.OVAL);
        shape.setColor(colour);
        button.setBackground(shape);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(84), dp(84));
        params.setMargins(dp(28), 0, dp(28), 0);
        button.setLayoutParams(params);
        return button;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(true); setTurnScreenOn(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        data = CallActionReceiver.dataOf(getIntent());
        String callId = data.get("callId");
        CallNotifier.attach(this, callId);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(0xFF0B5C3F);
        root.setPadding(dp(24), dp(96), dp(24), dp(64));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        root.addView(logo, new LinearLayout.LayoutParams(dp(88), dp(88)));

        TextView name = new TextView(this);
        name.setText(data.containsKey("callerName") ? data.get("callerName") : "Someone");
        name.setTextColor(Color.WHITE);
        name.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setGravity(Gravity.CENTER);
        name.setPadding(0, dp(24), 0, dp(6));
        root.addView(name);

        TextView kind = new TextView(this);
        kind.setText("video".equals(data.get("callType")) ? "Incoming video call on Echat" : "Incoming voice call on Echat");
        kind.setTextColor(0xCCFFFFFF);
        kind.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        kind.setGravity(Gravity.CENTER);
        root.addView(kind);

        LinearLayout spacer = new LinearLayout(this);
        root.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.CENTER);
        Button decline = round("Decline", 0xFFE5343A);
        Button answer = round("Answer", 0xFF25A244);
        decline.setContentDescription("Decline call");
        answer.setContentDescription("Answer call");
        decline.setOnClickListener(view -> { CallNotifier.decline(this, data); finish(); });
        answer.setOnClickListener(view -> { CallNotifier.answer(this, data); finish(); });
        buttons.addView(decline);
        buttons.addView(answer);
        root.addView(buttons);
        setContentView(root);

        // Nobody answered: the screen closes with the ringing.
        handler.postDelayed(this::finish, CallNotifier.RING_MS);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        CallNotifier.detach(this);
        super.onDestroy();
    }
}
