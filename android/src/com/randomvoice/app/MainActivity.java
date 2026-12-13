package com.randomvoice.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * The whole screen is: one title line with how many people are online, one line
 * with the country of the person you are talking to, and two buttons, Call and
 * Mute. Messages are short toasts. Leaving the app ends the search or the call.
 *
 * The WebView is invisible plumbing that holds the call engine.
 */
public class MainActivity extends Activity {

    private WebView web;
    private LocalServer server;

    private TextView onlineTitle;
    private TextView country;
    private TextView pingLine;

    private Button callBtn;
    private Button muteBtn;

    private boolean muted = false;
    private int online = -1;
    private String callState = "idle";
    private String shownCountry = "";
    private String lastToast = "";
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable poll = new Runnable() {
        public void run() {
            pollOnce();
            ui.postDelayed(this, 500);
        }
    };

    private static final int REQ_MIC = 1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildScreen();
        startWebView();
        askForMicrophone();
        ui.postDelayed(poll, 700);
    }

    /* ---------- screen ---------- */

    private void buildScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(48, 72, 48, 48);

        onlineTitle = new TextView(this);
        onlineTitle.setTextSize(24);
        onlineTitle.setText("Counting people online");
        onlineTitle.setFocusable(true);
        root.addView(onlineTitle, matchWrap());

        country = new TextView(this);
        country.setTextSize(22);
        country.setText("No one yet");
        country.setPadding(0, 28, 0, 48);
        country.setFocusable(true);
        root.addView(country, matchWrap());

        pingLine = new TextView(this);
        pingLine.setTextSize(20);
        pingLine.setText("");
        pingLine.setFocusable(true);
        pingLine.setVisibility(View.GONE);
        root.addView(pingLine, matchWrap());

        callBtn = makeButton("Call");
        callBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if ("connected".equals(callState)) {
                    /* The same button ends the call it started. It is the only
                       thing that has to work while a call is up. */
                    js("window.randCallApi && window.randCallApi.hangup()");
                    return;
                }
                if (!"idle".equals(callState)) { return; }
                toast("Searching");
                js("window.randCallApi && window.randCallApi.call()");
            }
        });
        root.addView(callBtn, buttonParams());

        muteBtn = makeButton("Mute");
        muteBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                muted = !muted;
                muteBtn.setText(muted ? "Unmute" : "Mute");
                muteBtn.setContentDescription(muted ? "Unmute" : "Mute");
                js("window.randCallApi && window.randCallApi.setMuted(" + muted + ")");
                toast(muted ? "Muted" : "Sound on");
            }
        });
        root.addView(muteBtn, buttonParams());

        setContentView(root);
    }

    private Button makeButton(String label) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(22);
        b.setMinHeight(140);
        b.setContentDescription(label);
        return b;
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private LinearLayout.LayoutParams buttonParams() {
        LinearLayout.LayoutParams lp = matchWrap();
        lp.topMargin = 24;
        return lp;
    }

    private void toast(String text) {
        if (text == null || text.length() == 0 || text.equals(lastToast)) { return; }
        lastToast = text;
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    /* One place decides what the screen says, and it is driven by polling the
     * page rather than by a callback from it, so the screen cannot stay stuck
     * on an old state. */
    private void setState(String s) {
        boolean changed = !s.equals(callState);
        callState = s;
        if ("idle".equals(s)) {
            callBtn.setEnabled(true);
            callBtn.setText("Call");
            callBtn.setContentDescription("Call");
            if (changed) { toast("Call ended"); }
        } else if ("searching".equals(s)) {
            callBtn.setEnabled(false);
            callBtn.setText("Searching");
            callBtn.setContentDescription("Searching for someone");
            if (changed) { toast("Searching"); }
        } else if ("connected".equals(s)) {
            callBtn.setEnabled(true);
            callBtn.setText("End call");
            callBtn.setContentDescription("End call");
            if (changed) { toast("Connected"); }
        } else {
            /* starting, connecting: work in progress, say what is happening */
            callBtn.setEnabled(false);
            callBtn.setText("Connecting");
            callBtn.setContentDescription("Connecting");
        }
    }

    private void pollOnce() {
        if (web == null) { return; }
        web.evaluateJavascript("window.randCallApi && window.randCallApi.snapshot ? window.randCallApi.snapshot() : ''",
            new android.webkit.ValueCallback<String>() {
                public void onReceiveValue(String value) {
                    applySnapshot(value);
                }
            });
    }

    private void applySnapshot(String raw) {
        if (raw == null) { return; }
        String v = raw.trim();
        if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
            v = v.substring(1, v.length() - 1).replace("\\\"", "\"");
        }
        String[] parts = v.split("\\|", -1);
        if (parts.length < 2) { return; }
        setState(parts[0]);
        try {
            int n = Integer.parseInt(parts[1].trim());
            if (n != online) {
                online = n;
                if (n == 1) { onlineTitle.setText("1 person online"); }
                else if (n > 1) { onlineTitle.setText(n + " people online"); }
                else if (n == 0) { onlineTitle.setText("No one online"); }
                else { onlineTitle.setText("Counting people online"); }
            }
        } catch (NumberFormatException ignored) { }
        int ms = -1;
        if (parts.length > 5) {
            try { ms = Integer.parseInt(parts[5].trim()); } catch (NumberFormatException ignored) { }
        }
        boolean inCall = "connected".equals(parts[0]);
        if (inCall && ms >= 0) {
            pingLine.setText("Ping: " + ms + " ms");
            pingLine.setContentDescription("Ping " + ms + " milliseconds");
            pingLine.setVisibility(View.VISIBLE);
        } else {
            pingLine.setText("");
            pingLine.setVisibility(View.GONE);
        }
        String name = parts.length > 2 ? parts[2] : "";
        String source = parts.length > 4 ? parts[4] : "";
        if (name.length() > 0 && !name.equals(shownCountry)) {
            shownCountry = name;
            String from = "connection".equals(source) ? " (from the connection)"
                    : ("their network".equals(source) ? " (from their network)" : "");
            country.setText("Country: " + name + from);
            country.setContentDescription("The other person is in " + name);
            toast("Connected. " + name);
        } else if (name.length() == 0 && "idle".equals(parts[0]) && shownCountry.length() > 0) {
            shownCountry = "";
            country.setText("No one yet");
            country.setContentDescription("No one yet");
        }
    }

    private void askForMicrophone() {
        if (Build.VERSION.SDK_INT >= 23
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQ_MIC);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != REQ_MIC) { return; }
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            toast("Microphone ready");
        } else {
            toast("Microphone refused");
            Button open = makeButton("Open settings");
            open.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", getPackageName(), null)));
                }
            });
            ((LinearLayout) callBtn.getParent()).addView(open, buttonParams());
        }
    }

    /* ---------- invisible engine ---------- */

    private void startWebView() {
        web = new WebView(this);
        web.setFocusable(false);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        web.setVisibility(View.INVISIBLE);
        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot instanceof ViewGroup && ((ViewGroup) contentRoot).getChildCount() > 0) {
            ((ViewGroup) ((ViewGroup) contentRoot).getChildAt(0)).addView(web,
                    new LinearLayout.LayoutParams(1, 1));
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        web.addJavascriptInterface(new Bridge(), "RandCallNative");

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    public void run() {
                        boolean mic = false;
                        for (String r : request.getResources()) {
                            if ("android.webkit.resource.AUDIO_CAPTURE".equals(r)) { mic = true; }
                        }
                        if (mic && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                            request.grant(request.getResources());
                        } else {
                            request.deny();
                            toast("Microphone refused");
                        }
                    }
                });
            }
        });
        web.setWebViewClient(new WebViewClient());

        try {
            server = new LocalServer(getAssets(), "www");
            server.start();
            web.loadUrl("http://127.0.0.1:" + server.getPort() + "/index.html");
        } catch (Exception e) {
            toast("The call engine did not load");
        }
    }

    private void js(String code) {
        if (web != null) { web.evaluateJavascript(code, null); }
    }

    public class Bridge {
        @JavascriptInterface
        public void status(final String text) {
            runOnUiThread(new Runnable() { public void run() { toast(text); } });
        }

        @JavascriptInterface
        public void state(final String s) {
            runOnUiThread(new Runnable() { public void run() { setState(s); } });
        }

        @JavascriptInterface
        public void online(final int n) {
            runOnUiThread(new Runnable() {
                public void run() {
                    online = n;
                    if (n == 1) { onlineTitle.setText("1 person online"); }
                    else if (n > 1) { onlineTitle.setText(n + " people online"); }
                    else if (n == 0) { onlineTitle.setText("No one online"); }
                    else { onlineTitle.setText("Counting people online"); }
                }
            });
        }

        @JavascriptInterface
        public void peerCountry(final String name) {
            runOnUiThread(new Runnable() {
                public void run() {
                    country.setText("Country: " + name);
                    country.setContentDescription("The other person is in " + name);
                }
            });
        }
    }

    /* Leaving the screen ends everything. Nothing re-queues by itself. */
    @Override
    protected void onStop() {
        super.onStop();
        /* Leaving the screen, however it happens, ends the search or the call. */
        endEverything();
    }

    @Override
    protected void onDestroy() {
        endEverything();
        if (web != null) { web.destroy(); web = null; }
        if (server != null) { server.stop(); server = null; }
        super.onDestroy();
    }

    private void endEverything() {
        ui.removeCallbacks(poll);
        js("window.randCallApi && window.randCallApi.hangup()");
        setState("idle");
        country.setText("No one yet");
    }
}
