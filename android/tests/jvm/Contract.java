package space.plainlist.flow;
import okhttp3.*;
import okio.Buffer;
import java.lang.reflect.*;
import android.content.Context;
import android.os.Handler;
import static space.plainlist.flow.FlowApi.json;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;
public class Contract {
 static final Queue<String> replies = new ConcurrentLinkedQueue<>();
 static final Queue<Request> requests = new ConcurrentLinkedQueue<>();
 static JSONObject account = json("token", "fake", "userId", 101, "username", "ana", "role", "USER");
 static JSONObject guest = json("token", "temp", "userId", 102, "username", "b", "role", "GUEST");
 static JSONObject admission = json("joinToken", "ticket", "room", json("roomId","123456789"), "participantId",25);
 static int expired=0, waiting=0, cancelled=0, accepted=0;
 static void ok(Object v){replies.add(json("data", v, "code",200).toString());}
 static void err(int code,String label){replies.add(json("message",label,"code", code).toString());}
 static Request req(String path, String token) {
   Request r = requests.remove();
   assert r.url().toString().equals("https://flow.plainlist.space/api"+path):r.url();
   assert Objects.equals(r.header("Authorization"),token==null?null:"Bearer "+token):"authorization";
   return r;
 }
 static JSONObject body(Request request) throws Exception {
   Buffer b=new Buffer(); request.body().writeTo(b);return new JSONObject(b.readUtf8());
 }
 static void attach(FlowApi api) throws Exception {
   Field f = FlowApi.class.getDeclaredField("http");
   f.setAccessible(true);
   OkHttpClient client=((OkHttpClient)f.get(api)).newBuilder().addInterceptor(chain->{
    requests.add(chain.request());
    try {
     String reply=replies.remove();
     int code=new JSONObject(reply).getInt("code");
     return new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("simulated").body(ResponseBody.create(MediaType.get("application/json"),reply)).build();
    }catch(Exception e){throw new AssertionError(e);}
   }).build();
   f.set(api,client);
   api.onExpired=()->expired++;
   api.onWaiting=room->waiting++;
 }
 static final FlowApi.Callback success=(d,e)->{assert e==null:e;};
 static final FlowApi.Callback forbidden=(d,e)->{throw new AssertionError("unexpected callback "+e);};
 static final FlowApi.Callback cancel=(d,e)->{assert d.optInt("code")==499; cancelled++;};
 static void run() throws Exception {
  Context ctx=new Context();
  FlowApi api=new FlowApi(ctx);attach(api);
  assert !api.loggedIn();
  ok(account);api.login(" ana ","pw",success);Handler.pump();
  assert body(req("/auth/login", null)).optString("username").equals("ana");
  assert api.loggedIn() && !api.isGuest() && api.userId()==101;
  api.close(); api=new FlowApi(ctx);attach(api);
  assert api.loggedIn() && api.userId()==101;
  err(401,"用户名或密码错误");api.login("x","bad",(d,e)->{assert e.equals("用户名或密码错误");});Handler.pump();
  req("/auth/login",null);assert expired==0 && api.userId()==101;
  System.out.println("PASS login, persistence, wrong credentials");
  ok(json("roomId","123456789"));api.create("topic","",20,"open",54321L,true,success); Handler.pump();
  JSONObject create=body(req("/meeting/create","fake"));assert create.getLong("scheduledAt")==54321 && create.optBoolean("waitingRoom");
  err(428,"正在等候主持人批准");ok("WAITING");ok("APPROVED");ok(admission);
  api.join("123456789","pass",(d,e)->{assert e==null&&d.optLong("participantId")==25;accepted++;});
  for(int i=0;i<5;i++) Handler.pump();
  assert waiting==1 && accepted==1;
  Request initial=req("/meeting/join","fake");
  String device=initial.header("X-Flow-Device");assert device.matches("[0-9a-f]{32}");
  req("/meeting/123456789/lobby","fake");req("/meeting/123456789/lobby","fake");
  assert body(req("/meeting/join","fake")).optString("password").equals("pass");
  ok(admission); api.ticket("123456789",success);Handler.pump();assert device.equals(req("/meeting/ticket","fake").header("X-Flow-Device"));
  ok(null);api.leave(25, success);Handler.pump();assert device.equals(req("/meeting/leave","fake").header("X-Flow-Device"));
  System.out.println("PASS create, schedule, 428 waiting, approval, retry, same-device ticket & leave");
  ok(guest);api.guest("123456789","pass","B",success);Handler.pump();req("/guest/redeem",null);
  assert api.isGuest() && new FlowApi(ctx).userId()==101;
  ok(admission);ok(null);api.join("123456789","",cancel);api.cancelJoin();api.logout();
  assert cancelled==1 && api.userId()==101;
  Handler.pump();Handler.pump();
  assert req("/meeting/join","temp").header("X-Flow-Device")==null;
  assert req("/meeting/leave","temp").header("X-Flow-Device")==null;
  System.out.println("PASS canceled guest race cleanup against original guest session; regular account retained");
  ok(new JSONArray().put(json("id", 24)));api.participants("123456789",(d,e)->{assert d.optJSONArray("items").length()==1;});Handler.pump();
  req("/meeting/participants/123456789","fake");
  ok(json("status","PENDING"));api.invite("123456789","bob",success);Handler.pump();
  assert body(req("/invitations","fake")).optString("clientRequestId").length()==36;
  ok(json("id",123));api.sendMessage(4,"hi","retry",success);Handler.pump();
  assert body(req("/friends/4/messages","fake")).optString("clientId").equals("retry");
  System.out.println("PASS array envelopes, invitation and message idempotency");
  err(401,"请先登录");api.me(forbidden);api.logout();Handler.pump();
  req("/auth/me","fake");assert expired==0;
  ok(account);api.login("ana","pw",success);Handler.pump();req("/auth/login",null);
  err(401,"请先登录");api.mine(1,20,null,forbidden);Handler.pump();
  req("/meeting/mine?page=1&size=20&sort=desc","fake");assert expired==1&&!api.loggedIn();
  ok(account);api.login("ana","pw",success);Handler.pump();req("/auth/login",null);
  err(401,"未登录");api.me(forbidden);Handler.pump();
  req("/auth/me","fake");assert expired==2&&!api.loggedIn()&&!new FlowApi(ctx).loggedIn();
  assert requests.isEmpty() && replies.isEmpty();
  System.out.println("PASS stale response ignored; 401 on protected route and profile invalidate session");
 }
 public static void main(String[] args){ try{run();System.exit(0);}catch(Throwable e){e.printStackTrace();System.exit(1);} }
}
