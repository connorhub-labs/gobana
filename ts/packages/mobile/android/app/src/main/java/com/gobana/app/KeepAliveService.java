package com.gobana.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** While Gobana is in the background, this keeps the app (and its Go server connections) running, with a
 *  notification that says so. It stops when Gobana comes back to the front. */
public class KeepAliveService extends Service {
    private static final String CHANNEL = "connections";
    /** Android ends an app whose service is stopped between startForegroundService and startForeground: a stop that comes
     *  then is done by the service itself, once it's up. */
    private static boolean starting = false, stopWhenUp = false;

    static synchronized void start(Context c) {
        starting = true; stopWhenUp = false;
        Intent i = new Intent(c, KeepAliveService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
        } catch (RuntimeException e) { starting = false; throw e; }
    }

    static synchronized void stop(Context c) {
        if (starting) stopWhenUp = true; else c.stopService(new Intent(c, KeepAliveService.class));
    }

    /** startForeground was called: was a stop asked for meanwhile? (Not when another start is on its way already: then
     *  that one, the last, does it.) */
    private void up(int startId) {
        synchronized (KeepAliveService.class) {
            if (stopWhenUp) {
                if (!stopSelfResult(startId)) return;
                stopForeground(STOP_FOREGROUND_REMOVE);
            }
            starting = false; stopWhenUp = false;
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        Channels.ensure(this, CHANNEL);
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setContentTitle("Gobana").setContentText(Channels.keeping(this)).setSmallIcon(R.mipmap.ic_launcher)
                .setContentIntent(pi).setOngoing(true).build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(1, n);
        } catch (RuntimeException e) {          // Android 15: today's time for this is used up
            android.util.Log.w("Gobana", "can't keep running in the background: " + e.getMessage());
            stopSelf();
        }
        up(startId);
        return START_NOT_STICKY;
    }

    /** Android 15 lets a service of this kind run about 6 hours a day in the background, and ends an app that doesn't stop
     *  it in time. Gobana then connects again when it's opened. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    /** Swiped away from the recent apps: nothing is left to keep connected. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
