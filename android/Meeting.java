package space.plainlist.flow;

import android.Manifest;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.os.*;
import android.text.TextUtils;
import android.view.*;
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
    private final Map<String,View> rings=new HashMap<>();
    private final Map<String,TextView> micLabels=new HashMap<>();
    private final Set<String> quietPeers=new HashSet<>();
    private JSONObject floor=new JSONObject(), panel=new JSONObject();
    private LinearLayout roster,controls,container,screen,top;
    private FrameLayout stage;
    private TextView status,line,chat,people,notice;
    private final boolean deviceEnabled;
    private boolean compact,dark;
    private int maxColumns;
    private boolean closed,host,hosted,connected,openOnJoin,failed,zoom;
    boolean micAllowed,muted=true,sharing;
    private String self="",remote="",currentLine="",state="正在连接…";
    private long poll;
    private int lastRequests;
    private static final int green=0xff0b946c;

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
        TextView title=a.label(room.optString("roomName","Flow 会议"),18,a.ink,true);
        a.single(title);
        details.addView(title);
        a.space(details,4);
        details.addView(a.label(MainActivity.pretty(id)+"   ·   邀请",14,a.blue,true));
        a.press(details,0,14,this::invite);
        a.pad(details,6,4);
        a.flex(top,details);
        Chronometer clock=new Chronometer(a);
        clock.setBase(SystemClock.elapsedRealtime()-Math.max(0,System.currentTimeMillis()-started));
        clock.setTextSize(15);clock.setTextColor(a.sub);clock.start();
        top.addView(clock,W,W);
        a.space(top,6);
        top.addView(a.action("离开",a.dark?0xff472431:0xffffe6ea,a.red,this::leaveSheet),W,W);
        screen.addView(top);
        status=a.label(state,14,a.sub,true);
        status.setGravity(Gravity.CENTER);
        status.setOnClickListener(v->{if(failed)media.retry();else members();});
        a.pad(status,8,4);
        screen.addView(status);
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
        controls.setBackgroundColor(a.surface);
        container.addView(controls);
        layout();
        stage();controls();caption();
    }
    private void layout() {
        container.setOrientation(compact?LinearLayout.HORIZONTAL:LinearLayout.VERTICAL);
        screen.setLayoutParams(new LinearLayout.LayoutParams(compact?0:F,compact?F:0,1));
        controls.setOrientation(compact?LinearLayout.VERTICAL:LinearLayout.HORIZONTAL);
        controls.setLayoutParams(new LinearLayout.LayoutParams(compact?a.dp(82):F,compact?F:W));
        a.pad(top,14,compact?2:9);
        line.setMaxLines(compact?2:5);
    }
    private void caption(){
        if(line==null)return;
        line.setText(currentLine);
        line.setVisibility(currentLine.isEmpty()?View.GONE:View.VISIBLE);
        badges();
    }
    private void badges(){
        if(closed||people==null)return;
        updateLabel(people,"成员 "+Math.max(1,peers.size()));
        updateLabel(chat,tools.unread()>0?"聊天 "+Math.min(99,tools.unread()):"聊天");
        String text=sharing?"正在共享屏幕  ·  点此停止":lastRequests>0?lastRequests+" 项入会或发言申请":
            captions.isRecording()?"正在本机转录":paused()?"主持人已暂停互动":"";
        updateLabel(notice,text);notice.setVisibility(text.isEmpty()?View.GONE:View.VISIBLE);
        updateLabel(status,state);
        int color=failed?a.red:connected?a.blue:a.sub;
        if(status.getCurrentTextColor()!=color)status.setTextColor(color);
    }
    private static void updateLabel(TextView view,String value) {
        if(!TextUtils.equals(view.getText(),value))view.setText(value);
    }
    private TextView control(String symbol,String name,boolean active,Runnable run){
        LinearLayout cell=a.col();cell.setGravity(Gravity.CENTER);
        a.press(cell,0,16,()->{controls.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);run.run();});
        a.pad(cell,0,compact?2:9);
        View icon=a.icon(symbol,active?white:a.ink,23);
        icon.setBackground(a.round(active?accent:a.bg,24));
        cell.addView(icon,a.dp(48),a.dp(compact?32:42));
        a.space(cell,compact?2:5);
        TextView title=a.label(name,13,active?a.blue:a.ink,true);
        title.setGravity(Gravity.CENTER);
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
        media.unbindScreen();
        stage.removeAllViews();
        rings.clear();
        micLabels.clear();
        roster=null;
        if(!remote.isEmpty()) {
            a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            SurfaceViewRenderer video=new SurfaceViewRenderer(a);
            stage.setBackgroundColor(Color.BLACK);
            stage.addView(video,new FrameLayout.LayoutParams(W,W,Gravity.CENTER));
            media.bindScreen(video,remote);
            video.setOnClickListener(v->{
                zoom=!zoom;
                video.setLayoutParams(new FrameLayout.LayoutParams(zoom?F:W,zoom?F:W,Gravity.CENTER));
                video.setScalingType(zoom?org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FILL:
                        org.webrtc.RendererCommon.ScalingType.SCALE_ASPECT_FIT);
            });
        } else {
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
    private void tiles() {
        if(closed)return;
        badges();
        if(!remote.isEmpty())return;
        rings.clear();
        micLabels.clear();
        roster.removeAllViews();
        int count=Math.max(1,peers.size());
        int columns=Math.min(count,maxColumns);
        int i=0;
        LinearLayout band=null;
        Set<String> ids=peers.isEmpty()?Collections.singleton(self):peers.keySet();
        for(String peer:ids) {
            if(i++%columns==0){band=a.row();roster.addView(band);}
            boolean mine=self.equals(peer);
            String name=mine?display:peers.get(peer).optString("name","参会者");
            if(name.isEmpty())name="参会者";
            LinearLayout tile=a.col();tile.setGravity(Gravity.CENTER);
            a.pad(tile,6,compact?8:count==1?24:16);
            a.press(tile,count==1?0:a.surface,24,this::members);
            int size=compact?54:count==1?108:62;
            FrameLayout avatar=new FrameLayout(a);
            TextView initial=a.label(name.substring(0,name.offsetByCodePoints(0,1)).toUpperCase(Locale.ROOT),count==1&&!compact?40:24,mine?white:a.blue,true);
            initial.setGravity(Gravity.CENTER);
            initial.setBackground(a.round(mine?accent:a.soft,size));
            avatar.addView(initial,new FrameLayout.LayoutParams(a.dp(size),a.dp(size),Gravity.CENTER));
            avatar.setBackground(a.round(a.soft,100));
            rings.put(peer,avatar);
            tile.addView(avatar,a.dp(size+16),a.dp(size+16));
            a.space(tile,compact?6:14);
            TextView title=a.label(name+(mine?"（我）":""),count==1?21:16,a.ink,true);
            a.single(title);
            tile.addView(title,W,W);
            a.space(tile,5);
            TextView micLabel=a.label("",13,a.sub,false);
            tile.addView(micLabel,W,W);
            micLabels.put(peer,micLabel);
            updateMic(peer);
            if(count==1&&connected&&!compact){
                a.space(tile,22);
                tile.addView(a.secondary("邀请参会",this::invite),W,W);
            }
            LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(0,W,1);
            p.setMargins(a.dp(5),a.dp(5),a.dp(5),a.dp(5));
            band.addView(tile,p);
        }
        while(i++%columns!=0)a.flex(band,new Space(a));
    }
    private void updateMic(String peer) {
        TextView label=micLabels.get(peer);
        if(label==null)return;
        boolean quiet=self.equals(peer)?muted:quietPeers.contains(peer);
        updateLabel(label,quiet?"已静音":"麦克风已打开");
        label.setTextColor(quiet?a.sub:a.blue);
    }
    @Override public void onLevel(String peer,float level) {
        View ring=rings.get(peer);
        if(ring==null||closed)return;
        ((android.graphics.drawable.GradientDrawable)ring.getBackground()).setColor(level>0?green:a.soft);
        float scale=1+level*.065f;
        ring.animate().scaleX(scale).scaleY(scale).setDuration(130).start();
    }
    @Override public void onState(String value) {
        if(closed)return;
        connected=value.equals("connected");failed=value.equals("failed");
        if(value.equals("ended")||value.equals("rejected")){
            a.toast(value.equals("ended")?"会议已结束":"入会授权已失效，请重新加入");
            finish(false);return;
        }
        if(value.equals("reconnecting")||failed){captions.disconnect();openOnJoin=false;}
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
        floor=d;
        hosted="hosted".equals(d.optString("mode"));
        JSONObject you=d.optJSONObject("you");
        if(you!=null)host=you.optBoolean("host");
        if(!holds(false)||paused()){
            if(!muted)media.setMuted(true);
        } else if(!prior&&hosted)a.toast("已获得发言权，点开麦开始发言");
        if((!holds(true)||paused())&&sharing)media.stopShare();
        if(wasHosted!=hosted||wasHost!=host||prior!=holds(false))controls();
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
