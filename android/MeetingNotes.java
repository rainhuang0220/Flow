package space.plainlist.flow;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.AtomicFile;
import android.util.Base64;
import android.view.Gravity;
import android.view.inputmethod.EditorInfo;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Private Markdown notebooks. All file operations, including Activity handoff, run in FIFO order. */
final class MeetingNotes {
    private static final int OPEN = 861, SAVE = 862;
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Pattern INLINE = Pattern.compile("\\(data:image/png;base64,([A-Za-z0-9+/=]+)\\)");
    private static final Pattern IMAGE = Pattern.compile("\\(shots/([a-f0-9-]{36})\\.png\\)");
    private final MainActivity a;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Editor editor, picker;
    private String exportText;
    private boolean closed;

    MeetingNotes(MainActivity activity) { a = activity; }

    private boolean valid(long user) { return !closed && !a.isDestroyed() && user > 0 && a.api.userId() == user; }

    private File directory(long user) { return new File(a.getFilesDir(), "notes/" + user); }
    private File file(long user, String room) { return new File(directory(user), room + ".json"); }
    private static String stamp(long time) { return new SimpleDateFormat("HH:mm:ss", Locale.ROOT).format(new Date(time)); }

    private static void write(File file, byte[] bytes) throws IOException {
        AtomicFile dest = new AtomicFile(file);
        FileOutputStream output = dest.startWrite();
        try {
            output.write(bytes);
            dest.finishWrite(output);
        } catch (IOException | RuntimeException error) {
            dest.failWrite(output);
            throw error;
        }
    }

    private static JSONObject read(File file) throws Exception {
        return new JSONObject(new String(new AtomicFile(file).readFully(), StandardCharsets.UTF_8));
    }

    private void save(long user, String room, String name, String text) throws Exception {
        File file = file(user, room);
        if (text.isEmpty()) { new AtomicFile(file).delete(); return; }
        JSONObject record = FlowApi.json("room", room, "name", name, "updated", System.currentTimeMillis(), "body", text);
        write(file, record.toString().getBytes(StandardCharsets.UTF_8));
    }

    void list(long user) {
        if (!valid(user)) return;
        UI.Sheet sheet = a.sheet("本机随记");
        LinearLayout entries = a.col();
        sheet.body.addView(entries);
        entries.addView(a.label("正在读取…", 15, a.sub, false));
        a.space(sheet.body, 14);
        sheet.option("导入旧版随记", "保留原件，跳过本机已有随记的会议", () -> new Legacy(user).start());
        sheet.show();
        IO.execute(() -> {
            File[] files = directory(user).listFiles((dir, name) -> name.matches("[0-9]{9}[.]json"));
            List<JSONObject> notes = new ArrayList<>();
            if (files != null) for (File file : files) {
                try {
                    JSONObject note = read(file);
                    note.remove("body");
                    notes.add(note);
                } catch (Exception ignored) {}
            }
            notes.sort((x, y) -> Long.compare(y.optLong("updated"), x.optLong("updated")));
            main.post(() -> {
                if (!valid(user) || !sheet.isShowing()) return;
                entries.removeAllViews();
                if (notes.isEmpty()) entries.addView(a.label("开会时选择「更多」里的「会议随记」，写下的内容会保存在这部手机上。", 15, a.sub, false));
                for (JSONObject note : notes) {
                    String room = note.optString("room"), name = note.optString("name", "会议");
                    String date = MainActivity.format(note.optLong("updated"), "M月d日 HH:mm");
                    entries.addView(a.item(name, date + "  ·  " + MainActivity.pretty(room), () -> {
                        sheet.dismiss();
                        show(user, room, name);
                    }));
                }
            });
        });
    }

    void show(long user, String room, String name) {
        if (!valid(user) || room == null || !room.matches("[0-9]{9}")) { a.toast("请先登录并选择会议"); return; }
        if (editor != null) editor.dismiss();
        editor = new Editor(user, room, name);
        editor.open();
    }

    private final class Editor {
        final long user;
        final String room, name;
        final UI.Sheet sheet = a.sheet("会议随记");
        final EditText field = a.input("记录想法或下一步…");
        final TextView state = a.label("正在读取…", 13, a.sub, false);
        final Runnable deferred = this::flush;
        boolean ready, dirty;
        int revision;

        Editor(long user, String room, String name) {
            this.user = user;
            this.room = room;
            this.name = name;
        }

