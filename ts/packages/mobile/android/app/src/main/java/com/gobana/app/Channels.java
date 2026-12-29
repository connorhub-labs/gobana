package com.gobana.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;

import java.util.Locale;

/** The notification channels and their names as Android shows them (Settings → Apps → Gobana → Notifications), in the
 *  language chosen in Gobana (Me → Settings → Language: the page hands it over, ConnorNetPlugin.setLanguage), else in
 *  the phone's. Creating a channel that exists only renames it; the person's own choices for it stay. */
final class Channels {
    static final String TURN = "yourmove", CONNECTIONS = "connections", UPDATES = "updates";
    private static final String PREFS = "gobana_lang";

    /** language, "Your move", "Game connections", "Updates" (the first and last as in ts/static/i18n) */
    private static final String[][] NAMES = {
        {"en", "Your move", "Game connections", "Updates"},
        {"cs", "Jsi na tahu", "Připojení k partiím", "Aktualizace"},
        {"de", "Du bist am Zug", "Spielverbindungen", "Updates"},
        {"es", "Te toca", "Conexiones de partidas", "Actualizaciones"},
        {"fr", "À toi de jouer", "Connexions aux parties", "Mises à jour"},
        {"ja", "あなたの番", "対局の接続", "アップデート"},
        {"ko", "내 차례", "대국 연결", "업데이트"},
        {"pl", "Twój ruch", "Połączenia z partiami", "Aktualizacje"},
        {"pt-BR", "Sua vez", "Conexões das partidas", "Atualizações"},
        {"ru", "Твой ход", "Подключения к партиям", "Обновления"},
        {"th", "ตาของคุณ", "การเชื่อมต่อเกม", "อัปเดต"},
        {"uk", "Твій хід", "Підключення до партій", "Оновлення"},
        {"vi", "Lượt của bạn", "Kết nối ván cờ", "Cập nhật"},
        {"zh-Hans", "轮到你下", "对局连接", "更新"},
        {"zh-Hant", "輪到你", "對局連線", "更新"},
    };

    private Channels() {}

    /** The page's language ("de", "zh-Hans", …), kept for when Gobana runs without its page (the background check). */
    static void setLanguage(Context c, String lang) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("lang", lang == null ? "" : lang).apply();
        renameAll(c);
    }

    static String language(Context c) {
        String s = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("lang", "");
        if (s != null && !s.isEmpty()) return s;
        return fromLocale(Locale.getDefault());
    }

    /** The phone's language as one of the page's ("zh-TW" → zh-Hant, "pt-PT" → pt-BR, anything else unknown → en). */
    static String fromLocale(Locale l) {
        String lang = l.getLanguage(), script = l.getScript(), country = l.getCountry();
        if ("zh".equals(lang)) return "Hant".equals(script) || "TW".equals(country) || "HK".equals(country) || "MO".equals(country) ? "zh-Hant" : "zh-Hans";
        if ("pt".equals(lang)) return "pt-BR";
        return lang;
    }

    static String name(Context c, String channel) {
        int col = TURN.equals(channel) ? 1 : CONNECTIONS.equals(channel) ? 2 : 3;
        String lang = language(c);
        for (String[] row : NAMES) if (row[0].equalsIgnoreCase(lang)) return row[col];
        String base = lang.contains("-") ? lang.substring(0, lang.indexOf('-')) : lang;
        for (String[] row : NAMES) if (row[0].equalsIgnoreCase(base)) return row[col];
        return NAMES[0][col];
    }

    private static int importance(String channel) {
        return CONNECTIONS.equals(channel) ? NotificationManager.IMPORTANCE_LOW : NotificationManager.IMPORTANCE_DEFAULT;
    }

    /** Make the channel (or give it its name in the current language) before posting to it. */
    static void ensure(Context c, String channel) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.createNotificationChannel(new NotificationChannel(channel, name(c, channel), importance(channel)));
    }

    /** The language changed: the channels Gobana has made so far get their new names. */
    static void renameAll(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        for (String ch : new String[]{TURN, CONNECTIONS, UPDATES})
            if (nm.getNotificationChannel(ch) != null) ensure(c, ch);
    }
}
