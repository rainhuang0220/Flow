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
        page.addView(top);
        space(page,18);
        if (tab==0) home();
        if (tab==1) contacts.render(page);
        if (tab==2) account();
        space(page,22);
        LinearLayout nav=navigation=row();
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

    private String draft="";
    private EditText homeNumber;
    private void home() {
        homeLayout=homeLayout(getResources().getConfiguration());
        boolean wide=homeLayout==2;
        LinearLayout main=wide?row():col();
        LinearLayout entry=col();
        entry.setBackground(round(surface,24));
        pad(entry,18,14);
        LinearLayout bar=row();
        flex(bar,label("会议号",17,ink,true));
        LinearLayout paste=row();
        paste.setMinimumHeight(dp(48));
        press(paste,0,12,this::pasteInvitation);
        paste.addView(icon("paste",blue,17),dp(22),dp(22));
        space(paste,4);
        paste.addView(label("粘贴邀请",14,blue,true));
        bar.addView(paste,W,W);
        entry.addView(bar);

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
        number.setHint("输入 9 位会议号");
        number.setHintTextColor(dark?0xff9daac0:0xff78869b);
        number.setContentDescription("会议号");
        number.setTextColor(ink);
        number.setTextSize(22);
        number.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        number.setRawInputType(InputType.TYPE_CLASS_NUMBER);
        number.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        number.setPadding(0,0,0,0);
        number.setMinHeight(dp(58));
        number.setFilters(new InputFilter[]{(src,start,end,dst,from,to)->{
            String next=dst.subSequence(0,from).toString()+src.subSequence(start,end)+dst.subSequence(to,dst.length());
            return RoomNumber.digits(next)==null?dst.subSequence(from,to):null;
        }});
        LinearLayout field=row();
        flex(field,number);
        View clear=icon("close",sub,18);
        clear.setContentDescription("清空会议号");
        press(clear,0,24,()->{number.setText("");focusNumber(number);});
        field.addView(clear,dp(42),dp(48));
        entry.addView(field);
        View underline=new View(this);
        underline.setBackgroundColor(line);
        entry.addView(underline,F,Math.max(1,dp(1)));
        number.setOnFocusChangeListener((v,on)->underline.setBackgroundColor(on?blue:line));
        TextView error=label("",14,red,false);
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        error.setVisibility(View.GONE);
        entry.addView(error);
        space(entry,18);
        TextView go=button("加入会议",null);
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
        go.setOnClickListener(v->attempt.run());
        entry.addView(go);
        space(entry,4);
        if(wide)flex(main,entry);else main.addView(entry);
        space(main,12);

        LinearLayout actions=wide?col():row();
        for(int i=0;i<2;i++){
            boolean schedule=i==1;
            LinearLayout cell=row();
            cell.setGravity(Gravity.CENTER);
            press(cell,surface,20,()->requireLogin(()->create(schedule)));
            pad(cell,6,16);
            int color=schedule?(dark?0xff77ddd0:0xff087e73):blue;
            View mark=icon(schedule?"calendar":"plus",color,23);
            mark.setBackground(round(schedule?(dark?0xff143937:0xffddf6f0):soft,12));
            boolean narrow=homeLayout==0||getResources().getConfiguration().fontScale>1.12f;
            int size=dp(narrow?31:39);
            cell.addView(mark,size,size);
            space(cell,narrow?5:9);
            TextView name=label(schedule?"预定会议":"发起会议",narrow?14:16,ink,true);
            name.setGravity(Gravity.CENTER);
            cell.addView(name,W,W);
            if(i>0)space(actions,12);
            if(wide)actions.addView(cell);else flex(actions,cell);
        }
        if(wide)flex(main,actions);else main.addView(actions);
        page.addView(main);
        space(page,22);
        if(!api.loggedIn()) {
            preferences();
            return;
        }
        LinearLayout recent=row();
        flex(recent,label("最近会议",19,ink,true));
        TextView all=action("全部记录",0,blue,()->history(1));
        pad(all,6,4);
        all.setTextSize(14);
        recent.addView(all,W,W);
        page.addView(recent);
        space(page,4);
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
    private void preferences() {
        page.addView(label("入会设置",18,ink,true));
        space(page,12);
        LinearLayout box=col();
        box.setBackground(round(surface,20));
        pad(box,16,4);
        for(int i=0;i<2;i++){
            boolean mic=i==0;
            String key=mic?"quiet":"speaker";
            LinearLayout cell=row();
            cell.addView(icon(mic?"muted":"audio",sub,20),dp(24),dp(24));
            space(cell,12);
            Switch setting=toggle(mic?"默认静音加入":"使用扬声器",prefs.getBoolean(key,true));
            setting.setMinHeight(dp(60));
            setting.setOnCheckedChangeListener((v,on)->prefs.edit().putBoolean(key,on).apply());
            flex(cell,setting);
            box.addView(cell);
            if(mic)divider(box);
        }
        page.addView(box);
    }
    private void divider(LinearLayout group){
        View v=new View(this);
        v.setBackgroundColor(line);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(F,1);
        p.setMarginStart(dp(36));group.addView(v,p);
    }
    private void shortcut(LinearLayout group,String symbol,String text,Runnable action){
        if(group.getChildCount()!=0)divider(group);
        LinearLayout cell=row();
        press(cell,0,14,action);
        cell.setMinimumHeight(dp(58));
        cell.addView(icon(symbol,blue,21),dp(24),dp(24));
        space(cell,12);
        flex(cell,label(text,16,ink,false));
        cell.addView(icon("next",sub,18),dp(22),dp(22));
        group.addView(cell);
    }
    void account() {
        boolean registered=api.loggedIn();
        LinearLayout account=row();
        Runnable open=registered?null:()->requireLogin(()->{});
        press(account,surface,22,open);
        pad(account,18,22);
        String name=registered?api.displayName():"登录或注册";
        if(TextUtils.isEmpty(name))name="Flow";
        View portrait;
        if(registered){
            TextView letter=label(name.substring(0,name.offsetByCodePoints(0,1)).toUpperCase(Locale.ROOT),23,white,true);
            letter.setGravity(Gravity.CENTER);
            portrait=letter;
        }else portrait=icon("user",white,29);
        portrait.setBackground(round(accent,32));
        account.addView(portrait,dp(56),dp(56));space(account,14);
        LinearLayout identity=col();
        TextView title=label(name,20,ink,true);
        single(title);
        identity.addView(title);space(identity,5);
        TextView secondary=label(registered?"@"+api.username():"同步会议记录和好友",14,sub,false);
        single(secondary);identity.addView(secondary);
        flex(account,identity);
        if(!registered)account.addView(icon("next",sub,20),dp(22),dp(22));
        page.addView(account);
        if(registered) {
            space(page,16);
            LinearLayout links=col();
            links.setBackground(round(surface,20));
            pad(links,16,4);
            shortcut(links,"calendar","我的会议",()->history(1));
            shortcut(links,"laptop","连接设备",devices::connect);
            shortcut(links,"note","本机随记",()->notes.list(api.userId()));
            shortcut(links,"transcript","本机逐字稿",this::archive);
            page.addView(links);
        }
        space(page,24);
        preferences();
        if(registered) {
            space(page,20);
            page.addView(action("退出登录",surface,red,()->confirm("退出登录","本机随记和逐字稿会保留，重新登录此账号后可查看。","退出",()->{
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
        user.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        if(register)pass.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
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