        boolean visible() { return valid(user) && editor == this && sheet.isShowing(); }

        void open() {
            LinearLayout body = sheet.body;
            TextView title = a.label(name + "  ·  " + MainActivity.pretty(room), 14, a.sub, false);
            a.single(title);
            body.addView(title);
            a.space(body, 10);
            HorizontalScrollView strip = new HorizontalScrollView(a);
            strip.setHorizontalScrollBarEnabled(false);
            LinearLayout quick = a.row();
            strip.addView(quick);
            body.addView(strip);
            String[] labels = {"时间", "待办", "决定", "问题", "标题"};
            String[] marks = {"", "- [ ] ", "- 决定 ", "- 问题 ", "## "};
            for (int index = 0; index < labels.length; index++) {
                String mark = marks[index];
                if (index != 0) a.space(quick, 6);
                TextView chip = a.secondary(labels[index], () -> {
                    if (!ready) return;
                    String value = mark + "[" + stamp(System.currentTimeMillis()) + "] ";
                    Editable text = field.getText();
                    int at = Math.max(0, field.getSelectionStart());
                    if (!mark.isEmpty() && at > 0 && text.charAt(at - 1) != '\n') value = "\n" + value;
                    text.insert(at, value);
                    field.setSelection(at + value.length());
                    sheet.focus(field);
                });
                chip.setMinHeight(a.dp(48));
                a.pad(chip, 12, 8);
                quick.addView(chip);
            }
            a.space(body, 10);
            field.setEnabled(false);
            field.setSingleLine(false);
            field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            field.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            field.setMinLines(6);
            field.setMaxLines(12);
            field.setVerticalScrollBarEnabled(true);
            field.setGravity(Gravity.TOP | Gravity.START);
            field.setLineSpacing(a.dp(3), 1);
            field.setSaveEnabled(false);
            field.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO);
            body.addView(field);
            a.space(body, 10);
            body.addView(state);
            a.space(body, 12);
            LinearLayout files = a.row();
            a.flex(files, a.secondary("导入 Markdown", () -> pick(this, false)));
            a.space(files, 8);
            a.flex(files, a.button("导出随记", () -> pick(this, true)));
            body.addView(files);
            sheet.setOnDismissListener(d -> {
                flush();
                if (editor == this) editor = null;
            });
            sheet.show();
            IO.execute(() -> {
                try {
                    File path = file(user, room);
                    String content = path.exists() ? read(path).getString("body") : "";
                    main.post(() -> load(content));
                } catch (Exception error) {
                    main.post(() -> { if (visible()) state.setText("无法读取随记，原文件已保留"); });
                }
            });
        }

        void load(String content) {
            if (!visible()) return;
            field.setText(content);
            field.setSelection(content.length());
            field.setEnabled(true);
            ready = true;
            state.setText("仅保存在本机，自动保存");
            field.addTextChangedListener(new TextWatcher() {
                @Override public void beforeTextChanged(CharSequence t, int start, int count, int after) {}
                @Override public void onTextChanged(CharSequence t, int start, int before, int count) {}
                @Override public void afterTextChanged(Editable text) {
                    revision++;
                    dirty = true;
                    state.setText("正在保存…");
                    main.removeCallbacks(deferred);
                    main.postDelayed(deferred, 350);
                }
            });
            if (content.isEmpty()) sheet.focus(field);
        }

        void flush() {
            main.removeCallbacks(deferred);
            if (!ready || !dirty) return;
            dirty = false;
            int expected = revision;
            String snapshot = field.getText().toString();
            IO.execute(() -> {
                try {
                    save(user, room, name, snapshot);
                    main.post(() -> {
                        if (visible() && expected == revision) {
                            state.setText(snapshot.isEmpty() ? "仅保存在本机，自动保存" : "本机已保存   " + stamp(System.currentTimeMillis()));
                            state.setTextColor(a.sub);
                        }
                    });
                } catch (Exception failure) {
                    main.post(() -> {
                        if (expected != revision || !valid(user)) return;
                        dirty = true;
                        if (!visible()) { a.toast("随记保存失败，请检查存储空间"); return; }
                        state.setText("保存失败，请检查空间或导出副本");
                        state.setTextColor(a.red);
                    });
                }
            });
        }

