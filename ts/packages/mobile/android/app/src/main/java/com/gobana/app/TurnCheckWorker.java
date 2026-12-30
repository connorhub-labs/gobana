package com.gobana.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * gobana-reports#45: "your move" notifications with Gobana closed or in the background.
 *
 * When Gobana leaves the screen the page hands over (ConnorNetPlugin.turnWatch) the "Your move" alert setting, the
 * notification wording in the person's language, the games already known to be waiting for them, and one check per
 * signed-in correspondence server (the core's Adapter.backgroundCheck: OGS's overview, DGS's status list, Little
 * Golem's mygames, each with that sign-in's own headers). WorkManager runs this about every 15 minutes (Android's
 * shortest period) with a network: one GET per server, and a notification for each game that newly waits for you. It
 * uses the page's notification ids and tag ("turn", TurnIds.of), so a game the page has already announced isn't shown
 * twice, and a tap opens the game the same way (OPEN_EXTRA). Nothing runs while Gobana is on screen (the page does it
 * then). The checks stay in the app's private storage on this device and go only to the server they came from.
 */
public class TurnCheckWorker extends Worker {
    static final String PREFS = "gobana_turns";
    static final String WORK = "gobana-turn-check";
    static final String CHANNEL = "yourmove";
    /** Is Gobana on screen? (MainActivity's onResume / onPause) */
    static volatile boolean onScreen = false;

    public TurnCheckWorker(@NonNull Context c, @NonNull WorkerParameters p) { super(c, p); }

