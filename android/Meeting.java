package space.plainlist.flow;

import android.Manifest;
import android.content.*;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.text.TextUtils;
import android.view.*;
import android.view.accessibility.AccessibilityManager;
import android.widget.*;
import org.json.*;
import org.webrtc.SurfaceViewRenderer;
import java.lang.ref.WeakReference;
import java.util.*;
import static space.plainlist.flow.UI.*;

/** Lifetime is one admitted seat. Resizing keeps the video surface attached. */
final class Meeting implements FlowMedia.Listener {
    final MainActivity a;
    final FlowApi api;
    final FlowMedia media;
    final MeetingTools tools;
    final MeetingAudio audio;
    final Captions captions;
    final long started=System.currentTimeMillis(), seat;
    final JSONObject room;
    final String id, ticket, display;
    final Handler handler=new Handler(Looper.getMainLooper());
    private final Map<String,JSONObject> peers=new LinkedHashMap<>();
    private final Map<String,VoicePrint> voices=new HashMap<>();
    private final Map<String,TextView> micLabels=new HashMap<>();
    private final Set<String> quietPeers=new HashSet<>();
    private JSONObject floor=new JSONObject(), panel=new JSONObject();
    private LinearLayout roster,controls,container,screen,top;
    private FrameLayout stage;
    private TextView status,line,chat,people,notice;
    private SurfaceViewRenderer video;
    private LinearLayout previewBar,viewerHeader,viewerDock,viewerFooter;
    private TextView viewerCaption,viewerMic,viewerFit,viewerRotate,viewerPrivacy,viewerTitle;
    private String presenter;
    private boolean fullscreen,overlays,orientationRequested;
    private int savedOrientation,savedBarBehavior;
    private final Runnable autoHide=()->showOverlays(false);
    private final boolean deviceEnabled;
    private boolean compact,dark;
    private int maxColumns;
    private boolean closed,host,hosted,connected,openOnJoin,failed,zoom;
    boolean micAllowed,muted=true,sharing;
    private String self="",remote="",currentLine="",state="正在连接…";
    private long poll;
    private int lastRequests;