        void append(String text) {
            if (!visible()) return;
            if (text.isEmpty()) { a.toast("文件内没有文字"); return; }
            Editable current = field.getText();
            if (current.length() != 0) current.append("\n\n");
            current.append(text);
            field.setSelection(current.length());
            flush();
            a.toast("已追加到随记末尾");
        }

        void dismiss() { flush(); sheet.dismiss(); }
    }

    private void pick(Editor owner, boolean exporting) {
        if (picker != null || !owner.ready || !owner.visible()) return;
        owner.flush();
        Intent intent = new Intent(exporting ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE);
        if (exporting) {
            if (owner.field.length() == 0) { a.toast("请先写下随记"); return; }
            exportText = owner.field.getText().toString();
            intent.setType("text/markdown").putExtra(Intent.EXTRA_TITLE, "Flow-" + owner.room + "-随记.md");
        } else {
            intent.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,
                new String[]{"text/markdown", "text/plain", "text/x-markdown", "application/octet-stream"});
        }
        picker = owner;
        try { a.startActivityForResult(intent, exporting ? SAVE : OPEN); }
        catch (RuntimeException error) { picker = null; exportText = null; a.toast("无法打开文件选择器"); }
    }

    boolean result(int code, int result, Intent data) {
        if (code != SAVE && code != OPEN) return false;
        Editor owner = picker;
        String snapshot = exportText;
        picker = null;
        exportText = null;
        Uri uri = data == null ? null : data.getData();
        if (result != Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())) return true;
        if (owner == null || !owner.visible()) { a.toast("请重新打开对应的随记"); return true; }
        IO.execute(() -> {
            try {
                if (code == SAVE) {
                    if (snapshot == null) throw new IOException();
                    byte[] bytes = expand(owner.user, owner.room, snapshot).getBytes(StandardCharsets.UTF_8);
                    try (OutputStream out = a.getContentResolver().openOutputStream(uri, "wt")) {
                        if (out == null) throw new IOException();
                        out.write(bytes);
                    }
                    main.post(() -> { if (owner.visible()) a.toast("随记已导出"); });
                } else {
                    String text;
                    try (InputStream in = a.getContentResolver().openInputStream(uri)) {
                        if (in == null) throw new IOException();
                        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                        byte[] block = new byte[16384];
                        for (int n; (n = in.read(block)) >= 0;) {
                            if (buffer.size() + n > MAX_BYTES) throw new IOException();
                            buffer.write(block, 0, n);
                        }
                        text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(buffer.toByteArray())).toString();
                    }
                    if (text.indexOf('\0') >= 0) throw new IOException();
                    String body = compact(owner.user, owner.room, text.replaceFirst("^\uFEFF", "").replace("\r\n", "\n").replace('\r', '\n'));
                    main.post(() -> owner.append(body));
                }
            } catch (Exception | OutOfMemoryError error) {
                main.post(() -> { if (owner.visible()) a.toast(code == OPEN ? "请选择 32 MiB 以内的 UTF-8 Markdown 文件" : "导出失败，请检查空间与访问权限"); });
            }
        });
        return true;
    }

    // Keep embedded screenshots out of EditText. Only locally persisted,
    // room-specific PNGs are ever expanded into Markdown, never remote links.
    private File attachment(long user, String room, String id) {
        return new File(directory(user), room + "/" + id + ".png");
    }

    private String compact(long user, String room, String body) throws IOException {
        Matcher match = INLINE.matcher(body);
        StringBuffer out = new StringBuffer();
        while (match.find()) {
            byte[] bytes = Base64.decode(match.group(1), Base64.DEFAULT);
            if (bytes.length < 24 || !match.group(1).startsWith("iVBORw0KGgo")) throw new IOException();
            String id = UUID.randomUUID().toString();
            write(attachment(user, room, id), bytes);
            match.appendReplacement(out, "(shots/" + id + ".png)");
        }
        match.appendTail(out);
        return out.toString();
    }

    private String expand(long user, String room, String body) throws IOException {
        Matcher match = IMAGE.matcher(body);
        StringBuffer out = new StringBuffer();
        while (match.find()) {
            File image = attachment(user, room, match.group(1));
            if (!image.isFile()) continue;
            byte[] bytes = new AtomicFile(image).readFully();
            if (out.length() + bytes.length * 4L / 3 > MAX_BYTES) throw new IOException();
            match.appendReplacement(out, "(data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP) + ")");
        }
        match.appendTail(out);
        return out.toString();
    }

    void close() {
        if (editor != null) editor.dismiss();
        editor = picker = null;
        exportText = null;
        closed = true;
        main.removeCallbacksAndMessages(null);
    }

    /** Used exclusively when the user requests legacy IndexedDB archive migration. */
    private final class Legacy {
        final long user;
        final UI.Sheet dialog = a.sheet("导入旧版随记");
        final Handler poll = new Handler(Looper.getMainLooper());
        WebView reader;
        int count, index;
        Legacy(long user) { this.user = user; }

        void start() {
            dialog.body.addView(a.label("正在检查这部手机上的旧版随记…", 15, a.sub, false));
            dialog.show();
            try {
                reader = new WebView(a);
                dialog.setOnDismissListener(d -> { poll.removeCallbacksAndMessages(null); reader.destroy(); });
                WebSettings settings = reader.getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setBlockNetworkLoads(true);
                settings.setJavaScriptEnabled(true);
                settings.setDomStorageEnabled(true);
                reader.setWebViewClient(new WebViewClient() {
                    @Override public void onPageFinished(WebView view, String url) {
                        if (!dialog.isShowing()) return;
                        view.evaluateJavascript("window.books=null;let db=indexedDB.open('flow-notebooks');"
                            + "db.onupgradeneeded=()=>db.transaction.abort();db.onerror=()=>books=[];"
                            + "db.onsuccess=()=>{let c=db.result,r=c.transaction('books','readonly').objectStore('books')"
                            + ".index('account').getAll('" + user + "');r.onsuccess=()=>books=r.result;r.onerror=()=>books=false;c.close()};"
                            + "window.nextBook=async i=>{let n=books[i],body=n.body;"
                            + "for(let s of n.shots||[]){let key='(shots/'+s.id+'.png)';if(!body.includes(key))continue;"
                            + "let image=await new Promise((ok,no)=>{let f=new FileReader();f.onload=()=>ok(f.result);"
                            + "f.onerror=no;f.readAsDataURL(s.blob)});body=body.split(key).join('('+image+')')}"
                            + "return {account:n.account,room:n.room,name:n.name,body}}", null);
                        poll.postDelayed(Legacy.this::next, 100);
                    }
                });
                reader.loadDataWithBaseURL("https://flow.plainlist.space/", "<!doctype html><title>Local archive</title>", "text/html", "UTF-8", null);
                poll.postDelayed(() -> finish("读取超时，旧数据已保留"), 60000);
            } catch (RuntimeException e) { finish("无法访问旧版存储"); }
        }

        void next() {
            if (!dialog.isShowing() || !valid(user)) return;
            reader.evaluateJavascript("window.books===null?null:(!books?'error':books.length<=" + index + "?false:true)", state -> {
                if (!dialog.isShowing()) return;
                if ("null".equals(state)) poll.postDelayed(this::next, 120);
                else if ("false".equals(state)) finish(count > 0 ? "已导入 " + count + " 份随记" : "未发现新的旧版随记");
                else if ("true".equals(state)) {
                    reader.evaluateJavascript("window.entry=null;nextBook(" + index + ").then(v=>entry=v).catch(()=>entry=false)", null);
                    poll.postDelayed(this::receive, 100);
                } else finish("旧版随记暂时无法读取");
            });
        }

        void receive() {
            if (!dialog.isShowing() || !valid(user)) return;
            reader.evaluateJavascript("window.entry", text -> {
                if (!dialog.isShowing()) return;
                if ("null".equals(text)) { poll.postDelayed(this::receive, 120); return; }
                IO.execute(() -> {
                    try {
                        JSONObject doc = new JSONObject(text);
                        String room = doc.getString("room");
                        if (doc.optLong("account") == user && room.matches("[0-9]{9}") && !file(user, room).exists()) {
                            String body = compact(user, room, doc.getString("body"));
                            if (!body.isEmpty()) { save(user, room, doc.optString("name", "会议"), body); count++; }
                        }
                        index++;
                        poll.post(this::next);
                    } catch (Exception | OutOfMemoryError error) {
                        poll.post(() -> finish("部分随记未能导入，旧数据已保留"));
                    }
                });
            });
        }

        void finish(String message) {
            if (!dialog.isShowing()) return;
            dialog.dismiss();
            if (valid(user)) { a.toast(message); list(user); }
        }
    }
}
