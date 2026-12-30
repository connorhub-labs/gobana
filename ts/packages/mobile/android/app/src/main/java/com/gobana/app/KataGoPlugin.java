package com.gobana.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * The computer player on Android (core/src/katago.ts, gobana-reports#52): KataGo, built from source for arm64 with the
 * NDK in CI and shipped in the APK as lib/arm64-v8a/libkatago.so (an executable named like a library, so Android
 * installs it into the app's native library folder, the one place an app may run a program from). Its networks are
 * downloaded into the app's files/katago on first use, checked against their SHA-256, and kept. It talks GTP over
 * the process's stdin/stdout: "line" events for what it says, "exit" when it stops.
 */
@CapacitorPlugin(name = "KataGo")
public class KataGoPlugin extends Plugin {
    private static final Pattern SAFE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]*$");
    private final OkHttpClient http = new OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, Proc> procs = new ConcurrentHashMap<>();
    private final AtomicInteger ids = new AtomicInteger();

    private static final class Proc {
        Process p;
        Writer in;
        final StringBuilder err = new StringBuilder();
    }

    private File program() { return new File(getContext().getApplicationInfo().nativeLibraryDir, "libkatago.so"); }

    private File dir() { File d = new File(getContext().getFilesDir(), "katago"); d.mkdirs(); return d; }

    private static String safe(String n) throws IOException {
        if (n == null || !SAFE.matcher(n).matches() || n.contains("..")) throw new IOException("bad file name " + n);
        return n;
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    /** Whether this build has the engine, and how many threads it may use. */
    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        File f = program();
        r.put("available", f.isFile() && f.canExecute());
        r.put("threads", Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors() / 2)));
        call.resolve(r);
    }

    /** Whether the connection in use is metered (mobile data, or a Wi-Fi the person marked metered): the page asks
     *  before the 99 MB human-style network goes over it. No connection at all counts as not metered (the download
     *  then fails with its own message). */
    @PluginMethod
    public void metered(PluginCall call) {
        boolean metered = false, cellular = false;
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm == null ? null : cm.getActiveNetwork();
            NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
            if (c != null) {
                cellular = c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                metered = cellular || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
            }
        } catch (Exception e) {
            // can't tell: don't ask
        }
        JSObject r = new JSObject();
        r.put("metered", metered);
        r.put("cellular", cellular);
        call.resolve(r);
    }

    @PluginMethod
    public void have(PluginCall call) {
        JSObject r = new JSObject();
        try {
            JSONArray names = call.getArray("names");
            for (int i = 0; i < names.length(); i++) {
                String n = names.getString(i);
                try { r.put(n, new File(dir(), safe(n)).length() > 0); } catch (IOException e) { r.put(n, false); }
            }
            call.resolve(r);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    /** Download a network to files/katago/<name>, checked against its SHA-256, with "progress" events. */
    @PluginMethod
    public void download(final PluginCall call) {
        final String url = call.getString("url", "");
        final String want = call.getString("sha256", "").toLowerCase();
        final String name;
        try { name = safe(call.getString("name")); } catch (IOException e) { call.reject(e.getMessage()); return; }
        if (!url.startsWith("https://")) { call.reject("not an https address"); return; }
        pool.execute(() -> {
            File part = new File(dir(), name + ".part");
            try {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (Response r = http.newCall(new Request.Builder().url(url).header("User-Agent", "Gobana").build()).execute()) {
                    if (!r.isSuccessful() || r.body() == null) throw new IOException("HTTP " + r.code() + " from " + r.request().url().host());
                    long total = r.body().contentLength(), got = 0, last = 0;
                    try (InputStream in = r.body().byteStream(); FileOutputStream out = new FileOutputStream(part)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            out.write(buf, 0, n);
                            md.update(buf, 0, n);
                            got += n;
                            long now = System.currentTimeMillis();
                            if (now - last > 200) {
                                last = now;
                                JSObject p = new JSObject();
                                p.put("name", name);
                                p.put("done", got);
                                p.put("total", total);
                                notifyListeners("progress", p);
                            }
                        }
                        // on the disk before it gets its name: a phone that dies right after can't keep a damaged file
                        try { out.getFD().sync(); } catch (IOException e) { /* a disk that has no such thing */ }
                    }
                }
                if (!hex(md.digest()).equals(want)) throw new IOException("the download was damaged (its checksum didn't match): try again");
                File f = new File(dir(), name);
                f.delete();
                if (!part.renameTo(f)) throw new IOException("couldn't keep the file");
                call.resolve();
            } catch (Exception e) {
                part.delete();
                String m = e.getMessage();
                call.reject(e instanceof IOException && m != null ? m : e.getClass().getSimpleName() + ": " + m);
            }
        });
    }

    /** Start KataGo with these networks and config: its id; then "line" and "exit" events with that id. */
    @PluginMethod
    public void start(PluginCall call) {
        try {
            File exe = program();
            if (!exe.isFile()) throw new IOException("this build of Gobana has no computer player");
            final File d = dir();
            String config = call.getString("config", "");
            File cfg = new File(d, "gobana-" + Integer.toHexString(config.hashCode()) + ".cfg");
            try (Writer w = new OutputStreamWriter(new FileOutputStream(cfg), StandardCharsets.UTF_8)) { w.write(config); }
            List<String> args = new ArrayList<>();
            args.add(exe.getAbsolutePath());
            args.add("gtp");
            args.add("-model"); args.add(new File(d, safe(call.getString("model"))).getAbsolutePath());
            args.add("-config"); args.add(cfg.getAbsolutePath());
            String human = call.getString("humanModel");
            if (human != null && !human.isEmpty()) { args.add("-human-model"); args.add(new File(d, safe(human)).getAbsolutePath()); }
            ProcessBuilder pb = new ProcessBuilder(args).directory(d);
            final Proc pr = new Proc();
            pr.p = pb.start();
            pr.in = new OutputStreamWriter(pr.p.getOutputStream(), StandardCharsets.UTF_8);
            final String id = "k" + ids.incrementAndGet();
            procs.put(id, pr);
            pool.execute(() -> {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(pr.p.getErrorStream(), StandardCharsets.UTF_8))) {
                    String l;
                    while ((l = r.readLine()) != null) synchronized (pr.err) { pr.err.append(l).append('\n'); if (pr.err.length() > 4000) pr.err.delete(0, pr.err.length() - 2000); }
                } catch (IOException ignored) { /* it stopped */ }
            });
            pool.execute(() -> {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(pr.p.getInputStream(), StandardCharsets.UTF_8))) {
                    String l;
                    while ((l = r.readLine()) != null) {
                        JSObject e = new JSObject();
                        e.put("id", id);
                        e.put("line", l);
                        notifyListeners("line", e);
                    }
                } catch (IOException ignored) { /* it stopped */ }
                String why;
                try { why = "exit code " + pr.p.waitFor(); } catch (InterruptedException e) { why = "stopped"; }
                String last = null;
                synchronized (pr.err) {
                    for (String l : pr.err.toString().split("\n")) if (l.matches("(?i).*(error|exception|fail|could not).*")) last = l;
                }
                // (without the folder: the words after it say what's wrong)
                if (last != null) { last = last.replace(d.getAbsolutePath() + "/", ""); why += ": " + (last.length() > 300 ? last.substring(0, 300) : last); }
                procs.remove(id);
                JSObject e = new JSObject();
                e.put("id", id);
                e.put("why", why);
                notifyListeners("exit", e);
            });
            JSObject r = new JSObject();
            r.put("id", id);
            call.resolve(r);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        Proc pr = procs.get(call.getString("id", ""));
        if (pr == null) { call.reject("the computer stopped"); return; }
        try {
            synchronized (pr) { pr.in.write(call.getString("line", "").replaceAll("[\\r\\n]", " ") + "\n"); pr.in.flush(); }
            call.resolve();
        } catch (IOException e) {
            call.reject("the computer stopped");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Proc pr = procs.get(call.getString("id", ""));
        if (pr != null) pr.p.destroy();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (Proc pr : procs.values()) pr.p.destroy();
        procs.clear();
    }
}
