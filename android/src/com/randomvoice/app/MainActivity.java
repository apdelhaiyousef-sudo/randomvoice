package com.randomvoice.app;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * One screen: the shared client page, loaded from a loopback server inside the
 * app. Loading it over http://127.0.0.1 keeps the page a secure context, which
 * is what the microphone needs, and keeps it identical to the Windows build.
 */
public class MainActivity extends Activity {

    private WebView web;
    private LocalServer server;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= 23
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, 1);
        }

        web = new WebView(this);
        web.setContentDescription("Random Voice");
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        request.grant(request.getResources());
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
            }
        });
        web.setWebViewClient(new WebViewClient());
        setContentView(web);

        try {
            server = new LocalServer(getAssets(), "www");
            server.start();
            web.loadUrl("http://127.0.0.1:" + server.getPort() + "/index.html");
        } catch (Exception e) {
            web.loadData("<html><body><h1>Random Voice</h1><p>The app could not start: "
                    + e.getMessage() + "</p></body></html>", "text/html", "utf-8");
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == 1 && web != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                web.loadUrl("javascript:document.getElementById('status').textContent='Microphone allowed. Press Call.'");
            } else {
                web.loadUrl("javascript:document.getElementById('status').textContent='The microphone is not allowed. Open Settings, Permissions, Microphone and allow it.'");
            }
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) {
            web.onPause();
            web.pauseTimers();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.resumeTimers();
            web.onResume();
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.loadUrl("javascript:window.dispatchEvent(new Event('pagehide'))");
            web.destroy();
            web = null;
        }
        if (server != null) {
            server.stop();
            server = null;
        }
        super.onDestroy();
    }
}
