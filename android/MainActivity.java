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
    private LinearLayout navigation;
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
                if(navigation!=null)navigation.setVisibility(i.isVisible(WindowInsets.Type.ime())?View.GONE:View.VISIBLE);
            }
            return i;
        });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,this::back);
        api.onExpired = () -> {
            draft="";
            joining=false;
            waitText=null;
            devices.close();
            if (meeting != null) meeting.finish(false);
            dismissSheets();
            render(0);
            toast("登录已过期，请重新登录");
        };
        api.onWaiting = room -> {

            if (waitText != null) waitText.setText("正在等候主持人批准，返回可取消申请");
        };
        if(state!=null) draft=state.getString("draft","");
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
        state.putString("draft",draft);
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
        if (meeting != null) meeting.back();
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
        if(homeNumber!=null) {
            if(homeNumber.hasFocus())hideKeyboard(homeNumber);
            homeNumber=null;
        }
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
        page.setClipToPadding(false);
        scroll.addView(page);
        final boolean small=homeLayout(getResources().getConfiguration())==0;
        int margin=small?18:24;
        page.setPadding(dp(margin),dp(12),dp(margin),dp(22));
        LinearLayout top=row();
        if(tab==0){
            top.addView(Identity.mark(this),dp(104),dp(33));
            flex(top,new Space(this));
            View tune=icon("sliders",ink,23);
            tune.setContentDescription("入会设置");
            press(tune,0,24,()->{
                Sheet settings=sheet("入会设置");
                audioPreferences(settings.body);
                settings.show();
            });
            LinearLayout.LayoutParams pos=new LinearLayout.LayoutParams(dp(48),dp(48));
            pos.setMarginEnd(-dp(10));
            top.addView(tune,pos);
        }else{
            TextView heading=label(tab==1?"好友":"我的",26,ink,true);
            heading.setMinHeight(dp(48));
            top.addView(heading);
            space(page,4);
        }
        page.addView(top);
        if(tab==0)home(scroll);
        else{
            space(page,18);
            if(tab==1)contacts.render(page);else account();
        }
        LinearLayout nav=navigation=col();
        nav.setBackgroundColor(bg);
        rule(nav,0);
        LinearLayout tabs=row();
        pad(tabs,8,4);
        String[] titles={"会议","好友","我的"};
        String[] icons={"meeting","people","profile"};
        for(int i=0;i<3;i++){
            int target=i;
            boolean selected=i==tab;
            LinearLayout cell=col();
            cell.setGravity(Gravity.CENTER);
            cell.setMinimumHeight(dp(62));
            int tint=selected?blue:sub;
            cell.addView(icon(icons[i],tint,24),dp(44),dp(29));
            space(cell,3);
            cell.addView(label(titles[i],12,tint,selected),W,W);
            press(cell,0,16,()->{
                if(tab!=target){
                    cell.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                    render(target,true);
                }else scroll.smoothScrollTo(0,0);
            });
            cell.setSelected(selected);
            flex(tabs,cell);
        }
        nav.addView(tabs,F,W);
        shell.addView(nav);
        if(animate && sheets.isEmpty() && android.animation.ValueAnimator.areAnimatorsEnabled()){
            page.setTranslationY(dp(5));
            page.animate().translationY(0).setDuration(155)
                .setInterpolator(new android.view.animation.DecelerateInterpolator()).start();
        }
    }

    private void rule(LinearLayout parent,int from){
        View lineView=new View(this);lineView.setBackgroundColor(line);
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(F,Math.max(1,Math.round(getResources().getDisplayMetrics().density*.5f)));
        params.setMarginStart(dp(from));parent.addView(lineView,params);
    }
    private String draft="";
    private EditText homeNumber;
    private void home(ScrollView scroll) {
        Configuration config=getResources().getConfiguration();
        homeLayout=homeLayout(config);
        boolean wide=homeLayout==2;
        boolean signed=api.loggedIn();
        boolean tight=config.screenHeightDp<700 || config.fontScale>1.2f;
        LinearLayout main=wide?row():col();
        LinearLayout entry=col();
        final Identity.Ribbon signal=new Identity.Ribbon(this);
        if(!wide){
            int fullHeight=Math.min(175,Math.max(86,(config.screenHeightDp-420)/2));
            int height=signed?(tight?62:90):(tight?90:fullHeight);
            int above=signed?5:tight?6:Math.min(52,Math.max(20,(config.screenHeightDp-630)/5));
            int below=signed?12:tight?16:42;
            LinearLayout.LayoutParams ribbon=new LinearLayout.LayoutParams(F,dp(height));
            ribbon.topMargin=dp(above);
            ribbon.bottomMargin=dp(below);
            ribbon.leftMargin=ribbon.rightMargin=-page.getPaddingLeft();
            page.addView(signal,ribbon);
            // Let the keyboard and split-screen take space from the artwork first.
            scroll.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->{
                if(b-t==ob-ot)return;
                float ratio=Math.min(1f,Math.max(0,b-t-dp(tight?350:368))/(float)dp(height+above+below));
                int h=Math.round(dp(height)*ratio);
                if(ribbon.height==h)return;
                ribbon.height=h;
                ribbon.topMargin=Math.round(dp(above)*ratio);
                ribbon.bottomMargin=Math.round(dp(below)*ratio);
                signal.setLayoutParams(ribbon);
            });
        }else space(page,18);
        // Keep the native IME, hardware keypad, cursor and accessibility editing.
        EditText number=new EditText(this){
            @Override public boolean onTextContextMenuItem(int id) {
                if(id==android.R.id.paste||id==android.R.id.pasteAsPlainText){
                    pasteInvitation();
                    return true;
                }
                return super.onTextContextMenuItem(id);
            }
        };
        homeNumber=number;
        number.setSingleLine();
        number.setBackground(null);
        boolean shortHint=(homeLayout==0 && config.fontScale>1.18f) || config.fontScale>1.55f;
        number.setHint(shortHint?"会议号":"输入 9 位会议号");
        number.setHintTextColor(sub);
        number.setContentDescription("会议号");
        number.setTextColor(ink);
        number.setTextSize(17);
        number.setRawInputType(InputType.TYPE_CLASS_NUMBER);
        number.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        number.setPadding(0,0,0,0);
        number.setIncludeFontPadding(false);
        number.setTypeface(Typeface.create(Typeface.DEFAULT,500,false));
        number.setMinHeight(dp(58));
        number.setFilters(new InputFilter[]{(src,start,end,dst,from,to)->{
            String next=dst.subSequence(0,from).toString()+src.subSequence(start,end)+dst.subSequence(to,dst.length());
            return RoomNumber.digits(next)==null?dst.subSequence(from,to):null;
        }});
        LinearLayout field=row();
        field.setMinimumHeight(dp(62));
        pad(field,16,3);
        flex(field,number);
        View clear=icon("close",sub,19);
        clear.setContentDescription("清空会议号");
        press(clear,0,22,()->{number.setText("");focusNumber(number);});
        field.addView(clear,dp(48),dp(48));
        LinearLayout paste=row();
        press(paste,0,10,this::pasteInvitation);
        paste.setMinimumHeight(dp(48));
        paste.setMinimumWidth(dp(56));
        paste.setGravity(Gravity.CENTER);
        paste.setContentDescription("粘贴会议号或邀请链接");
        paste.addView(icon("paste",blue,17),dp(21),dp(24));
        if(homeLayout!=0 && config.fontScale<1.25f){
            space(paste,3);
            paste.addView(label("粘贴",14,blue,true));
        }
        field.addView(paste,W,W);
        entry.addView(field);
        android.graphics.drawable.GradientDrawable outline=round(surface,17);
        field.setBackground(outline);
        field.setOnClickListener(v->focusNumber(number));
        number.setOnFocusChangeListener((v,on)->{
            outline.setStroke(on?dp(1):0,blue);
            if(on)signal.pulse();
        });
        TextView error=label("",14,red,false);
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        error.setVisibility(View.GONE);
        entry.addView(error);
        space(entry,12);
        LinearLayout go=row();
        go.setGravity(Gravity.CENTER);
        go.setMinimumHeight(dp(56));
        go.addView(label("加入会议",17,white,true));
        space(go,9);
        go.addView(icon("arrow",white,20),dp(22),dp(26));
        number.addTextChangedListener(new TextWatcher(){
            boolean formatting;
            int deletedSpace=-1;
            public void beforeTextChanged(CharSequence s,int start,int count,int after){
                if(!formatting)deletedSpace=count==1 && after==0 && start>0 &&
                    number.getSelectionStart()==start+1 && s.charAt(start)==' '?start:-1;
            }
            public void onTextChanged(CharSequence s,int start,int before,int count){}
            public void afterTextChanged(Editable e) {
                if(formatting)return;
                formatting=true;
                int pos=Math.max(0,number.getSelectionStart());
                String raw=e.toString();
                if(deletedSpace==pos && pos>0) {
                    raw=raw.substring(0,pos-1)+raw.substring(pos);
                    pos--;
                }
                String value=RoomNumber.digits(raw);
                if(value!=null) {
                    String grouped=RoomNumber.group(value);
                    if(!grouped.contentEquals(e)) {
                        int cursor=RoomNumber.digits(raw.substring(0,Math.min(pos,raw.length()))).length();
                        e.replace(0,e.length(),grouped);
                        number.setSelection(Math.min(e.length(),cursor+Math.max(0,cursor-1)/3));
                    }
                }
                draft=e.toString();
                clear.setVisibility(e.length()==0?View.GONE:View.VISIBLE);
                paste.setVisibility(e.length()==0?View.VISIBLE:View.GONE);
                int desired=e.length()==0?17:homeLayout==0||config.fontScale>1.18f?20:23;
                if(Math.abs(number.getTextSize()-desired*getResources().getDisplayMetrics().scaledDensity)>1f)number.setTextSize(desired);
                if(e.length()>0 && number.hasFocus())signal.pulse();
                error.setVisibility(View.GONE);
                number.setLetterSpacing(e.length()==0 || homeLayout==0 || getResources().getConfiguration().fontScale>1.2f?0:.065f);
                formatting=false;
            }
        });
        number.setText(draft);
        number.setSelection(number.length());
        Runnable attempt=()->{
            String id=RoomNumber.digits(number.getText().toString());
            if(id==null||id.length()!=9){
                if(number.length()>0){error.setText("请输入完整的 9 位会议号");error.setVisibility(View.VISIBLE);}
                focusNumber(number);return;
            }
            number.clearFocus();
            hideKeyboard(number);
            requireLogin(()->enter(id,"",prefs.getBoolean("quiet",true)));
        };
        submit(number,attempt);
        press(go,accent,17,attempt);
        entry.addView(go);
        if(wide)flex(main,entry);else main.addView(entry);
        space(main,wide?36:signed?16:tight?20:34);
        LinearLayout actions=wide?col():row();
        for(int i=0;i<2;i++){
            boolean schedule=i==1;
            LinearLayout cell=wide?row():col();
            cell.setGravity(wide?Gravity.CENTER_VERTICAL:Gravity.CENTER_HORIZONTAL);
            press(cell,0,14,()->requireLogin(()->create(schedule)));
            pad(cell,4,wide?10:8);
            View mark=icon(schedule?"plan":"launch",ink,wide?24:28);
            mark.setBackground(round(surface,26));
            int size=dp(wide?44:52);
            cell.addView(mark,size,size);
            space(cell,wide?13:10);
            TextView name=label(schedule?"预约会议":"发起会议",15,ink,true);
            name.setGravity(Gravity.CENTER);
            cell.addView(name,W,W);
            if(wide)actions.addView(cell);else flex(actions,cell);
        }
        if(wide)flex(main,actions);else main.addView(actions);
        page.addView(main);
        if(!signed)return;
        space(page,20);
        LinearLayout recent=row();
        flex(recent,label("最近会议",19,ink,true));
        TextView all=action("全部记录",0,sub,()->history(1));
        pad(all,4,4);all.setTextSize(14);all.setMinHeight(dp(48));
        recent.addView(all,W,W);
        page.addView(recent);
        LinearLayout list=col();
        page.addView(list);
        meetings(list,1,6,false);
    }
    private void focusNumber(EditText field) {
        field.requestFocus();
        field.post(()->getSystemService(android.view.inputmethod.InputMethodManager.class)
            .showSoftInput(field,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT));
    }
    private void hideKeyboard(View field){
        getSystemService(android.view.inputmethod.InputMethodManager.class)
            .hideSoftInputFromWindow(field.getWindowToken(),0);
    }
    private void pasteInvitation() {
        ClipData clip=getSystemService(android.content.ClipboardManager.class).getPrimaryClip();
        CharSequence value=clip==null||clip.getItemCount()==0?null:clip.getItemAt(0).getText();
        String text=value==null?"":value.toString().trim();
        String target=RoomNumber.link(text);
        if(target!=null) {
            hideKeyboard(homeNumber);
            openLink(Uri.parse(target));
            return;
        }
        String digits=RoomNumber.extract(text);
        if(digits==null){toast("未找到有效的会议号或邀请链接");return;}
        homeNumber.setText(digits);
        homeNumber.setSelection(homeNumber.length());
        hideKeyboard(homeNumber);
    }

    static String format(long time,String pattern) {
        return new SimpleDateFormat(pattern,Locale.CHINA).format(new Date(time));
    }
    static String pretty(String id) { return id.replaceFirst("^(\\d{3})(\\d{3})(\\d{3})$","$1 $2 $3"); }
    private void audioPreferences(LinearLayout group) {
        for(int i=0;i<2;i++){
            boolean mic=i==0;
            String key=mic?"quiet":"speaker";
            LinearLayout cell=row();
            cell.addView(icon(mic?"muted":"audio",ink,21),dp(25),dp(25));
            space(cell,14);
            Switch setting=toggle(mic?"默认静音加入":"使用扬声器",prefs.getBoolean(key,true));
            setting.setMinHeight(dp(60));
            setting.setOnCheckedChangeListener((v,on)->prefs.edit().putBoolean(key,on).apply());
            flex(cell,setting);
            group.addView(cell);
            if(mic)rule(group,39);
        }
    }
    private void shortcut(LinearLayout group,String symbol,String text,Runnable action){
        if(group.getChildCount()!=0)rule(group,39);
        LinearLayout cell=row();
        press(cell,0,10,action);
        cell.setMinimumHeight(dp(56));
        cell.addView(icon(symbol,ink,21),dp(25),dp(25));
        space(cell,14);
        flex(cell,label(text,16,ink,false));
        cell.addView(icon("next",sub,17),dp(22),dp(22));
        group.addView(cell);
    }
    void account() {
        boolean registered=api.loggedIn();
        LinearLayout account=row();
        press(account,0,16,registered?null:()->requireLogin(()->{}));
        pad(account,0,10);
        String name=registered?api.displayName():"登录或注册";
        if(TextUtils.isEmpty(name))name="Flow";
        View portrait;
        if(registered){
            TextView letter=label(name.substring(0,name.offsetByCodePoints(0,1)).toUpperCase(Locale.ROOT),26,white,true);
            letter.setGravity(Gravity.CENTER);
            portrait=letter;
        }else portrait=icon("profile",blue,32);
        portrait.setBackground(round(registered?accent:soft,36));
        account.addView(portrait,dp(66),dp(66));space(account,16);
        LinearLayout identity=col();
        TextView title=label(name,21,ink,true);
        single(title);
        identity.addView(title);space(identity,6);
        TextView secondary=label(registered?"@"+api.username():"同步会议和好友",14,sub,false);
        single(secondary);identity.addView(secondary);
        flex(account,identity);
        if(!registered)account.addView(icon("arrow",blue,22),dp(30),dp(32));
        page.addView(account);
        space(page,20);
        rule(page,0);
        LinearLayout links=col();
        if(registered){
            space(page,8);
            shortcut(links,"history","我的会议",()->history(1));
            shortcut(links,"laptop","连接设备",devices::connect);
            shortcut(links,"note","本机随记",()->notes.list(api.userId()));
            shortcut(links,"transcript","本机逐字稿",this::archive);
            page.addView(links);
            space(page,10);rule(page,0);
        }
        space(page,22);
        page.addView(label("入会设置",14,sub,true));
        space(page,5);
        audioPreferences(page);
        rule(page,0);
        if(registered){
            space(page,18);
            page.addView(action("退出登录",0,red,()->confirm("退出登录","本机随记和逐字稿会保留，重新登录此账号后可查看。","退出",()->{
                devices.close();draft="";api.logout();render(2);
            })));
        }
        space(page,22);
        String version="";
        try{version=getPackageManager().getPackageInfo(getPackageName(),0).versionName;}
        catch(PackageManager.NameNotFoundException ignored){}
        TextView build=label("Flow 安卓版  ·  "+version,13,sub,false);
        build.setGravity(Gravity.CENTER);page.addView(build);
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
                if(i>0)rule(list,0);
                LinearLayout tile=row();
                press(tile,0,10,()->roomDetails(room));pad(tile,0,14);
                TextView title=label(name,16,ink,true);
                single(title);
                LinearLayout detail=col();detail.addView(title);
                space(detail,5);
                TextView meta=label(desc+pretty(id),13,sub,false);
                meta.setTypeface(Typeface.create("sans-serif",Typeface.NORMAL));
                single(meta);
                detail.addView(meta);flex(tile,detail);
                space(tile,10);
                tile.addView(label(status==1?"进行中":status==2?"已预约":"已结束",13,status==1?blue:sub,status==1),W,W);
                space(tile,6);
                tile.addView(icon("next",sub,16),dp(18),dp(20));
                list.addView(tile);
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
                if(room.optInt("status")==2)s.option("取消预约",null,()->confirm("取消预约","取消后，其他人将无法加入这场会议。","取消预约",
                    ()->api.cancelSchedule(id,(d,e)->{toast(e==null?"已取消预约":e);dismissSheets();render(tab);})));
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
        user.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        if(register)pass.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        submit(register?again:pass,submit);
        s.body.addView(ok);s.body.addView(toggle);
        s.show();s.focus(username.isEmpty()?user:pass);
    }

    private void create(boolean schedule) {
        Sheet s=sheet(schedule?"预约会议":"发起会议");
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
        String text=schedule?"确认预约":"开始会议";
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
            String link=RoomNumber.link(text);
            if(link!=null) openLink(Uri.parse(link));
            else {
                String number=RoomNumber.extract(text);
                join(number==null?"":number);
            }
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
            String link=RoomNumber.link(text);
            if(link!=null){s.dismiss();openLink(Uri.parse(link));return;}
            String value=RoomNumber.extract(text);
            if(value==null){toast("未找到有效的会议号或邀请链接");return;}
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
        submit(id,attempt);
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
        wait.setOnCancelListener(d->{
            joining=false;
            waitText=null;
            api.cancelJoin();
        });
        wait.show();
        if(pw.isEmpty()&&!api.isGuest()){
            api.room(id,(info,error)->{
                if(!wait.isShowing())return;
                if(error==null && info.optBoolean("hasPassword") && info.optLong("hostId")!=api.userId()
                        && info.optInt("status")!=0) {
                    joining=false;waitText=null;wait.dismiss();
                    askPassword(id,quiet,false);
                }else if(error!=null) {
                    joining=false;waitText=null;wait.dismiss();
                    toast(error);
                }else admit(wait,id,pw,quiet);
            });
        }else admit(wait,id,pw,quiet);
    }
    private void askPassword(String id,boolean quiet,boolean retry) {
        Sheet gate=sheet("私密会议");
        gate.body.addView(label("会议号  "+pretty(id),16,sub,true));
        space(gate.body,16);
        EditText field=password("会议密码");
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        gate.body.addView(field);
        TextView error=errorLine(gate.body);
        if(retry)error.setText("密码不正确，请重试");
        Runnable attempt=()->{
            String password=field.getText().toString();
            if(password.trim().isEmpty()){error.setText("请输入会议密码");return;}
            gate.dismiss();
            enter(id,password,quiet);
        };
        submit(field,attempt);
        gate.body.addView(button("加入会议",attempt));
        gate.show();
        gate.focus(field);
    }
    private void admit(Sheet wait,String id,String pw,boolean quiet) {
        api.join(id,pw,(data,e)->{
            joining=false;waitText=null;
            boolean cancelled=!wait.isShowing();
            wait.dismiss();
            if(e!=null||cancelled) {
                if(e==null)api.leave(data.optLong("participantId"),null);
                if(api.isGuest()) api.logout();
                else if(!cancelled&&"会议密码错误".equals(e)){askPassword(id,quiet,true);return;}
                else if(!cancelled&&data.optInt("code")!=499&&tab!=0)join(id);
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
            draft="";
            navigation=null;homeNumber=null;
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
        navigation=null;homeNumber=null;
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
