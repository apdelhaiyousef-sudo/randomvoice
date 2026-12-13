package com.randomvoice.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * The whole screen is: one title line with how many people are online, one line
 * with the country of the person you are talking to, and two buttons, Call and
 * Mute. During a call the Call button becomes End call and a Chat button
 * appears; the chat is its own screen that returns to the call. Messages are
 * short toasts. Leaving the app ends the search or the call.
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
    private Button chatBtn;

    private FrameLayout root;
    private LinearLayout callView;
    private LinearLayout chatView;
    private LinearLayout chatList;
    private EditText chatInput;
    private ScrollView chatScroll;
    private boolean inChatView = false;
    private boolean chatReadyNow = false;

    private Button addFriendBtn;
    private Button friendsBtn;
    private LinearLayout friendsView;
    private LinearLayout friendsList;
    private LinearLayout friendDetailView;
    private TextView detailName;
    private TextView detailStatus;
    private String detailFriend = "";
    private boolean inFriendsView = false;
    private String username = "";
    private final java.util.LinkedHashMap<String, String> friends =
            new java.util.LinkedHashMap<String, String>();
    private final java.util.HashSet<String> onlineFriends = new java.util.HashSet<String>();
    private final java.util.HashMap<String, Long> lastSeen = new java.util.HashMap<String, Long>();
    private int shownMessages = 0;

    private boolean muted = false;
    private int online = -1;
    private String callState = "idle";
    private String shownCountry = "";
    private String lastToast = "";
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable poll = new Runnable() {
        public void run() {
            pollOnce();
            if ("connected".equals(callState)) { pollChat(); }
            ui.postDelayed(this, 500);
        }
    };

    private static final int REQ_MIC = 1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        loadIdentity();
        buildScreen();
        startWebView();
        askForMicrophone();
        ui.postDelayed(poll, 700);
    }

    /* ---------- identity and friends on this phone ---------- */

    private static final String[] ADJECTIVES = {
        "Bright", "Calm", "Clever", "Cool", "Brave", "Kind", "Swift", "Quiet",
        "Happy", "Lucky", "Sunny", "Bold", "Gentle", "Merry", "Noble", "Proud",
        "Rapid", "Silent", "Smart", "Warm", "Wise", "Young", "Fresh", "Golden"
    };
    private static final String[] NOUNS = {
        "Otter", "Falcon", "River", "Maple", "Tiger", "Cloud", "Stone", "Sparrow",
        "Dolphin", "Cedar", "Lion", "Moon", "Star", "Wave", "Fox", "Eagle",
        "Panda", "Willow", "Comet", "Harbor", "Meadow", "Pine", "Raven", "Sky"
    };

    private SharedPreferences prefs() { return getSharedPreferences("randvoice", MODE_PRIVATE); }

    private void loadIdentity() {
        username = prefs().getString("username", "");
        if (username == null || username.length() == 0) {
            java.util.Random r = new java.util.Random();
            username = ADJECTIVES[r.nextInt(ADJECTIVES.length)] + NOUNS[r.nextInt(NOUNS.length)];
            prefs().edit().putString("username", username).apply();
        }
        lastSeen.clear();
        try {
            org.json.JSONObject seen = new org.json.JSONObject(prefs().getString("lastseen", "{}"));
            java.util.Iterator<String> keys = seen.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                lastSeen.put(k, seen.optLong(k, 0L));
            }
        } catch (Exception ignored) { }

        friends.clear();
        String json = prefs().getString("friends", "[]");
        try {
            org.json.JSONArray arr = new org.json.JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                org.json.JSONObject o = arr.optJSONObject(i);
                if (o == null) { continue; }
                String n = o.optString("name", "");
                String sec = o.optString("secret", "");
                if (n.length() > 0 && sec.length() > 0) { friends.put(n, sec); }
            }
        } catch (Exception e) { /* a broken file just means no friends */ }
    }

    private void saveFriends() {
        prefs().edit().putString("friends", friendsJsonForEngine()).apply();
        pushFriendsToEngine();
    }

    private String friendsJsonForEngine() {
        org.json.JSONArray arr = new org.json.JSONArray();
        for (java.util.Map.Entry<String, String> e : friends.entrySet()) {
            org.json.JSONObject o = new org.json.JSONObject();
            try {
                o.put("name", e.getKey());
                o.put("secret", e.getValue());
            } catch (Exception ignored) { }
            arr.put(o);
        }
        return arr.toString();
    }

    private void saveLastSeen() {
        org.json.JSONObject seen = new org.json.JSONObject();
        for (java.util.Map.Entry<String, Long> e : lastSeen.entrySet()) {
            try { seen.put(e.getKey(), e.getValue()); } catch (Exception ignored) { }
        }
        prefs().edit().putString("lastseen", seen.toString()).apply();
    }

    /* Plain words for TalkBack, no raw timestamps. */
    private String seenWords(String name) {
        if (onlineFriends.contains(name)) { return "Online now."; }
        Long t = lastSeen.get(name);
        if (t == null || t == 0L) { return "Not seen in the app yet."; }
        long mins = (System.currentTimeMillis() - t) / 60000L;
        if (mins < 1) { return "Last seen just now."; }
        if (mins < 60) { return "Last seen " + mins + (mins == 1 ? " minute ago." : " minutes ago."); }
        long hours = mins / 60;
        if (hours < 24) { return "Last seen " + hours + (hours == 1 ? " hour ago." : " hours ago."); }
        long days = hours / 24;
        return "Last seen " + days + (days == 1 ? " day ago." : " days ago.");
    }

    private void pushFriendsToEngine() {
        if (web == null) { return; }
        js("window.randCallApi && window.randCallApi.setFriends(" + quote(friendsJsonForEngine()) + ")");
    }

    /* ---------- screen ---------- */

    private void buildScreen() {
        /* Both screens live inside one frame that stays put. Swapping the
           activity's content view would detach the invisible WebView and stop
           the call, so the chat screen is shown and hidden instead. */
        root = new FrameLayout(this);

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(48, 72, 48, 48);
        callView = column;

        pingLine = new TextView(this);
        pingLine.setTextSize(20);
        pingLine.setText("");
        pingLine.setFocusable(true);
        pingLine.setVisibility(View.GONE);
        column.addView(pingLine, matchWrap());

        onlineTitle = new TextView(this);
        onlineTitle.setTextSize(24);
        onlineTitle.setText("Counting people online");
        onlineTitle.setFocusable(true);
        column.addView(onlineTitle, matchWrap());

        country = new TextView(this);
        country.setTextSize(22);
        country.setText("No one yet");
        country.setPadding(0, 28, 0, 48);
        country.setFocusable(true);
        column.addView(country, matchWrap());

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
        column.addView(callBtn, buttonParams());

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
        column.addView(muteBtn, buttonParams());

        chatBtn = makeButton("Chat");
        chatBtn.setVisibility(View.GONE);
        chatBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { showChat(true); }
        });
        column.addView(chatBtn, buttonParams());

        addFriendBtn = makeButton("Add friend");
        addFriendBtn.setVisibility(View.GONE);
        addFriendBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if (!chatReadyNow) { toast("Wait until the call is connected"); return; }
                jsWithResult("window.randCallApi && window.randCallApi.friendRequest()", new Result() {
                    public void got(String status) {
                        if ("sent".equals(status)) { toast("Friend request sent"); }
                        else if ("already".equals(status)) { toast("Already in your friends"); }
                        else if ("pending".equals(status)) { toast("A request is already waiting"); }
                        else if ("notready".equals(status)) { toast("Wait a moment, then try again"); }
                        else { toast("The request could not be sent"); }
                    }
                });
            }
        });
        column.addView(addFriendBtn, buttonParams());

        friendsBtn = makeButton("Friends");
        friendsBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { showFriends(true); }
        });
        column.addView(friendsBtn, buttonParams());

        root.addView(column, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        buildChatView();
        buildFriendsView();
        buildFriendDetailView();
        setContentView(root);
    }

    /* ---------- chat screen ---------- */

    private void buildChatView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(48, 72, 48, 48);
        root.setBackgroundColor(0xFFFFFFFF);
        root.setVisibility(View.GONE);

        TextView title = new TextView(this);
        title.setTextSize(24);
        title.setText("Chat");
        title.setFocusable(true);
        root.addView(title, matchWrap());

        chatScroll = new ScrollView(this);
        chatList = new LinearLayout(this);
        chatList.setOrientation(LinearLayout.VERTICAL);
        chatScroll.addView(chatList, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams scrollParams = matchWrap();
        scrollParams.weight = 1;
        scrollParams.topMargin = 24;
        root.addView(chatScroll, scrollParams);

        chatInput = new EditText(this);
        chatInput.setHint("Type a message");
        chatInput.setContentDescription("Message");
        chatInput.setTextSize(20);
        chatInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        chatInput.setImeOptions(EditorInfo.IME_ACTION_SEND);
        chatInput.setSingleLine(true);
        chatInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            public boolean onEditorAction(TextView v, int action, android.view.KeyEvent event) {
                if (action == EditorInfo.IME_ACTION_SEND) { sendChatFromInput(); return true; }
                return false;
            }
        });
        LinearLayout.LayoutParams inputParams = matchWrap();
        inputParams.topMargin = 24;
        root.addView(chatInput, inputParams);

        Button send = makeButton("Send");
        send.setContentDescription("Send message");
        send.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { sendChatFromInput(); }
        });
        root.addView(send, buttonParams());

        Button back = makeButton("Back to call");
        back.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { showChat(false); }
        });
        root.addView(back, buttonParams());

        chatView = root;
        this.root.addView(chatView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    /* ---------- friends screen ---------- */

    private void buildFriendsView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(48, 72, 48, 48);
        root.setBackgroundColor(0xFFFFFFFF);
        root.setVisibility(View.GONE);

        TextView title = new TextView(this);
        title.setTextSize(24);
        title.setText("Friends");
        title.setFocusable(true);
        root.addView(title, matchWrap());

        TextView yourName = new TextView(this);
        yourName.setTextSize(18);
        yourName.setText("Your name: " + username);
        yourName.setFocusable(true);
        yourName.setPadding(0, 12, 0, 24);
        root.addView(yourName, matchWrap());

        ScrollView scroll = new ScrollView(this);
        friendsList = new LinearLayout(this);
        friendsList.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(friendsList, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams scrollParams = matchWrap();
        scrollParams.weight = 1;
        root.addView(scroll, scrollParams);

        Button back = makeButton("Back");
        back.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { showFriends(false); }
        });
        root.addView(back, buttonParams());

        friendsView = root;
        this.root.addView(friendsView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showFriends(boolean open) {
        if (open && !"idle".equals(callState)) { return; }
        inFriendsView = open;
        if (open) { renderFriends(); }
        friendsView.setVisibility(open ? View.VISIBLE : View.GONE);
        callView.setVisibility(open ? View.GONE : View.VISIBLE);
    }

    /* One row per friend: the name (press to remove) and a Call button. */
    private void renderFriends() {
        if (friendsList == null) { return; }
        friendsList.removeAllViews();
        if (friends.isEmpty()) {
            TextView empty = new TextView(this);
            empty.setText("No friends yet. Press Add friend while you are in a call.");
            empty.setTextSize(18);
            empty.setFocusable(true);
            friendsList.addView(empty, matchWrap());
            return;
        }
        for (final String name : friends.keySet()) {
            boolean on = onlineFriends.contains(name);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);

            TextView label = new TextView(this);
            label.setText(name + (on ? ", online" : ", offline"));
            label.setTextSize(20);
            label.setPadding(0, 24, 0, 24);
            label.setFocusable(true);
            label.setContentDescription(name + (on ? ", online. Open details." : ", offline. Open details."));
            label.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) { showFriendDetail(name); }
            });
            row.addView(label, new LinearLayout.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            Button call = makeButton("Call");
            call.setTextSize(18);
            call.setContentDescription("Call " + name);
            call.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    if (!onlineFriends.contains(name)) { toast(name + " is not in the app right now"); return; }
                    showFriends(false);
                    js("window.randCallApi && window.randCallApi.callFriend(" + quote(name) + ")");
                }
            });
            row.addView(call, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            friendsList.addView(row, matchWrap());
        }
    }

    /* One friend: who they are, when they were last in the app, and the way
       out. Removal lives here, not on the list. */
    private void buildFriendDetailView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(48, 72, 48, 48);
        root.setBackgroundColor(0xFFFFFFFF);
        root.setVisibility(View.GONE);

        TextView title = new TextView(this);
        title.setTextSize(22);
        title.setText("Friend");
        title.setFocusable(true);
        root.addView(title, matchWrap());

        detailName = new TextView(this);
        detailName.setTextSize(26);
        detailName.setFocusable(true);
        detailName.setPadding(0, 16, 0, 8);
        root.addView(detailName, matchWrap());

        detailStatus = new TextView(this);
        detailStatus.setTextSize(20);
        detailStatus.setFocusable(true);
        detailStatus.setPadding(0, 0, 0, 32);
        root.addView(detailStatus, matchWrap());

        Button call = makeButton("Call");
        call.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                final String name = detailFriend;
                if (!onlineFriends.contains(name)) { toast(name + " is not in the app right now"); return; }
                showFriendDetail(false);
                showFriends(false);
                js("window.randCallApi && window.randCallApi.callFriend(" + quote(name) + ")");
            }
        });
        root.addView(call, buttonParams());

        Button remove = makeButton("Remove from friends");
        remove.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                final String name = detailFriend;
                friends.remove(name);
                lastSeen.remove(name);
                saveLastSeen();
                saveFriends();
                showFriendDetail(false);
                renderFriends();
                toast(name + " removed");
            }
        });
        root.addView(remove, buttonParams());

        Button back = makeButton("Back to friends");
        back.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { showFriendDetail(false); }
        });
        root.addView(back, buttonParams());

        friendDetailView = root;
        this.root.addView(friendDetailView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showFriendDetail(boolean open) {
        friendDetailView.setVisibility(open ? View.VISIBLE : View.GONE);
        friendsView.setVisibility(open ? View.GONE : View.VISIBLE);
        if (open) {
            String words = seenWords(detailFriend);
            detailName.setText(detailFriend);
            detailName.setContentDescription("Friend " + detailFriend);
            detailStatus.setText(words);
            detailStatus.setContentDescription(words);
            detailName.requestFocus();
        } else {
            renderFriends();
        }
    }

    private void showFriendDetail(String name) {
        detailFriend = name;
        showFriendDetail(true);
    }

    private void showChat(boolean open) {
        if (open && !"connected".equals(callState)) { return; }
        inChatView = open;
        chatView.setVisibility(open ? View.VISIBLE : View.GONE);
        callView.setVisibility(open ? View.GONE : View.VISIBLE);
        if (open) {
            renderMessages();
            chatInput.requestFocus();
        } else {
            callBtn.requestFocus();
        }
    }

    private void sendChatFromInput() {
        if (chatInput == null) { return; }
        String text = chatInput.getText().toString().trim();
        if (text.length() == 0) { return; }
        if (!chatReadyNow) {
            toast("Chat is still opening");
            return;
        }
        js("window.randCallApi && window.randCallApi.sendChat(" + quote(text) + ")");
        chatInput.setText("");
        chatInput.requestFocus();
    }

    private static String quote(String s) {
        StringBuilder b = new StringBuilder();
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') { b.append('\\').append(c); }
            else if (c < 0x20) { b.append(' '); }
            else { b.append(c); }
        }
        b.append('"');
        return b.toString();
    }

    private void pollChat() {
        if (web == null) { return; }
        web.evaluateJavascript("window.randCallApi && window.randCallApi.chatDump ? window.randCallApi.chatDump() : '[]'",
            new android.webkit.ValueCallback<String>() {
                public void onReceiveValue(String value) { applyMessages(value); }
            });
    }

    private void renderMessages() { applyMessages(lastChatDump); }

    private String lastChatDump = "[]";

    /* The page owns the message list; the screen redraws from it, so a message
     * cannot be lost between the engine and the screen. */
    private void applyMessages(String raw) {
        if (raw == null) { return; }
        lastChatDump = raw;
        String inner;
        try {
            /* evaluateJavascript hands back a JSON string literal, so unwrap it
               first; the inner text is the array of messages. */
            inner = new org.json.JSONArray("[" + raw.trim() + "]").getString(0);
        } catch (Exception e) { return; }
        org.json.JSONArray arr;
        try { arr = new org.json.JSONArray(inner); } catch (Exception e) { return; }
        int n = arr.length();
        if (n < shownMessages) {
            /* the engine started a fresh transcript: start the screen over */
            chatList.removeAllViews();
            shownMessages = 0;
        }
        if (n == shownMessages) { return; }
        boolean newFromThem = false;
        String lastText = "";
        for (int i = shownMessages; i < n; i++) {
            org.json.JSONObject m = arr.optJSONObject(i);
            if (m == null) { continue; }
            String from = m.optString("from", "them");
            String text = m.optString("text", "");
            String who = m.optString("name", "");
            String label = "sys".equals(from) ? text
                    : ("you".equals(from) ? "You: " + text
                    : ((who.length() > 0 ? who : "Them") + ": " + text));
            TextView line = new TextView(this);
            line.setText(label);
            line.setTextSize(20);
            line.setPadding(0, 12, 0, 12);
            line.setFocusable(true);
            line.setContentDescription(label);
            chatList.addView(line, matchWrap());
            if ("them".equals(from)) { newFromThem = true; lastText = text; }
        }
        shownMessages = n;
        chatScroll.post(new Runnable() {
            public void run() { chatScroll.fullScroll(View.FOCUS_DOWN); }
        });
        if (newFromThem) {
            if (inChatView) { chatList.announceForAccessibility("New message. " + lastText); }
            else { toast("New chat message"); }
        }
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
        if (chatBtn != null) {
            chatBtn.setVisibility("connected".equals(s) ? View.VISIBLE : View.GONE);
        }
        if (addFriendBtn != null) {
            addFriendBtn.setVisibility("connected".equals(s) ? View.VISIBLE : View.GONE);
        }
        if (friendsBtn != null) {
            friendsBtn.setVisibility("idle".equals(s) ? View.VISIBLE : View.GONE);
        }
        if ("idle".equals(s) && chatList != null) {
            chatList.removeAllViews();
            shownMessages = 0;
            lastChatDump = "[]";
        }
        if (!"idle".equals(s)) {
            /* a call started while the friends screen was open: show the call */
            if (friendDetailView != null && friendDetailView.getVisibility() == View.VISIBLE) {
                showFriendDetail(false);
            }
            if (inFriendsView) { showFriends(false); }
        }
        if (!"connected".equals(s) && inChatView) {
            /* The call ended while the chat was open: go back to the call
               screen, which is now the idle screen. */
            showChat(false);
            toast("Call ended");
        }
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
                else if (n > 0) { onlineTitle.setText(n + " people online"); }
                else if (n == 0) { onlineTitle.setText("0 people online"); }
                else { onlineTitle.setText("Counting people online"); }
            }
        } catch (NumberFormatException ignored) { }
        int ms = -1;
        if (parts.length > 5) {
            try { ms = Integer.parseInt(parts[5].trim()); } catch (NumberFormatException ignored) { }
        }
        boolean inCall = "connected".equals(parts[0]);
        chatReadyNow = parts.length > 6 && "1".equals(parts[6].trim());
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

    @Override
    public void onBackPressed() {
        if (inChatView) { showChat(false); return; }
        if (friendDetailView != null && friendDetailView.getVisibility() == View.VISIBLE) {
            showFriendDetail(false);
            return;
        }
        if (inFriendsView) { showFriends(false); return; }
        super.onBackPressed();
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
        if (root != null) { root.addView(web, new FrameLayout.LayoutParams(1, 1)); }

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
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                js("window.randCallApi && window.randCallApi.setIdentity(" + quote(username) + ")");
                pushFriendsToEngine();
            }
        });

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

    private interface Result { void got(String value); }

    private void jsWithResult(String code, final Result cb) {
        if (web == null) { return; }
        web.evaluateJavascript(code, new android.webkit.ValueCallback<String>() {
            public void onReceiveValue(String raw) {
                String v = raw == null ? "" : raw.trim();
                if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
                    v = v.substring(1, v.length() - 1);
                }
                if ("null".equals(v)) { v = ""; }
                cb.got(v);
            }
        });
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
        public void friendRequest(final String from) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (from == null || from.length() == 0) { return; }
                    new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Friend request")
                        .setMessage(from + " wants to add you.")
                        .setPositiveButton("Accept", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int which) {
                                jsWithResult("window.randCallApi && window.randCallApi.acceptFriend()",
                                    new Result() {
                                        public void got(String secret) {
                                            if (secret == null || secret.length() < 16) { return; }
                                            friends.put(from, secret);
                                            saveFriends();
                                            js("window.randCallApi && window.randCallApi.resolveFriendRequest(" + quote(from) + ", true)");
                                            toast("Added " + from);
                                        }
                                    });
                            }
                        })
                        .setNegativeButton("Decline", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int which) {
                                js("window.randCallApi && window.randCallApi.resolveFriendRequest(" + quote(from) + ", false)");
                            }
                        })
                        .show();
                }
            });
        }

        @JavascriptInterface
        public void friendDeclined(final String name) {
            runOnUiThread(new Runnable() {
                public void run() { if (name != null && name.length() > 0) { toast(name + " declined"); } }
            });
        }

        @JavascriptInterface
        public void friendAccepted(final String name, final String secret) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (name == null || name.length() == 0 || secret == null || secret.length() < 16) { return; }
                    friends.put(name, secret);
                    saveFriends();
                    toast("Added " + name);
                }
            });
        }

        @JavascriptInterface
        public void friendsOnline(final String json) {
            runOnUiThread(new Runnable() {
                public void run() {
                    onlineFriends.clear();
                    try {
                        org.json.JSONArray arr = new org.json.JSONArray(json == null ? "[]" : json);
                        long now = System.currentTimeMillis();
                        for (int i = 0; i < arr.length(); i++) {
                            String nm = arr.optString(i);
                            onlineFriends.add(nm);
                            lastSeen.put(nm, now);
                        }
                        saveLastSeen();
                    } catch (Exception ignored) { }
                    if (inFriendsView) { renderFriends(); }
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
