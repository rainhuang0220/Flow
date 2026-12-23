package space.plainlist.flow;

import android.graphics.*;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.EditText;

/** One native editable field. Spaces separate the three groups, placeholders aren't text. */
class MeetingCodeField extends EditText {
    private final Paint placeholder=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final int idle,focus;
    private final float maxSize;
    private float step,firstCenter;

    MeetingCodeField(UI ui){
        super(ui);
        setSingleLine();
        setBackground(null);
        setContentDescription("9 位会议号");
        setTextColor(ui.ink);
        setRawInputType(InputType.TYPE_CLASS_NUMBER);
        setImportantForAutofill(IMPORTANT_FOR_AUTOFILL_NO);
        setPadding(0,0,0,0);
        setIncludeFontPadding(false);
        setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
        setTextDirection(TEXT_DIRECTION_LTR);
        setTypeface(Typeface.create("monospace",Typeface.BOLD));
        setLetterSpacing(.3f);
        setTextSize(32);
        maxSize=getTextSize();
        idle=ui.dark?0xff697280:0xffa6afbf;
        focus=ui.blue;
        placeholder.setStrokeWidth(ui.dp(3));
        placeholder.setStrokeCap(Paint.Cap.ROUND);
    }
    @Override protected void onSizeChanged(int w,int h,int oldW,int oldH){
        super.onSizeChanged(w,h,oldW,oldH);
        if(w<=0||h<=0)return;
        float unit=getPaint().measureText("888 888 888")/getTextSize();
        float size=Math.min(maxSize,Math.min(w/(unit+.3f),h*.70f));
        setTextSize(TypedValue.COMPLEX_UNIT_PX,size);
        // Reserve the whole code's width even when only one digit is filled.
        float width=getPaint().measureText("888 888 888");
        float digit=getPaint().measureText("8");
        step=(width-digit)/10;
        setPadding(Math.max(0,Math.round((w-width)*.5f)),0,0,0);
        firstCenter=getPaddingLeft()+digit*.5f;
    }
    @Override protected void onDraw(Canvas c){
        super.onDraw(c);
        for(int i=length();i<11;i++){
            if(i==3||i==7)continue;
            float center=firstCenter+i*step;
            boolean current=i==length() || (i==4||i==8)&&i==length()+1;
            placeholder.setColor(hasFocus() && current && getSelectionStart()==length()?focus:idle);
            c.drawLine(center-.26f*step,getHeight()*.52f,center+.26f*step,getHeight()*.52f,placeholder);
        }
    }
}
