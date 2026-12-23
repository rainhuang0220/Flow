package android.os;
import java.util.concurrent.*;
public class Handler {
 public static LinkedBlockingQueue<Runnable> q = new LinkedBlockingQueue<>();
 public Handler(Looper l) {}
 public void post(Runnable r) { q.add(r); }
 public void postDelayed(Runnable r,long ms) { q.add(r); }
 public void removeCallbacksAndMessages(Object tag) { q.clear(); }
 public void removeCallbacks(Runnable r) { q.remove(r); }
 public static void pump() throws Exception { Runnable r=q.poll(3,TimeUnit.SECONDS); if(r==null) throw new AssertionError("timeout"); r.run(); }
}
