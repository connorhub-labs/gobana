package com.gobana.app;

import android.content.Intent;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * Gobana's network for the core (see src/connornet.ts): HTTP with no cookie jar (the core keeps its own cookies),
 * WebSockets with any headers and binary frames, and raw TCP / TLS sockets. Bytes cross the bridge as base64.
 */
@CapacitorPlugin(name = "ConnorNet")
public class ConnorNetPlugin extends Plugin {
    private final OkHttpClient http = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(0, TimeUnit.SECONDS).build();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final AtomicInteger seq = new AtomicInteger();
    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();
    private final Map<String, Socket> tcp = new ConcurrentHashMap<>();

    private static String b64(byte[] b, int n) { return Base64.encodeToString(b, 0, n, Base64.NO_WRAP); }

    private void event(String kind, String id, String type, String key, String value) {
        JSObject e = new JSObject();
        e.put("id", id);
        e.put("type", type);
        if (key != null) e.put(key, value);
        notifyListeners(kind, e);
    }

    private static Request.Builder withHeaders(Request.Builder rb, JSObject headers) {
        if (headers == null) return rb;
        Iterator<String> keys = headers.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            rb.header(k, headers.optString(k, ""));
        }
        return rb;
    }

    @PluginMethod
    public void httpRequest(final PluginCall call) {
        String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        String url = call.getString("url");
        String body = call.getString("body");
        int timeout = call.getInt("timeoutMs", 20000);
        JSObject headers = call.getObject("headers", new JSObject());
        RequestBody rbody = null;
        if (body != null || method.equals("POST") || method.equals("PUT") || method.equals("PATCH")) {
            String ct = headers.optString("Content-Type", headers.optString("content-type", "text/plain; charset=utf-8"));
            rbody = RequestBody.create(body == null ? "" : body, MediaType.parse(ct));
        }
        Request req;
        try {
            req = withHeaders(new Request.Builder().url(url), headers).method(method, rbody).build();
        } catch (Exception e) {
            call.reject("bad request: " + e.getMessage());
            return;
        }
        OkHttpClient c = http.newBuilder().callTimeout(timeout, TimeUnit.MILLISECONDS).readTimeout(timeout, TimeUnit.MILLISECONDS).build();
        c.newCall(req).enqueue(new Callback() {
            @Override public void onFailure(Call c, IOException e) { call.reject(e.getClass().getSimpleName() + ": " + e.getMessage()); }
            @Override public void onResponse(Call c, Response r) {
                try {
                    JSObject out = new JSObject();
                    out.put("status", r.code());
                    out.put("url", r.request().url().toString());
                    JSObject h = new JSObject();
                    com.getcapacitor.JSArray cookies = new com.getcapacitor.JSArray();
                    Headers hs = r.headers();
                    for (int i = 0; i < hs.size(); i++) {
                        String n = hs.name(i).toLowerCase(Locale.ROOT);
                        if (n.equals("set-cookie")) { cookies.put(hs.value(i)); continue; }
                        h.put(n, h.has(n) ? h.getString(n) + ", " + hs.value(i) : hs.value(i));
                    }
                    out.put("headers", h);
                    out.put("setCookies", cookies);
                    out.put("text", r.body() != null ? r.body().string() : "");
                    call.resolve(out);
                } catch (Exception e) {
                    call.reject("reading the answer: " + e.getMessage());
                } finally {
                    r.close();
                }
            }
        });
    }

    @PluginMethod
    public void wsConnect(final PluginCall call) {
        final String id = "w" + seq.incrementAndGet();
        Request req;
        try {
            req = withHeaders(new Request.Builder().url(call.getString("url")), call.getObject("headers", new JSObject())).build();
        } catch (Exception e) {
            call.reject("bad address: " + e.getMessage());
            return;
        }
        final boolean[] opened = {false};
        // (the time limit is for the server's answer to the connection request; an open connection may be silent)
        final int timeout = call.getInt("timeoutMs", 20000);
        WebSocket ws = http.newBuilder().connectTimeout(timeout, TimeUnit.MILLISECONDS).readTimeout(timeout, TimeUnit.MILLISECONDS).build().newWebSocket(req, new WebSocketListener() {
            @Override public void onOpen(WebSocket w, Response r) {
                opened[0] = true;
                JSObject out = new JSObject();
                out.put("id", id);
                call.resolve(out);
            }
            @Override public void onMessage(WebSocket w, String text) { event("ws", id, "text", "text", text); }
            @Override public void onMessage(WebSocket w, ByteString bytes) { event("ws", id, "binary", "b64", bytes.base64()); }
            @Override public void onClosing(WebSocket w, int code, String reason) { w.close(1000, null); }
            @Override public void onClosed(WebSocket w, int code, String reason) {
                sockets.remove(id);
                event("ws", id, "close", "reason", "closed (" + code + ")");
            }
            @Override public void onFailure(WebSocket w, Throwable t, Response r) {
                sockets.remove(id);
                String why = t.getClass().getSimpleName() + ": " + t.getMessage();
                if (!opened[0]) call.reject(r != null ? "HTTP " + r.code() : why);
                else event("ws", id, "close", "reason", why);
            }
        });
        sockets.put(id, ws);
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        WebSocket w = sockets.get(call.getString("id"));
        if (w == null) { call.reject("closed"); return; }
        String b = call.getString("b64");
        boolean ok = b != null ? w.send(ByteString.of(Base64.decode(b, Base64.DEFAULT))) : w.send(call.getString("text", ""));
        if (ok) call.resolve(); else call.reject("closed");
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        WebSocket w = sockets.remove(call.getString("id"));
        if (w != null) w.close(1000, null);
        call.resolve();
    }

    @PluginMethod
    public void tcpConnect(final PluginCall call) {
        final String host = call.getString("host");
        final int port = call.getInt("port", 0);
        final boolean tls = call.getBoolean("tls", false);
        final int timeout = call.getInt("timeoutMs", 15000);
        final String id = "t" + seq.incrementAndGet();
        pool.execute(() -> {
            final Socket s;
            final Socket raw = new Socket();
            try {
                raw.connect(new InetSocketAddress(host, port), timeout);
                if (tls) {
                    raw.setSoTimeout(timeout);              // a server that takes the connection and then says nothing
                    SSLSocket ss = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, port, true);
                    ss.setSoTimeout(timeout);               // (it may not use the inner one's)
                    ss.startHandshake();
                    ss.setSoTimeout(0);
                    s = ss;
                } else s = raw;
                s.setKeepAlive(true);
            } catch (Exception e) {
                try { raw.close(); } catch (IOException ignored) { }
                call.reject(e.getClass().getSimpleName() + ": " + e.getMessage());
                return;
            }
            tcp.put(id, s);
            JSObject out = new JSObject();
            out.put("id", id);
            call.resolve(out);
            String why = "closed";
            try {
                InputStream in = s.getInputStream();
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) >= 0) if (n > 0) event("tcp", id, "data", "b64", b64(buf, n));
            } catch (IOException e) {
                why = e.getMessage() == null ? "connection lost" : e.getMessage();
            } finally {
                tcp.remove(id);
                try { s.close(); } catch (IOException ignored) { }
                event("tcp", id, "close", "reason", why);
            }
        });
    }

    @PluginMethod
    public void tcpWrite(final PluginCall call) {
        final Socket s = tcp.get(call.getString("id"));
        if (s == null) { call.reject("closed"); return; }
        final byte[] data = Base64.decode(call.getString("b64", ""), Base64.DEFAULT);
        pool.execute(() -> {
            try {
                synchronized (s) { OutputStream o = s.getOutputStream(); o.write(data); o.flush(); }
                call.resolve();
            } catch (IOException e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void tcpClose(PluginCall call) {
        Socket s = tcp.remove(call.getString("id"));
        if (s != null) try { s.close(); } catch (IOException ignored) { }
        call.resolve();
    }

    /** Save a small text file (a game record) where the person picks: Downloads, Drive, any folder (Android's file picker). */
    @PluginMethod
    public void saveFile(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType(call.getString("mime", "application/octet-stream"));
        i.putExtra(Intent.EXTRA_TITLE, call.getString("name", "game.sgf").replaceAll("[^A-Za-z0-9._ -]", "_"));
        startActivityForResult(call, i, "saveFileResult");
    }

    @com.getcapacitor.annotation.ActivityCallback
    private void saveFileResult(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("not saved", "CANCELLED");
            return;
        }
        android.net.Uri uri = result.getData().getData();
        try (OutputStream o = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (o == null) throw new IOException("the folder didn't open");
            o.write(fileBytes(call));
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("couldn't save the file: " + e.getMessage());
        }
    }

    /** A file name Android takes, ending in ext (".png", ".sgf") whatever it was given. */
    static String fileName(String name, String ext) {
        String n = (name == null ? "" : name).replaceAll("[^A-Za-z0-9._ -]", "_").trim();
        if (n.isEmpty() || n.equals(ext)) n = "gobana";
        if (!n.toLowerCase(Locale.ROOT).endsWith(ext)) n = n.replaceAll("\\.+$", "") + ext;
        return n;
    }

    /**
     * Save a file in the background, with no picker and without leaving the app (gobana-reports#35, #37): a picture
     * (image/...) to Pictures/Gobana, anything else (a game record) to Download/Gobana, through MediaStore with its own
     * type, so Files and Photos show it as what it is. Android 8 and 9: the app's own Pictures/Download folder (no
     * permission needed). open: then show it in the app for its type (a picture: the phone's image viewer).
     * Answers {uri, folder, name, opened}; rejects if there's nothing to save or it couldn't be written.
     */
    @PluginMethod
    public void saveToMedia(final PluginCall call) {
        final String mime = call.getString("mime", "application/octet-stream");
        final boolean picture = mime.startsWith("image/");
        final String ext = call.getString("ext", picture ? ".png" : ".sgf");
        final String name = fileName(call.getString("name", ""), ext);
        final boolean open = Boolean.TRUE.equals(call.getBoolean("open", false));
        final byte[] data;
        try { data = fileBytes(call); } catch (Exception e) { call.reject("couldn't read the file: " + e.getMessage()); return; }
        if (data.length == 0) { call.reject("there was nothing to save (the file came out empty)"); return; }
        pool.execute(() -> {
            android.content.Context c = getContext();
            String dirType = picture ? android.os.Environment.DIRECTORY_PICTURES : android.os.Environment.DIRECTORY_DOWNLOADS;
            String folder = dirType + "/Gobana";
            String shown = name;
            android.net.Uri uri = null;
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentResolver cr = c.getContentResolver();
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name);
                    v.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime);
                    v.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, folder);
                    v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1);
                    android.net.Uri where = picture
                            ? android.provider.MediaStore.Images.Media.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY)
                            : android.provider.MediaStore.Downloads.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    uri = cr.insert(where, v);
                    if (uri == null) throw new IOException("Android didn't make the file");
                    try (OutputStream o = cr.openOutputStream(uri, "w")) {
                        if (o == null) throw new IOException("the file didn't open");
                        o.write(data);
                    }
                    v.clear();
                    v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0);
                    cr.update(uri, v, null, null);
                    // the name it got (with a file of that name there already, Android makes it "name (1).png")
                    try (android.database.Cursor q = cr.query(uri, new String[]{android.provider.MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                        if (q != null && q.moveToFirst() && q.getString(0) != null) shown = q.getString(0);
                    }
                } else {
                    java.io.File dir = new java.io.File(c.getExternalFilesDir(dirType), "Gobana");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("the folder couldn't be made");
                    java.io.File f = new java.io.File(dir, name);
                    try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(data); }
                    uri = androidx.core.content.FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", f);
                    folder = dir.getAbsolutePath();
                }
            } catch (Exception e) {
                if (uri != null && Build.VERSION.SDK_INT >= 29) try { c.getContentResolver().delete(uri, null, null); } catch (Exception ignored) { }
                call.reject("couldn't save the file: " + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
                return;
            }
            boolean opened = false;
            if (open) {
                try {
                    Intent view = new Intent(Intent.ACTION_VIEW);
                    view.setDataAndType(uri, mime);
                    view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    c.startActivity(view);
                    opened = true;
                } catch (Exception ignored) { }      // (no app for it: it's saved all the same)
            }
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("folder", folder);
            ret.put("name", shown);
            ret.put("opened", opened);
            call.resolve(ret);
        });
    }

    /** The file's bytes: base64 "b64" (a picture) when given, else the UTF-8 "text" (a game record). */
    private static byte[] fileBytes(PluginCall call) {
        String b = call.getString("b64", null);
        if (b != null && !b.isEmpty()) return android.util.Base64.decode(b, android.util.Base64.DEFAULT);
        return call.getString("text", "").getBytes(java.nio.charset.StandardCharsets.UTF_8);
    }

    private android.speech.tts.TextToSpeech tts;
    private boolean ttsReady;

    /** Say a short phrase (the byo-yomi countdown) with the phone's own text-to-speech. */
    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text.isEmpty() || text.length() > 200) { call.resolve(); return; }
        if (tts == null) {
            tts = new android.speech.tts.TextToSpeech(getContext(), status -> {
                ttsReady = status == android.speech.tts.TextToSpeech.SUCCESS;
                if (ttsReady) tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, "cg");
            });
        } else if (ttsReady) {
            tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, "cg");
        }
        call.resolve();
    }

    /** One line of Gobana's own log to logcat, tag "Gobana" (`adb logcat -s Gobana`): release builds don't pass
     *  the WebView's console on, so this is how the app's log is read on a phone. Long lines go in pieces. */
    @PluginMethod
    public void log(PluginCall call) {
        String level = call.getString("level", "INFO");
        String text = call.getString("text", "");
        for (int i = 0; i < text.length() || i == 0; i += 3000) {
            String part = text.substring(i, Math.min(text.length(), i + 3000));
            if ("ERROR".equals(level)) android.util.Log.e("Gobana", part);
            else if ("WARNING".equals(level)) android.util.Log.w("Gobana", part);
            else android.util.Log.i("Gobana", part);
            if (text.isEmpty()) break;
        }
        call.resolve();
    }

    /** A short text (a profile code) to Android's share sheet: messages, email, chat apps. */
    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        String subject = call.getString("subject", "");
        try {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_TEXT, text);
            if (!subject.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, subject);
            Intent chooser = Intent.createChooser(send, subject.isEmpty() ? "Send" : subject);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("couldn't share: " + e.getMessage());
        }
    }

    /** Hand a small text file (a game record) to Android's share sheet: Drive, Files, email, a Go app... */
    @PluginMethod
    public void shareFile(PluginCall call) {
        String name = call.getString("name", "game.sgf").replaceAll("[^A-Za-z0-9._ -]", "_");
        String text = call.getString("text", "");
        String mime = call.getString("mime", "application/x-go-sgf");
        try {
            java.io.File dir = new java.io.File(getContext().getCacheDir(), "share");
            dir.mkdirs();
            java.io.File f = new java.io.File(dir, name);
            try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(fileBytes(call)); }
            android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, name);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Save or send " + name);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("couldn't share the file: " + e.getMessage());
        }
    }

    // ---------- Share → Gobana: something another app shared (a profile message, or a file with it in) ----------
    private Intent shared;

    private static boolean isShare(Intent i) { return i != null && Intent.ACTION_SEND.equals(i.getAction()); }

    // a "your move" notification that was tapped: the game to open
    static final String OPEN_EXTRA = "com.gobana.app.OPEN_GAME";
    private String opening;

    private void takeOpenExtra(Intent i) {
        if (i == null || i.getStringExtra(OPEN_EXTRA) == null) return;
        opening = i.getStringExtra(OPEN_EXTRA);
        i.removeExtra(OPEN_EXTRA);              // (not again when the activity is re-created)
    }

    // ---------- Open with → Gobana: a .sgf game record (content:// or file://), shown in Study (gobana-reports#36) ----------
    private Intent viewing;

    private static boolean isSgfView(Intent i) {
        if (i == null || !Intent.ACTION_VIEW.equals(i.getAction()) || i.getData() == null) return false;
        String s = i.getData().getScheme();
        return "content".equals(s) || "file".equals(s);
    }

    /** The game record that was opened with Gobana, once: {b64 (its bytes: the page finds the encoding), name}, {error} if it couldn't be read, {} if none. */
    @PluginMethod
    public void takeSgf(final PluginCall call) {
        final Intent i = viewing;
        viewing = null;
        if (i == null) { call.resolve(new JSObject()); return; }
        if (getActivity() != null && getActivity().getIntent() == i) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        pool.execute(() -> {
            JSObject out = new JSObject();
            android.net.Uri uri = i.getData();
            String name = uri.getLastPathSegment();
            if ("content".equals(uri.getScheme())) {
                try (android.database.Cursor q = getContext().getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                    if (q != null && q.moveToFirst() && q.getString(0) != null) name = q.getString(0);
                } catch (Exception ignored) { }
            }
            try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                if (in == null) throw new IOException("the file didn't open");
                java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    b.write(buf, 0, n);
                    if (b.size() > 2000000) throw new IOException("that file is too big for a game record");
                }
                out.put("b64", Base64.encodeToString(b.toByteArray(), Base64.NO_WRAP));
                out.put("name", name == null ? "game.sgf" : name);
            } catch (Exception e) {
                out.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
            call.resolve(out);
        });
    }

    @Override
    public void load() {
        Intent first = getActivity() != null ? getActivity().getIntent() : null;
        // (opened again from the recent apps: Android hands over what Gobana was once started with, which was seen to then)
        if (first == null || (first.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (isShare(first)) shared = first;
        if (isSgfView(first)) viewing = first;
        takeOpenExtra(first);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && intent.getStringExtra(OPEN_EXTRA) != null) {
            takeOpenExtra(intent);
            notifyListeners("openGame", new JSObject(), true);
            return;
        }
        if (isSgfView(intent)) {
            viewing = intent;
            notifyListeners("sgf", new JSObject(), true);
            return;
        }
        if (!isShare(intent)) return;
        shared = intent;
        notifyListeners("shared", new JSObject(), true);
    }

    /** What was shared, once: {text} (with file: true if it came as a file), {error} if it couldn't be read, {} if nothing. */
    @PluginMethod
    public void takeShared(final PluginCall call) {
        final Intent i = shared;
        shared = null;
        if (i == null) { call.resolve(new JSObject()); return; }
        if (getActivity() != null && getActivity().getIntent() == i) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        pool.execute(() -> {
            JSObject out = new JSObject();
            CharSequence text = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            @SuppressWarnings("deprecation") android.net.Uri uri = i.getParcelableExtra(Intent.EXTRA_STREAM);
            if (text != null && text.length() > 0) {
                out.put("text", text.toString());
            } else if (uri != null) {
                try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                    if (in == null) throw new IOException("the file didn't open");
                    java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) >= 0) {
                        b.write(buf, 0, n);
                        if (b.size() > 1000000) throw new IOException("it's too big to be a Gobana profile");
                    }
                    out.put("text", new String(b.toByteArray(), java.nio.charset.StandardCharsets.UTF_8));
                    out.put("file", true);
                } catch (Exception e) {
                    out.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                }
            } else {
                out.put("error", "there was nothing in it");
            }
            call.resolve(out);
        });
    }

    // ---------- Wi-Fi lobbies: a TCP listener and a broadcast UDP socket (the core speaks the protocol) ----------
    private final Map<String, java.net.ServerSocket> listeners = new ConcurrentHashMap<>();
    private final Map<String, Socket> accepted = new ConcurrentHashMap<>();
    private final Map<String, java.net.DatagramSocket> udps = new ConcurrentHashMap<>();
    private android.net.wifi.WifiManager.MulticastLock multicast;

    private static boolean homeAddress(java.net.InetAddress a) {
        return a instanceof java.net.Inet4Address && (a.isSiteLocalAddress() || a.isLinkLocalAddress());
    }

    private void lanEvent(JSObject e) { notifyListeners("lan", e); }

    @PluginMethod
    public void lanAddress(PluginCall call) {
        // a VPN's address or mobile data's only when there's no other: nobody at home can reach it
        String best = null, tunnel = null;
        boolean wifi = false;
        try {
            for (java.net.NetworkInterface ni : java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (java.net.InetAddress a : java.util.Collections.list(ni.getInetAddresses()))
                    if (a instanceof java.net.Inet4Address && a.isSiteLocalAddress()) {
                        String h = a.getHostAddress();
                        String n = ni.getName();
                        boolean w = n.startsWith("wlan") || n.startsWith("swlan") || n.startsWith("ap") || n.startsWith("eth");
                        if (ni.isPointToPoint() || n.startsWith("tun") || n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("pdp")) tunnel = h;
                        else if (best == null || (w && !wifi) || (w == wifi && h.startsWith("192.168."))) { best = h; wifi = w; }
                    }
            }
        } catch (Exception ignored) { }
        JSObject ret = new JSObject();
        ret.put("ip", best != null ? best : tunnel);
        call.resolve(ret);
    }

    /** Listen for lobby members and opponents. Connections from outside the home network are dropped. */
    @PluginMethod
    public void lanListen(PluginCall call) {
        try {
            final java.net.ServerSocket server = new java.net.ServerSocket(call.getInt("port", 0));
            final String id = "l" + seq.incrementAndGet();
            listeners.put(id, server);
            pool.execute(() -> {
                try {
                    while (!server.isClosed()) {
                        Socket s = server.accept();
                        if (!homeAddress(s.getInetAddress())) { s.close(); continue; }
                        s.setTcpNoDelay(true);
                        String sid = "t" + seq.incrementAndGet();
                        accepted.put(sid, s);
                        JSObject e = new JSObject();
                        e.put("type", "accept"); e.put("listener", id); e.put("id", sid); e.put("from", s.getInetAddress().getHostAddress());
                        lanEvent(e);
                    }
                } catch (Exception ignored) { }
            });
            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("port", server.getLocalPort());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("couldn't listen: " + e.getMessage());
        }
    }

    /** Start reading an accepted connection once the page side is ready for its data (same events as tcpConnect). */
    @PluginMethod
    public void lanRead(PluginCall call) {
        final String id = call.getString("id", "");
        final Socket s = accepted.remove(id);
        if (s == null) { call.reject("gone"); return; }
        tcp.put(id, s);
        call.resolve();
        pool.execute(() -> {
            String why = "closed";
            try {
                InputStream in = s.getInputStream();
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) >= 0) if (n > 0) event("tcp", id, "data", "b64", b64(buf, n));
            } catch (IOException e) {
                why = e.getMessage() == null ? "connection lost" : e.getMessage();
            } finally {
                tcp.remove(id);
                try { s.close(); } catch (IOException ignored) { }
                event("tcp", id, "close", "reason", why);
            }
        });
    }

    @PluginMethod
    public void lanUnlisten(PluginCall call) {
        java.net.ServerSocket s = listeners.remove(call.getString("id", ""));
        try { if (s != null) s.close(); } catch (Exception ignored) { }
        call.resolve();
    }

    @PluginMethod
    public void udpOpen(final PluginCall call) {
        try {
            final java.net.DatagramSocket d = new java.net.DatagramSocket(null);
            d.setReuseAddress(true);
            d.setBroadcast(true);
            d.bind(new InetSocketAddress(call.getInt("port", 37433)));
            final String id = "u" + seq.incrementAndGet();
            udps.put(id, d);
            if (multicast == null) {
                android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager) getContext().getApplicationContext().getSystemService(android.content.Context.WIFI_SERVICE);
                if (wm != null) { multicast = wm.createMulticastLock("gobana-lobbies"); multicast.setReferenceCounted(false); }
            }
            if (multicast != null) multicast.acquire();
            pool.execute(() -> {
                byte[] buf = new byte[2048];
                while (!d.isClosed()) {
                    try {
                        java.net.DatagramPacket p = new java.net.DatagramPacket(buf, buf.length);
                        d.receive(p);
                        if (!homeAddress(p.getAddress())) continue;
                        JSObject e = new JSObject();
                        e.put("type", "udp"); e.put("id", id); e.put("from", p.getAddress().getHostAddress());
                        e.put("text", new String(p.getData(), 0, p.getLength(), java.nio.charset.StandardCharsets.UTF_8));
                        lanEvent(e);
                    } catch (Exception ignored) {
                        // (closed: the loop ends. An error that keeps coming back mustn't keep the phone busy)
                        if (!d.isClosed()) android.os.SystemClock.sleep(200);
                    }
                }
            });
            JSObject ret = new JSObject();
            ret.put("id", id);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("couldn't open the Wi-Fi finder: " + e.getMessage());
        }
    }

    @PluginMethod
    public void udpSend(final PluginCall call) {
        final java.net.DatagramSocket d = udps.get(call.getString("id", ""));
        if (d == null) { call.reject("closed"); return; }
        final String host = call.getString("host", "255.255.255.255");
        final int port = call.getInt("port", 37433);
        final byte[] b = call.getString("text", "").getBytes(java.nio.charset.StandardCharsets.UTF_8);
        pool.execute(() -> {
            try { d.send(new java.net.DatagramPacket(b, b.length, java.net.InetAddress.getByName(host), port)); call.resolve(); }
            catch (Exception e) { call.reject(e.getMessage()); }
        });
    }

    @PluginMethod
    public void udpClose(PluginCall call) {
        java.net.DatagramSocket d = udps.remove(call.getString("id", ""));
        if (d != null) d.close();
        if (udps.isEmpty() && multicast != null && multicast.isHeld()) multicast.release();
        call.resolve();
    }

    // ---------- "your move" notifications: the opponent moved in a game that isn't on screen ----------
    private static final String TURN_CHANNEL = "yourmove";

    /** The page's language ("de", "zh-Hans", …): the notification channels take their names in it (Channels). */
    @PluginMethod
    public void setLanguage(PluginCall call) {
        Channels.setLanguage(getContext(), call.getString("lang", ""));
        call.resolve();
    }

    @PluginMethod
    public void notify(PluginCall call) {
        android.content.Context c = getContext();
        if (Build.VERSION.SDK_INT >= 33 && androidx.core.content.ContextCompat.checkSelfPermission(c, android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            if (getActivity() != null) androidx.core.app.ActivityCompat.requestPermissions(getActivity(), new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 7301);
            call.reject("notifications are off for Gobana", "NO_PERMISSION");
            return;
        }
        android.app.NotificationManager nm = (android.app.NotificationManager) c.getSystemService(android.content.Context.NOTIFICATION_SERVICE);
        Channels.ensure(c, TURN_CHANNEL);
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        int id = call.getInt("id", 1);
        if (open != null) {
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            // tapping it opens that game (gobana-reports#31): "server/gameid", handed to the page by takeOpen
            String game = call.getString("open", null);
            if (game != null && !game.isEmpty()) open.putExtra(OPEN_EXTRA, game);
        }
        android.app.PendingIntent pi = android.app.PendingIntent.getActivity(c, id, open, android.app.PendingIntent.FLAG_IMMUTABLE | android.app.PendingIntent.FLAG_UPDATE_CURRENT);
        android.app.Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new android.app.Notification.Builder(c, TURN_CHANNEL) : new android.app.Notification.Builder(c);
        b.setSmallIcon(c.getApplicationInfo().icon).setContentTitle(call.getString("title", "Your move"))
                .setContentText(call.getString("text", "")).setAutoCancel(true).setOnlyAlertOnce(true).setContentIntent(pi);
        nm.notify("turn", id, b.build());
        call.resolve();
    }

    /** Can Gobana post notifications? With ask: true and not yet allowed, Android's own question is shown (Android 13+;
     *  it shows nothing if the person has already said no twice: then it's only in the app's settings). */
    @PluginMethod
    public void notifyPermission(PluginCall call) {
        android.content.Context c = getContext();
        boolean ok = Build.VERSION.SDK_INT < 33 || androidx.core.content.ContextCompat.checkSelfPermission(c, android.Manifest.permission.POST_NOTIFICATIONS)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (ok) {
            android.app.NotificationManager nm = (android.app.NotificationManager) c.getSystemService(android.content.Context.NOTIFICATION_SERVICE);
            ok = nm == null || nm.areNotificationsEnabled();
        }
        if (!ok && call.getBoolean("ask", false) && Build.VERSION.SDK_INT >= 33 && getActivity() != null)
            androidx.core.app.ActivityCompat.requestPermissions(getActivity(), new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 7301);
        JSObject r = new JSObject();
        r.put("granted", ok);
        call.resolve(r);
    }

    /** The game a tapped "your move" notification is for ("server/gameid"), once; {} if none. An "openGame" event says
     *  one was tapped while the app was running. */
    @PluginMethod
    public void takeOpen(PluginCall call) {
        JSObject r = new JSObject();
        if (opening != null) r.put("open", opening);
        opening = null;
        call.resolve(r);
    }

    /** Take back a "your move" notification (the game was opened, the move was made, or the game ended). */
    @PluginMethod
    public void cancelNotify(PluginCall call) {
        android.app.NotificationManager nm = (android.app.NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel("turn", call.getInt("id", 1));
        call.resolve();
    }

    /** What the "Your move" check has now: {checks, known} (a server that isn't signed in just now keeps its own). */
    @PluginMethod
    public void turnSaved(PluginCall call) { call.resolve(TurnCheckWorker.saved(getContext())); }

    /** gobana-reports#45: the "Your move" check with Gobana closed: {on, checks, title, against, known} (TurnCheckWorker). */
    @PluginMethod
    public void turnWatch(PluginCall call) {
        try {
            TurnCheckWorker.configure(getContext(), new org.json.JSONObject(call.getData().toString()));
            call.resolve();
        } catch (Exception e) {
            call.reject("couldn't set up the background check: " + e.getMessage());
        }
    }

    /** The window that last asked to keep running: an older one that goes only now leaves the newer one's notice alone. */
    private static ConnorNetPlugin keeper = null;

    /** Gobana was closed (Back, or swiped away): its connections and the "keeping your games connected" notice go too. */
    @Override
    protected void handleOnDestroy() {
        if (keeper == null || keeper == this) { KeepAliveService.stop(getContext()); keeper = null; }
        if (multicast != null && multicast.isHeld()) multicast.release();
        for (WebSocket w : sockets.values()) w.cancel();
        for (Socket s : tcp.values()) try { s.close(); } catch (IOException ignored) { }
        for (java.net.ServerSocket s : listeners.values()) try { s.close(); } catch (IOException ignored) { }
        for (java.net.DatagramSocket d : udps.values()) d.close();
        sockets.clear(); tcp.clear(); listeners.clear(); udps.clear();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void keepAlive(PluginCall call) {
        keeper = this;
        if (call.getBoolean("on", false)) {
            try {
                KeepAliveService.start(getContext());
            } catch (Exception e) {
                call.reject("couldn't keep running in the background: " + e.getMessage());
                return;
            }
        } else KeepAliveService.stop(getContext());
        call.resolve();
    }
}
