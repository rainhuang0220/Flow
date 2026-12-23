package space.plainlist.flow;

import android.app.Dialog;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.inputmethod.InputMethodManager;
import java.util.Locale;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.UUID;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** Native address book, invitations and two-party text messages. */
final class Contacts {
    private final MainActivity a;
    private final FlowApi api;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final HashMap<Long,TextView> badges = new HashMap<>();
    private final HashMap<Long,Integer> counts = new HashMap<>();
    private LinearLayout directory;
    private LinearLayout requests;
    private Dialog conversation;
    private String lastInbox;
    private EditText search;
    private TextView noMatch;
    private final HashMap<Long,String> drafts = new HashMap<>();
    private long draftAccount;
    private int revision;

    Contacts(MainActivity a, FlowApi api) {
        this.a = a;
        this.api = api;
    }

    boolean chatting() { return conversation != null && conversation.isShowing(); }

    void dispose() {
        revision++;
        handler.removeCallbacksAndMessages(null);
        directory = requests = null;
        search = null;
        noMatch = null;
        if (api.userId() != draftAccount) {
            drafts.clear();
            draftAccount = api.userId();
        }
        badges.clear();
        counts.clear();
        if (conversation != null) conversation.dismiss();
    }

    private void split(LinearLayout row, View first, View second) {
        row.addView(first, new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
        row.addView(new View(a), a.dp(10), 1);
        row.addView(second, new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
    }

    void render(LinearLayout content) {
        dispose();
        if (!api.loggedIn() || api.isGuest()) {
            int spare = Math.max(16, Math.min(114, (a.getResources().getConfiguration().screenHeightDp - 510) / 3));
            a.space(content, spare);
            LinearLayout empty = a.col();
            empty.setGravity(Gravity.CENTER_HORIZONTAL);
            a.pad(empty, 12, 12);
            View people = a.icon("people", a.blue, 38);
            people.setBackground(a.round(a.soft, 42));
            empty.addView(people, a.dp(82), a.dp(82));
            a.space(empty, 22);
            TextView headline = a.label("和好友一起开会", 20, a.ink, true);
            headline.setGravity(Gravity.CENTER);
            empty.addView(headline);
            a.space(empty, 9);
            TextView copy = a.label("登录后可添加好友、收发消息，\n也能直接邀请好友参会。", 15, a.sub, false);
            copy.setGravity(Gravity.CENTER);
            copy.setLineSpacing(a.dp(3), 1);
            empty.addView(copy);
            a.space(empty, 24);
            TextView login = a.button("去「我的」登录", () -> a.render(2));
            a.pad(login, 26, 12);
            empty.addView(login, WRAP_CONTENT, WRAP_CONTENT);
            content.addView(empty);
            return;
        }
        LinearLayout actions = a.row();
        search = a.input("搜索好友");
        search.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        search.setBackground(a.round(a.surface, 18));
        search.setMinHeight(a.dp(52));
        search.setFilters(new InputFilter[]{new InputFilter.LengthFilter(50)});
        FrameLayout box = new FrameLayout(a);
        box.addView(search, MATCH_PARENT, WRAP_CONTENT);
        View clear = a.icon("close", a.sub, 18);
        clear.setVisibility(View.GONE);
        clear.setContentDescription("清除搜索");
        a.press(clear, 0, 24, () -> { if (search != null) search.setText(""); });
        box.addView(clear, new FrameLayout.LayoutParams(a.dp(48), a.dp(48), Gravity.END | Gravity.CENTER_VERTICAL));
        a.flex(actions, box);
        a.space(actions, 10);
        actions.addView(a.button("添加好友", () -> add(query())), WRAP_CONTENT, WRAP_CONTENT);
        content.addView(actions);
        requests = a.col();
        content.addView(requests);
        a.space(content, 12);
        LinearLayout header = a.row();
        a.flex(header, a.label("通讯录", 18, a.ink, true));
        header.addView(a.action("已发出", 0, a.blue, this::outgoing), WRAP_CONTENT, WRAP_CONTENT);
        content.addView(header);
        directory = a.col();
        noMatch = a.secondary("查找完整用户名", () -> add(query()));
        noMatch.setVisibility(View.GONE);
        content.addView(noMatch);
        content.addView(directory);
        directory.addView(note("正在加载好友…"));
        observe(search, () -> {
            if (search == null) return;
            boolean empty = search.length() == 0;
            clear.setVisibility(empty ? View.GONE : View.VISIBLE);
            search.setPaddingRelative(a.dp(16), a.dp(12), a.dp(empty ? 16 : 48), a.dp(12));
            filter();
        });
        search.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_SEARCH) return false;
            if (noMatch != null && noMatch.getVisibility() == View.VISIBLE) add(query());
            else hideKeyboard(v);
            return true;
        });
        reload();
    }

    private static void observe(EditText field, Runnable onEdit) {
        field.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
            public void afterTextChanged(Editable text) { onEdit.run(); }
        });
    }

    private void hideKeyboard(View field) {
        if (field.isAttachedToWindow())
            a.getSystemService(InputMethodManager.class).hideSoftInputFromWindow(field.getWindowToken(), 0);
        field.clearFocus();
    }

    private String query() {
        return search == null ? "" : account(search);
    }

    private static String account(EditText input) {
        return input.getText().toString().trim().replaceFirst("^@", "").trim();
    }

    // Filter the visible address book locally. An exact server lookup only
    // happens after the user explicitly submits a username.
    private void filter() {
        if (directory == null) return;
        String key = query().toLowerCase(Locale.ROOT);
        requests.setVisibility(key.isEmpty() ? View.VISIBLE : View.GONE);
        boolean found = false;
        for (int i = 0; i < directory.getChildCount(); i++) {
            View row = directory.getChildAt(i);
            if (!(row.getTag() instanceof String)) continue;
            String text = (String) row.getTag();
            boolean visible = key.isEmpty() || text.contains(key);
            row.setVisibility(visible ? View.VISIBLE : View.GONE);
            found |= visible;
        }
        noMatch.setVisibility(key.isEmpty() || found ? View.GONE : View.VISIBLE);
    }

    private LinearLayout profile(JSONObject person, Runnable click) {
        String title = name(person).trim();
        LinearLayout row = a.row();
        a.press(row, a.surface, 18, click);
        a.pad(row, 14, 12);
        String initial = title.isEmpty() ? "?" : title.substring(0, title.offsetByCodePoints(0, 1));
        TextView avatar = a.label(initial.toUpperCase(Locale.ROOT), 18, a.blue, true);
        avatar.setBackground(a.round(a.soft, 22));
        avatar.setGravity(Gravity.CENTER);
        avatar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        row.addView(avatar, a.dp(44), a.dp(44));
        a.space(row, 12);
        LinearLayout details = a.col();
        TextView display = a.label(title, 16, a.ink, true);
        a.single(display);
        details.addView(display);
        a.space(details, 3);
        TextView username = a.label("@" + person.optString("username"), 13, a.sub, false);
        a.single(username);
        details.addView(username);
        a.flex(row, details);
        return row;
    }

    private void section(LinearLayout parent, String title) {
        a.space(parent, 20);
        parent.addView(a.label(title, 14, a.sub, true));
        a.space(parent, 6);
    }

    private TextView note(String text) {
        TextView label = a.label(text, 14, a.sub, false);
        a.pad(label, 0, 12);
        return label;
    }

    private String name(JSONObject person) {
        String display = person.optString("displayName", "").trim();
        return person.isNull("displayName") || display.isEmpty() ? person.optString("username") : display;
    }

    private void reload() {
        if (directory == null) return;
        final int version = ++revision;
        lastInbox = null;
        handler.removeCallbacks(poll);
        api.friends((data, error) -> {
            if (version != revision) return;
            directory.removeAllViews();
            badges.clear();
            if (error != null) directory.addView(a.item("重新加载好友", error, this::reload));
            else showFriends(directory, data, null, null);
        });
        updateInbox(version);
        handler.postDelayed(poll, 15000);
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (directory == null || !directory.isAttachedToWindow()) return;
            if (directory.isShown() && directory.hasWindowFocus()) updateInbox(revision);
            handler.postDelayed(this, 15000);
        }
    };

    private void updateInbox(int version) {
        api.inbox((data, error) -> {
            if (version != revision) return;
            if (error != null && lastInbox != null) return;
            if (error == null && data.toString().equals(lastInbox)) return;
            requests.removeAllViews();
            if (error != null) {
                requests.addView(a.item("重新加载邀请与申请", error, this::reload));
                return;
            }
            lastInbox = data.toString();
            JSONArray items = data.optJSONArray("items");
            if (items != null && items.length() > 0) {
                section(requests, "邀请与申请");
                showRequests(requests, data, null);
            }
        });
        api.unread((data, error) -> {
            if (version != revision || error != null) return;
            counts.clear();
            JSONArray items = data.optJSONArray("items");
            for (int i = 0; items != null && i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                counts.put(item.optLong("friendshipId"), item.optInt("count"));
            }
            for (long id : badges.keySet()) badge(id);
        });
    }

    private void badge(long id) {
        TextView label = badges.get(id);
        if (label == null) return;
        int n = counts.getOrDefault(id, 0);
        label.setVisibility(n == 0 ? View.GONE : View.VISIBLE);
        label.setText(n > 99 ? "99+" : String.valueOf(n));
        label.setContentDescription(n + " 条未读消息");
    }

    private void showFriends(LinearLayout list, JSONObject data, UI.Sheet invite, String room) {
        JSONArray items = data.optJSONArray("items");
        if (items == null || items.length() == 0) {
            TextView empty = note("还没有好友。使用对方的用户名发送好友申请。");
            empty.setTag("");
            list.addView(empty);
            if (invite == null) filter();
            return;
        }
        for (int i = 0; i < items.length(); i++) {
            JSONObject person = items.optJSONObject(i);
            if (person == null) continue;
            String username = person.optString("username");
            if (invite != null) {
                if (list.getChildCount() > 0) a.space(list, 6);
                LinearLayout row = profile(person, () -> {});
                row.addView(a.label("邀请", 14, a.blue, true));
                row.setOnClickListener(v -> {
                    v.setEnabled(false);
                    api.invite(room, username, (result, error) -> {
                        if (!invite.isShowing()) return;
                        if (error != null || !result.optBoolean("enterable")) {
                            v.setEnabled(true);
                            a.toast(error == null ? "邀请未能送达" : error);
                            return;
                        }
                        int pos = list.indexOfChild(row);
                        list.removeView(row);
                        TextView sent = note(name(person) + "  ·  已邀请");
                        sent.setTextColor(a.blue);
                        list.addView(sent, pos);
                    });
                });
                list.addView(row);
            } else {
                long id = person.optLong("friendshipId");
                LinearLayout line = profile(person, () -> {
                    if (search != null) hideKeyboard(search);
                    new Chat(person).open();
                });
                line.setTag((name(person) + " " + username).toLowerCase(Locale.ROOT));
                LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
                params.bottomMargin = a.dp(6);
                line.setLayoutParams(params);
                TextView unread = a.label("", 13, UI.white, true);
                unread.setBackground(a.round(UI.accent, 20));
                a.pad(unread, 9, 4);
                line.addView(unread);
                a.space(line, 8);
                line.addView(a.icon("chat", a.sub, 20), a.dp(24), a.dp(24));
                badges.put(id, unread);
                badge(id);
                list.addView(line);
            }
        }
        more(list, data, "/friends?", page -> showFriends(list, page, invite, room));
        if (invite == null) filter();
    }

    private void more(LinearLayout list, JSONObject data, String path, java.util.function.Consumer<JSONObject> append) {
        if (data.isNull("nextCursor") || data.optString("nextCursor").isEmpty()) return;
        String url = path + "limit=50&cursor=" + Uri.encode(data.optString("nextCursor"));
        TextView button = a.secondary("加载更多", () -> {});
        button.setOnClickListener(v -> {
            v.setEnabled(false);
            api.get(url, (page, error) -> {
                if (!button.isAttachedToWindow()) return;
                if (error != null) {
                    v.setEnabled(true);
                    a.toast(error);
                } else {
                    list.removeView(button);
                    append.accept(page);
                }
            });
        });
        list.addView(button);
    }

    private void showRequests(LinearLayout list, JSONObject data, String sentPath) {
        JSONArray items = data.optJSONArray("items");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            boolean sent = sentPath != null;
            if (sent && !"PENDING".equals(item.optString("status"))) continue;
            boolean meeting = sent ? sentPath.startsWith("/invitations") : "meeting_invite".equals(item.optString("kind"));
            long id = item.optLong(meeting || !sent ? "id" : "friendshipId");
            String who = sent && meeting ? item.optString("inviteeUsername") : name(item);
            String detail = meeting ? item.optString("roomName") : "@" + item.optString("username");
            String title = who + (sent ? "" : meeting ? " 邀请你参会" : " 申请添加好友");
            if (list.getChildCount() > 0) a.space(list, 6);
            list.addView(a.item(title, detail, () -> {
                if (sent) {
                    UI.Sheet s = a.sheet("撤回" + (meeting ? "会议邀请" : "好友申请"));
                    s.body.addView(note(who + "  ·  " + detail));
                    s.body.addView(a.button("确认撤回", () -> {
                        FlowApi.Callback done = (res, error) -> {
                            if (error != null) { a.toast(error); return; }
                            s.dismiss();
                            list.removeAllViews();
                            loadSent(list, sentPath);
                        };
                        if (meeting) api.invitation(id, "cancel", done);
                        else api.friend(id, "cancel", done);
                    }));
                    s.show();
                } else if (meeting) incoming(String.valueOf(id));
                else friendship(item, id);
            }));
        }
        more(list, data, sentPath == null ? "/inbox?" : sentPath, page -> showRequests(list, page, sentPath));
        if (sentPath != null && list.getChildCount() == 0) list.addView(note("暂无待处理记录"));
    }

    private void outgoing() {
        UI.Sheet s = a.sheet("已发出");
        section(s.body, "好友申请");
        LinearLayout people = a.col();
        s.body.addView(people);
        section(s.body, "会议邀请");
        LinearLayout meetings = a.col();
        s.body.addView(meetings);
        s.show();
        loadSent(people, "/friends/requests?box=outbound&");
        loadSent(meetings, "/invitations?box=outbound&");
    }

    private void loadSent(LinearLayout list, String path) {
        list.addView(note("正在加载…"));
        api.get(path + "limit=50", (data, error) -> {
            if (!list.isAttachedToWindow()) return;
            list.removeAllViews();
            if (error != null) list.addView(note(error));
            else showRequests(list, data, path);
        });
    }

    private void friendship(JSONObject person, long id) {
        UI.Sheet s = a.sheet("好友申请");
        s.body.addView(note(name(person) + "  ·  @" + person.optString("username")));
        LinearLayout line = a.row();
        FlowApi.Callback done = (data, error) -> {
            if (error != null) { a.toast(error); return; }
            s.dismiss();
            reload();
        };
        split(line, a.secondary("拒绝", () -> api.friend(id, "reject", done)),
            a.button("接受", () -> api.friend(id, "accept", done)));
        s.body.addView(line);
        s.show();
    }

    private void add(String initial) {
        if (search != null) hideKeyboard(search);
        UI.Sheet sheet = a.sheet("添加好友");
        EditText input = a.input("输入对方的用户名");
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        input.setText(initial);
        input.setSelection(input.length());
        input.setFilters(new InputFilter[]{ new InputFilter.LengthFilter(50) });
        LinearLayout results = a.col();
        Runnable search = () -> {
            String account = account(input);
            if (!input.isEnabled()) return;
            if (account.isEmpty()) { input.setError("请输入用户名"); return; }
            results.removeAllViews();
            hideKeyboard(input);
            results.addView(note("正在查找…"));
            api.get("/friends/lookup?username=" + Uri.encode(account), (data, error) -> {
                if (!sheet.isShowing() || !account.equals(account(input))) return;
                results.removeAllViews();
                if (error != null) { results.addView(note(error)); return; }
                results.addView(profile(data, null));
                String direction = data.optString("direction");
                if ("friend".equals(direction)) {
                    results.addView(a.button("发消息", () -> { sheet.dismiss(); new Chat(data).open(); }));
                } else if ("outbound".equals(direction)) {
                    results.addView(note("已发出申请，等待对方接受"));
                } else {
                    TextView submit = a.button("inbound".equals(direction) ? "接受好友申请" : "发送好友申请", () -> {});
                    submit.setOnClickListener(button -> {
                        button.setEnabled(false);
                        input.setEnabled(false);
                        api.addFriend(account, (response, failure) -> {
                            button.setEnabled(true);
                            input.setEnabled(true);
                            if (failure != null) { a.toast(failure); return; }
                            sheet.dismiss();
                            a.toast("ACCEPTED".equals(response.optString("status")) ? "已成为好友" : "已发出好友申请");
                            reload();
                        });
                    });
                    results.addView(submit);
                }
            });
        };
        input.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_SEARCH) return false;
            search.run();
            return true;
        });
        observe(input, results::removeAllViews);
        LinearLayout controls = a.row();
        a.flex(controls, input);
        a.space(controls, 8);
        controls.addView(a.button("查找", search), WRAP_CONTENT, WRAP_CONTENT);
        sheet.body.addView(controls);
        a.space(sheet.body, 10);
        sheet.body.addView(results);
        sheet.show();
        if (initial.isEmpty()) sheet.focus(input);
        else search.run();
    }

    void invite(String roomId) {
        if (!api.loggedIn()) { a.requireLogin(() -> invite(roomId)); return; }
        if (api.isGuest()) { a.toast("访客无法邀请好友"); return; }
        UI.Sheet sheet = a.sheet("邀请好友");
        sheet.body.addView(note("点按好友发送邀请  ·  " + roomId));
        LinearLayout list = a.col();
        sheet.body.addView(list);
        list.addView(note("正在加载好友…"));
        sheet.show();
        api.friends((data, error) -> {
            if (!sheet.isShowing()) return;
            list.removeAllViews();
            if (error != null) list.addView(note(error));
            else showFriends(list, data, sheet, roomId);
        });
    }

    void incoming(String id) {
        if (!id.matches("[1-9][0-9]{0,18}")) { a.toast("邀请链接无效"); return; }
        if (!api.loggedIn()) { a.requireLogin(() -> incoming(id)); return; }
        if (api.isGuest()) { a.toast("请使用受邀账号登录"); return; }
        UI.Sheet sheet = a.sheet("会议邀请");
        LinearLayout details = a.col();
        sheet.body.addView(details);
        details.addView(note("正在核对邀请…"));
        sheet.show();
        api.get("/invitations/" + id, (card, error) -> {
            if (!sheet.isShowing()) return;
            details.removeAllViews();
            if (error != null || !card.optBoolean("enterable") || !api.username().equals(card.optString("inviteeUsername"))) {
                details.addView(note(error != null ? error : "邀请已过期或属于其他账号"));
                return;
            }
            String room = card.optString("roomId");
            details.addView(a.label(card.optString("roomName"), 20, a.ink, true));
            details.addView(note(card.optString("inviterUsername") + " 邀请你加入  ·  " + room));
            long at = card.optLong("scheduledAt");
            boolean future = at > System.currentTimeMillis();
            if (future) details.addView(note(DateTimeFormatter.ofPattern("M 月 d 日  HH:mm")
                .format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))));
            if (card.optBoolean("hasPassword")) details.addView(note("入会需要会议密码"));
            Runnable accept = () -> api.invitation(card.optLong("id"), "accept", (response, failure) -> {
                if (!sheet.isShowing()) return;
                if (failure != null || !response.optBoolean("enterable")
                    || !("/meeting/" + room).equals(response.optString("joinPath"))) {
                    a.toast(failure == null ? "会议已无法加入" : failure);
                    return;
                }
                sheet.dismiss();
                reload();
                if (response.optLong("scheduledAt") > System.currentTimeMillis()) a.toast("已加入我的会议");
                else a.join(room);
            });
            if ("ACCEPTED".equals(card.optString("status"))) {
                details.addView(a.button(future ? "已加入我的会议" : "准备入会", future ? sheet::dismiss : accept));
            } else {
                LinearLayout actions = a.row();
                split(actions, a.secondary("拒绝", () -> api.invitation(card.optLong("id"), "reject", (result, failure) -> {
                    if (failure != null) { a.toast(failure); return; }
                    sheet.dismiss();
                    reload();
                })), a.button(future ? "接受预定" : "接受邀请", accept));
                details.addView(actions);
            }
        });
    }

    /** The input stays above the IME while only the list scrolls. */
    private final class Chat extends BaseAdapter {
        private final long id;
        private final String who, username;
        private final long owner = api.userId();
        private final NativePanel dialog = new NativePanel(a);
        private final ArrayList<JSONObject> messages = new ArrayList<>();
        private final ListView list = new ListView(a);
        private final EditText input = a.input("输入消息");
        private final TextView send = a.button("发送", this::send);
        private final TextView earlier = a.action("查看更早消息", 0, a.blue, () -> fetch(true));
        private final TextView latest = a.secondary("查看新消息", () -> {
            if (!messages.isEmpty()) list.setSelection(getCount() - 1);
        });
        private final TextView status = note("正在读取消息…");
        private final Runnable refresh = () -> fetch(false);
        private long read;
        private boolean loading, sending, nextPage, forbidden, scrollOnSend;
        private String retryText, clientId;

        Chat(JSONObject person) {
            id = person.optLong("friendshipId");
            who = name(person);
            username = person.optString("username");
        }

        void open() {
            if (conversation != null) conversation.dismiss();
            conversation = dialog;
            LinearLayout root = dialog.root;
            LinearLayout top = a.row();
            top.setGravity(Gravity.CENTER_VERTICAL);
            a.pad(top, 8, 4);
            top.setBackgroundColor(a.surface);
            View back = a.icon("next", a.ink, 22);
            back.setRotation(180);
            back.setContentDescription("返回好友列表");
            a.press(back, 0, 24, dialog::dismiss);
            top.addView(back, a.dp(48), a.dp(48));
            LinearLayout identity = a.col();
            identity.setGravity(Gravity.CENTER_HORIZONTAL);
            TextView title = a.label(who, 17, a.ink, true);
            a.single(title);
            identity.addView(title, WRAP_CONTENT, WRAP_CONTENT);
            if (!username.isEmpty() && !who.equals(username)) {
                TextView sub = a.label("@" + username, 12, a.sub, false);
                a.single(sub);
                identity.addView(sub, WRAP_CONTENT, WRAP_CONTENT);
            }
            a.flex(top, identity);
            View options = a.icon("more", a.ink, 24);
            options.setContentDescription("好友信息");
            a.press(options, 0, 24, this::details);
            top.addView(options, a.dp(48), a.dp(48));
            root.addView(top);
            earlier.setVisibility(View.GONE);
            earlier.setTextSize(14);
            earlier.setMinHeight(a.dp(48));
            root.addView(earlier);
            list.setDivider(null);
            list.setAdapter(this);
            list.setTranscriptMode(ListView.TRANSCRIPT_MODE_NORMAL);
            list.setClipToPadding(false);
            a.pad(list, 14, 8);
            list.setOnScrollListener(new android.widget.AbsListView.OnScrollListener() {
                @Override public void onScrollStateChanged(android.widget.AbsListView view, int state) {}
                @Override public void onScroll(android.widget.AbsListView view, int start, int count, int total) {
                    if (count > 0 && start + count == total) markRead();
                }
            });
            root.addView(list, new LinearLayout.LayoutParams(MATCH_PARENT, 0, 1));
            latest.setVisibility(View.GONE);
            root.addView(latest);
            status.setGravity(Gravity.CENTER);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            root.addView(status);
            LinearLayout compose = a.row();
            compose.setGravity(Gravity.BOTTOM);
            compose.setBackgroundColor(a.surface);
            a.pad(compose, 12, 10);
            input.setSingleLine(false);
            input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            input.setMinHeight(a.dp(50));
            input.setMaxLines(4);
            input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(2000)});
            input.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            input.setOnKeyListener((v, code, key) -> {
                if (code != android.view.KeyEvent.KEYCODE_ENTER || !key.isCtrlPressed()) return false;
                if (key.getAction() == android.view.KeyEvent.ACTION_DOWN && key.getRepeatCount() == 0) send();
                return true;
            });
            observe(input, this::sendState);
            input.setText(drafts.getOrDefault(id, ""));
            input.setSelection(input.length());
            sendState();
            compose.addView(input, new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
            compose.addView(new View(a), a.dp(10), 1);
            compose.addView(send, WRAP_CONTENT, WRAP_CONTENT);
            root.addView(compose);
            dialog.setOnDismissListener(d -> {
                handler.removeCallbacks(refresh);
                if (api.userId() == owner && draftAccount == owner) {
                    String draft = input.getText().toString();
                    if (forbidden || draft.trim().isEmpty() || (sending && draft.trim().equals(retryText))) drafts.remove(id);
                    else drafts.put(id, draft);
                }
                if (conversation == dialog) conversation = null;
                if (directory != null && directory.isAttachedToWindow()) updateInbox(revision);
            });
            dialog.show();
            fetch(false);
        }

        private void sendState() {
            boolean available = !sending && !forbidden && !input.getText().toString().trim().isEmpty();
            send.setEnabled(available);
            send.setAlpha(available || sending ? 1f : .45f);
        }

        private void details() {
            UI.Sheet sheet = a.sheet("好友信息");
            sheet.body.addView(a.item(who, "@" + username + "  ·  复制用户名", () -> a.copy(username)));
            a.space(sheet.body, 10);
            TextView remove = a.secondary("移除好友", () -> {
                sheet.body.removeViews(2, sheet.body.getChildCount() - 2);
                sheet.body.addView(note("确认将 " + who + " 移出好友？移除后将无法继续聊天。"));
                sheet.body.addView(a.button("确认移除", () -> api.friend(id, "remove", (result, error) -> {
                    if (error != null) { a.toast(error); return; }
                    forbidden = true;
                    sheet.dismiss();
                    dialog.dismiss();
                    reload();
                })));
            });
            remove.setTextColor(a.red);
            sheet.body.addView(remove);
            sheet.show();
        }

        private void message(String text, boolean error) {
            status.setText(text);
            status.setTextColor(error ? a.red : a.sub);
            status.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE);
        }

        private void markRead() {
            if (!dialog.isShowing() || !list.hasWindowFocus() || list.canScrollVertically(1) || messages.isEmpty()) return;
            latest.setVisibility(View.GONE);
            long through = getItemId(getCount() - 1);
            if (through <= read) return;
            long previous = read;
            read = through;
            api.readMessages(id, through, (result, error) -> {
                if (error != null && read == through) read = previous;
            });
        }

        private void fetch(boolean older) {
            if (!dialog.isShowing() || forbidden) return;
            if (loading) {
                if (!older) nextPage = true;
                return;
            }
            handler.removeCallbacks(refresh);
            if (!older && !messages.isEmpty() && !list.hasWindowFocus()) {
                handler.postDelayed(refresh, 2500);
                return;
            }
            boolean first = messages.isEmpty();
            loading = true;
            earlier.setEnabled(false);
            Long before = older && !first ? getItemId(0) : null;
            Long after = !older && !first ? getItemId(getCount() - 1) : null;
            api.messages(id, before, after, (result, error) -> {
                if (!dialog.isShowing()) return;
                loading = false;
                earlier.setEnabled(true);
                if (error != null) {
                    forbidden = result.optInt("code") == 404;
                    message(forbidden ? "好友关系已变更，无法继续聊天" : error, true);
                    if (forbidden) {
                        input.setEnabled(false);
                        sendState();
                        earlier.setVisibility(View.GONE);
                        return;
                    }
                } else {
                    JSONArray batch = result.optJSONArray("items");
                    int count = batch == null ? 0 : batch.length();
                    boolean atEnd = !list.canScrollVertically(1);
                    int pos = list.getFirstVisiblePosition();
                    int top = list.getChildCount() == 0 ? 0 : list.getChildAt(0).getTop();
                    for (int i = 0; i < count; i++) {
                        JSONObject item = batch.optJSONObject(i);
                        messages.add(older ? i : messages.size(), item);
                    }
                    if (older || first) earlier.setVisibility(result.optBoolean("hasMore") ? View.VISIBLE : View.GONE);
                    if (retryText == null) message(messages.isEmpty() ? "发条消息，开始聊天" : "", false);
                    if (count > 0) {
                        notifyDataSetChanged();
                        if (older) list.setSelectionFromTop(pos + count, top - list.getPaddingTop());
                        else if (first || atEnd || scrollOnSend) list.setSelection(getCount() - 1);
                        else latest.setVisibility(View.VISIBLE);
                        if (!older && !first && result.optBoolean("hasMore")) nextPage = true;
                    }
                    if (!older && !nextPage) scrollOnSend = false;
                    list.post(this::markRead);
                }
                handler.postDelayed(refresh, nextPage ? 0 : 2500);
                nextPage = false;
            });
        }

        private void send() {
            String text = input.getText().toString().trim();
            if (sending || forbidden || text.isEmpty()) return;
            if (!text.equals(retryText)) clientId = UUID.randomUUID().toString();
            retryText = text;
            sending = true;
            sendState();
            send.setText("发送中");
            api.sendMessage(id, text, clientId, (data, error) -> {
                if (!dialog.isShowing()) return;
                sending = false;
                sendState();
                send.setText("发送");
                if (error != null) {
                    message(error + "，点发送重试", true);
                    return;
                }
                retryText = null;
                if (input.getText().toString().trim().equals(text)) input.setText("");
                // Always fetch from the last received cursor. Appending just the response
                // would skip any messages the other side sent while this request was pending.
                scrollOnSend = true;
                fetch(false);
            });
        }

        @Override public int getCount() { return messages.size(); }
        @Override public JSONObject getItem(int position) { return messages.get(position); }
        @Override public long getItemId(int position) { return getItem(position).optLong("id"); }
        @Override public boolean hasStableIds() { return true; }

        @Override public View getView(int position, View recycled, ViewGroup parent) {
            LinearLayout line = (LinearLayout) recycled;
            if (line == null) {
                line = a.col();
                a.pad(line, 0, 4);
                TextView bubble = a.label("", 16, a.ink, false);
                bubble.setTextIsSelectable(true);
                a.pad(bubble, 14, 10);
                line.addView(bubble, WRAP_CONTENT, WRAP_CONTENT);
                TextView stamp = a.label("", 12, a.sub, false);
                a.pad(stamp, 4, 2);
                line.addView(stamp, WRAP_CONTENT, WRAP_CONTENT);
            }
            JSONObject m = getItem(position);
            boolean self = m.optBoolean("self");
            line.setGravity(self ? Gravity.END : Gravity.START);
            TextView bubble = (TextView) line.getChildAt(0);
            bubble.setMaxWidth(Math.min(a.dp(440), Math.max(a.dp(110), parent.getWidth() * 4 / 5)));
            bubble.setBackground(a.round(self ? UI.accent : a.surface, 18));
            bubble.setTextColor(self ? UI.white : a.ink);
            bubble.setText(m.optString("text"));
            String stamp = m.optString("at");
            TextView time = (TextView) line.getChildAt(1);
            JSONObject next = position + 1 < getCount() ? getItem(position + 1) : null;
            boolean grouped = next != null && next.optBoolean("self") == self && stamp.length() >= 16
                && next.optString("at").startsWith(stamp.substring(0, 16));
            time.setVisibility(grouped ? View.GONE : View.VISIBLE);
            if (stamp.length() >= 16) stamp = stamp.substring(5, 16).replace('T', ' ');
            time.setText(stamp);
            return line;
        }
    }
}

/** A full-screen workspace for chat and drawing with native soft-keyboard and system-bar insets. */
final class NativePanel extends Dialog {
    final LinearLayout root;

    NativePanel(UI a) {
        super(a, a.dark ? android.R.style.Theme_Material_NoActionBar : android.R.style.Theme_Material_Light_NoActionBar);
        root = a.col();
        root.setBackgroundColor(a.bg);
        setContentView(root);
        Window window = getWindow();
        window.setBackgroundDrawable(new ColorDrawable(a.bg));
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        window.setStatusBarColor(a.bg);
        window.setNavigationBarColor(a.bg);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets padding = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(padding.left, padding.top, padding.right, padding.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        window.getDecorView().setSystemUiVisibility(a.dark ? 0 :
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
    }
}
