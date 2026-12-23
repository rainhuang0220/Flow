package space.plainlist.flow;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import okhttp3.Call;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Main-thread API. HTTP and JSON decoding run on OkHttp workers. */
final class FlowApi {
    interface Callback { void done(JSONObject data, String error); }

    Runnable onExpired;
    Consumer<String> onWaiting;

    private static final String BASE = "https://flow.plainlist.space/api";
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false)
        .retryOnConnectionFailure(false) // A POST may already have created a meeting.
        .callTimeout(15, TimeUnit.SECONDS)
        .build();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;
    private final String device;
    private JSONObject account, session;
    private int generation;
    private long admissionId;
    private boolean closed;
    private Admission pending;

    FlowApi(Context context) {
        prefs = context.getSharedPreferences("flow.native", Context.MODE_PRIVATE);
        // One protected seat per installation, including ticket refresh after a process restart.
        String key = prefs.getString("device", "");
        if (!key.matches("[a-f0-9]{32}")) {
            key = UUID.randomUUID().toString().replace("-", "");
            prefs.edit().putString("device", key).apply();
        }
        device = key;
        try {
            JSONObject saved = new JSONObject(prefs.getString("account", "{}"));
            if (valid(saved, false)) account = session = saved;
        } catch (JSONException invalid) {
            prefs.edit().remove("account").apply();
        }
    }

    static JSONObject json(Object... fields) {
        JSONObject out = new JSONObject();
        try {
            for (int i = 0; i < fields.length; i += 2) out.put((String) fields[i], fields[i + 1]);
        } catch (JSONException invalid) {
            throw new IllegalArgumentException(invalid);
        }
        return out;
    }

    private static boolean valid(JSONObject data, boolean guest) {
        return !data.isNull("token") && !data.optString("token").isEmpty()
            && data.optLong("userId") > 0 && "GUEST".equals(data.optString("role")) == guest;
    }

    boolean loggedIn() { return session != null; }
    boolean isGuest() { return "GUEST".equals(role()); }
    String token() { return session == null ? "" : session.optString("token"); }
    long userId() { return session == null ? 0L : session.optLong("userId"); }
    String username() { return session == null ? "" : session.optString("username"); }
    String role() { return session == null ? "" : session.optString("role", "USER"); }
    String displayName() {
        return session == null || session.isNull("displayName") ? username() : session.optString("displayName");
    }

    void config(Callback cb) { get("/config/public", cb); }
    void me(Callback cb) { get("/auth/me", cb); }

    void register(String username, String password, String displayName, Callback cb) {
        post("/auth/register", json("username", username.trim(), "password", password, "displayName", displayName), cb);
    }

    void login(String username, String password, Callback cb) {
        post("/auth/login", json("username", username.trim(), "password", password),
            (data, error) -> signedIn(data, error, false, cb));
    }

    void guest(String room, String pass, String name, Callback cb) {
        post("/guest/redeem", json("room", room, "pass", pass, "name", name),
            (data, error) -> signedIn(data, error, true, cb));
    }

    private void signedIn(JSONObject data, String error, boolean guest, Callback cb) {
        if (error == null && !valid(data, guest)) error = "无法验证登录信息，请重试";
        if (error == null) {
            generation++;
            session = data;
            if (!guest) {
                account = data;
                prefs.edit().putString("account", data.toString()).apply();
            }
        }
        cb.done(data, error);
    }

    void logout() {
        boolean guest = isGuest();
        cancelJoin();
        generation++;
        if (!guest) {
            account = null;
            prefs.edit().remove("account").apply();
        }
        session = account;
    }

    void close() {
        closed = true;
        cancelJoin();
        onExpired = null;
        onWaiting = null;
        // Let in-flight leave, end and lobby cancellation requests finish after the Activity exits.
    }

    void get(String path, Callback cb) { request("GET", path, null, cb); }
    void post(String path, JSONObject body, Callback cb) { request("POST", path, body == null ? json() : body, cb); }

    private void request(String method, String path, JSONObject body, Callback cb) {
        request(method, path, body, cb, session);
    }

    private void request(String method, String path, JSONObject body, Callback cb, JSONObject actor) {
        int epoch = generation;
        boolean auth = !path.equals("/auth/login") && !path.equals("/auth/register")
            && !path.equals("/guest/redeem") && !path.equals("/config/public");
        Request.Builder builder = new Request.Builder().url(BASE + path)
            .header("Accept", "application/json")
            .method(method, body == null ? null : RequestBody.create(JSON, body.toString()));
        if (auth && actor != null) builder.header("Authorization", "Bearer " + actor.optString("token"));
        if (actor != null && !"GUEST".equals(actor.optString("role")) &&
                (path.equals("/meeting/join") || path.equals("/meeting/ticket")
                || path.equals("/meeting/leave"))) builder.header("X-Flow-Device", device);
        // A mobile connection can leave a stale TLS socket in the pool. Only
        // idempotent reads may transparently retry on a healthy connection.
        OkHttpClient client = method.equals("GET") ? http.newBuilder().retryOnConnectionFailure(true).build() : http;
        client.newCall(builder.build()).enqueue(new okhttp3.Callback() {
            @Override public void onFailure(Call call, IOException failure) {
                finish(json("code", 0), failure instanceof SocketTimeoutException
                    ? "连接超时，请重试" : "连接失败，请检查网络");
            }
            @Override public void onResponse(Call call, Response response) {
                try (Response res = response) {
                    JSONObject envelope = new JSONObject(res.body().string());
                    int code = envelope.optInt("code", res.code());
                    if (!res.isSuccessful() || code != 200) {
                        String message = envelope.optString("message", "");
                        finish(json("code", res.isSuccessful() ? code : res.code()),
                            message.isEmpty() ? "请求失败，请重试" : message);
                        return;
                    }
                    Object data = envelope.opt("data");
                    if (data instanceof JSONObject) finish((JSONObject) data, null);
                    else if (data instanceof JSONArray) finish(json("items", data), null);
                    else finish(json("value", data), null);
                } catch (IOException | JSONException invalid) {
                    finish(json("code", response.code()), "服务器暂时无法响应，请稍后再试");
                }
            }
            private void finish(JSONObject data, String error) {
                main.post(() -> {
                    // A stale response must not log out or render data for another account.
                    if (epoch != generation || closed || actor != session) {
                        if (cb instanceof Admission) ((Admission) cb).discard(data, error);
                        return;
                    }
                    if (auth && data.optInt("code") == 401 && loggedIn()
                        && ("请先登录".equals(error) || "未登录".equals(error))) {
                        logout();
                        if (onExpired != null) {
                            onExpired.run();
                            return;
                        }
                    }
                    if (cb != null) cb.done(data, error);
                });
            }
        });
    }

    void mine(int page, int size, Integer status, Callback cb) {
        get("/meeting/mine?page=" + page + "&size=" + size + "&sort=desc"
            + (status == null ? "" : "&status=" + status), cb);
    }

    void create(String name, String password, int max, String mode, Long scheduledAt, boolean waitingRoom, Callback cb) {
        post("/meeting/create", json("roomName", name, "password", password, "maxParticipants", max,
            "mode", mode, "scheduledAt", scheduledAt, "waitingRoom", waitingRoom), cb);
    }

    void room(String room, Callback cb) { get("/meeting/room/" + room, cb); }
    void ice(Callback cb) { get("/meeting/ice", cb); }
    void ticket(String room, Callback cb) { post("/meeting/ticket", json("roomId", room), cb); }
    void leave(long pid, Callback cb) { post("/meeting/leave", json("participantId", pid), cb); }
    void end(String room, Callback cb) { post("/meeting/end/" + room, null, cb); }
    void cancelSchedule(String room, Callback cb) { post("/meeting/" + room + "/cancel-schedule", null, cb); }
    void participants(String room, Callback cb) { get("/meeting/participants/" + room, cb); }
    void stats(String room, Callback cb) { get("/meeting/" + room + "/stats", cb); }
    void floor(String room, Callback cb) { get("/meeting/" + room + "/floor", cb); }
    void control(String room, String path, Long pid, Callback cb) {
        post("/meeting/" + room + "/" + path, json("participantId", pid), cb);
    }
    void mode(String room, String mode, Callback cb) { post("/meeting/" + room + "/mode", json("mode", mode), cb); }
    void governance(String room, Callback cb) { get("/meeting/" + room + "/governance", cb); }
    void manage(String room, String action, Long target, Boolean enabled, Callback cb) {
        post("/meeting/" + room + "/governance", json("action", action, "target", target, "enabled", enabled), cb);
    }
    void guestPass(String room, Callback cb) { post("/meeting/" + room + "/guest-pass", null, cb); }

    void join(String room, String password, Callback cb) {
        if (pending != null) {
            cb.done(json("code", 409), "正在加入会议，请稍候");
            return;
        }
        pending = new Admission(room, password, cb);
        pending.attempt();
    }

    void cancelJoin() {
        Admission current = pending;
        if (current == null) return;
        main.removeCallbacks(current);
        if (current.waiting) request("DELETE", current.lobby, null, null);
        current.complete(json("code", 499), "已取消等候");
    }

    /** A 428 creates a waiting-room request. Poll only the lobby until the host admits us. */
    private final class Admission implements Runnable, Callback {
        final String room, password, lobby;
        final Callback callback;
        final JSONObject actor = session;
        final long serial = ++admissionId;
        boolean waiting;

        Admission(String room, String password, Callback callback) {
            this.room = room;
            this.password = password;
            this.callback = callback;
            lobby = "/meeting/" + room + "/lobby";
        }

        void attempt() {
            post("/meeting/join", json("roomId", room, "password", password), this);
        }

        // A cancellation can race the POST response. Keep cleanup scoped to the original
        // account (including guests) and never tear down a newer admission.
        void discard(JSONObject data, String error) {
            if (serial != admissionId) return;
            if (error == null && data.optLong("participantId") > 0)
                request("POST", "/meeting/leave", json("participantId", data.optLong("participantId")), null, actor);
            if (data.optInt("code") == 428) request("DELETE", lobby, null, null, actor);
        }

        @Override public void done(JSONObject data, String error) {
            if (pending != this) {
                discard(data, error);
                return;
            }
            if (error == null && (data.optLong("participantId") <= 0 || data.optJSONObject("room") == null
                    || data.optString("joinToken").isEmpty())) {
                discard(data, null);
                complete(json("code", 502), "入会信息不完整，请重试");
                return;
            }
            if (data.optInt("code") != 428 || waiting) {
                complete(data, error);
                return;
            }
            waiting = true;
            if (onWaiting != null) onWaiting.accept(room);
            run();
        }

        @Override public void run() {
            if (pending != this) return;
            get(lobby, (data, error) -> {
                if (pending != this) return;
                if (error != null) {
                    complete(data, error);
                    return;
                }
                switch (data.optString("value")) {
                    case "APPROVED": attempt(); break;
                    case "WAITING": main.postDelayed(this, 2000); break;
                    case "DENIED": complete(data, "主持人拒绝了本次申请"); break;
                    case "LOCKED": complete(data, "会议已锁定"); break;
                    case "BANNED": complete(data, "主持人已禁止再次加入"); break;
                    default: complete(data, "申请已过期，请重新加入");
                }
            });
        }

        void complete(JSONObject data, String error) {
            pending = null;
            if (!closed) callback.done(data, error);
        }
    }

    // Inbox and address-book cursors are opaque server values.
    private String page(String path, String cursor) {
        return path + (path.contains("?") ? "&" : "?") + "limit=50"
            + (cursor == null ? "" : "&cursor=" + Uri.encode(cursor));
    }

    void friends(Callback cb) { friends(null, cb); }
    void friends(String cursor, Callback cb) { get(page("/friends", cursor), cb); }
    void inbox(Callback cb) { inbox(null, cb); }
    void inbox(String cursor, Callback cb) { get(page("/inbox", cursor), cb); }
    void addFriend(String username, Callback cb) { post("/friends/requests", json("username", username.trim()), cb); }
    void friend(long id, String action, Callback cb) {
        post(("remove".equals(action) ? "/friends/" : "/friends/requests/") + id + "/" + action, null, cb);
    }
    void invitation(long id, String action, Callback cb) { post("/invitations/" + id + "/" + action, null, cb); }
    void invite(String room, String username, Callback cb) {
        post("/invitations", json("roomId", room, "username", username, "clientRequestId", UUID.randomUUID().toString()), cb);
    }
    void messages(long id, Long before, Long after, Callback cb) {
        String query = before != null ? "?before=" + before : after != null ? "?after=" + after : "";
        get("/friends/" + id + "/messages" + query, cb);
    }
    void sendMessage(long id, String text, Callback cb) {
        sendMessage(id, text, UUID.randomUUID().toString(), cb);
    }
    void sendMessage(long id, String text, String clientId, Callback cb) {
        post("/friends/" + id + "/messages", json("text", text, "clientId", clientId), cb);
    }
    void readMessages(long id, long through, Callback cb) { post("/friends/" + id + "/messages/read", json("through", through), cb); }
    void unread(Callback cb) { get("/friends/messages/unread", cb); }
}
