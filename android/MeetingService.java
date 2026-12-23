package space.plainlist.flow;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import java.lang.ref.WeakReference;

/** Keeps playback and only the user-enabled captures alive while another app is visible. */
public final class MeetingService extends Service {
    static final String CHANNEL = "meetings";
    static WeakReference<Meeting> active = new WeakReference<>(null);
    static MeetingService service;
    private PowerManager.WakeLock wake;
    @Override public IBinder onBind(Intent i) { return null; }
    @Override public void onCreate() {
        service=this;
        NotificationChannel channel=new NotificationChannel(CHANNEL,"进行中的会议",NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        wake=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"Flow:meeting");
        wake.acquire();
    }
    @Override public int onStartCommand(Intent intent,int flags,int id){
        Meeting m=active.get();
        if(m==null){stopSelf();return START_NOT_STICKY;}
        if("mute".equals(intent.getAction()))m.media.setMuted(true);
        if("leave".equals(intent.getAction())){m.finish(true);return START_NOT_STICKY;}
        if(!update(m)){stopSelf();m.finish(true);}
        return START_NOT_STICKY;
    }
    private PendingIntent command(String op){
        return PendingIntent.getService(this,0,new Intent(this,MeetingService.class).setAction(op),PendingIntent.FLAG_IMMUTABLE);
    }
    boolean update(Meeting m) {
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder n=new Notification.Builder(this,CHANNEL).setSmallIcon(R.drawable.mark)
            .setContentTitle(m.room.optString("roomName","Flow 会议"))
            .setContentText((m.sharing?"正在共享屏幕  ·  ":"")+(m.muted?"已静音":"麦克风已打开")+"  ·  点按返回会议")
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .setWhen(m.started).setUsesChronometer(true).setVisibility(Notification.VISIBILITY_PRIVATE);
        if(!m.muted)n.addAction(new Notification.Action.Builder(null,"静音",command("mute")).build());
        n.addAction(new Notification.Action.Builder(null,"离开会议",command("leave")).build());
        int types=ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
        if(m.sharing)types|=ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
        if(Build.VERSION.SDK_INT>=30&&m.micAllowed)types|=ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        try { startForeground(1,n.build(),types);return true; }
        catch (IllegalStateException | SecurityException e){ m.a.toast("请返回会议，重新允许使用麦克风或共享屏幕");return false; }
    }
    @Override public void onDestroy(){
        if(wake!=null&&wake.isHeld())wake.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        service=null;
        super.onDestroy();
    }
}
