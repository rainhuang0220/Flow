package space.plainlist.flow;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.RenderNode;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputFilter;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;
import static space.plainlist.flow.FlowApi.json;

/** Ephemeral meeting data, owned by a single admitted seat. All callbacks run on the UI thread. */
final class MeetingTools {
    private final MainActivity a;
    private final FlowMedia media;
    private final long me;
    private final Runnable changed;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Map<Long,String> names = new LinkedHashMap<>(), drafts = new HashMap<>();
    private final Map<String,Long> live = new HashMap<>();
    private final Map<Long,Integer> counts = new HashMap<>();
    private final ArrayList<Message> history = new ArrayList<>();
    private long target; // 0 is the public conversation, all others are participant IDs.
    private boolean chatV1, boardV1, gap, closed;
    private Chat chat;
    private Board board;

    MeetingTools(MainActivity a, FlowMedia media, long pid, Runnable unreadChanged) {
        this.a = a;
        this.media = media;
        me = pid;
        changed = unreadChanged;
    }

    int unread() {
        int n = 0;
        for (int count : counts.values()) n += count;
        return n;
    }

    boolean boardAvailable() { return boardV1; }

    void close() {
        closed = true;
        if (chat != null) chat.panel.dismiss();
        if (board != null) board.panel.dismiss();
        handler.removeCallbacksAndMessages(null);
        history.clear();
        counts.clear();
        drafts.clear();
    }

    private void peer(JSONObject entry) {
        if (entry == null) return;
        long pid = entry.optLong("participantId");
        if (pid <= 0 || pid == me) return;
        live.put(entry.optString("id"), pid);
        names.put(pid, entry.optString("name", "参会者"));
    }

    void event(JSONObject packet) {
        if (closed) return;
        JSONObject d = packet.optJSONObject("data");
        if (d == null) return;
        switch (packet.optString("type")) {
            case "joined":
                chatV1 = d.optInt("chat") == 1;
                boardV1 = d.optInt("board") == 1;
                live.clear();
                JSONArray participants = d.optJSONArray("participants");
                for (int i = 0; participants != null && i < participants.length(); i++) peer(participants.optJSONObject(i));
                JSONObject replay = d.optJSONObject("catchup");
                if (replay != null) {
                    gap |= replay.optBoolean("gap");
                    JSONArray items = replay.optJSONArray("messages");
                    for (int i = 0; items != null && i < items.length(); i++) {
                        JSONObject m = items.optJSONObject(i);
                        if (m != null && "room".equals(m.optString("scope"))) receive(m, true);
                    }
                }
                if (board != null) {
                    if (boardV1) board.sync();
                    else board.panel.dismiss();
                }
                break;
            case "peer-joined": peer(d); break;
            case "peer-left": live.remove(d.optString("id")); break;
            case "chat-message": receive(d, false); break;
            case "chat-result":
            case "chat-receipt":
                for (Message m : history) {
                    if (m.mine && m.id.equals(d.optString("clientMessageId")) && !"received".equals(m.status)) {
                        m.status = d.optString("status", "unconfirmed");
                        break;
                    }
                }
                break;
            case "broadcast":
                if (!"chat".equals(d.optString("type"))) return;
                Long sender = live.get(packet.optString("from"));
                receive(json("scope", "room", "clientMessageId", UUID.randomUUID().toString(),
                    "text", d.optString("text", d.optString("message")), "senderParticipantId", sender,
                    "senderName", names.get(sender)), false);
                break;
            case "board":
                if (board != null) board.receive(d);
                return;
            default: return;
        }
        if (chat != null) chat.render(false);
    }

    private static final class Message {
        final String id, name, text;
        final long from, thread;
        final boolean mine;
        String status;

        Message(String id, long from, long thread, String name, String text, boolean mine) {
            this.id = id;
            this.from = from;
            this.thread = thread;
            this.name = name;
            this.text = text;
            this.mine = mine;
        }
    }

    private void keep(Message m) {
        history.add(m);
        if (history.size() > 200) history.remove(0);
    }