    /** The page's setting and checks: kept, and the periodic check started or stopped. */
    static void configure(Context c, JSONObject o) {
        boolean on = o.optBoolean("on", false);
        JSONArray checks = o.optJSONArray("checks");
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        // the games the page knows are waiting (it has already said so, or the person has seen them)
        Set<String> known = new HashSet<>();
        JSONArray k = o.optJSONArray("known");
        if (k != null) for (int i = 0; i < k.length(); i++) known.add(k.optString(i));
        sp.edit().putString("config", o.toString()).putStringSet("known", known).apply();
        WorkManager wm = WorkManager.getInstance(c);
        if (!on || checks == null || checks.length() == 0) { wm.cancelUniqueWork(WORK); return; }
        Constraints net = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest r = new PeriodicWorkRequest.Builder(TurnCheckWorker.class, 15, TimeUnit.MINUTES)
                .setConstraints(net).setInitialDelay(5, TimeUnit.MINUTES).build();
        wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, r);
    }

    /** The checks as they were last set, and the games known to wait. */
    static com.getcapacitor.JSObject saved(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        com.getcapacitor.JSObject r = new com.getcapacitor.JSObject();
        try { r.put("checks", new JSONObject(sp.getString("config", "{}")).optJSONArray("checks")); } catch (Exception e) { /* none */ }
        r.put("known", new JSONArray(sp.getStringSet("known", new HashSet<>())));
        return r;
    }

    @NonNull
    @Override
    public Result doWork() {
        if (onScreen) return Result.success();
        Context c = getApplicationContext();
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject cfg;
        try { cfg = new JSONObject(sp.getString("config", "{}")); } catch (Exception e) { return Result.success(); }
        if (!cfg.optBoolean("on", false)) return Result.success();
        JSONArray checks = cfg.optJSONArray("checks");
        if (checks == null) return Result.success();
        Set<String> known = new HashSet<>(sp.getStringSet("known", new HashSet<>()));
        Set<String> waiting = new HashSet<>();
        Set<String> answered = new HashSet<>();          // servers that answered: their games that left the list are no longer ours to play
        OkHttpClient http = new OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build();
        for (int i = 0; i < checks.length(); i++) {
            JSONObject ck = checks.optJSONObject(i);
            if (ck == null) continue;
            String server = ck.optString("server");
            List<String[]> games;
            try {
                games = TurnParse.read(ck.optString("kind"), fetch(http, ck), ck.opt("me"));
            } catch (Exception e) {
                android.util.Log.i("Gobana", "background turn check " + server + ": " + e.getMessage());
                continue;                                   // signed out there, or the network: try again next time
            }
            answered.add(server);
            for (String[] g : games) {
                String key = server + ":" + g[0];
                waiting.add(key);
                if (!known.contains(key)) post(c, cfg, ck.optString("label", server), server, g[0], g[1]);
            }
        }
        // still known: games of servers that didn't answer; dropped: games no longer waiting for us
        Set<String> next = new HashSet<>(waiting);
        for (String key : known) if (!answered.contains(key.substring(0, Math.max(0, key.indexOf(':'))))) next.add(key);
        sp.edit().putStringSet("known", next).apply();
        return Result.success();
    }

    private static String fetch(OkHttpClient http, JSONObject ck) throws Exception {
        Request.Builder b = new Request.Builder().url(ck.getString("url"));
        JSONObject h = ck.optJSONObject("headers");
        if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) { String n = it.next(); b.header(n, h.optString(n)); }
        try (Response r = http.newCall(b.build()).execute()) {
            if (r.code() != 200) throw new Exception("HTTP " + r.code());
            return r.body() != null ? r.body().string() : "";
        }
    }

    /** One "Your move" notification, as the page posts it: same channel, tag, id and tap. */
    private static void post(Context c, JSONObject cfg, String label, String server, String gid, String opp) {
        if (Build.VERSION.SDK_INT >= 33 && androidx.core.content.ContextCompat.checkSelfPermission(c, android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        int id = TurnIds.of(server + ":" + gid);
        for (StatusBarNotification s : nm.getActiveNotifications()) if (s.getId() == id && "turn".equals(s.getTag())) return;   // already up
        Channels.ensure(c, CHANNEL);
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open == null) return;
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra(ConnorNetPlugin.OPEN_EXTRA, server + "/" + gid);
        PendingIntent pi = PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String title = cfg.optString("title", "Your move on {0}").replace("{0}", label);
        String text = opp == null || opp.isEmpty() ? "" : cfg.optString("against", "against {0}").replace("{0}", opp);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CHANNEL) : new Notification.Builder(c);
        b.setSmallIcon(c.getApplicationInfo().icon).setContentTitle(title).setContentText(text).setAutoCancel(true)
                .setOnlyAlertOnce(true).setContentIntent(pi);
        nm.notify("turn", id, b.build());
    }

    /** The games waiting for your move in one server's answer: [game id, opponent]. Plain Java, tested in TurnParseTest. */
    static final class TurnParse {
        static List<String[]> read(String kind, String body, Object me) throws Exception {
            List<String[]> out = new ArrayList<>();
            String mine = me == null ? "" : String.valueOf(me);
            if ("ogs".equals(kind)) {
                JSONArray a = new JSONObject(body).optJSONArray("active_games");
                if (a != null) for (int i = 0; i < a.length(); i++) {
                    JSONObject e = a.optJSONObject(i); if (e == null) continue;
                    JSONObject j = e.optJSONObject("json"); if (j == null) continue;
                    JSONObject clock = j.optJSONObject("clock");
                    if (!"play".equals(j.optString("phase")) || clock == null || !mine.equals(clock.optString("current_player"))) continue;
                    JSONObject pl = j.optJSONObject("players");
                    String opp = "";
                    if (pl != null) {
                        JSONObject b = pl.optJSONObject("black"), w = pl.optJSONObject("white");
                        JSONObject o = b != null && mine.equals(b.optString("id")) ? w : b;
                        if (o != null) opp = o.optString("username", "");
                    }
                    out.add(new String[]{e.optString("id"), opp});
                }
            } else if ("lg".equals(kind)) {
                JSONArray a = new JSONObject(body).optJSONArray("onmove");
                if (a != null) for (int i = 0; i < a.length(); i++) {
                    JSONObject g = a.optJSONObject(i);
                    if (g == null || !"go19".equals(g.optString("gtid"))) continue;
                    String opp = "";
                    JSONArray ps = g.optJSONArray("players");
                    if (ps != null) for (int p = 0; p < ps.length(); p++) {
                        JSONObject e = ps.optJSONObject(p); JSONObject pp = e == null ? null : e.optJSONObject("player");
                        if (pp != null && !mine.equals(pp.optString("plid"))) opp = pp.optString("real_name", "");
                    }
                    out.add(new String[]{g.optString("gid"), opp});
                }
            } else if ("dgs".equals(kind)) {
                JSONObject d = new JSONObject(body);
                if (d.has("error") && !d.optString("error").isEmpty()) throw new Exception("DGS: " + d.optString("error"));
                JSONArray hdr = d.optJSONArray("list_header"), rows = d.optJSONArray("list_result");
                if (rows != null) for (int i = 0; i < rows.length(); i++) {
                    JSONObject g = row(hdr, rows.opt(i));
                    if (g == null) continue;
                    // the status list is the games waiting for you; with=user_id adds my_id / move_uid to be sure
                    // (me is the DGS login name, not its number)
                    String myId = g.optString("my_id", ""), moveUid = g.optString("move_uid", "");
                    String status = g.optString("status", "PLAY");
                    if ((!myId.isEmpty() && !moveUid.isEmpty() && !moveUid.equals(myId)) || !(status.equals("PLAY") || status.equals("PASS"))) continue;
                    boolean black = myId.isEmpty() ? mine.equals(g.optString("black_user.handle")) : myId.equals(g.optString("black_user.id"));
                    out.add(new String[]{g.optString("id"), g.optString(black ? "white_user.handle" : "black_user.handle", "")});
                }
            } else throw new Exception("unknown check " + kind);
            return out;
        }

        /** A DGS row: an array under list_header's dotted names (flat keys here), or already an object. */
        private static JSONObject row(JSONArray hdr, Object r) throws Exception {
            if (r instanceof JSONObject) {
                JSONObject o = (JSONObject) r, flat = new JSONObject();
                for (Iterator<String> it = o.keys(); it.hasNext(); ) {
                    String k = it.next(); Object v = o.get(k);
                    if (v instanceof JSONObject) for (Iterator<String> it2 = ((JSONObject) v).keys(); it2.hasNext(); ) { String k2 = it2.next(); flat.put(k + "." + k2, ((JSONObject) v).get(k2)); }
                    else flat.put(k, v);
                }
                return flat;
            }
            if (!(r instanceof JSONArray) || hdr == null) return null;
            JSONArray a = (JSONArray) r; JSONObject o = new JSONObject();
            for (int i = 0; i < Math.min(a.length(), hdr.length()); i++) o.put(hdr.optString(i), a.get(i));
            return o;
        }
    }

    /** The page's notification id for a game ("server:gameid"): turnId in index.html. */
    static final class TurnIds {
        static int of(String key) {
            int h = 0;
            for (int i = 0; i < key.length(); ) {
                int cp = key.codePointAt(i);
                // the page walks the string by code points (for…of) and takes charCodeAt(0): the high surrogate
                h = h * 31 + (cp > 0xFFFF ? Character.highSurrogate(cp) : cp);
                i += Character.charCount(cp);
            }
            return 1000 + (int) (Math.abs((long) h) % 8000);
        }
    }
}
