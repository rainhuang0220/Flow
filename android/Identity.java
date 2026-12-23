package space.plainlist.flow;

import android.graphics.*;
import android.view.View;

/** Native vector artwork. Rebuild paths only when the available width changes. */
final class Identity {
    private Identity() {}

    static View mark(UI ui) {
        View logo = new View(ui) {
            final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
            final Path letters = new Path();
            {
                // A single optical baseline, including the period.
                letters.moveTo(0,2);letters.lineTo(28,2);letters.lineTo(28,10);
                letters.lineTo(9,10);letters.lineTo(9,17);letters.lineTo(25,17);
                letters.lineTo(25,25);letters.lineTo(9,25);letters.lineTo(9,40);letters.lineTo(0,40);letters.close();
                letters.moveTo(33,2);letters.lineTo(42,2);letters.lineTo(42,32);
                letters.lineTo(60,32);letters.lineTo(60,40);letters.lineTo(33,40);letters.close();
                letters.addCircle(81,21,20,Path.Direction.CW);
                letters.addOval(70.5f,9.4f,91.5f,32.6f,Path.Direction.CCW);
                letters.moveTo(101,2);letters.lineTo(111,2);letters.lineTo(117,27);
                letters.lineTo(124,2);letters.lineTo(132,2);letters.lineTo(139,27);
                letters.lineTo(145,2);letters.lineTo(155,2);letters.lineTo(144,40);
                letters.lineTo(135,40);letters.lineTo(128,16);letters.lineTo(121,40);
                letters.lineTo(112,40);letters.close();
            }
            @Override protected void onDraw(Canvas c) {
                float scale=Math.min(getWidth()/166f,getHeight()/42f);
                c.translate(0,(getHeight()-42*scale)*.5f);c.scale(scale,scale);
                ink.setColor(ui.ink);c.drawPath(letters,ink);
                ink.setColor(ui.blue);c.drawCircle(160,35.5f,5.1f,ink);
            }
        };
        logo.setContentDescription("Flow");
        return logo;
    }

    // Two curved families of filaments fold through the same narrow waist.
    // Never samples the microphone. Tap or type to give the ribbon a brief pulse.
    static final class Ribbon extends View {
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final UI ui;
        private final Path[] strands = new Path[68];
        private final int[] colors = new int[strands.length];
        private Shader blue;
        Ribbon(UI ui) {
            super(ui);
            this.ui=ui;
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            for(int n=0;n<strands.length;n++)strands[n]=new Path();
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeCap(Paint.Cap.ROUND);
        }
        @Override protected void onSizeChanged(int w,int h,int oldW,int oldH) {
            if(w==0||h==0)return;
            int a=ui.dark?0xff77adff:0xff306dff,b=ui.dark?0xffcedcff:0xff1545e8;
            blue=new LinearGradient(0,0,w,0,
                new int[]{a&0xffffff,a,ui.dark?0xff58bfff:0xff0c96ff,b,a,b,a&0xffffff},
                new float[]{0,.15f,.32f,.53f,.73f,.87f,1},Shader.TileMode.CLAMP);
            stroke.setShader(blue);
            stroke.setStrokeWidth(Math.max(1,ui.getResources().getDisplayMetrics().density*.78f));
            for(int n=0;n<strands.length;n++){
                float t=n/(strands.length-1f);
                float bend=(float)Math.sin(t*Math.PI);
                float sweep=(float)Math.cos(t*Math.PI);
                Path path=strands[n];
                path.rewind();
                path.moveTo(-.02f*w,(.52f-.04f*sweep)*h);
                path.cubicTo(w*(.13f+.06f*t),(.48f+.04f*sweep)*h,
                    w*(.20f+.14f*t),h*(.90f-.91f*t),
                    w*(.31f+.13f*t),h*(.51f-.36f*t+.10f*bend));
                path.cubicTo(w*(.45f+.12f*t),h*(-.03f+.41f*t-.10f*bend),
                    w*(.48f+.14f*t),h*(.74f+.44f*t+.15f*bend),
                    w*(.62f+.11f*t),h*(.69f-.23f*t+.05f*bend));
                path.cubicTo(w*(.76f+.03f*t),h*(.67f-.89f*t),
                    w*.825f,h*(.41f+.21f*t),
                    w*1.02f,h*(.475f+.045f*t));
                colors[n]=(int)(58+135*Math.pow(Math.abs(sweep),3)+32*bend);
            }
        }
        void pulse(){
            if(!android.animation.ValueAnimator.areAnimatorsEnabled()||!isAttachedToWindow())return;
            animate().cancel();
            setScaleY(1.065f);
            animate().scaleY(1).setDuration(320).setInterpolator(new android.view.animation.DecelerateInterpolator(2)).start();
        }
        @Override public boolean onTouchEvent(android.view.MotionEvent event) {
            if(event.getActionMasked()==android.view.MotionEvent.ACTION_DOWN)pulse();
            return true;
        }
        @Override protected void onDraw(Canvas c) {
            for(int n=0;n<strands.length;n++){
                stroke.setAlpha(colors[n]);c.drawPath(strands[n],stroke);
            }
        }
    }
}