    Meeting(MainActivity activity,JSONObject admission,boolean speaker,boolean quiet) {
        a=activity;
        api=a.api;
        room=admission.optJSONObject("room");
        id=room.optString("roomId");
        deviceEnabled=admission.optInt("deviceVersion")==1&&!api.isGuest();
        seat=admission.optLong("participantId");
        ticket=admission.optString("joinToken");
        display=admission.optString("displayName",api.displayName());
        host=room.optLong("hostId")==api.userId();
        hosted="hosted".equals(room.optString("mode"));
        openOnJoin=!quiet&&!hosted;
        media=new FlowMedia(a,id,api,this);
        audio=new MeetingAudio(a,speaker);
        tools=new MeetingTools(a,media,seat,this::badges);
        captions=new Captions(a,media,String.valueOf(api.userId()),id,room.optString("roomName"),
            ()->finish(true),text->{currentLine=text;caption();});
    }
    void start() {
        draw();
        MeetingService.active=new WeakReference<>(this);
        try { a.startForegroundService(new Intent(a,MeetingService.class)); }
        catch (IllegalStateException | SecurityException failed) {
            a.toast("请返回前台重新加入会议");
            finish(true);
            return;
        }
        if(a.devices.receiving())media.setPlayout(false);
        audio.start();
        media.start(ticket);
        if(!openOnJoin&&Build.VERSION.SDK_INT>=33&&a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED
            && !a.getPreferences(0).getBoolean("notificationAsked",false)) {
            a.getPreferences(0).edit().putBoolean("notificationAsked",true).apply();
            a.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},20);
        }
    }
    void resume() {
        if(closed)return;
        if(fullscreen) immersive();
        if(connected) refresh();
        if(micAllowed&&a.checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
            micAllowed=false;media.setMuted(true);
        }
    }
    boolean foreground(){
        MeetingService svc=MeetingService.service;
        return svc!=null&&!closed&&svc.update(this);
    }
    void finish(boolean leave) {
        if(closed)return;
        closed=true;
        exitViewer();
        handler.removeCallbacksAndMessages(null);
        a.dismissSheets();
        cancelPendingMic();
        boolean transferring=a.devices.receiving()||a.devices.moving();
        tools.close();captions.close();a.devices.close();media.close();audio.close();
        if(leave&&!transferring)api.leave(seat,null);
        if(api.isGuest())api.logout();
        MeetingService.active.clear();
        a.stopService(new Intent(a,MeetingService.class));
        a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        a.meeting=null;
        a.render(0);
    }
    void draw() {
        if(closed)return;
        boolean shortScreen=a.getResources().getConfiguration().screenHeightDp<500;
        int columns=a.getResources().getConfiguration().screenWidthDp>=600?4:2;
        if(container!=null && dark==a.dark) {
            if(compact!=shortScreen || columns!=maxColumns) {
                compact=shortScreen;
                maxColumns=columns;
                layout();
                controls();
                tiles();
            }
            if(fullscreen) {
                immersive();
                updateViewer();
            }
            return;
        }
        compact=shortScreen;
        maxColumns=columns;
        dark=a.dark;
        media.unbindScreen();
        zoom=false;
        a.root.removeAllViews();
        a.root.setBackgroundColor(a.bg);
        container=a.row();
        a.root.addView(container,F,F);
        screen=a.col();
        container.addView(screen);
        top=a.row();
        LinearLayout details=a.col();
        TextView title=a.label(room.optString("roomName","Flow 会议"),20,a.ink,true);
        a.single(title);
        details.addView(title);
        a.space(details,5);
        LinearLayout code=a.row();
        TextView number=a.label(MainActivity.pretty(id),13,a.sub,false);
        number.setFontFeatureSettings("tnum");
        number.setLetterSpacing(.04f);
        a.single(number);
        code.addView(number,new LinearLayout.LayoutParams(W,W,1));
        a.space(code,10);
        code.addView(a.label("邀请",13,a.blue,true));
        details.addView(code,W,W);
        a.press(details,0,8,this::invite);
        a.pad(details,4,3);
        a.flex(top,details);
        a.space(top,6);

        LinearLayout connection=a.col();
        connection.setGravity(Gravity.END);
        Chronometer clock=new Chronometer(a);
        clock.setBase(SystemClock.elapsedRealtime()-Math.max(0,System.currentTimeMillis()-started));
        clock.setTextSize(16);
        clock.setIncludeFontPadding(false);
        clock.setFontFeatureSettings("tnum");
        clock.setTypeface(Typeface.create(Typeface.DEFAULT,550,false));
        clock.setTextColor(a.ink);
        clock.start();
        connection.addView(clock,W,W);
        a.space(connection,3);
        status=a.label(state,12,a.sub,false);
        status.setGravity(Gravity.END);
        status.setMaxWidth(a.dp(94));
        status.setMaxLines(2);
        status.setEllipsize(TextUtils.TruncateAt.END);
        connection.addView(status,W,W);
        a.press(connection,0,8,()->{
            if(failed)media.retry();
            else if(video!=null&&compact)enterViewer();
            else members();
        });
        connection.setMinimumHeight(a.dp(48));
        connection.setGravity(Gravity.END|Gravity.CENTER_VERTICAL);
        a.pad(connection,5,0);
        top.addView(connection,W,W);
        a.space(top,9);
        top.addView(rule(),1,a.dp(28));
        a.space(top,6);
        LinearLayout leave=a.col();
        leave.setGravity(Gravity.CENTER);
        leave.addView(a.icon("end",a.red,21),a.dp(24),a.dp(24));
        leave.addView(a.label("离开",12,a.red,true));
        a.press(leave,0,10,this::leaveSheet);
        top.addView(leave,a.dp(48),a.dp(50));
        screen.addView(top);
        stage=new FrameLayout(a);
        a.flex(screen,stage);
        notice=a.label("",15,a.blue,true);notice.setGravity(Gravity.CENTER);
        notice.setOnClickListener(v->{if(sharing)media.stopShare();else members();});
        a.pad(notice,12,9);
        screen.addView(notice);
        line=a.label("",17,a.ink,true);
        a.pad(line,20,14);
        line.setBackgroundColor(a.surface);
        line.setEllipsize(TextUtils.TruncateAt.START);
        screen.addView(line);
        controls=a.row();
        container.addView(controls);
        layout();
        stage();controls();caption();
    }
    private View rule() {
        View v=new View(a);
        v.setBackgroundColor(a.line);
        return v;
    }
    private void layout() {
        container.setOrientation(compact?LinearLayout.HORIZONTAL:LinearLayout.VERTICAL);
        screen.setLayoutParams(new LinearLayout.LayoutParams(compact?0:F,compact?F:0,1));
        controls.setOrientation(compact?LinearLayout.VERTICAL:LinearLayout.HORIZONTAL);
        controls.setLayoutParams(new LinearLayout.LayoutParams(compact?a.dp(82):F,compact?F:W));
        // One device-pixel divider, including on high-density displays.
        GradientDrawable border=a.round(a.bg,0);
        border.setStroke(1,a.line);
        top.setBackground(new android.graphics.drawable.InsetDrawable(border,-1,-1,-1,0));
        top.setPadding(a.dp(16),a.dp(compact?1:9),a.dp(9),a.dp(compact?1:10)+1);
        GradientDrawable rail=a.round(a.bg,0);
        rail.setStroke(1,a.line);
        controls.setBackground(new android.graphics.drawable.InsetDrawable(rail,
            compact?0:-1,compact?-1:0,-1,-1));
        a.pad(controls,compact?3:6,compact?4:5);
        line.setMaxLines(compact?2:5);
    }
    private void caption(){
        if(line==null)return;
        line.setText(currentLine);
        line.setVisibility(fullscreen||currentLine.isEmpty()?View.GONE:View.VISIBLE);
        badges();
    }
    private void badges(){
        if(closed||people==null)return;
        updateLabel(people,"成员 "+Math.max(1,peers.size()));
        updateLabel(chat,tools.unread()>0?"聊天 "+Math.min(99,tools.unread()):"聊天");
        String text=sharing?"正在共享屏幕  ·  点此停止":lastRequests>0?lastRequests+" 项入会或发言申请":
            captions.isRecording()?"正在本机转录":paused()?"主持人已暂停互动":"";
        updateLabel(notice,text);notice.setVisibility(fullscreen||text.isEmpty()?View.GONE:View.VISIBLE);
        updateLabel(status,video!=null&&compact&&connected?"全屏查看":state);
        if(video!=null)previewBar.setVisibility(fullscreen||compact?View.GONE:View.VISIBLE);
        int color=failed?a.red:connected?a.blue:a.sub;
        if(status.getCurrentTextColor()!=color)status.setTextColor(color);
        int chatColor=tools.unread()>0?a.blue:a.ink;
        if(chat.getCurrentTextColor()!=chatColor)chat.setTextColor(chatColor);
        if(fullscreen)updateViewer();
    }
    private static void updateLabel(TextView view,String value) {
        if(!TextUtils.equals(view.getText(),value))view.setText(value);
    }
    private TextView control(String symbol,String name,boolean active,Runnable run){
        LinearLayout cell=a.col();cell.setGravity(Gravity.CENTER);
        a.press(cell,0,10,()->{controls.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);run.run();});
        a.pad(cell,0,compact?2:10);
        boolean silenced="muted".equals(symbol);
        int tint=active?a.blue:silenced?a.red:a.ink;
        View icon=a.icon(symbol,tint,compact?22:24);
        cell.addView(icon,a.dp(28),a.dp(compact?24:28));
        a.space(cell,compact?3:6);
        TextView title=a.label(name,12,active?a.blue:a.ink,true);
        a.single(title);
        title.setGravity(Gravity.CENTER);
        if("mic".equals(symbol)||silenced)
            cell.setContentDescription(silenced?"麦克风已关闭，"+name:"麦克风已打开，静音");
        cell.addView(title,W,W);
        a.flex(controls,cell);
        return title;
    }
    private boolean paused(){return !host&&floor.optBoolean("interactionPaused");}
    private boolean holds(boolean screen) {
        JSONObject you=floor.optJSONObject("you");
        return !hosted || you!=null&&you.optBoolean(screen?"holdsScreen":"holdsFloor");
    }
    private void controls() {
        if(closed)return;
        controls.removeAllViews();
        control(muted?"muted":"mic",!muted?"静音":!holds(false)&&!host?"举手":"开麦",!muted,this::mic);
        control("audio","音频",false,audio::show);
        people=control("people","成员",false,this::members);
        chat=control("chat","聊天",false,tools::chat);
        control("more","更多",false,this::more);
        badges();
    }
    private void stage() {
        handler.removeCallbacks(autoHide);
        media.unbindScreen();
        stage.removeAllViews();
        video=null;
        voices.clear();
        micLabels.clear();
        roster=null;
        if(!remote.isEmpty()) {
            a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            video=new SurfaceViewRenderer(a);
            stage.setBackgroundColor(Color.BLACK);
            stage.addView(video,new FrameLayout.LayoutParams(W,W,Gravity.CENTER));
            media.bindScreen(video,remote);
            viewer();
        } else {
            stage.setOnClickListener(null);
            stage.setClickable(false);
            stage.setContentDescription(null);
            stage.setBackgroundColor(0);
            a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            ScrollView scroll=new ScrollView(a);
            scroll.setFillViewport(true);
            roster=a.col();roster.setGravity(Gravity.CENTER);
            a.pad(roster,12,8);
            scroll.addView(roster);
            stage.addView(scroll);
            tiles();
        }
    }
    // The same SurfaceView stays attached when entering, rotating or leaving
    // fullscreen. Changing its parent would discard the current video surface.
    private void viewer() {
        JSONObject source=peers.get(remote);
        presenter=source==null?"共享屏幕":source.optString("name","参会者")+" 正在共享屏幕";
        previewBar=shade(false);
        TextView previewName=a.label(presenter,14,white,true);
        a.single(previewName);
        a.flex(previewBar,previewName);
        previewBar.addView(viewerAction("全屏",this::enterViewer));
        stage.addView(previewBar,new FrameLayout.LayoutParams(F,W,Gravity.BOTTOM));

        viewerHeader=shade(true);
        viewerHeader.addView(viewerAction("退出全屏",this::exitViewer));
        a.space(viewerHeader,12);
        viewerTitle=a.label(presenter,15,white,true);
        a.single(viewerTitle);
        a.flex(viewerHeader,viewerTitle);
        viewerRotate=viewerAction("竖屏",()->{
            requestLandscape(!landscape());
        });
        viewerHeader.addView(viewerRotate);
        a.space(viewerHeader,8);
        viewerFit=viewerAction("放大",()->{
            setZoom(!zoom);
            updateViewer();
        });
        viewerHeader.addView(viewerFit);
        stage.addView(viewerHeader,new FrameLayout.LayoutParams(F,W,Gravity.TOP));

        viewerFooter=a.col();
        viewerFooter.setGravity(Gravity.CENTER_HORIZONTAL);
        viewerCaption=a.label("",16,white,true);
        viewerCaption.setGravity(Gravity.CENTER);
        viewerCaption.setBackground(a.round(0xd90a1020,14));
        a.pad(viewerCaption,16,8);
        viewerCaption.setMaxLines(2);
        viewerCaption.setEllipsize(TextUtils.TruncateAt.START);
        LinearLayout.LayoutParams captionParams=new LinearLayout.LayoutParams(W,W);
        captionParams.setMargins(a.dp(16),0,a.dp(16),a.dp(12));
        viewerFooter.addView(viewerCaption,captionParams);
        viewerDock=shade(false);
        viewerDock.setGravity(Gravity.CENTER);
        viewerMic=viewerAction("开麦",this::mic);
        a.flex(viewerDock,viewerMic);
        a.flex(viewerDock,viewerAction("音频",audio::show));
        a.flex(viewerDock,viewerAction("字幕",()->captions.show(host)));
        a.flex(viewerDock,viewerAction("更多",this::more));
        viewerFooter.addView(viewerDock,F,W);
        stage.addView(viewerFooter,new FrameLayout.LayoutParams(F,W,Gravity.BOTTOM));

        viewerPrivacy=viewerAction("",()->{
            if(sharing)media.stopShare();
            else if(!muted)media.setMuted(true);
        });
        viewerPrivacy.setBackground(a.round(0xc817202f,8));
        FrameLayout.LayoutParams privacyParams=new FrameLayout.LayoutParams(W,W,Gravity.TOP|Gravity.END);
        privacyParams.setMargins(a.dp(8),a.dp(8),a.dp(12),0);
        stage.addView(viewerPrivacy,privacyParams);
        stage.setOnClickListener(v->{
            if(fullscreen)showOverlays(!overlays);
            else enterViewer();
        });
        applyViewer();
    }

    private TextView viewerAction(String title,Runnable run) {
        TextView button=a.action(title,Color.TRANSPARENT,white,()->{
            if(closed||video==null)return;
            if(fullscreen)showOverlays(true);
            run.run();
        });
        button.setTextSize(15);
        a.single(button);
        button.setMinWidth(a.dp(54));
        button.setMinHeight(a.dp(48));
        a.pad(button,6,6);
        return button;
    }

    private LinearLayout shade(boolean header) {
        LinearLayout row=a.row();
        row.setBackground(new GradientDrawable(header?GradientDrawable.Orientation.TOP_BOTTOM:
                GradientDrawable.Orientation.BOTTOM_TOP,new int[]{0xe6091120,0xc9091120,0xaf091120,0x00091120}));
        row.setPadding(a.dp(14),a.dp(header?8:18),a.dp(14),a.dp(header?18:8));
        return row;
    }

    private boolean landscape() {
        return a.getResources().getConfiguration().orientation==android.content.res.Configuration.ORIENTATION_LANDSCAPE;
    }
    private boolean canRotate(){return !a.isInMultiWindowMode()&&!a.isInPictureInPictureMode();}
    private void requestLandscape(boolean wide) {
        if(!canRotate())return;
        orientationRequested=true;
        a.setRequestedOrientation(wide?ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE:
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
    }

    private void enterViewer() {
        if(fullscreen||video==null||closed)return;
        savedOrientation=a.getRequestedOrientation();
        if(Build.VERSION.SDK_INT>=30) {
            WindowInsetsController c=a.getWindow().getInsetsController();
            if(c!=null)savedBarBehavior=c.getSystemBarsBehavior();
        }
        fullscreen=true;
        applyViewer();
        requestLandscape(true);
    }

    private void immersive() {
        Window window=a.getWindow();
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);
        if(Build.VERSION.SDK_INT>=30) {
            WindowInsetsController c=window.getInsetsController();
            if(c!=null) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.systemBars());
            }
        } else {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY|
                View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
    }

    private void exitViewer() {
        if(!fullscreen)return;
        fullscreen=false;
        handler.removeCallbacks(autoHide);
        if(Build.VERSION.SDK_INT>=30) {
            WindowInsetsController c=a.getWindow().getInsetsController();
            if(c!=null){
                c.setSystemBarsBehavior(savedBarBehavior);
                c.show(WindowInsets.Type.systemBars());
            }
        }
        a.palette();
        a.root.setBackgroundColor(a.bg);
        if(orientationRequested) {
            orientationRequested=false;
            a.setRequestedOrientation(savedOrientation);
        }
        if(!closed&&video!=null) {
            setZoom(false);
            applyViewer();
        }
    }

    void back() {
        if(fullscreen)exitViewer();
        else if(!closed)leaveSheet();
    }

    private void applyViewer() {
        int chrome=fullscreen?View.GONE:View.VISIBLE;
        top.setVisibility(chrome);
        status.setVisibility(chrome);
        controls.setVisibility(chrome);
        previewBar.setVisibility(compact?View.GONE:chrome);
        viewerFooter.setVisibility(fullscreen?View.VISIBLE:View.GONE);
        a.root.setBackgroundColor(fullscreen?Color.BLACK:a.bg);
        if(fullscreen)immersive();
        else {
            viewerHeader.setVisibility(View.GONE);
            viewerPrivacy.setVisibility(View.GONE);
            stage.setContentDescription("全屏查看共享屏幕");
        }
        if(fullscreen)showOverlays(true);
        caption();
    }

    private void setZoom(boolean enabled) {
        zoom=enabled;
        video.setLayoutParams(new FrameLayout.LayoutParams(zoom?F:W,zoom?F:W,Gravity.CENTER));
        video.setScalingType(zoom?org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FILL:
                org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FIT);
    }

    private void showOverlays(boolean visible) {
        if(!fullscreen||closed||video==null)return;
        handler.removeCallbacks(autoHide);
        overlays=visible;
        stage.setContentDescription(visible?"隐藏全屏控制":"显示全屏控制");
        for(LinearLayout v:new LinearLayout[]{viewerHeader,viewerDock}) {
            v.animate().cancel();
            // Don't allow a tap to open the microphone while the dock fades out.
            for(int i=0;i<v.getChildCount();i++)v.getChildAt(i).setEnabled(visible);
            if(visible)v.setVisibility(View.VISIBLE);
            v.animate().alpha(visible?1f:0f).setDuration(150).withEndAction(()->{
                if(!visible&&!overlays)v.setVisibility(View.GONE);
            }).start();
        }
        updateViewer();
        AccessibilityManager manager=a.getSystemService(AccessibilityManager.class);
        if(visible&&!manager.isTouchExplorationEnabled()) {
            int delay=manager.getRecommendedTimeoutMillis(3600,AccessibilityManager.FLAG_CONTENT_CONTROLS|
                    AccessibilityManager.FLAG_CONTENT_TEXT);
            handler.postDelayed(autoHide,delay);
        }
    }

    private void updateViewer() {
        if(!fullscreen||closed||video==null)return;
        viewerRotate.setVisibility(canRotate()?View.VISIBLE:View.GONE);
        updateLabel(viewerTitle,sharing?"正在共享本机屏幕":captions.isRecording()?"正在转录  ·  "+presenter:presenter);
        updateLabel(viewerRotate,landscape()?"竖屏":"横屏");
        updateLabel(viewerFit,zoom?"适应":"放大");
        updateLabel(viewerMic,muted?(!holds(false)&&!host?"举手":"开麦"):"静音");
        updateLabel(viewerCaption,currentLine);
        viewerCaption.setVisibility(currentLine.isEmpty()?View.GONE:View.VISIBLE);
        String privacy=sharing?"停止共享":!muted?"麦克风已开 · 静音":captions.isRecording()?"正在转录":"";
        updateLabel(viewerPrivacy,privacy);
        viewerPrivacy.setVisibility(overlays||privacy.isEmpty()?View.GONE:View.VISIBLE);
    }

    // A stable visual signature per participant. The envelope is decorative.
    // Only PCM peaks move it. No timer, animator or frame loop while idle.
    private final class VoicePrint extends View {
        final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        final String initial;
        final boolean mine;
        final float density=a.getResources().getDisplayMetrics().density;
        final float[] envelope=new float[96];
        final float[] ticks=new float[72*4];
        int bars;
        float radius,outer,spacing,baseline,from,to;
        long changed;
        boolean quiet;

        VoicePrint(String name,boolean mine) {
            super(a);
            this.mine=mine;
            initial=name.substring(0,name.offsetByCodePoints(0,1)).toUpperCase(Locale.ROOT);
            paint.setTextAlign(Paint.Align.CENTER);
            paint.setTypeface(Typeface.create(Typeface.DEFAULT,600,false));
            paint.setStrokeCap(Paint.Cap.ROUND);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            int seed=name.hashCode();
            for(int i=0;i<envelope.length;i++){
                seed=seed*1664525+1013904223;
                envelope[i]=.42f+.58f*((seed>>>16)/65535f);
            }
        }

        @Override protected void onSizeChanged(int w,int h,int oldW,int oldH) {
            outer=Math.min(h*.44f,w*.31f);
            radius=outer*.74f;
            paint.setTextSize(radius*.8f);
            if(paint.measureText(initial)>radius*1.4f)
                paint.setTextSize(paint.getTextSize()*radius*1.4f/paint.measureText(initial));
            baseline=-(paint.ascent()+paint.descent())*.5f;
            int n=0;
            for(int i=0;i<72;i++){
                double angle=i*Math.PI/36;
                float dx=(float)Math.cos(angle),dy=(float)Math.sin(angle);
                float inner=outer*(i%6==0?.864f:.934f);
                ticks[n++]=dx*inner;
                ticks[n++]=dy*inner;
                ticks[n++]=dx*outer;
                ticks[n++]=dy*outer;
            }
            float room=Math.max(0,Math.min(w*.5f-outer-8*density,148*density));
            bars=Math.min(envelope.length/2,(int)(room/(outer>45*density?4.8f:3.4f)/density));
            spacing=room/Math.max(1,bars);
        }

        private float amplitude(long now) {
            float t=Math.min(1f,(now-changed)/(to>from?105f:165f));
            float left=1f-t;
            return to+(from-to)*left*left;
        }

        void level(float peak) {
            float target=quiet?0f:Math.min(1f,Math.max(0f,peak));
            if(target==to)return;
            long now=SystemClock.uptimeMillis();
            from=amplitude(now);
            to=target;
            changed=now;
            postInvalidateOnAnimation();
        }

        void silence(boolean value) {
            if(quiet==value)return;
            quiet=value;
            if(quiet)level(0);
            invalidate();
        }

        @Override protected void onDraw(Canvas canvas) {
            if(radius<=0)return;
            long now=SystemClock.uptimeMillis();
            float level=amplitude(now);
            canvas.translate(getWidth()*.5f,getHeight()*.5f);
            // Narrow vertical strokes with a tapered, asymmetric outline.
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(Math.max(1f,spacing*.46f));
            for(int side=0;side<2;side++){
                for(int i=0;i<bars;i++){
                    float f=(i+.5f)/bars;
                    float x=(side==0?-1:1)*(outer+density*5+(i+.5f)*spacing);
                    float shape=(float)Math.sin(Math.PI*f);
                    float ripple=envelope[side*48+i];
                    float h=(quiet?.26f:.38f)+.63f*level*(.65f+ripple);
                    float peak=outer*h*shape*ripple*(1-.55f*f);
                    paint.setColor(a.blue);
                    paint.setAlpha(Math.min(255,(int)((quiet?74:145)+90*level+32*shape)));
                    canvas.drawLine(x,-peak,x,peak,paint);
                }
            }
            paint.setStrokeWidth(Math.max(1f,Math.min(1.4f*density,outer*.025f)));
            paint.setColor(a.line);
            canvas.drawLines(ticks,paint);
            paint.setColor(a.blue);
            paint.setAlpha(quiet?125:235);
            if(level>0) {
                int span=Math.max(1,Math.min(36,(int)(36*level)));
                canvas.drawLines(ticks,0,4*span,paint);
                canvas.drawLines(ticks,4*(72-span),4*span,paint);
            } else if(mine) {
                for(int i=0;i<72;i+=18)canvas.drawLines(ticks,4*i,4,paint);
            }
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(mine?accent:a.soft);
            canvas.drawCircle(0,0,radius,paint);
            paint.setColor(mine?white:a.blue);
            canvas.drawText(initial,0,baseline,paint);
            if(from!=to && now-changed<(to>from?105:165))postInvalidateOnAnimation();
        }
    }

    private boolean isPresenter(String peer) {
        JSONObject row=peers.get(peer);
        long pid=row==null?0:row.optLong("participantId");
        return hosted&&pid>0&&floor.optLong("floorParticipantId")==pid;
    }

    private void tiles() {
        if(closed)return;
        badges();
        if(!remote.isEmpty())return;
        voices.clear();
        micLabels.clear();
        roster.removeAllViews();
        List<String> ids=new ArrayList<>(peers.keySet());
        if(ids.isEmpty())ids.add(self);
        String lead=self;
        for(String peer:ids)if(isPresenter(peer)){lead=peer;break;}
        if(ids.remove(lead))ids.add(0,lead);

        int count=ids.size();
        boolean duo=count==2&&!compact&&maxColumns==2;
        int columns=duo?1:Math.min(count,maxColumns);
        boolean featured=count>2&&count<=5&&!compact&&count%columns==1;
        int i=0;
        if(featured){
            roster.addView(person(ids.get(i++),true,false,count),F,W);
            roster.addView(rule(),F,1);
        }
        while(i<count) {
            LinearLayout band=a.row();
            band.setBaselineAligned(false);
            if(i>0&&(!featured||i>1))roster.addView(rule(),F,1);
            roster.addView(band,F,W);
            int length=Math.min(columns,count-i);
            for(int col=0;col<length;col++){
                if(col>0)band.addView(rule(),1,a.dp(compact?84:112));
                LinearLayout voice=person(ids.get(i++),count==1||duo,count==1,count);
                band.addView(voice,new LinearLayout.LayoutParams(0,W,1));
            }
        }
    }

    private LinearLayout person(String peer,boolean large,boolean solo,int count) {
        boolean mine=self.equals(peer);
        String name=mine?display:peers.get(peer).optString("name","参会者");
        if(name.trim().isEmpty())name="参会者";
        LinearLayout tile=a.col();
        tile.setGravity(Gravity.CENTER);
        boolean dense=count>8;
        a.pad(tile,large?0:5,compact||dense?9:large?24:17);
        a.press(tile,0,8,this::members);
        VoicePrint voice=new VoicePrint(name,mine);
        voices.put(peer,voice);
        int height=compact?(solo?104:78):solo?184:large?134:dense?76:96;
        tile.addView(voice,F,a.dp(height));
        a.space(tile,compact?6:large?16:8);
        TextView title=a.label(name+(mine?"（我）":""),solo&&!compact?25:large?20:16,a.ink,true);
        a.single(title);
        title.setGravity(Gravity.CENTER);
        tile.addView(title,F,W);
        a.space(tile,large?7:4);
        TextView micLabel=a.label("",large?14:12,a.sub,false);
        micLabel.setGravity(Gravity.CENTER);
        a.single(micLabel);
        tile.addView(micLabel,F,W);
        micLabels.put(peer,micLabel);
        updateMic(peer);
        if(solo&&connected&&!compact){
            a.space(tile,26);
            LinearLayout invite=a.row();
            invite.setGravity(Gravity.CENTER);
            a.press(invite,0,8,this::invite);
            a.pad(invite,14,0);
            invite.addView(a.icon("people",a.blue,19),a.dp(20),a.dp(20));
            a.space(invite,8);
            invite.addView(a.label("邀请参会",15,a.blue,true));
            tile.addView(invite,W,a.dp(48));
        }
        return tile;
    }
    private void updateMic(String peer) {
        TextView label=micLabels.get(peer);
        if(label==null)return;
        boolean quiet=self.equals(peer)?muted:quietPeers.contains(peer);
        String role=isPresenter(peer)?"主讲人  ·  ":host&&self.equals(peer)?"主持人  ·  ":"";
        updateLabel(label,role+(quiet?"已静音":"麦克风已打开"));
        label.setTextColor(quiet?a.sub:a.blue);
        voices.get(peer).silence(quiet);
    }
    @Override public void onLevel(String peer,float level) {
        VoicePrint voice=voices.get(peer);
        if(voice!=null&&!closed)voice.level(level);
    }
    @Override public void onState(String value) {
        if(closed)return;
        connected=value.equals("connected");failed=value.equals("failed");
        if(value.equals("ended")||value.equals("rejected")){
            a.toast(value.equals("ended")?"会议已结束":"入会授权已失效，请重新加入");
            finish(false);return;
        }
        if(value.equals("reconnecting")||failed){
            if(!remote.isEmpty())onShare(remote,false);
            captions.disconnect();openOnJoin=false;
        }
        state=connected?"已连接":failed?"连接中断  ·  点此重试":value.equals("connecting")?"正在连接…":"网络中断，正在重连…";
        if(connected) {
            a.devices.connected(id);
            refresh();
            if(openOnJoin) {openOnJoin=false;mic();}
        }
        tiles();
    }
    @Override public void onEvent(JSONObject packet) {
        if(closed)return;
        tools.event(packet);captions.onEvent(packet);
        JSONObject d=packet.optJSONObject("data");if(d==null)return;
        switch(packet.optString("type")){
        case "joined":
            self=d.optString("peer_id");peers.clear();quietPeers.clear();
            JSONArray list=d.optJSONArray("participants");
            if(list!=null)for(int i=0;i<list.length();i++) {
                JSONObject peer=list.optJSONObject(i);if(peer!=null)peers.put(peer.optString("id"),peer);
            }
            tiles();break;
        case "peer-joined":peers.put(d.optString("id"),d);tiles();break;
        case "peer-left":peers.remove(d.optString("id"));quietPeers.remove(d.optString("id"));tiles();break;
        case "broadcast":
            String kind=d.optString("type"),from=packet.optString("from");
            if(from.isEmpty()&&"sfu".equals(d.optString("source"))&&kind.equals("floor-state"))refresh();
            if(peers.containsKey(from)&&(kind.equals("mute")?quietPeers.add(from):kind.equals("unmute")&&quietPeers.remove(from)))updateMic(from);
            break;
        }
    }
    @Override public void onShare(String peer,boolean visible) {
        if(closed||!visible&&!remote.equals(peer))return;
        if(!visible)exitViewer();
        if(visible&&remote.equals(peer))return;
        remote=visible?peer:"";zoom=false;stage();
    }
    @Override public void onMuted(boolean value) {
        if(closed)return;
        muted=value;foreground();controls();updateMic(self);
    }
    @Override public void onNotice(String message) { if(!closed)a.toast(message); }
    @Override public void onLocalShare(boolean value) {
        if(closed)return;
        sharing=value;foreground();badges();
    }
    void project(Intent grant) {
        if(!connected||closed||!holds(true)||paused()||switching())return;
        sharing=true;
        if(foreground()) media.startShare(grant);
        else {sharing=false;a.toast("暂时无法共享，请重试");}
    }
    void cancelPendingMic(){a.pendingMic=null;openOnJoin=false;}
    private boolean switching(){
        if(!a.devices.receiving()&&!a.devices.moving())return false;
        a.toast("正在切换设备，请稍候");return true;
    }
    private void mic(){
        if(!muted){media.setMuted(true);return;}
        if(!connected){a.toast("请等待会议连接");return;}
        if(!a.visible||switching()||!audio.allowMic())return;
        if(paused()){a.toast("主持人已暂停互动");return;}
        if(!holds(false)){request(false);return;}
        a.unmute(()->{
            if(closed||!a.visible||!connected||!holds(false)||paused()||switching()||!audio.allowMic())return;
            micAllowed=true;
            if(foreground())media.setMuted(false);
            else {micAllowed=false;a.toast("暂时无法开麦，请重试");}
        });
    }
    private void share(){
        if(sharing){media.stopShare();return;}
        if(!connected||paused()){a.toast("暂时无法共享");return;}
        if(switching())return;
        if(!holds(true)){request(true);return;}
        a.project();
    }

    private final Runnable refreshTask=this::refresh;
    private void refresh() {
        if(closed||!connected)return;
        handler.removeCallbacks(refreshTask);handler.postDelayed(refreshTask,5000);
        long token=++poll;
        api.floor(id,(d,e)->{
            if(closed||token!=poll||e!=null)return;
            updated(d);
        });
        if(api.isGuest())return;
        api.governance(id,(d,e)->{
            if(closed||token!=poll||e!=null)return;
            panel=d;
            requests();
        });
    }
    private static JSONArray array(JSONObject o,String key) {
        JSONArray v=o.optJSONArray(key);
        return v==null?new JSONArray():v;
    }
    private void requests(){
        int n=array(panel,"requests").length()+(host?array(floor,"hands").length()+array(floor,"screenRequests").length():0);
        lastRequests=n;
        badges();
    }
    private void updated(JSONObject d) {
        boolean prior=holds(false),wasHost=host,wasHosted=hosted;
        if(d.optLong("modeGen")<floor.optLong("modeGen")||d.optLong("floorGen")<floor.optLong("floorGen")||
            d.optLong("screenGen")<floor.optLong("screenGen"))return;
        boolean newLead=d.optLong("floorParticipantId")!=floor.optLong("floorParticipantId");
        floor=d;
        hosted="hosted".equals(d.optString("mode"));
        JSONObject you=d.optJSONObject("you");
        if(you!=null)host=you.optBoolean("host");
        if(!holds(false)||paused()){
            if(!muted)media.setMuted(true);
        } else if(!prior&&hosted)a.toast("已获得发言权，点开麦开始发言");
        if((!holds(true)||paused())&&sharing)media.stopShare();
        if(wasHosted!=hosted||wasHost!=host||prior!=holds(false))controls();
        if(newLead||wasHosted!=hosted||wasHost!=host)tiles();
        requests();
    }
    private void request(boolean screen){
        if(host){
            String key=screen?"screen":"floor";
            if(floor.optLong(key+"ParticipantId")>0)
                a.confirm("接管"+(screen?"共享":"发言"),"这将结束当前成员的"+(screen?"共享":"发言")+"。","确认接管",()->control(key+"/grant",seat));
            else control(key+"/grant",seat);
        } else {
            JSONObject you=floor.optJSONObject("you");
            boolean raised=you!=null&&you.optBoolean(screen?"screenRequested":"handRaised");
            String path=screen?"screen/request":"floor/hand";
            if(raised)a.confirm("正在等待主持人","要撤回刚才的申请吗？","撤回申请",()->control(path+"/cancel",null));
            else control(path,null);
        }
    }
    private void control(String path,Long target){
        api.control(id,path,target,(d,e)->{
            if(closed)return;
            if(e!=null){a.toast(e);return;}
            updated(d);
            if(path.endsWith("/grant")&&target!=null&&target==seat) {
                if(path.startsWith("floor")&&holds(false))mic();
                else if(path.startsWith("screen")&&holds(true))share();
            } else a.toast("已提交");
            refresh();
        });
    }
    private void manage(String action,Long target,Boolean enabled) {
        api.manage(id,action,target,enabled,(d,e)->{
            if(closed)return;
            a.toast(e==null?"已更新会议":e);refresh();
        });
    }
    private void members() {
        UI.Sheet s=a.sheet("会议成员");
        if(!api.isGuest()){
            for(int kind=0;kind<3;kind++){
                JSONArray waiting=kind==0?array(panel,"requests"):array(floor,kind==1?"hands":"screenRequests");
                if(kind!=0&&!host)continue;
                final int what=kind;
                for(int i=0;i<waiting.length();i++){
                    JSONObject row=waiting.optJSONObject(i);if(row==null)continue;
                    long pid=row.optLong(what==0?"userId":"participantId");
                    String name=what==0?row.optString("name"):row.optString("displayName");
                    s.body.addView(a.label(name+" 申请"+new String[]{"加入会议","发言","共享屏幕"}[what],16,a.ink,true));
                    LinearLayout buttons=a.row();
                    for(boolean allow:new boolean[]{true,false}){
                        a.flex(buttons,a.secondary(allow?"同意":"拒绝",()->{
                            s.dismiss();
                            if(what==0)manage(allow?"approve":"deny",pid,null);
                            else control((what==1?"floor/":"screen/")+(allow?"grant":"deny"),pid);
                        }));
                        a.space(buttons,6);
                    }
                    s.body.addView(buttons);a.space(s.body,16);
                }
            }
        }
        for(Map.Entry<String,JSONObject> member:peers.entrySet()){
            String peer=member.getKey();
            long pid=member.getValue().optLong("participantId");
            boolean mine=peer.equals(self);
            String name=member.getValue().optString("name","参会者")+(mine?"（我）":"");
            String detail=(mine?muted:quietPeers.contains(peer))?"已静音":"麦克风已打开";
            if(pid==floor.optLong("floorParticipantId"))detail="持有发言权";
            if(pid==floor.optLong("screenParticipantId"))detail="持有共享权";
            boolean mayManage=!mine&&pid>0&&(host||panel.optBoolean("moderator"));
            s.body.addView(a.item(name,detail,mayManage?()->{s.dismiss();manageMember(name,pid);}:null));
        }
        if(host||panel.optBoolean("moderator"))s.option("会议管理","等候室、锁定与发言模式",this::settings);
        s.option("邀请参会",null,this::invite);
        s.show();
    }
    private void manageMember(String name,long pid){
        UI.Sheet s=a.sheet(name);
        if(host&&hosted) {
            boolean voice=floor.optLong("floorParticipantId")==pid;
            boolean video=floor.optLong("screenParticipantId")==pid;
            s.option(voice?"收回发言权":"允许发言",null,()->control("floor/"+(voice?"revoke":"grant"),pid));
            s.option(video?"收回共享权":"允许共享",null,()->control("screen/"+(video?"revoke":"grant"),pid));
        }
        if(host){
            boolean co=panel.optLong("cohostPid")==pid;
            s.option(co?"取消联席主持人":"设为联席主持人",null,()->manage("cohost",pid,!co));
            s.option("移交主持人",null,()->a.confirm("移交主持人","将会议交给 "+name+" 管理？","确认移交",()->manage("transfer",pid,null)));
        }
        s.option("移出会议",null,()->a.confirm("移出会议","将 "+name+" 移出会议？","移出",()->manage("remove",pid,null)));
        s.show();
    }
    private void settings(){
        UI.Sheet s=a.sheet("会议管理");
        if(host)s.option(hosted?"改为自由讨论":"改为主持模式",hosted?"所有人都可发言":"由你分配发言和共享权限",()->
            api.mode(id,hosted?"open":"hosted",(d,e)->{if(!closed){if(e!=null)a.toast(e);else updated(d);refresh();}}));
        toggle(s,"锁定会议","locked","lock");
        toggle(s,"等候室","waitingRoom","waiting");
        toggle(s,"暂停互动","paused","pause");
        if(host&&panel.optBoolean("guestAvailable"))toggle(s,"访客入会","guestEnabled","guests");
        s.show();
    }
    private void toggle(UI.Sheet s,String title,String key,String action){
        boolean on=panel.optBoolean(key);
        s.option((on?"关闭":"开启")+title,null,()->manage(action,null,!on));
    }
    private void invite() {
        UI.Sheet s=a.sheet("邀请参会");
        s.option("复制会议号",MainActivity.pretty(id),()->a.copy(id));
        s.option("分享会议链接",null,()->a.shareRoom(room));
        if(!api.isGuest())s.option("邀请好友",null,()->a.contacts.invite(id));
        if(host&&panel.optBoolean("guestEnabled"))s.option("分享访客邀请","仅限本次会议",()->
            api.guestPass(id,(d,e)->{
                if(closed)return;
                if(e!=null)a.toast(e);
                else a.share(MainActivity.SITE+"/meeting/guest?room="+id+"#"+d.optString("value"));
            }));
        s.show();
    }
    private void more(){
        UI.Sheet s=a.sheet("更多操作");
        s.option("字幕与转录",captions.isOn()?"正在显示字幕":"在手机上识别和翻译",()->captions.show(host));
        s.option(sharing?"停止共享":holds(true)||host?"共享屏幕":"申请共享屏幕",null,this::share);
        if(!api.isGuest())s.option("个人随记","仅保存在本机",()->a.notes.show(api.userId(),id,room.optString("roomName")));
        if(tools.boardAvailable())s.option("白板",null,tools::board);
        if(hosted&&holds(false))s.option("结束发言",null,()->control("floor/yield",null));
        if(hosted&&holds(true))s.option("交还共享权",null,()->control("screen/yield",null));
        if(host||panel.optBoolean("moderator"))s.option("会议管理",null,this::settings);
        s.option("邀请参会",null,this::invite);
        if(deviceEnabled)s.option("连接设备","在另一台设备上继续会议",()->a.devices.show(id,seat,()->finish(false)));
        s.option("在后台继续会议","可从系统通知返回",()->a.moveTaskToBack(true));
        s.show();
    }
    void leaveSheet(){
        if(fullscreen){exitViewer();return;}
        if(closed)return;
        UI.Sheet s=a.sheet("离开会议？");
        s.body.addView(a.action("离开会议",0xffc53143,white,()->finish(true)));
        a.space(s.body,10);
        if(host){
            s.option("结束所有人的会议",null,()->a.confirm("结束会议","所有人都将离开，会议结束后无法重新加入。","确认结束",
                ()->api.end(id,(d,e)->{if(!closed){if(e!=null)a.toast(e);else finish(false);}})));
        }
        s.option("在后台继续会议","保持当前麦克风状态",()->a.moveTaskToBack(true));
        s.body.addView(a.secondary("留在会议",s::dismiss));
        s.show();
    }
}
