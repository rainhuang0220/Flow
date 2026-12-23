package space.plainlist.flow;

import android.app.Dialog;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.EditText;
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
            content.addView(a.item("登录后查看好友", "收发消息、处理邀请和好友申请", () -> a.requireLogin(() -> {})));
            return;
        }
        LinearLayout actions = a.row();
        split(actions, a.button("添加好友", this::add), a.secondary("已发出", this::outgoing));
        content.addView(actions);
        requests = a.col();
        content.addView(requests);
        section(content, "我的好友");
        directory = a.col();
        content.addView(directory);
        directory.addView(note("正在加载好友…"));
        reload();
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
        return person.isNull("displayName") ? person.optString("username") : person.optString("displayName");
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
            list.addView(note("还没有好友，按用户名添加第一位好友。"));
            return;
        }
        for (int i = 0; i < items.length(); i++) {
            if (list.getChildCount() > 0) a.space(list, 6);
            JSONObject person = items.optJSONObject(i);
            String username = person.optString("username");
            if (invite != null) {
                LinearLayout row = a.item(name(person), "@" + username, () -> {});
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
                LinearLayout line = a.row();
                line.setGravity(Gravity.CENTER_VERTICAL);
                line.addView(a.item(name(person), "@" + username, () -> new Chat(person).open()),
                    new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
                TextView unread = a.label("", 13, a.blue, true);
                unread.setBackground(a.round(a.soft, 20));
                a.pad(unread, 10, 4);
                unread.setOnClickListener(v -> new Chat(person).open());
                line.addView(unread);
                badges.put(id, unread);
                badge(id);
                list.addView(line);
            }
        }
        more(list, data, "/friends?", page -> showFriends(list, page, invite, room));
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

    private void add() {
        UI.Sheet sheet = a.sheet("添加好友");
        EditText input = a.input("输入对方的用户名");
        input.setSingleLine(true);
        input.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        input.setFilters(new InputFilter[]{ new InputFilter.LengthFilter(50) });
        LinearLayout results = a.col();
        Runnable search = () -> {
            String account = input.getText().toString().trim();
            if (account.isEmpty()) { input.setError("请输入用户名"); return; }
            results.removeAllViews();
            results.addView(note("正在查找…"));
            api.get("/friends/lookup?username=" + Uri.encode(account), (data, error) -> {
                if (!sheet.isShowing() || !account.equals(input.getText().toString().trim())) return;
                results.removeAllViews();
                if (error != null) { results.addView(note(error)); return; }
                results.addView(note(name(data) + "  ·  @" + data.optString("username")));
                String direction = data.optString("direction");
                if ("friend".equals(direction)) {
                    results.addView(a.button("发消息", () -> { sheet.dismiss(); new Chat(data).open(); }));
                } else if ("outbound".equals(direction)) {
                    results.addView(note("已发出申请，等待对方接受"));
                } else {
                    results.addView(a.button("inbound".equals(direction) ? "接受好友申请" : "发送好友申请", () ->
                        api.addFriend(account, (response, failure) -> {
                            if (failure != null) { a.toast(failure); return; }
                            sheet.dismiss();
                            a.toast("ACCEPTED".equals(response.optString("status")) ? "已成为好友" : "已发出好友申请");
                            reload();
                        })));
                }
            });
        };
        input.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_SEARCH) return false;
            search.run();
            return true;
        });
        input.addTextChangedListener(new android.text.TextWatcher() {
            public void afterTextChanged(android.text.Editable s) { results.removeAllViews(); }
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) {}
        });
        sheet.body.addView(input);
        a.space(sheet.body, 10);
        sheet.body.addView(a.button("查找", search));
        sheet.body.addView(results);
        sheet.show();
        sheet.focus(input);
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
        private final String who;
        private final NativePanel dialog = new NativePanel(a);
        private final ArrayList<JSONObject> messages = new ArrayList<>();
        private final ListView list = new ListView(a);
        private final EditText input = a.input("输入消息");
        private final TextView send = a.button("发送", this::send);
        private final TextView earlier = a.secondary("查看更早消息", () -> fetch(true));
        private final TextView status = note("正在读取消息…");
        private final Runnable refresh = () -> fetch(false);
        private long read;
        private boolean loading, sending, nextPage, forbidden, scrollOnSend;
        private String retryText, clientId;

        Chat(JSONObject person) {
            id = person.optLong("friendshipId");
            who = name(person);
        }

        void open() {
            if (conversation != null) conversation.dismiss();
            conversation = dialog;
            LinearLayout root = dialog.root;
            LinearLayout top = a.row();
            top.setGravity(Gravity.CENTER_VERTICAL);
            a.pad(top, 12, 8);
            top.addView(a.secondary("返回", dialog::dismiss), WRAP_CONTENT, WRAP_CONTENT);
            TextView title = a.label(who, 18, a.ink, true);
            title.setSingleLine(true);
            title.setEllipsize(TextUtils.TruncateAt.END);
            title.setGravity(Gravity.CENTER);
            a.pad(title, 10, 0);
            top.addView(title, new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
            top.addView(a.secondary("更多", this::details), WRAP_CONTENT, WRAP_CONTENT);
            root.addView(top);
            earlier.setVisibility(View.GONE);
            root.addView(earlier);
            list.setDivider(null);
            list.setAdapter(this);
            list.setTranscriptMode(ListView.TRANSCRIPT_MODE_NORMAL);
            list.setClipToPadding(false);
            a.pad(list, 14, 8);
            list.setOnScrollChangeListener((v, x, y, oldX, oldY) -> markRead());
            root.addView(list, new LinearLayout.LayoutParams(MATCH_PARENT, 0, 1));
            status.setGravity(Gravity.CENTER);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            root.addView(status);
            LinearLayout compose = a.row();
            compose.setGravity(Gravity.BOTTOM);
            compose.setBackgroundColor(a.surface);
            a.pad(compose, 12, 10);
            input.setSingleLine(false);
            input.setMaxLines(4);
            input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(2000)});
            input.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI);
            compose.addView(input, new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1));
            compose.addView(new View(a), a.dp(10), 1);
            compose.addView(send, WRAP_CONTENT, WRAP_CONTENT);
            root.addView(compose);
            dialog.setOnDismissListener(d -> {
                handler.removeCallbacks(refresh);
                if (conversation == dialog) conversation = null;
                if (directory != null && directory.isAttachedToWindow()) updateInbox(revision);
            });
            dialog.show();
            fetch(false);
        }

        private void details() {
            UI.Sheet sheet = a.sheet("好友信息");
            sheet.body.addView(note(who));
            TextView remove = a.secondary("移除好友", () -> {
                sheet.body.removeViews(2, sheet.body.getChildCount() - 2);
                sheet.body.addView(note("确认将 " + who + " 移出好友？移除后将无法继续聊天。"));
                sheet.body.addView(a.button("确认移除", () -> api.friend(id, "remove", (result, error) -> {
                    if (error != null) { a.toast(error); return; }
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
                        send.setEnabled(false);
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
            send.setEnabled(false);
            send.setText("发送中");
            api.sendMessage(id, text, clientId, (data, error) -> {
                if (!dialog.isShowing()) return;
                sending = false;
                send.setEnabled(!forbidden);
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
                a.pad(line, 0, 6);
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
            bubble.setBackground(a.round(self ? a.soft : a.surface, 18));
            bubble.setText(m.optString("text"));
            String stamp = m.optString("at");
            if (stamp.length() >= 16) stamp = stamp.substring(5, 16).replace('T', ' ');
            ((TextView) line.getChildAt(1)).setText(stamp);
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