    private void receive(JSONObject data, boolean replay) {
        long sender = data.optLong("senderParticipantId");
        String id = data.optString("clientMessageId");
        String text = data.optString("text");
        if (sender == me || id.isEmpty() || text.isEmpty()) return;
        String scope = data.optString("scope");
        if ("direct".equals(scope)) {
            if (sender <= 0 || data.optLong("recipientParticipantId") != me) return;
        } else if (!"room".equals(scope)) return;
        for (Message previous : history) if (previous.from == sender && previous.id.equals(id)) return;
        long thread = "direct".equals(scope) ? sender : 0;
        String who = data.optString("senderName", "参会者");
        if (thread != 0) names.putIfAbsent(thread, who);
        keep(new Message(id, sender, thread, replay ? who + " · 断线期间" : who, text, false));
        if (chat == null || !chat.panel.isShowing() || target != thread || !chat.list.hasWindowFocus()
            || chat.list.canScrollVertically(1)) {
            counts.put(thread, counts.getOrDefault(thread, 0) + 1);
            changed.run();
        }
    }

    private boolean transmit(Message m) {
        if (m.thread != 0 && (!chatV1 || !live.containsValue(m.thread))) {
            a.toast(chatV1 ? "对方已离开，草稿已保留" : "当前会议不支持私聊");
            return false;
        }
        if (!chatV1) {
            media.broadcast(json("type", "chat", "text", m.text, "message", m.text));
            m.status = "legacy";
            return true;
        }
        media.send("chat", json("v", 1, "scope", m.thread == 0 ? "room" : "direct",
            "clientMessageId", m.id, "text", m.text, "recipientParticipantId", m.thread == 0 ? null : m.thread));
        m.status = "pending";
        handler.postDelayed(() -> {
            if ("pending".equals(m.status)) {
                m.status = "unconfirmed";
                if (chat != null) chat.render(false);
            }
        }, 10000);
        return true;
    }

    void chat() {
        if (closed || chat != null) return;
        chat = new Chat();
        chat.open();
    }

    private final class Chat extends BaseAdapter {
        final NativePanel panel = new NativePanel(a);
        final ListView list = new ListView(a);
        final EditText draft = a.input("输入消息");
        final ArrayList<Message> visible = new ArrayList<>();
        final TextView recipient = a.secondary("所有人", this::choose);
        final TextView notice = a.label("", 13, a.sub, false);
        final TextView send = a.button("发送", this::send);

        void open() {
            LinearLayout header = a.row();
            a.pad(header, 12, 8);
            a.single(recipient);
            a.flex(header, recipient);
            a.space(header, 8);
            header.addView(a.secondary("收起", panel::dismiss), WRAP_CONTENT, WRAP_CONTENT);
            panel.root.addView(header);
            notice.setGravity(Gravity.CENTER);
            a.pad(notice, 16, 6);
            panel.root.addView(notice);
            list.setDivider(null);
            list.setTranscriptMode(ListView.TRANSCRIPT_MODE_NORMAL);
            list.setAdapter(this);
            a.pad(list, 14, 6);
            list.setOnScrollChangeListener((v, x, y, oldX, oldY) -> {
                if (!v.canScrollVertically(1) && v.hasWindowFocus()) read();
            });
            list.setOnItemClickListener((parent, view, index, id) -> {
                Message m = getItem(index);
                if (retryable(m) && transmit(m)) render(false);
            });
            a.flex(panel.root, list);
            LinearLayout bottom = a.row();
            bottom.setBackgroundColor(a.surface);
            a.pad(bottom, 12, 10);
            draft.setSingleLine(false);
            draft.setMaxLines(4);
            draft.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI);
            draft.setFilters(new InputFilter[]{new InputFilter.LengthFilter(2000)});
            a.flex(bottom, draft);
            a.space(bottom, 8);
            bottom.addView(send, WRAP_CONTENT, WRAP_CONTENT);
            panel.root.addView(bottom);
            panel.setOnDismissListener(d -> {
                if (!closed) drafts.put(target, draft.getText().toString());
                if (chat == this) chat = null;
            });
            panel.show();
            select(target);
        }

