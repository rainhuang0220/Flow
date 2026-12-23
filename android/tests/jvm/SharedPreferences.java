package android.content;
import java.util.HashMap;
public class SharedPreferences extends HashMap<String,String>{
 public String getString(String key,String fallback) { return getOrDefault(key,fallback); }
 public Editor edit() { return new Editor(); }
 public class Editor {
   public void apply() {}
   public Editor remove(String k){SharedPreferences.this.remove(k);return this;}
   public Editor putString(String k,String v){put(k,v);return this;}
 }
}
