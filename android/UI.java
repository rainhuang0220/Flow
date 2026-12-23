package space.plainlist.flow;

import android.app.*;
import android.content.*;
import android.content.res.*;
import android.graphics.*;
import android.graphics.drawable.*;
import android.os.*;
import android.text.*;
import android.view.*;
import android.view.inputmethod.*;
import android.widget.*;
import java.util.*;

abstract class UI extends Activity {
    static final int F = -1, W = -2;
    int bg, surface, ink, sub, blue, soft, red, line;
    static final int accent = 0xff2058ed, white = Color.WHITE;
    boolean dark;
    final Set<Sheet> sheets = new LinkedHashSet<>();

    void palette() {
        dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        bg = dark ? 0xff0c0f14 : 0xffffffff;
        surface = dark ? 0xff191e26 : 0xfff3f5f8;
        ink = dark ? 0xfff5f7fc : 0xff10141c;
        sub = dark ? 0xffa5afbe : 0xff656e7f;
        line = dark ? 0xff282f3a : 0xffe6e9ef;
        blue = dark ? 0xff89adff : accent;
        soft = dark ? 0xff192e53 : 0xffedf3ff;
        red = dark ? 0xffff9494 : 0xffcb263c;
        Window win = getWindow();
        if (Build.VERSION.SDK_INT >= 30) win.setDecorFitsSystemWindows(false);
        win.setNavigationBarColor(bg);
        win.setStatusBarColor(bg);
        win.getDecorView().setSystemUiVisibility(dark ? 0 :
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
    }

    int dp(int d) { return Math.round(d * getResources().getDisplayMetrics().density); }
    LinearLayout col() {
        LinearLayout v = new LinearLayout(this);
        v.setOrientation(LinearLayout.VERTICAL);
        return v;
    }
    LinearLayout row() {
        LinearLayout v = new LinearLayout(this);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }
    void space(LinearLayout v, int d) {
        boolean horizontal = v.getOrientation() == LinearLayout.HORIZONTAL;
        v.addView(new Space(this), horizontal ? dp(d) : 1, horizontal ? 1 : dp(d));
    }
    void flex(LinearLayout v, View child) {
        v.addView(child, v.getOrientation() == LinearLayout.HORIZONTAL ?
            new LinearLayout.LayoutParams(0,W,1) : new LinearLayout.LayoutParams(F,0,1));
    }
    void pad(View v, int h, int y) { v.setPadding(dp(h),dp(y),dp(h),dp(y)); }
    TextView label(String s, int sp, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setText(s);
        v.setTextSize(sp);
        v.setTextColor(color);
        v.setTypeface(Typeface.create(Typeface.DEFAULT,bold ? 650 : 400,false));
        v.setIncludeFontPadding(false);
        v.setGravity(Gravity.CENTER_VERTICAL);
        return v;
    }
    void single(TextView v) {
        v.setMaxLines(1);
        v.setEllipsize(TextUtils.TruncateAt.END);
    }
    GradientDrawable round(int color,int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(radius));
        d.setColor(color);
        return d;
    }
    void press(View v, int color, int r, Runnable click) {
        v.setBackground(new RippleDrawable(ColorStateList.valueOf(color==accent ? 0x38ffffff : 0x192579eb),
            round(color,r),round(white,r)));
        if (click == null) return;
        v.setFocusable(true);
        v.setOnClickListener(t -> click.run());
    }
    TextView action(String name, int fill, int fg, Runnable click) {
        TextView b = label(name,16,fg,true);
        b.setGravity(Gravity.CENTER);
        b.setMinHeight(dp(52));
        press(b,fill,14,click);
        pad(b,15,10);
        b.setAccessibilityDelegate(new View.AccessibilityDelegate(){
            @Override public void onInitializeAccessibilityNodeInfo(View host,android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host,info);
                info.setClassName(Button.class.getName());
            }
        });
        return b;
    }
    TextView button(String s,Runnable run) { return action(s,accent,white,run); }
    TextView secondary(String s,Runnable run) { return action(s,soft,blue,run); }
    LinearLayout item(String title, String detail, Runnable open) {
        LinearLayout box = row(), texts = col();
        press(box,0,10,open);
        pad(box,8,15);
        box.setMinimumHeight(dp(58));
        TextView t = label(title,16,ink,true);
        texts.addView(t);
        if (!TextUtils.isEmpty(detail)) {
            space(texts,5);
            texts.addView(label(detail,13,sub,false));
        }
        flex(box,texts);
        if (open != null) {
            space(box,8);
            box.addView(icon("next",sub,20),dp(20),dp(20));
        }
        return box;
    }
    EditText input(String hint) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setTextColor(ink);
        e.setHintTextColor(sub);
        e.setTextSize(17);
        e.setSingleLine();
        e.setMinHeight(dp(56));
        GradientDrawable resting = round(surface,13), active = round(surface,13);
        active.setStroke(dp(2),blue);
        StateListDrawable d = new StateListDrawable();
        d.addState(new int[]{android.R.attr.state_focused},active);
        d.addState(new int[0],resting);
        e.setBackground(d);
        pad(e,16,12);
        return e;
    }
    void submit(EditText field,Runnable run) {
        field.setImeOptions(EditorInfo.IME_ACTION_DONE);
        field.setOnEditorActionListener((v,id,event) -> {
            if (id != EditorInfo.IME_ACTION_DONE && (event==null || event.getKeyCode()!=KeyEvent.KEYCODE_ENTER || event.getAction()!=KeyEvent.ACTION_DOWN)) return false;
            run.run();
            return true;
        });
    }
    Switch toggle(String name,boolean on) {
        Switch s = new Switch(this);
        s.setText(name);
        s.setTextSize(16);
        s.setTextColor(ink);
        s.setChecked(on);
        ColorStateList tint=new ColorStateList(new int[][]{{android.R.attr.state_checked},{}},
            new int[]{accent,dark?0xff4f5765:0xffb9c1ce});
        GradientDrawable thumb=round(white,13);
        thumb.setSize(dp(26),dp(26));
        thumb.setStroke(dp(3),tint);
        s.setShowText(false);
        s.setThumbDrawable(thumb);
        s.setSwitchMinWidth(dp(46));
        s.setSwitchPadding(dp(8));
        GradientDrawable track=round(accent,14);
        track.setSize(dp(46),dp(26));
        track.setColor(tint);
        s.setTrackDrawable(track);
        s.setSplitTrack(false);
        s.setMinHeight(dp(54));
        return s;
    }
    void toast(String s) { if (!isDestroyed()) Toast.makeText(this,s,Toast.LENGTH_SHORT).show(); }
    void copy(String text) {
        getSystemService(android.content.ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Flow",text));
        if (Build.VERSION.SDK_INT < 33) toast("已复制");
    }
    void share(String text) {
        startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT,text),"分享给"));
    }

    Sheet sheet(String title) { return new Sheet(title); }
    void dismissSheets() { for (Sheet s : new ArrayList<>(sheets)) s.dismiss(); }

    class Sheet extends Dialog {
        final LinearLayout body = col();
        final ScrollView scroll = new ScrollView(UI.this);
        Sheet(String title) {
            super(UI.this, dark ? android.R.style.Theme_Material_Dialog_NoActionBar :
                android.R.style.Theme_Material_Light_Dialog_NoActionBar);
            Window w = getWindow();
            w.setBackgroundDrawable(new ColorDrawable(0));
            w.setGravity(Gravity.BOTTOM);
            w.setWindowAnimations(R.style.SheetMotion);
            w.setDimAmount(.38f);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            setCanceledOnTouchOutside(true);
            LinearLayout header=row();
            flex(header,label(title,22,ink,true));
            View close = icon("close",ink,18);
            close.setContentDescription("关闭");
            press(close,0,24,this::cancel);
            header.addView(close,dp(48),dp(48));
            View grip=new View(UI.this);
            grip.setBackground(round(line,4));
            LinearLayout.LayoutParams bar = new LinearLayout.LayoutParams(dp(38),dp(5));
            bar.gravity=Gravity.CENTER_HORIZONTAL;
            bar.bottomMargin=dp(8);
            body.addView(grip,bar);
            body.addView(header);
            space(body,14);
            body.setPadding(dp(22),dp(12),dp(22),dp(22));
            scroll.addView(body);
            scroll.setVerticalScrollBarEnabled(false);
            GradientDrawable d = round(bg,24);
            float r = dp(24);
            d.setCornerRadii(new float[]{r,r,r,r,0,0,0,0});
            scroll.setBackground(d);
            scroll.setClipToOutline(true);
            setContentView(scroll);
        }
        private float downX, downY;
        private long downAt;
        private boolean canDrag,dragging,cancelable=true;
        @Override public void setCancelable(boolean value){
            super.setCancelable(value);
            cancelable=value;
        }
        // Follow the finger only when the scrollable body starts at its top.
        @Override public boolean dispatchTouchEvent(MotionEvent e) {
            float dy=e.getRawY()-downY;
            switch(e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                downX=e.getRawX();
                downY=e.getRawY();
                downAt=e.getEventTime();
                canDrag=cancelable && scroll.getScrollY()==0 && e.getY()<=dp(92);
                dragging=false;
                break;
            case MotionEvent.ACTION_MOVE:
                if(canDrag && !dragging && dy>ViewConfiguration.get(UI.this).getScaledTouchSlop()
                        && dy>Math.abs(e.getRawX()-downX)) {
                    dragging=true;
                    MotionEvent cancel=MotionEvent.obtain(e);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    super.dispatchTouchEvent(cancel);
                    cancel.recycle();
                }
                if(dragging) { scroll.setTranslationY(Math.max(0,dy)); return true; }
                break;
            case MotionEvent.ACTION_CANCEL: case MotionEvent.ACTION_UP:
                if(dragging) {
                    dragging=false;
                    if(cancelable && e.getActionMasked()==MotionEvent.ACTION_UP &&
                        (dy>Math.min(scroll.getHeight()*.3,dp(100)) ||
                        dy>dp(35) && dy*1000>dp(700)*(e.getEventTime()-downAt))) cancel();
                    else scroll.animate().translationY(0).setDuration(170).start();
                    return true;
                }
            }
            return super.dispatchTouchEvent(e);
        }
        @Override public void show() {
            if (isFinishing() || isDestroyed()) return;
            getWindow().setLayout(Math.min(dp(560),getResources().getDisplayMetrics().widthPixels),W);
            super.show();
            sheets.add(this);
        }
        @Override public void dismiss() { sheets.remove(this); super.dismiss(); }
        void focus(EditText e) {
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE |
                    WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
            e.requestFocus();
            e.postDelayed(() -> {
                if (!isShowing() || !e.isFocused())return;
                if (Build.VERSION.SDK_INT>=30 && e.getWindowInsetsController()!=null)
                    e.getWindowInsetsController().show(WindowInsets.Type.ime());
                else getSystemService(InputMethodManager.class).showSoftInput(e,InputMethodManager.SHOW_IMPLICIT);
            },180);
        }
        void option(String title,String sub,Runnable r) {
            body.addView(item(title,sub,()->{ dismiss(); r.run(); }));
        }
    }

    View icon(String id,int color,int size) {
        return new View(this) {
            final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            final Path path = new Path();
            @Override protected void onDraw(Canvas c) {
                float n = dp(size);
                c.translate((getWidth()-n)/2,(getHeight()-n)/2);
                c.scale(n/24,n/24);
                p.setColor(color);
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(1.85f);
                p.setStrokeCap(Paint.Cap.ROUND);
                p.setStrokeJoin(Paint.Join.ROUND);
                switch(id) {
                case "meeting": case "wave":
                    for(int i=0;i<5;i++) {
                        float h = new float[]{3,7,10,5,2}[i];
                        c.drawLine(3+i*4.5f,12-h,3+i*4.5f,12+h,p);
                    }
                    break;
                case "sliders":
                    lines(c,3,7,6,7,12,7,21,7,3,17,12,17,18,17,21,17);
                    c.drawCircle(9,7,2.65f,p);c.drawCircle(15,17,2.65f,p);break;
                case "launch":
                    c.drawArc(3,3,19,19,62,236,false,p);
                    lines(c,7,10,7,12,10.5f,7,10.5f,15,14,9,14,12);
                    p.setColor(blue);lines(c,15,17,22,17,18.5f,13.5f,18.5f,20.5f);break;
                case "plan":
                    c.drawRoundRect(3,5,21,21,3,3,p);
                    lines(c,7,3,7,7,17,3,17,7,3,10,21,10);
                    p.setColor(blue);lines(c,8.5f,15.5f,11,18,11,18,15.5f,13.5f);break;
                case "history":
                    c.drawArc(3,3,21,21,203,303,false,p);
                    lines(c,3,4,3,9,3,9,8,9,12,7,12,12,12,12,15,14);break;
                case "profile":
                    c.drawCircle(12,7,4.2f,p);
                    path.rewind();path.moveTo(3.6f,21);path.cubicTo(4,12,20,12,20.4f,21);path.close();c.drawPath(path,p);break;
                case "talk":
                    path.rewind();path.moveTo(8,19);path.lineTo(4,21);path.lineTo(4,16);
                    path.cubicTo(-2,5,11,-1,19,5);path.cubicTo(26,12,19,22,8,19);c.drawPath(path,p);
                    lines(c,8,10,8,12,12,7.5f,12,14.5f,16,10,16,12);break;
                case "paste":
                    c.drawRoundRect(5,4,19,21,2,2,p);c.drawRoundRect(9,2,15,6,1,1,p);
                    lines(c,9,11,15,11,9,15,13,15);break;
                case "note":
                    c.drawRoundRect(4,3,20,21,3,3,p);lines(c,9,9,15,9,9,14,13,14);break;
                case "transcript":
                    c.drawRoundRect(2,4,22,20,3,3,p);lines(c,6,10,10,10,14,10,18,10,6,14,8,14,12,14,18,14);break;
                case "laptop":
                    c.drawRoundRect(4,4,20,17,2,2,p);lines(c,2,20,22,20);break;
                case "calendar":
                    c.drawRoundRect(3,5,21,21,3,3,p); lines(c,7,3,7,7,17,3,17,7,3,10,21,10,7,15,10,15); break;
                case "plus": c.drawCircle(12,12,9,p); lines(c,8,12,16,12,12,8,12,16); break;
                case "arrow": lines(c,4,12,20,12,14,6,20,12,20,12,14,18);break;
                case "next": lines(c,9,6,15,12,15,12,9,18); break;
                case "close": lines(c,6,6,18,18,18,6,6,18);break;
                case "people": case "user":
                    int x = id.equals("user")?12:9;
                    c.drawCircle(x,7,4,p);
                    c.drawArc(x-7,14,x+7,26,180,180,false,p);
                    if(x==9) { c.drawArc(12,3,20,11,-70,140,false,p);c.drawArc(9,14,22,26,-72,72,false,p); }
                    break;
                case "mic": case "muted":
                    c.drawRoundRect(9,2,15,15,3,3,p); c.drawArc(5,4,19,19,0,180,false,p);
                    lines(c,12,19,12,22);
                    if(id.equals("muted")) lines(c,3,3,21,21); break;
                case "chat":
                    c.drawRoundRect(2,3,22,19,6,6,p); lines(c,4,16,4,22,4,22,9,19,7,9,17,9,7,13,13,13); break;
                case "audio":
                    path.reset(); path.moveTo(3,9);path.lineTo(7,9);path.lineTo(12,5);path.lineTo(12,19);
                    path.lineTo(7,15);path.lineTo(3,15);path.close(); c.drawPath(path,p);
                    c.drawArc(8,7,17,17,-45,90,false,p);c.drawArc(5,3,21,21,-45,90,false,p);break;
                case "end":
                    c.drawArc(2,9,22,21,185,170,false,p); lines(c,3,15,7,14,7,14,7,10,21,15,17,14,17,14,17,10);break;
                case "back": lines(c,5,9,12,16,12,16,19,9);break;
                case "more": p.setStyle(Paint.Style.FILL); for(int i=0;i<3;i++) c.drawCircle(5+i*7,12,1.8f,p);break;
                }
            }
            void lines(Canvas c,float... coords) { c.drawLines(coords,p); }
        };
    }
}