        private void choose() {
            UI.Sheet picker = a.sheet("发送对象");
            picker.option("所有人" + badge(0), "会议公开聊天", () -> switchTo(0));
            for (Map.Entry<Long,String> peer : names.entrySet()) {
                long pid = peer.getKey();
                boolean present = live.containsValue(pid);
                if (!present && !drafts.containsKey(pid) && !hasHistory(pid) && pid != target) continue;
                picker.option(peer.getValue() + badge(pid), (present ? "私聊" : "已离开") + " · #" + pid, () -> switchTo(pid));
            }
            picker.show();
        }

        private boolean hasHistory(long pid) {
            for (Message m : history) if (m.thread == pid) return true;
            return false;
        }

        private String badge(long pid) {
            int n = counts.getOrDefault(pid, 0);
            return n > 0 ? "  ·  " + n + " 未读" : "";
        }

        private void switchTo(long pid) {
            drafts.put(target, draft.getText().toString());
            select(pid);
        }

        private void select(long pid) {
            target = pid;
            draft.setText(drafts.getOrDefault(pid, ""));
            draft.setSelection(draft.length());
            read();
            render(true);
        }

        private void read() {
            if (counts.remove(target) != null) changed.run();
        }

        private void send() {
            String text = draft.getText().toString().trim();
            if (text.isEmpty()) return;
            Message m = new Message(UUID.randomUUID().toString(), me, target, "我", text, true);
            if (!transmit(m)) return;
            keep(m);
            draft.setText("");
            drafts.remove(target);
            render(true);
        }

        void render(boolean scroll) {
            boolean end = !list.canScrollVertically(1);
            visible.clear();
            for (Message item : history) if (item.thread == target) visible.add(item);
            notifyDataSetChanged();
            if ((scroll || end) && !visible.isEmpty()) list.setSelection(visible.size() - 1);
            String who = target == 0 ? "所有人" : "私聊 · " + names.get(target);
            recipient.setText(who + (unread() > 0 ? "  (" + unread() + ")" : "") + "  ▾");
            boolean allowed = target == 0 || (chatV1 && live.containsValue(target));
            send.setEnabled(allowed);
            send.setAlpha(allowed ? 1 : .45f);
            String hint = !allowed ? "暂时无法发送私聊，草稿已保留" :
                target == 0 && gap ? "断线期间的公开消息可能不完整" :
                visible.isEmpty() ? (target == 0 ? "发送的消息对所有参会者可见" : "仅发给 " + names.get(target)) : "";
            notice.setText(hint);
            notice.setVisibility(hint.isEmpty() ? View.GONE : View.VISIBLE);
        }

        private boolean retryable(Message m) {
            return m.mine && !"received".equals(m.status) && !"pending".equals(m.status)
                && !"accepted".equals(m.status) && !"legacy".equals(m.status);
        }

        private String status(Message m) {
            if (!m.mine) return m.name;
            switch (m.status) {
                case "received": return "对方已收到";
                case "accepted": return "已发送";
                case "legacy": return "已发出，暂无回执";
                case "pending": return "发送中…";
                case "recipient_left": return "对方已离开";
                case "rate_limited": return "发送太快，稍后点按重试";
                case "unconfirmed": return "未确认送达，点按重试";
                default: return "未发送，点按重试";
            }
        }

