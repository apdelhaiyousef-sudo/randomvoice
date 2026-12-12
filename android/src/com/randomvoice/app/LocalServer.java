package com.randomvoice.app;

import android.content.res.AssetManager;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;

/** Serves the bundled page to the WebView over 127.0.0.1. */
public class LocalServer implements Runnable {

    private final AssetManager assets;
    private final String root;
    private ServerSocket socket;
    private Thread thread;
    private volatile boolean running;

    public LocalServer(AssetManager assets, String root) {
        this.assets = assets;
        this.root = root;
    }

    public void start() throws IOException {
        socket = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
        running = true;
        thread = new Thread(this, "random-voice-assets");
        thread.setDaemon(true);
        thread.start();
    }

    public int getPort() {
        return socket == null ? 0 : socket.getLocalPort();
    }

    public void stop() {
        running = false;
        try {
            if (socket != null) {
                socket.close();
            }
        } catch (IOException ignored) {
        }
    }

    @Override
    public void run() {
        while (running) {
            Socket client = null;
            try {
                client = socket.accept();
                handle(client);
            } catch (IOException e) {
                if (!running) {
                    return;
                }
            } catch (RuntimeException e) {
                // keep serving
            } finally {
                if (client != null) {
                    try {
                        client.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        }
    }

    private void handle(Socket client) throws IOException {
        BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream(), "UTF-8"));
        String requestLine = in.readLine();
        if (requestLine == null) {
            return;
        }
        String[] parts = requestLine.split(" ");
        String path = parts.length >= 2 ? parts[1] : "/index.html";
        int q = path.indexOf('?');
        if (q >= 0) {
            path = path.substring(0, q);
        }
        if (path.equals("/")) {
            path = "/index.html";
        }
        if (path.contains("..")) {
            respond(client, 403, "text/plain; charset=utf-8", "no".getBytes("UTF-8"));
            return;
        }

        byte[] body;
        try {
            InputStream is = assets.open(root + path);
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = is.read(chunk)) > 0) {
                buffer.write(chunk, 0, n);
            }
            is.close();
            body = buffer.toByteArray();
        } catch (IOException e) {
            respond(client, 404, "text/plain; charset=utf-8", "not found".getBytes("UTF-8"));
            return;
        }
        respond(client, 200, mime(path), body);
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) {
            return "text/html; charset=utf-8";
        }
        if (path.endsWith(".js")) {
            return "application/javascript; charset=utf-8";
        }
        if (path.endsWith(".css")) {
            return "text/css; charset=utf-8";
        }
        if (path.endsWith(".png")) {
            return "image/png";
        }
        return "application/octet-stream";
    }

    private static void respond(Socket client, int code, String type, byte[] body) throws IOException {
        OutputStream out = client.getOutputStream();
        String head = "HTTP/1.1 " + code + (code == 200 ? " OK" : " Error") + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes("UTF-8"));
        out.write(body);
        out.flush();
    }
}
