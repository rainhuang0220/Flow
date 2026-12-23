package android.content;
public class Context {
 public static int MODE_PRIVATE=0;
 public <T>T getSystemService(Class<T> c) {return null;}
 private final SharedPreferences prefs = new SharedPreferences();
 public SharedPreferences getSharedPreferences(String key,int mode) { return prefs; }
}