        @Override public int getCount() { return visible.size(); }
        @Override public Message getItem(int pos) { return visible.get(pos); }
        @Override public long getItemId(int pos) { return pos; }
        @Override public View getView(int pos, View recycled, ViewGroup parent) {
            Message item = getItem(pos);
            LinearLayout line = (LinearLayout) recycled;
            if (line == null) {
                line = a.col();
                a.pad(line, 0, 6);
                line.addView(a.label("", 13, a.sub, false), WRAP_CONTENT, WRAP_CONTENT);
                a.space(line, 4);
                TextView bubble = a.label("", 16, a.ink, false);
                a.pad(bubble, 14, 10);
                line.addView(bubble, WRAP_CONTENT, WRAP_CONTENT);
            }
            line.setGravity(item.mine ? Gravity.END : Gravity.START);
            TextView label = (TextView) line.getChildAt(0);
            label.setText(status(item));
            label.setTextColor(retryable(item) ? a.red : a.sub);
            TextView bubble = (TextView) line.getChildAt(2);
            bubble.setText(item.text);
            bubble.setBackground(a.round(item.mine ? a.soft : a.surface, 18));
            bubble.setMaxWidth(Math.min(a.dp(440), Math.max(a.dp(110), parent.getWidth() * 4 / 5)));
            return line;
        }
    }

    void board() {
        if (!boardV1 || board != null || closed) return;
        board = new Board();
        board.open();
    }

    /** A mark is laid out once in the SFU's fixed 1200 x 750 paper coordinates. */
    private static final class Mark {
        final long id, owner;
        final String text, color;
        final int x, y, size;
        final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path path = new Path();
        final ArrayList<String> lines = new ArrayList<>();
        final RectF bounds = new RectF();

        Mark(JSONObject data) {
            id = data.optLong("id");
            owner = data.optLong("owner");
            text = data.optString("text");
            color = data.optString("color", "#1e293b");
            x = data.optInt("x");
            y = data.optInt("y");
            size = data.optInt("size", 4);
            paint.setColor(Color.parseColor(color));
            if (!text.isEmpty()) {
                paint.setTextSize(size);
                float width = 0;
                for (String row : text.split("\\n", -1)) {
                    int from = 0;
                    while (from < row.length()) {
                        int n = Math.max(1, paint.breakText(row, from, row.length(), true, 1176, null));
                        String line = row.substring(from, from + n);
                        lines.add(line);
                        width = Math.max(width, paint.measureText(line));
                        from += n;
                    }
                    if (row.isEmpty()) lines.add("");
                }
                float height = lines.size() * size * 1.25f;
                float left = Math.max(8, Math.min(x, 1192 - width));
                float top = Math.max(8, Math.min(y, 742 - height));
                bounds.set(left, top, left + width, top + height);
                return;
            }
            JSONArray points = data.optJSONArray("points");
            if (points == null) return;
            if (points.length() == 2) {
                path.addCircle(points.optInt(0), points.optInt(1), size / 2f, Path.Direction.CW);
            } else {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeCap(Paint.Cap.ROUND);
                paint.setStrokeJoin(Paint.Join.ROUND);
                paint.setStrokeWidth(size);
                path.moveTo(points.optInt(0), points.optInt(1));
                for (int i = 2; i < points.length(); i += 2) path.lineTo(points.optInt(i), points.optInt(i + 1));
            }
        }

        void draw(Canvas c) {
            if (text.isEmpty()) c.drawPath(path, paint);
            else for (int i = 0; i < lines.size(); i++)
                c.drawText(lines.get(i), bounds.left, bounds.top + size * (1 + 1.25f * i), paint);
        }
    }

    private final class Board extends View {
        final NativePanel panel = new NativePanel(a);
        final TextView status = a.label("", 13, a.sub, false);
        final LinearLayout actions = a.row();
        final Map<Long, Mark> marks = new LinkedHashMap<>(), previews = new HashMap<>();
        final ArrayList<Mark> pending = new ArrayList<>();
        final Path stroke = new Path();
        final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Paint dots = new Paint(Paint.ANTI_ALIAS_FLAG);
        final float[] grid = new float[50 * 31 * 2];
        final RenderNode paper = new RenderNode("Flow board");
        boolean dirty = true;
        final int[] points = new int[2048];
        final String[] colors = {"#1e293b", "#2563eb", "#078253", "#db6b05", "#dc3545", "#8346c8"};
        final String[] colorNames = {"黑色", "蓝色", "绿色", "橙色", "红色", "紫色"};
        final Runnable resync = this::sync;
        boolean ready, textMode;
        long revision, previewAt;
        int n, color = 1, penSize = 4, fontSize = 36;
        float zoom = 1, scale, left, top, panX, panY, lastX, lastY, lastDistance;

        Board() {
            super(a);
            dots.setColor(0xffdce2eb);
            dots.setStrokeCap(Paint.Cap.ROUND);
            dots.setStrokeWidth(2.4f);
            int index = 0;
            for (int x = 12; x < 1200; x += 24) {
                for (int y = 12; y < 750; y += 24) {
                    grid[index++] = x;
                    grid[index++] = y;
                }
            }
            paper.setPosition(0, 0, 1200, 750);
            ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeCap(Paint.Cap.ROUND);
            ink.setStrokeJoin(Paint.Join.ROUND);
            setContentDescription("共享白板，单指绘制，双指缩放或移动");
        }

        void open() {
            LinearLayout header = a.row();
            a.pad(header, 12, 6);
            a.flex(header, a.label("共享白板", 20, a.ink, true));
            header.addView(a.secondary("复位", () -> {
                zoom = 1;
                panX = panY = 0;
                invalidate();
            }), WRAP_CONTENT, WRAP_CONTENT);
            a.space(header, 8);
            header.addView(a.secondary("收起", panel::dismiss), WRAP_CONTENT, WRAP_CONTENT);
            panel.root.addView(header);
            a.flex(panel.root, this);
            status.setGravity(Gravity.CENTER);
            a.pad(status, 12, 6);
            panel.root.addView(status);
            HorizontalScrollView scroller = new HorizontalScrollView(a);
            scroller.setHorizontalScrollBarEnabled(false);
            a.pad(actions, 10, 8);
            scroller.addView(actions);
            panel.root.addView(scroller);
            toolbar();
            panel.setOnDismissListener(d -> {
                handler.removeCallbacks(resync);
                if (board == this) board = null;
            });
            panel.show();
            sync();
        }

        private void tool(String label, boolean active, Runnable click) {
            TextView button = a.action(label, active ? UI.accent : a.surface, active ? UI.white : a.ink, click);
            a.pad(button, 11, 8);
            button.setSelected(active);
            actions.addView(button, WRAP_CONTENT, WRAP_CONTENT);
            a.space(actions, 6);
        }

        private void toolbar() {
            actions.removeAllViews();
            tool("画笔", !textMode, () -> { textMode = false; toolbar(); });
            tool("文字", textMode, () -> { textMode = true; toolbar(); });
            tool("样式", false, this::style);
            tool("撤销", false, this::undo);
            tool("清空", false, () -> {
                if (!ready || marks.isEmpty()) return;
                UI.Sheet s = a.sheet("清空共享白板？");
                s.body.addView(a.label("所有人的笔迹和文字都会被删除，无法恢复。", 16, a.ink, false));
                a.space(s.body, 16);
                s.body.addView(a.action("确认清空", a.red, a.dark ? a.bg : UI.white, () -> {
                    if (ready && panel.isShowing()) media.send("board", json("op", "clear"));
                    s.dismiss();
                }));
                s.show();
            });
            hint();
        }

        private void style() {
            UI.Sheet s = a.sheet(textMode ? "文字样式" : "画笔样式");
            LinearLayout palette = a.row();
            for (int i = 0; i < colors.length; i++) {
                final int selected = i;
                TextView dot = a.action(i == color ? "✓" : "", Color.parseColor(colors[i]), UI.white, () -> {
                    color = selected;
                    for (int j = 0; j < palette.getChildCount(); j += 2) {
                        TextView v = (TextView) palette.getChildAt(j);
                        v.setText(j / 2 == color ? "✓" : "");
                        v.setSelected(j / 2 == color);
                    }
                    hint();
                });
                dot.setSelected(i == color);
                dot.setContentDescription(colorNames[i]);
                a.pad(dot, 0, 0);
                a.flex(palette, dot);
                a.space(palette, 5);
            }
            s.body.addView(palette);
            a.space(s.body, 10);
            for (int size : textMode ? new int[]{16, 24, 36, 48, 64, 96} : new int[]{2, 4, 6, 8, 12, 16}) {
                boolean selected = size == (textMode ? fontSize : penSize);
                s.option((textMode ? "字号 " : "粗细 ") + size + (selected ? "   ✓" : ""), null, () -> {
                    if (textMode) fontSize = size;
                    else penSize = size;
                    hint();
                });
            }
            s.show();
        }

        private void hint() {
            status.setText(!ready ? "正在同步白板…" : colorNames[color] + "  ·  " +
                (textMode ? fontSize + " 号  ·  点按白板添加或修改文字" : penSize + " px  ·  双指缩放或移动白板"));
        }

        void sync() {
            if (closed || !panel.isShowing()) return;
            ready = false;
            n = 0;
            pending.clear();
            previews.clear();
            hint();
            invalidate();
            media.send("board", json("op", "sync"));
            handler.removeCallbacks(resync);
            handler.postDelayed(resync, 3000);
        }

        void receive(JSONObject data) {
            String op = data.optString("op");
            JSONObject item = data.optJSONObject("item");
            if ("error".equals(op)) {
                String reason = data.optString("reason");
                if (ready) {
                    a.toast("full".equals(reason) ? "白板已满，请撤销一些内容" :
                        "paused".equals(reason) ? "主持人已暂停互动" :
                        "busy".equals(reason) ? "操作太快，请稍后再试" : "内容已变更，正在重新同步");
                }
                ready = false;
                hint();
                handler.removeCallbacks(resync);
                handler.postDelayed(resync, 550);
                return;
            }
            if ("sync".equals(op)) {
                handler.removeCallbacks(resync);
                marks.clear();
                JSONArray items = data.optJSONArray("items");
                for (int i = 0; items != null && i < items.length(); i++) {
                    Mark m = new Mark(items.optJSONObject(i));
                    marks.put(m.id, m);
                }
                revision = data.optLong("revision");
                dirty = true;
                ready = true;
                hint();
                invalidate();
                return;
            }
            if (!ready || item == null) return;
            if ("preview".equals(op)) {
                Mark m = new Mark(item);
                previews.put(m.owner, m);
                handler.postDelayed(() -> { if (previews.remove(m.owner, m)) invalidate(); }, 1800);
                invalidate();
                return;
            }
            if (data.optLong("revision") != revision + 1) {
                sync();
                return;
            }
            revision++;
            dirty = true;
            if ("clear".equals(op)) {
                marks.clear();
                previews.clear();
            } else if ("remove".equals(op)) marks.remove(item.optLong("id"));
            else if ("add".equals(op) || "edit".equals(op)) {
                Mark m = new Mark(item);
                marks.put(m.id, m);
                if (m.text.isEmpty()) {
                    previews.remove(m.owner);
                    if (m.owner == me && !pending.isEmpty()) pending.remove(0);
                }
            }
            invalidate();
        }

        private void undo() {
            if (!ready) return;
            if (!pending.isEmpty()) { a.toast("正在同步上一笔"); return; }
            Mark latest = null;
            for (Mark item : marks.values()) if (item.owner == me) latest = item;
            if (latest != null) media.send("board", json("op", "remove", "id", latest.id));
            else a.toast("没有可撤销的内容");
        }

        private void text(int x, int y) {
            Mark hit = null;
            for (Mark m : marks.values()) if (m.owner == me && m.bounds.contains(x, y)) hit = m;
            final Mark old = hit;
            UI.Sheet s = a.sheet(old == null ? "插入文字" : "修改文字");
            EditText field = a.input("输入共享文字");
            field.setSingleLine(false);
            field.setMaxLines(6);
            field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(240)});
            if (old != null) field.setText(old.text);
            s.body.addView(field);
            a.space(s.body, 12);
            s.body.addView(a.button("保存", () -> {
                if (!ready || !panel.isShowing()) return;
                String value = field.getText().toString().trim();
                if (value.isEmpty()) { field.setError("请输入文字"); return; }
                JSONObject data = json("op", old == null ? "add" : "edit", "id", old == null ? null : old.id,
                    "text", value, "x", old == null ? x : old.x, "y", old == null ? y : old.y,
                    "color", colors[color], "size", fontSize);
                if (new Mark(data).bounds.height() > 734) { field.setError("请减少文字或缩小字号"); return; }
                media.send("board", data);
                s.dismiss();
            }));
            s.show();
            s.focus(field);
        }

        private void drawPaper(Canvas c) {
            c.drawColor(Color.WHITE);
            c.drawPoints(grid, dots);
            for (Mark m : marks.values()) m.draw(c);
        }

        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight();
            scale = Math.min(w / 1200, h / 750) * zoom;
            float maxX = Math.max(0, (1200 * scale - w) / 2);
            float maxY = Math.max(0, (750 * scale - h) / 2);
            panX = Math.min(maxX, Math.max(-maxX, panX));
            panY = Math.min(maxY, Math.max(-maxY, panY));
            left = (w - 1200 * scale) / 2 + panX;
            top = (h - 750 * scale) / 2 + panY;
            c.save();
            c.translate(left, top);
            c.scale(scale, scale);
            c.clipRect(0, 0, 1200, 750);
            // Replay the server-confirmed display list when a finger or stylus moves.
            // Only transient strokes need to be recorded for each animation frame.
            if (c.isHardwareAccelerated()) {
                if (dirty || !paper.hasDisplayList()) {
                    drawPaper(paper.beginRecording());
                    paper.endRecording();
                    dirty = false;
                }
                c.drawRenderNode(paper);
            } else drawPaper(c);
            for (Mark m : pending) m.draw(c);
            for (Mark m : previews.values()) m.draw(c);
            if (n == 2) c.drawPoint(points[0], points[1], ink);
            else if (n > 2) c.drawPath(stroke, ink);
            c.restore();
        }

        private void addPoint(float px, float py) {
            int x = Math.min(1200, Math.max(0, Math.round((px - left) / scale)));
            int y = Math.min(750, Math.max(0, Math.round((py - top) / scale)));
            if (n > 0 && x == points[n - 2] && y == points[n - 1]) return;
            if (n == points.length) {
                for (int i = 0; i < n; i += 4) {
                    points[i / 2] = points[i];
                    points[i / 2 + 1] = points[i + 1];
                }
                n /= 2;
            }
            if (n == 0) stroke.moveTo(x, y);
            else stroke.lineTo(x, y);
            points[n++] = x;
            points[n++] = y;
        }

        private JSONObject serialize(boolean preview) {
            JSONArray path = new JSONArray();
            int stride = preview ? 2 * ((n + 255) / 256) : 2;
            for (int i = 0; i < n; i += stride) {
                path.put(points[i]);
                path.put(points[i + 1]);
            }
            return json("op", preview ? "preview" : "add", "points", path, "color", colors[color], "size", penSize);
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (!ready || scale <= 0) return true;
            int action = e.getActionMasked();
            if (action == MotionEvent.ACTION_CANCEL || action == MotionEvent.ACTION_POINTER_UP) {
                n = 0;
                lastDistance = 0;
            } else if (e.getPointerCount() >= 2) {
                n = 0;
                float x = (e.getX(0) + e.getX(1)) / 2, y = (e.getY(0) + e.getY(1)) / 2;
                float distance = (float) Math.hypot(e.getX(0) - e.getX(1), e.getY(0) - e.getY(1));
                if (lastDistance > 0) {
                    float next = Math.max(1, Math.min(6, zoom * distance / lastDistance));
                    panX = x - getWidth() / 2f - (lastX - getWidth() / 2f - panX) * next / zoom;
                    panY = y - getHeight() / 2f - (lastY - getHeight() / 2f - panY) * next / zoom;
                    zoom = next;
                }
                lastX = x;
                lastY = y;
                lastDistance = distance;
            } else if (action == MotionEvent.ACTION_DOWN) {
                if (e.getX() < left || e.getX() > left + scale * 1200 ||
                    e.getY() < top || e.getY() > top + scale * 750) return true;
                stroke.rewind();
                ink.setColor(Color.parseColor(colors[color]));
                ink.setStrokeWidth(penSize);
                addPoint(e.getX(), e.getY());
                previewAt = SystemClock.uptimeMillis();
            } else if (n > 0 && textMode && action == MotionEvent.ACTION_UP) {
                text(points[0], points[1]);
                n = 0;
            } else if (n > 0 && !textMode) {
                for (int i = 0; i < e.getHistorySize(); i++) addPoint(e.getHistoricalX(i), e.getHistoricalY(i));
                addPoint(e.getX(), e.getY());
                if (action == MotionEvent.ACTION_UP) {
                    JSONObject mark = serialize(false);
                    pending.add(new Mark(mark));
                    media.send("board", mark);
                    n = 0;
                } else if (SystemClock.uptimeMillis() - previewAt >= 120) {
                    media.send("board", serialize(true));
                    previewAt = SystemClock.uptimeMillis();
                }
            }
            postInvalidateOnAnimation();
            return true;
        }
    }
}
