package space.plainlist.flow;

import android.app.Dialog;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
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

    /** Two voices, drawn at the device's native resolution. */
    private final class ConversationMark extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path reply = new Path(), voice = new Path();
        private final int[] levels = {3, 7, 13, 6, 10, 5, 2};

        ConversationMark() {
            super(a);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            reply.moveTo(38, 11);
            reply.lineTo(70, 11);
            reply.cubicTo(106, 11, 106, 63, 70, 63);
            reply.lineTo(45, 63);
            reply.quadTo(35, 71, 24, 70);
            reply.quadTo(29, 66, 29, 61);
            reply.cubicTo(1, 53, 8, 11, 38, 11);
            reply.close();
            voice.moveTo(85, 38);
            voice.lineTo(121, 38);
            voice.cubicTo(156, 38, 161, 77, 137, 88);
            voice.quadTo(137, 94, 143, 99);
            voice.quadTo(130, 99, 120, 92);
            voice.lineTo(85, 92);
            voice.cubicTo(48, 92, 48, 38, 85, 38);
            voice.close();
        }

        @Override protected void onDraw(Canvas c) {
            float scale = Math.min(getWidth() / 164f, getHeight() / 108f);
            c.translate((getWidth() - 164 * scale) / 2, (getHeight() - 108 * scale) / 2);
            c.scale(scale, scale);
            c.save();
            c.rotate(-9, 52, 38);
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(a.soft);
            c.drawPath(reply, paint);
            paint.setColor(a.blue);
            for (int i = 0; i < 3; i++) c.drawCircle(33 + 11 * i, 35, 2.8f, paint);
            c.restore();
            c.rotate(6, 102, 66);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(6);
            paint.setStrokeJoin(Paint.Join.ROUND);
            paint.setColor(a.bg);
            c.drawPath(voice, paint);
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(UI.accent);
            c.drawPath(voice, paint);
            paint.setStrokeWidth(3.6f);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setColor(UI.white);
            for (int i = 0; i < levels.length; i++)
                c.drawLine(83 + 7 * i, 65 - levels[i], 83 + 7 * i, 65 + levels[i], paint);
        }
    }

    private void signedOut(LinearLayout content) {
        int height = a.getResources().getConfiguration().screenHeightDp;
        a.space(content, Math.max(4, Math.min(176, (height - 440) * 2 / 5)));
        LinearLayout empty = a.col();
        empty.setGravity(Gravity.CENTER_HORIZONTAL);
        empty.addView(new ConversationMark(), a.dp(142), a.dp(94));
        a.space(empty, 22);
        TextView headline = a.label("登录后查看好友", 20, a.ink, true);
        headline.setGravity(Gravity.CENTER);
        empty.addView(headline);
        a.space(empty, 8);
        TextView copy = a.label("好友消息和会议邀请会显示在这里", 14, a.sub, false);
        copy.setGravity(Gravity.CENTER);
        copy.setLineSpacing(a.dp(3), 1);
        empty.addView(copy);
        a.space(empty, 16);
        LinearLayout login = a.row();
        a.press(login, 0, 12, () -> {
            a.render(2);
            a.requireLogin(() -> a.render(1));
        });
        a.pad(login, 16, 8);
        login.setMinimumHeight(a.dp(48));
        login.addView(a.label("前往登录", 16, a.blue, true));
        a.space(login, 7);
        login.addView(a.icon("arrow", a.blue, 17), a.dp(18), a.dp(18));
        empty.addView(login, WRAP_CONTENT, WRAP_CONTENT);
        content.addView(empty);
    }

    private View magnifier() {
        return new View(a) {
            private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(Canvas c) {
                c.translate(getWidth() / 2f, getHeight() / 2f);
                c.scale(a.dp(20) / 20f, a.dp(20) / 20f);
                stroke.setStyle(Paint.Style.STROKE);
                stroke.setStrokeCap(Paint.Cap.ROUND);
                stroke.setStrokeWidth(1.65f);
                stroke.setColor(a.sub);
                c.drawCircle(-1.5f, -1.5f, 6.1f, stroke);
                c.drawLine(3, 3, 7.5f, 7.5f, stroke);
            }
        };
    }

    private int hairline() { return Math.max(1, Math.round(a.getResources().getDisplayMetrics().density * .5f)); }

    private void rule(LinearLayout parent, int inset) {
        View divider = new View(a);
        divider.setBackgroundColor(a.line);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT, hairline());
        params.setMarginStart(a.dp(inset));
        parent.addView(divider, params);
    }

    private TextView textAction(String text, Runnable action) {
        TextView link = a.action(text, 0, a.blue, action);
        link.setTextSize(14);
        link.setMinHeight(a.dp(48));
        a.pad(link, 6, 8);
        return link;
    }

    void render(LinearLayout content) {
        dispose();
        if (!api.loggedIn() || api.isGuest()) {
            signedOut(content);
            return;
        }
        LinearLayout actions = a.row();
        search = a.input("搜索好友");
        search.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        search.setBackground(a.round(a.surface, 13));
        search.setTextSize(15);
        search.setPaddingRelative(a.dp(41), a.dp(10), a.dp(14), a.dp(10));
        search.setMinHeight(a.dp(48));
        search.setFilters(new InputFilter[]{new InputFilter.LengthFilter(50)});
        FrameLayout box = new FrameLayout(a);
        box.addView(search, MATCH_PARENT, WRAP_CONTENT);
        box.addView(magnifier(), new FrameLayout.LayoutParams(a.dp(42), a.dp(48), Gravity.START | Gravity.CENTER_VERTICAL));
        View clear = a.icon("close", a.sub, 18);
        clear.setVisibility(View.GONE);
        clear.setContentDescription("清除搜索");
        a.press(clear, 0, 24, () -> { if (search != null) search.setText(""); });
        box.addView(clear, new FrameLayout.LayoutParams(a.dp(48), a.dp(48), Gravity.END | Gravity.CENTER_VERTICAL));
        a.flex(actions, box);
        a.space(actions, 10);
        TextView add = textAction("添加好友", () -> add(query()));
        add.setTextSize(15);
        actions.addView(add, WRAP_CONTENT, WRAP_CONTENT);
        content.addView(actions);
        requests = a.col();
        content.addView(requests);
        a.space(content, 20);
        LinearLayout header = a.row();
        a.flex(header, a.label("通讯录", 17, a.ink, true));
        header.addView(textAction("已发出", this::outgoing), WRAP_CONTENT, WRAP_CONTENT);
        content.addView(header);
        rule(content, 0);
        directory = a.col();
        noMatch = textAction("按完整用户名查找", () -> add(query()));
        noMatch.setVisibility(View.GONE);
        content.addView(noMatch);
        content.addView(directory);
        directory.addView(note("正在加载好友…"));
        observe(search, () -> {
            if (search == null) return;
            boolean empty = search.length() == 0;
            clear.setVisibility(empty ? View.GONE : View.VISIBLE);
            search.setPaddingRelative(a.dp(41), a.dp(10), a.dp(empty ? 14 : 44), a.dp(10));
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
        a.press(row, 0, 10, click);
        a.pad(row, 0, 14);
        String initial = title.isEmpty() ? "?" : title.substring(0, title.offsetByCodePoints(0, 1));
        TextView avatar = a.label(initial.toUpperCase(Locale.ROOT), 17, a.blue, true);
        avatar.setBackground(a.round(a.soft, 21));
        avatar.setGravity(Gravity.CENTER);
        avatar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        row.addView(avatar, a.dp(42), a.dp(42));
        a.space(row, 12);
        LinearLayout details = a.col();
        TextView display = a.label(title, 16, a.ink, false);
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
        a.space(parent, 22);
        parent.addView(a.label(title, 16, a.ink, true));
        a.space(parent, 10);
        rule(parent, 0);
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
            LinearLayout empty = a.col();
            empty.setGravity(Gravity.CENTER_HORIZONTAL);
            empty.setTag("");
            a.space(empty, invite == null ? 56 : 20);
            if (invite == null) empty.addView(new ConversationMark(), a.dp(96), a.dp(64));
            a.space(empty, 14);
            empty.addView(a.label("暂无好友", 17, a.ink, true), WRAP_CONTENT, WRAP_CONTENT);
            a.space(empty, 6);
            TextView hint = a.label("输入对方的用户名发送申请", 14, a.sub, false);
            hint.setGravity(Gravity.CENTER);
            empty.addView(hint);
            if (invite != null) {
                a.space(empty, 6);
                empty.addView(textAction("添加好友", () -> add("")), WRAP_CONTENT, WRAP_CONTENT);
            }
            list.addView(empty);
            if (invite == null) filter();
            return;
        }
        for (int i = 0; i < items.length(); i++) {
            JSONObject person = items.optJSONObject(i);
            if (person == null) continue;
            String username = person.optString("username");
            if (invite != null) {
                if (list.getChildCount() > 0) rule(list, 54);
                LinearLayout row = profile(person, () -> {});
                TextView action = a.label("邀请", 14, a.blue, true);
                row.addView(action);
                row.setOnClickListener(v -> {
                    v.setEnabled(false);
                    action.setText("发送中");
                    api.invite(room, username, (result, error) -> {
                        if (!invite.isShowing()) return;
                        if (error != null || !result.optBoolean("enterable")) {
                            v.setEnabled(true);
                            action.setText("邀请");
                            a.toast(error == null ? "邀请未能送达" : error);
                            return;
                        }
                        action.setText("已邀请");
                        action.setTextColor(a.sub);
                    });
                });
                list.addView(row);
            } else {
                long id = person.optLong("friendshipId");
                LinearLayout line = profile(person, () -> {
                    if (search != null) hideKeyboard(search);
                    new Chat(person).open();
                });
                LinearLayout entry = a.col();
                entry.setTag((name(person) + " " + username).toLowerCase(Locale.ROOT));
                TextView unread = a.label("", 13, UI.white, true);
                unread.setBackground(a.round(UI.accent, 20));
                a.pad(unread, 9, 4);
                line.addView(unread);
                badges.put(id, unread);
                badge(id);
                entry.addView(line);
                rule(entry, 54);
                list.addView(entry);
            }
        }
        more(list, data, "/friends?", page -> showFriends(list, page, invite, room));
        if (invite == null) filter();
    }

    private void more(LinearLayout list, JSONObject data, String path, java.util.function.Consumer<JSONObject> append) {
        if (data.isNull("nextCursor") || data.optString("nextCursor").isEmpty()) return;
        String url = path + "limit=50&cursor=" + Uri.encode(data.optString("nextCursor"));
        TextView button = textAction("加载更多", () -> {});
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
            LinearLayout request = a.item(title, detail, () -> {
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
            });
            a.pad(request, 0, 14);
            a.press(request, 0, 8, null);
            list.addView(request);
            rule(list, 0);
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
        s.body.addView(profile(person, null));
        a.space(s.body, 12);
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
        sheet.body.addView(note("会议号  " + roomId.replaceFirst("^(\\d{3})(\\d{3})(\\d{3})$", "$1 $2 $3")));
        rule(sheet.body, 0);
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
                })), a.button(future ? "接受预约" : "接受邀请", accept));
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
        private final TextView send = textAction("发送", this::send);
        private final TextView earlier = a.action("查看更早消息", 0, a.blue, () -> fetch(true));
        private final TextView latest = textAction("查看新消息", () -> {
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
            top.setBackgroundColor(a.bg);
            View back = a.icon("next", a.ink, 22);
            back.setRotation(180);
            back.setContentDescription("返回好友列表");
            a.press(back, 0, 24, dialog::dismiss);
            top.addView(back, a.dp(48), a.dp(48));
            LinearLayout identity = a.col();
            identity.setMinimumHeight(a.dp(48));
            identity.setGravity(Gravity.CENTER);
            a.press(identity, 0, 10, this::details);
            TextView title = a.label(who, 17, a.ink, true);
            a.single(title);
            identity.addView(title, WRAP_CONTENT, WRAP_CONTENT);
            if (!username.isEmpty() && !who.equals(username)) {
                a.space(identity, 2);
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
            rule(root, 0);
            earlier.setVisibility(View.GONE);
            earlier.setTextSize(14);
            earlier.setMinHeight(a.dp(48));
            root.addView(earlier);
            list.setDivider(null);
            list.setSelector(new ColorDrawable(0));
            list.setAdapter(this);
            list.setTranscriptMode(ListView.TRANSCRIPT_MODE_NORMAL);
            list.setClipToPadding(false);
            a.pad(list, 20, 12);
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
            rule(root, 0);
            LinearLayout compose = a.row();
            compose.setGravity(Gravity.BOTTOM);
            compose.setBackgroundColor(a.bg);
            a.pad(compose, 16, 10);
            input.setSingleLine(false);
            input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            input.setMinHeight(a.dp(48));
            input.setMaxLines(4);
            input.setTextSize(16);
            input.setBackground(a.round(a.surface, 16));
            a.pad(input, 15, 11);
            send.setTextSize(16);
            send.setMinWidth(a.dp(52));
            send.setMinHeight(a.dp(48));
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
            send.setTextColor(available || sending ? a.blue : a.sub);
        }

        private void details() {
            UI.Sheet sheet = a.sheet("好友信息");
            LinearLayout info = profile(FlowApi.json("displayName", who, "username", username), () -> a.copy(username));
            info.addView(a.label("复制用户名", 14, a.blue, false));
            sheet.body.addView(info);
            rule(sheet.body, 54);
            a.space(sheet.body, 16);
            TextView remove = textAction("移除好友", () -> {
                UI.Sheet confirm = a.sheet("移除好友？");
                confirm.body.addView(note("移除后，你和" + who + "将无法继续聊天。"));
                LinearLayout actions = a.row();
                TextView accept = a.action("确认移除", a.surface, a.red, () -> {});
                accept.setOnClickListener(button -> {
                    button.setEnabled(false);
                    api.friend(id, "remove", (result, error) -> {
                        button.setEnabled(true);
                        if (error != null) { a.toast(error); return; }
                        forbidden = true;
                        confirm.dismiss();
                        sheet.dismiss();
                        dialog.dismiss();
                        reload();
                    });
                });
                split(actions, a.secondary("取消", confirm::dismiss), accept);
                confirm.body.addView(actions);
                confirm.show();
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
                    if (retryText == null) message(messages.isEmpty() ? "暂无消息" : "", false);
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
                TextView time = a.label("", 12, a.sub, false);
                time.setGravity(Gravity.CENTER);
                a.pad(time, 0, 12);
                line.addView(time, MATCH_PARENT, WRAP_CONTENT);
                TextView bubble = a.label("", 16, a.ink, false);
                bubble.setTextIsSelectable(true);
                bubble.setLineSpacing(a.dp(2), 1);
                a.pad(bubble, 15, 10);
                line.addView(bubble, WRAP_CONTENT, WRAP_CONTENT);
            }
            JSONObject m = getItem(position);
            boolean self = m.optBoolean("self");
            String stamp = m.optString("at");
            JSONObject previous = position == 0 ? null : getItem(position - 1);
            boolean sameMinute = stamp.length() >= 16 && previous != null
                && previous.optString("at").startsWith(stamp.substring(0, 16));
            boolean continuation = sameMinute && previous.optBoolean("self") == self;
            TextView time = (TextView) line.getChildAt(0);
            time.setVisibility(sameMinute || stamp.isEmpty() ? View.GONE : View.VISIBLE);
            if (!sameMinute) {
                boolean sameDate = stamp.length() >= 16 && previous != null
                    && previous.optString("at").startsWith(stamp.substring(0, 10));
                if (stamp.length() >= 16) stamp = stamp.substring(sameDate ? 11 : 5, 16).replace('T', ' ');
                time.setText(stamp);
            }
            line.setPadding(0, a.dp(continuation ? 2 : 6), 0, a.dp(3));
            line.setGravity(self ? Gravity.END : Gravity.START);
            TextView bubble = (TextView) line.getChildAt(1);
            bubble.setMaxWidth(Math.min(a.dp(460), Math.max(a.dp(110), parent.getWidth() * 4 / 5)));
            GradientDrawable background = a.round(self ? UI.accent : a.surface, 18);
            float r = a.dp(18), near = a.dp(6);
            background.setCornerRadii(self
                ? new float[]{r,r, r,r, near,near, r,r}
                : new float[]{r,r, r,r, r,r, near,near});
            bubble.setBackground(background);
            bubble.setTextColor(self ? UI.white : a.ink);
            bubble.setText(m.optString("text"));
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
