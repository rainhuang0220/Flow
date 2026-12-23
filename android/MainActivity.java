package space.plainlist.flow;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.content.res.Configuration;
import android.graphics.*;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.util.*;
import java.util.regex.*;
import java.text.SimpleDateFormat;

public final class MainActivity extends UI {
    static final String SITE = "https://flow.plainlist.space";
    final Handler handler = new Handler(Looper.getMainLooper());
    FlowApi api;
    Contacts contacts;
    FrameLayout root;
    LinearLayout page;
    private int homeLayout;
    int tab;
    Meeting meeting;
    Runnable pendingMic;
    Devices devices;
    MeetingNotes notes;
    boolean visible;
    private boolean joining;

    private TextView waitText;
    private SharedPreferences prefs;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        palette();
        api = new FlowApi(this);
        contacts = new Contacts(this,api);
        devices = new Devices(this,api);
        notes = new MeetingNotes(this);
        prefs = getSharedPreferences("preferences",MODE_PRIVATE);
        root = new FrameLayout(this);
        root.setOnApplyWindowInsetsListener((v,i) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets safe = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(safe.left,safe.top,safe.right,safe.bottom);
            }
            return i;
        });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,this::back);
        api.onExpired = () -> {
            devices.close();
            if (meeting != null) meeting.finish(false);
            dismissSheets();
            render(0);
            toast("登录已过期，请重新登录");
        };
        api.onWaiting = room -> {

            if (waitText != null) waitText.setText("正在等候主持人批准，返回可取消申请");
        };
        render(state==null ? 0 : state.getInt("tab"));
        if (state == null) handleIntent(getIntent());
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE)!=0 && getIntent().hasExtra("captionTest")) {
            try { Class.forName("space.plainlist.flow.CaptionSmoke").getMethod("run",Activity.class).invoke(null,this); }
            catch (ReflectiveOperationException e) { throw new IllegalStateException(e); }
        }
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt("tab",tab);
    }
    @Override public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        boolean wasDark=dark;
        palette();
        if (meeting != null) meeting.draw();
        else if(!contacts.chatting() && (wasDark!=dark || tab==0 && homeLayout!=homeLayout(c))) render(tab);
        for (Sheet s : sheets) s.getWindow().setLayout(Math.min(dp(560),getResources().getDisplayMetrics().widthPixels),W);
    }
    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        handleIntent(i);
    }
    @Override public void onBackPressed() { back(); }
    private void back() {
        if (meeting != null) meeting.leaveSheet();
        else if(tab!=0) render(0);
        else moveTaskToBack(true);
    }
    @Override protected void onDestroy() {
        if(meeting!=null) meeting.finish(true);
        dismissSheets();
        contacts.dispose();
        devices.close();
        notes.close();
        api.close();
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
    @Override protected void onStart() {
        super.onStart();
        visible=true;
    }
    @Override protected void onStop() {
        visible=false;
        super.onStop();
    }
    @Override protected void onResume() {
        super.onResume();
        if (meeting != null) meeting.resume();
    }

    private static int homeLayout(Configuration config) {
        return config.screenWidthDp>=620?2:config.screenWidthDp>=360?1:0;
    }
    void render(int index) { render(index,false); }
    private void render(int index,boolean animate) {
        if (meeting != null || isDestroyed() || isFinishing()) return;
        contacts.dispose();
        tab=index;
        root.setBackgroundColor(bg);
        root.removeAllViews();
        LinearLayout shell=new LinearLayout(this) {
            @Override protected void onMeasure(int width,int height) {
                int available=Math.min(dp(760),MeasureSpec.getSize(width));
                super.onMeasure(MeasureSpec.makeMeasureSpec(available,MeasureSpec.EXACTLY),height);
            }
        };
        shell.setOrientation(LinearLayout.VERTICAL);
        root.addView(shell,new FrameLayout.LayoutParams(F,F,Gravity.CENTER_HORIZONTAL));
        ScrollView scroll=new ScrollView(this);
        scroll.setVerticalScrollBarEnabled(false);
        flex(shell,scroll);
        page=col();
        scroll.addView(page);
        pad(page,20,16);
        LinearLayout top=row();
        TextView title=label(new String[]{"Flow","好友","我的"}[tab],32,ink,true);
        title.setLetterSpacing(-.04f);
        top.addView(title);
        if(tab==0) {
            View dot=new View(this);
            dot.setBackground(round(accent,9));
            LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(dp(9),dp(9));
            p.setMargins(dp(3),dp(9),0,0);
            top.addView(dot,p);
        }
        flex(top,new Space(this));
        if (tab!=2) {
            String name = api.loggedIn()?api.displayName():"登录";
            TextView login = action(name,soft,blue,()->{
                if(api.loggedIn())render(2,true);
                else auth(false,"",2,()->{});
            });
            login.setMaxWidth(dp(155)); single(login);
            login.setMinHeight(dp(48)); top.addView(login,W,W);
        }
        page.addView(top);
        space(page,24);
        if (tab==0) home();
        if (tab==1) contacts.render(page);
        if (tab==2) account();
        space(page,22);
        LinearLayout nav=row();
        nav.setBackgroundColor(surface);
        pad(nav,10,7);
        for(int i=0;i<3;i++) {
            int target=i;
            boolean selected=i==tab;
            LinearLayout cell=col();
            cell.setGravity(Gravity.CENTER);
            int tint=selected?blue:sub;
            View symbol=icon(new String[]{"meeting","people","user"}[i],tint,23);
            if(selected) symbol.setBackground(round(soft,22));
            cell.addView(symbol,dp(66),dp(33));
            space(cell,3);
            cell.addView(label(new String[]{"会议","好友","我的"}[i],13,tint,selected),W,W);
            press(cell,0,24,()->{ if(tab!=target)render(target,true);else scroll.smoothScrollTo(0,0); });
            cell.setSelected(selected);
            flex(nav,cell);
        }
        shell.addView(nav);
        if(animate && sheets.isEmpty() && android.animation.ValueAnimator.areAnimatorsEnabled()){
            page.setTranslationY(dp(7));
            page.animate().translationY(0).setDuration(160)
                .setInterpolator(new android.view.animation.DecelerateInterpolator()).start();
        }
    }

    private void home() {
        homeLayout=homeLayout(getResources().getConfiguration());
        boolean wide=homeLayout==2;
        LinearLayout area=wide?row():col();
        FrameLayout main=new FrameLayout(this);
        press(main,accent,28,()->join(""));
        main.addView(new Orbit(this),F,F);
        LinearLayout words=col();
        pad(words,22,23);
        words.addView(label(format(System.currentTimeMillis(),"M 月 d 日  ·  EEEE"),14,0xffe2edff,false));
        space(words,34);
        words.addView(label("加入会议",30,white,true));
        space(words,6);
        words.addView(label(getResources().getConfiguration().screenWidthDp<360 || getResources().getConfiguration().fontScale>1.15f?
            "会议号或邀请链接":"输入会议号或邀请链接",14,0xffe6efff,false));
        if(getResources().getConfiguration().fontScale>1.3f)main.getChildAt(0).setVisibility(View.GONE);
        main.addView(words,F,W);
        if(wide) flex(area,main); else area.addView(main);
        space(area,12);
        LinearLayout actions=wide?col():row();
        for(int i=0;i<2;i++) {
            boolean schedule=i==1;
            LinearLayout cell=row();
            press(cell,surface,21,()->requireLogin(()->create(schedule)));
            pad(cell,getResources().getConfiguration().screenWidthDp<380?9:14,19);
            View mark=icon(schedule?"calendar":"plus",blue,24);
            mark.setBackground(round(soft,13));
            cell.addView(mark,dp(38),dp(38));
            space(cell,8);
            TextView actionName=label(schedule?"预定会议":"发起会议",16,ink,true);
            actionName.setAutoSizeTextTypeUniformWithConfiguration(12,16,1,android.util.TypedValue.COMPLEX_UNIT_SP);
            actionName.setMaxLines(1);
            flex(cell,actionName);
            if(i>0)space(actions,12);
            if(wide) actions.addView(cell); else flex(actions,cell);
        }
        if(wide) flex(area,actions); else area.addView(actions);
        page.addView(area);
        space(page,25);
        LinearLayout recent=row();
        flex(recent,label("最近会议",21,ink,true));
        if (api.loggedIn()) recent.addView(action("全部记录",0,blue,()->history(1)),W,W);
        page.addView(recent);
        space(page,12);
        if (!api.loggedIn()) {
            LinearLayout box=col();
            box.setBackground(round(surface,22));
            pad(box,20,20);
            box.addView(label("登录后同步会议记录",17,ink,true));
            space(box,8);
            box.addView(label("在手机上继续之前的会议，或查看接下来的安排。",14,sub,false));
            space(box,18);
            box.addView(secondary("登录或注册",()->requireLogin(()->{})));
            page.addView(box);
        } else {
            LinearLayout list=col();
            page.addView(list);
            meetings(list,1,6,false);
        }
    }

    // The clock uses the phone's time and invalidates once per minute.
    private class Orbit extends View {
        final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
        final Runnable tick=()->invalidate();
        Orbit(Context c) { super(c); }
        @Override protected void onDetachedFromWindow() { removeCallbacks(tick);super.onDetachedFromWindow(); }
        @Override protected void onDraw(Canvas c) {
            float r=Math.min(getHeight()*.32f,getWidth()*.155f);
            if(r<dp(30)) return;
            c.translate(getWidth()-r-dp(23),getHeight()/2f);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(dp(1));
            for(int n=0;n<9;n++){
                p.setColor(Color.argb(58-n*6,255,255,255));
                c.drawCircle(0,0,r*(1.05f+n*.16f),p);
            }
            p.setStrokeCap(Paint.Cap.ROUND);
            for(int i=0;i<60;i++){
                boolean hour=i%5==0;
                p.setStrokeWidth(hour?dp(2):dp(1));
                p.setColor(hour?white:0x85ffffff);
                c.drawLine(0,-r*.92f,0,-r*(hour?.81f:.88f),p);
                c.rotate(6);
            }
            Calendar now=Calendar.getInstance();
            int m=now.get(Calendar.MINUTE);
            p.setColor(white);
            p.setStrokeWidth(dp(3));
            c.save();c.rotate(now.get(Calendar.HOUR)*30+m*.5f);c.drawLine(0,0,0,-r*.44f,p);c.restore();
            c.rotate(m*6);
            c.drawLine(0,0,0,-r*.67f,p);
            p.setStyle(Paint.Style.FILL);
            c.drawCircle(0,0,dp(4),p);
            removeCallbacks(tick);
            postDelayed(tick,60010-System.currentTimeMillis()%60000);
        }
    }

    static String format(long time,String pattern) {
        return new SimpleDateFormat(pattern,Locale.CHINA).format(new Date(time));
    }
    static String pretty(String id) { return id.replaceFirst("^(\\d{3})(\\d{3})(\\d{3})$","$1 $2 $3"); }
    void account() {
        if (!api.loggedIn()) page.addView(button("登录或注册",()->requireLogin(()->{})));
        else {
            page.addView(item(api.displayName(),"@"+api.username(),null));
            space(page,12);
            page.addView(item("我的会议","预定、进行中和已结束的会议",()->history(1)));
            space(page,8);
            page.addView(item("连接设备","从其他设备接入进行中的会议",devices::connect));
            space(page,8);
            page.addView(item("本机随记","查找、导入和导出个人笔记",()->notes.list(api.userId())));
            space(page,8);
            page.addView(item("本机逐字稿","查看与导出会议记录",this::archive));
        }
        space(page,24);
        page.addView(label("入会设置",18,ink,true));
        space(page,10);
        Switch quiet=toggle("默认静音加入",prefs.getBoolean("quiet",true));
        quiet.setOnCheckedChangeListener((v,on)->prefs.edit().putBoolean("quiet",on).apply());
        page.addView(quiet);
        Switch speaker=toggle("默认使用扬声器",prefs.getBoolean("speaker",true));
        speaker.setOnCheckedChangeListener((v,on)->prefs.edit().putBoolean("speaker",on).apply());
        page.addView(speaker);
        space(page,24);
        page.addView(item("Flow 安卓版","0.1.0-dev.4   ·   Android 10+",null));
        if(api.loggedIn()) {
            space(page,22);
            page.addView(action("退出登录",surface,red,()->confirm("退出登录","本机逐字稿会保留，重新登录此账号后可查看。","退出",()->{devices.close();api.logout();render(0);})));
        }
    }
    private void archive(){ Captions.history(this,String.valueOf(api.userId())); }
    void confirm(String title,String detail,String action,Runnable ok) {
        Sheet s=sheet(title);
        s.body.addView(label(detail,16,sub,false));
        space(s.body,22);
        s.body.addView(action(action,0xffc63146,white,()->{s.dismiss();ok.run();}));
        s.show();
    }
    private void history(int n) {
        Sheet s=sheet("我的会议");
        meetings(s.body,n,12,true);
        s.show();
    }
    void meetings(LinearLayout list,int n,int limit,boolean all) {
        TextView loading=label("正在加载…",15,sub,false);
        list.addView(loading);
        api.mine(n,limit,null,(data,error)->{
            if(!all && list.getParent()!=page)return;
            list.removeView(loading);
            if(error!=null) {
                list.addView(item("点击重试",error,()->{list.removeAllViews();meetings(list,n,limit,all);}));
                return;
            }
            JSONArray items=data.optJSONArray("items");
            if(items==null||items.length()==0) list.addView(item("暂无会议记录","发起或加入会议后，记录会显示在这里。",null));
            for(int i=0;items!=null && i<items.length();i++) {
                JSONObject room=items.optJSONObject(i);
                if(room==null)continue;
                String id=room.optString("roomId");
                int status=room.optInt("status");
                long when=room.optLong("scheduledAt");
                String desc=when>0?format(when,"M月d日 HH:mm")+"  ·  ":"";
                String name=room.optString("roomName");
                LinearLayout tile=item(name,desc+pretty(id),()->roomDetails(room));
                TextView state=label(status==1?"进行中":status==2?"已预定":"已结束",13,status==1?blue:sub,true);
                tile.addView(state,1);
                list.addView(tile);
                space(list,8);
            }
            if(all) {
                LinearLayout pager=row();
                Sheet shown=null;
                for(Sheet sheet:sheets) if(sheet.body==list)shown=sheet;
                final Sheet s=shown;
                if(n>1)flex(pager,secondary("上一页",()->{if(s!=null)s.dismiss();history(n-1);}));
                space(pager,8);
                if(items!=null&&items.length()==limit&&data.optInt("total",Integer.MAX_VALUE)>n*limit)
                    flex(pager,secondary("下一页",()->{if(s!=null)s.dismiss();history(n+1);}));
                list.addView(pager);
            }
        });
    }
    void roomDetails(JSONObject room) {
        String id=room.optString("roomId");
        Sheet s=sheet(room.optString("roomName"));
        s.option("会议号  "+pretty(id),"点击复制",()->copy(id));
        if(room.optInt("status")!=0) {
            if(room.optLong("scheduledAt")<=System.currentTimeMillis())
                s.body.addView(button("加入会议",()->{s.dismiss();join(id);}));
            else s.body.addView(item("开始时间",format(room.optLong("scheduledAt"),"M月d日 HH:mm"),null));
            s.option("分享邀请",null,()->shareRoom(room));
            if(room.optBoolean("host") || room.optLong("hostId")==api.userId()) {
                s.option("邀请好友",null,()->contacts.invite(id));
                if(room.optInt("status")==2)s.option("取消预定",null,()->confirm("取消预定","取消后，其他人将无法加入这场会议。","取消预定",
                    ()->api.cancelSchedule(id,(d,e)->{toast(e==null?"已取消预定":e);dismissSheets();render(tab);})));
            }
        } else {
            s.body.addView(item("已结束",room.optInt("participantCount")+" 人参会  ·  参加 "+room.optInt("myDurationSeconds")/60+" 分钟",null));
            s.option("查看本机逐字稿",null,this::archive);
        }
        s.show();
    }
    void shareRoom(JSONObject room) {
        String id=room.optString("roomId");
        share(room.optString("roomName")+"\n"+(room.optLong("scheduledAt")>0?format(room.optLong("scheduledAt"),"M月d日 HH:mm")+"\n":"")+
            "会议号 "+pretty(id)+"\n"+SITE+"/meeting/"+id);
    }

    void requireLogin(Runnable then) {
        if(api.loggedIn())then.run();
        else auth(false,"",tab,then);
    }
    private EditText password(String hint) {
        EditText pass=input(hint);
        pass.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
        return pass;
    }
    private TextView errorLine(LinearLayout body) {
        TextView error=label("",14,red,false);
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        pad(error,0,8);
        body.addView(error);
        return error;
    }
    private void auth(boolean register,String username,int destination,Runnable then) {
        Sheet s=sheet(register?"创建账号":"登录 Flow");
        EditText user=input("用户名"), pass=password("密码"), again=password("确认密码");
        user.setText(username);
        user.setAutofillHints(View.AUTOFILL_HINT_USERNAME);
        pass.setAutofillHints(View.AUTOFILL_HINT_PASSWORD);
        user.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        s.body.addView(user);
        space(s.body,12);
        s.body.addView(pass);
        if(register){space(s.body,12);s.body.addView(again);}
        TextView error=errorLine(s.body);
        String title=register?"注册":"登录";
        TextView ok=button(title,null);
        TextView toggle=action(register?"已有账号，去登录":"创建新账号",0,blue,()->{
            s.dismiss();auth(!register,user.getText().toString(),destination,then);
        });
        api.config((d,e)->{
            if(e==null&&"closed".equals(d.optString("registration"))&&!register)toggle.setVisibility(View.GONE);
            if(e==null&&register)pass.setHint("密码，至少 "+d.optInt("minimumPasswordLength",2)+" 位");
        });
        Runnable submit=()->{
            if(!ok.isEnabled())return;
            String name=user.getText().toString().trim(),pw=pass.getText().toString();
            if(name.length()<2||name.length()>20){error.setText("用户名应为 2 至 20 个字符");return;}
            if(pw.isEmpty()){error.setText("请输入密码");return;}
            if(register&&!pw.equals(again.getText().toString())){error.setText("两次密码不同");return;}
            ok.setEnabled(false);toggle.setEnabled(false);ok.setText("请稍候…");
            FlowApi.Callback done=(d,e)->{
                if(!s.isShowing()){if(api.loggedIn())render(tab);return;}
                ok.setEnabled(true);toggle.setEnabled(true);ok.setText(title);
                if(e!=null){error.setText(e);return;}
                s.dismiss();render(destination);then.run();
            };
            if(register) api.register(name,pw,name,(d,e)->{
                if(e==null&&s.isShowing())api.login(name,pw,done);
                else done.done(d,e);
            });
            else api.login(name,pw,done);
        };
        ok.setOnClickListener(v->submit.run());
        submit(register?again:pass,submit);
        s.body.addView(ok);s.body.addView(toggle);
        s.show();s.focus(username.isEmpty()?user:pass);
    }

    private void create(boolean schedule) {
        Sheet s=sheet(schedule?"预定会议":"发起会议");
        EditText title=input(api.displayName()+"的会议");
        title.setFilters(new InputFilter[]{new InputFilter.LengthFilter(100)});
        s.body.addView(title);
        space(s.body,12);
        Calendar when=Calendar.getInstance();
        when.add(Calendar.HOUR_OF_DAY,1);
        when.set(Calendar.SECOND,0);when.set(Calendar.MILLISECOND,0);
        if(schedule) {
            TextView pick=secondary(format(when.getTimeInMillis(),"M月d日  EEEE  HH:mm"),null);
            pick.setOnClickListener(v->{
                DatePickerDialog date=new DatePickerDialog(this,(picker,y,m,d)->{
                    new TimePickerDialog(this,(p,h,min)->{
                        when.set(y,m,d,h,min);
                        pick.setText(format(when.getTimeInMillis(),"M月d日  EEEE  HH:mm"));
                    },when.get(Calendar.HOUR_OF_DAY),when.get(Calendar.MINUTE),true).show();
                },when.get(Calendar.YEAR),when.get(Calendar.MONTH),when.get(Calendar.DAY_OF_MONTH));
                date.getDatePicker().setMinDate(System.currentTimeMillis());
                date.show();
            });
            s.body.addView(pick);space(s.body,12);
        }
        EditText pass=password("会议密码（可选）");
        pass.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        s.body.addView(pass);
        space(s.body,10);
        Switch hosted=toggle("主持模式",false);
        s.body.addView(hosted);
        TextView tip=label("自由发言，最多 20 人",14,sub,false);
        hosted.setOnCheckedChangeListener((v,on)->tip.setText(on?"主持人分配发言和共享权限，最多 50 人":"自由发言，最多 20 人"));
        s.body.addView(tip);
        Switch waiting=toggle("等候室",false);
        s.body.addView(waiting);
        Switch quiet=toggle("静音入会",prefs.getBoolean("quiet",true));
        if(!schedule)s.body.addView(quiet);
        TextView error=errorLine(s.body);
        String text=schedule?"确认预定":"开始会议";
        TextView ok=button(text,null);
        ok.setOnClickListener(v->{
            String name=title.getText().toString().trim(),pw=pass.getText().toString();
            if(schedule&&when.getTimeInMillis()<=System.currentTimeMillis()+60000){
                error.setText("请选择至少一分钟后的时间");return;
            }
            boolean h=hosted.isChecked();
            ok.setEnabled(false);ok.setText("创建中…");
            s.setCancelable(false);
            api.create(name.isEmpty()?title.getHint().toString():name,pw,h?50:20,h?"hosted":"open",
                schedule?when.getTimeInMillis():null,waiting.isChecked(),(room,e)->{
                s.setCancelable(true);
                ok.setEnabled(true);ok.setText(text);
                if(!s.isShowing())return;
                if(e!=null){error.setText(e);return;}
                s.dismiss();render(0);
                if(schedule)roomDetails(room);
                else enter(room.optString("roomId"),pw,quiet.isChecked());
            });
        });
        s.body.addView(ok);s.show();
    }
    private void handleIntent(Intent intent) {
        if (meeting!=null || joining) return;
        if("space.plainlist.flow.JOIN".equals(intent.getAction())){dismissSheets();join("");}
        else if("space.plainlist.flow.CREATE".equals(intent.getAction())){dismissSheets();requireLogin(()->create(false));}
        else if(Intent.ACTION_VIEW.equals(intent.getAction()))openLink(intent.getData());
        else if(Intent.ACTION_SEND.equals(intent.getAction())) {
            String text=intent.getStringExtra(Intent.EXTRA_TEXT);
            if(text==null)return;
            Matcher link=Pattern.compile("https://flow[.]plainlist[.]space/(meeting|invite)/[^\\s]+").matcher(text);
            if(link.find()) openLink(Uri.parse(link.group()));
            else join(text.trim().replaceAll("[\\s-]","").matches("[0-9]{9}")?text:"");
        }
    }
    private void openLink(Uri uri) {
        if(uri==null||!"https".equals(uri.getScheme())||!"flow.plainlist.space".equals(uri.getEncodedAuthority()))return;
        String path=uri.getPath();
        if(path==null)return;
        if(path.matches("/meeting/[0-9]{9}"))join(uri.getLastPathSegment());
        else if(path.matches("/invite/[1-9][0-9]{0,18}")) requireLogin(()->contacts.incoming(uri.getLastPathSegment()));
        else if(path.equals("/meeting/guest")&&uri.getFragment()!=null&&String.valueOf(uri.getQueryParameter("room")).matches("[0-9]{9}")) {
            String room=uri.getQueryParameter("room");
            Sheet s=sheet("访客入会");
            s.body.addView(label("会议号 "+pretty(room)+"  ·  仅本次有效",15,sub,false));
            space(s.body,15);
            EditText name=input("你的称呼");
            s.body.addView(name);
            TextView error=errorLine(s.body);
            TextView ok=button("申请加入",null);
            ok.setOnClickListener(v->{
                String who=name.getText().toString().trim();
                if(who.isEmpty()){error.setText("请输入参会称呼");return;}
                ok.setEnabled(false);
                api.guest(room,uri.getFragment(),who,(d,e)->{
                    if(!s.isShowing()){if(api.isGuest())api.logout();return;}
                    if(e!=null){error.setText(e);ok.setEnabled(true);return;}
                    s.dismiss();enter(room,"",true);
                });
            });
            s.body.addView(ok);s.show();s.focus(name);
        } else toast("请使用完整的 Flow 邀请链接");
    }

    void join(String room) {
        Sheet s=sheet("加入会议");
        EditText id=input("123 456 789"), pass=password("会议密码（可选）");
        id.setInputType(InputType.TYPE_CLASS_PHONE);
        id.setTextSize(26);
        id.setLetterSpacing(.05f);
        id.setText(pretty(room));
        id.setSelection(id.length());
        id.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        pass.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        s.body.addView(id);
        TextView paste=action("粘贴会议号或邀请链接",0,blue,()->{
            ClipData data=getSystemService(android.content.ClipboardManager.class).getPrimaryClip();
            if(data==null||data.getItemCount()==0)return;
            String text=String.valueOf(data.getItemAt(0).getText()).trim();
            Matcher m=Pattern.compile("https://flow[.]plainlist[.]space/(meeting|invite)/[^\\s]+").matcher(text);
            if(m.find()){s.dismiss();openLink(Uri.parse(m.group()));return;}
            String value=text.replaceAll("[\\s-]","");
            if(!value.matches("[0-9]{9}")){toast("未找到有效的会议号或邀请链接");return;}
            id.setText(pretty(value));id.setSelection(id.length());
        });
        s.body.addView(paste);
        s.body.addView(pass);
        Switch quiet=toggle("静音入会",prefs.getBoolean("quiet",true));
        s.body.addView(quiet);
        TextView error=errorLine(s.body);
        Runnable attempt=()->{
            String code=id.getText().toString().replaceAll("[\\s-]","");
            if(!code.matches("[0-9]{9}")){error.setText("请输入 9 位会议号");return;}
            String pw=pass.getText().toString();
            requireLogin(()->{s.dismiss();enter(code,pw,quiet.isChecked());});
        };
        submit(pass,attempt);
        s.body.addView(button(api.loggedIn()?"加入会议":"登录并加入",attempt));
        s.show();if(room.isEmpty())s.focus(id);
    }
    private void enter(String id,String pw,boolean quiet) {
        if(joining||meeting!=null)return;
        Sheet wait=sheet("正在加入 "+pretty(id));
        joining=true;
        waitText=label("正在连接会议…",16,sub,false);
        wait.body.addView(waitText);
        space(wait.body,18);
        wait.body.addView(secondary("取消",wait::cancel));
        wait.setOnCancelListener(d->api.cancelJoin());
        wait.show();
        api.join(id,pw,(data,e)->{
            joining=false;waitText=null;
            boolean cancelled=!wait.isShowing();
            wait.dismiss();
            if(e!=null||cancelled) {
                if(e==null)api.leave(data.optLong("participantId"),null);
                if(api.isGuest()) api.logout();
                else if(!cancelled&&data.optInt("code")!=499)join(id);
                if(!cancelled&&e!=null)toast(e);
                return;
            }
            if(!visible) {
                api.leave(data.optLong("participantId"),null);
                if(api.isGuest())api.logout();
                toast("请在前台重新加入会议");
                render(0);
                return;
            }
            dismissSheets();contacts.dispose();
            meeting=new Meeting(this,data,prefs.getBoolean("speaker",true),quiet);
            meeting.start();
        });
    }
    void receiveMeeting(JSONObject data) {
        if(!visible || meeting!=null || !api.loggedIn() || api.isGuest() || data.optJSONObject("room")==null
                || data.optLong("participantId")<=0 || data.optString("joinToken").isEmpty()) {
            devices.close();toast("无法接入，请返回会议重试");return;
        }
        dismissSheets();
        contacts.dispose();
        meeting=new Meeting(this,data,prefs.getBoolean("speaker",true),true);
        meeting.start();
    }
    void unmute(Runnable ready) {
        if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)ready.run();
        else {
            pendingMic=ready;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},11);
        }
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if(code==11) {
            Runnable r=pendingMic;pendingMic=null;
            if(results.length>0&&results[0]==PackageManager.PERMISSION_GRANTED){if(r!=null)r.run();}
            else if(shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO))toast("仍可收听会议，发言需要麦克风权限");
            else {
                Sheet s=sheet("允许使用麦克风");
                s.option("打开系统权限设置","允许麦克风后，返回会议再次点开麦",()->
                    startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName()))));
                s.show();
            }
        }
    }
    void project(){
        startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(),12);
    }
    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        if(code==12) {
            if(meeting!=null&&result==RESULT_OK&&data!=null)meeting.project(data);
        } else if(!notes.result(code,result,data))Captions.exportResult(this,code,result,data);
    }
}
