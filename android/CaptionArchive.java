package space.plainlist.flow;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.*;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

import static space.plainlist.flow.FlowApi.json;

/** A UTF-8 JSON line per finalized turn. A crash can only lose the unfinished last line. */
final class CaptionArchive {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Set<String> active = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private static final WeakHashMap<UI, String> exports = new WeakHashMap<>();
    private static final int EXPORT = 834;
    private static final String ORIGIN = "https://flow.plainlist.space/";

    private static File folder(UI ui, String account) throws IOException {
        if (!account.matches("[1-9][0-9]*")) throw new IOException("Missing account");
        File dir = new File(ui.getFilesDir(), "transcripts/" + account);
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("No storage");
        return dir;
    }

    private static File path(UI ui, String account, String id) throws IOException {
        if (!id.matches("[a-fA-F0-9-]{36}")) throw new IOException("Invalid recording id");
        return new File(folder(ui, account), id + ".jsonl");
    }

    private static void write(File file, JSONObject row) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file, true)) {
            out.write((row.toString() + "\n").getBytes(StandardCharsets.UTF_8));
        }
    }

    static void create(UI ui, String account, String key, String room, String name) throws IOException {
        File file = path(ui, account, key);
        if (!file.createNewFile()) throw new IOException("Already saved");
        active.add(key);
        write(file, json("key", key, "account", account, "name", name, "room", room, "started", System.currentTimeMillis()));
    }

    static void append(UI ui, String account, String key, JSONObject row) throws IOException {
        if (!active.contains(key)) throw new IOException("Closed recording");
        write(path(ui, account, key), row);
    }

    static void finish(UI ui, String account, String key) throws IOException {
        try { append(ui, account, key, json("complete", true, "stopped", System.currentTimeMillis())); }
        finally { active.remove(key); }
    }

    private static void async(UI ui, UI.Sheet sheet, Callable<Runnable> task) {
        IO.execute(() -> {
            try {
                Runnable result = task.call();
                ui.runOnUiThread(() -> {
                    if (!ui.isDestroyed() && sheet.isShowing()) result.run();
                });
            } catch (Exception e) {
                ui.runOnUiThread(() -> {
                    if (sheet.isShowing()) { sheet.dismiss(); ui.toast("无法读取本机文件"); }
                });
            }
        });
    }

    private static String date(JSONObject doc) {
        return new SimpleDateFormat("yyyy年M月d日  HH:mm", Locale.CHINA).format(new Date(doc.optLong("started")));
    }

    static void history(UI ui, String account) {
        UI.Sheet sheet = ui.sheet("本机逐字稿");
        LinearLayout list = ui.col();
        sheet.body.addView(list);
        list.addView(ui.label("正在读取…", 15, ui.sub, false));
        ui.space(sheet.body, 12);
        sheet.option("导入旧版逐字稿", "仅检查本机同一账号，不会删除原件", () -> legacy(ui, account));
        sheet.show();
        async(ui, sheet, () -> {
            File[] files = folder(ui, account).listFiles((dir, n) -> n.endsWith(".jsonl"));
            List<JSONObject> docs = new ArrayList<>();
            if (files != null) for (File file : files) {
                try (BufferedReader r = new BufferedReader(new FileReader(file))) {
                    String line = r.readLine();
                    if (line == null) continue;
                    JSONObject doc = new JSONObject(line);
                    if (account.equals(doc.optString("account"))) docs.add(doc);
                } catch (IOException | JSONException ignored) {}
            }
            docs.sort((a, b) -> Long.compare(b.optLong("started"), a.optLong("started")));
            return () -> {
                list.removeAllViews();
                if (docs.isEmpty()) list.addView(ui.label("还没有逐字稿。主持会议时开启转录，结束后可在这里查阅或导出。", 15, ui.sub, false));
                for (JSONObject doc : docs) {
                    String key = doc.optString("key");
                    String detail = date(doc) + (active.contains(key) ? " · 整理中" : "");
                    list.addView(ui.item(doc.optString("name", "会议"), detail, () -> open(ui, account, doc)));
                }
            };
        });
    }

    private static void open(UI ui, String account, JSONObject doc) {
        UI.Sheet sheet = ui.sheet(doc.optString("name", "会议"));
        String id = doc.optString("key");
        TextView meta = ui.label(date(doc) + "  ·  " + doc.optString("room"), 14, ui.sub, false);
        sheet.body.addView(meta);
        sheet.show();
        async(ui, sheet, () -> {
            File file = path(ui, account, id);
            StringBuilder lines = new StringBuilder();
            JSONArray rows = new JSONArray();
            try (BufferedReader r = new BufferedReader(new FileReader(file))) {
                r.readLine();
                for (String line; (line = r.readLine()) != null;) {
                    JSONObject row;
                    try { row = new JSONObject(line); }
                    catch (JSONException unfinished) { break; }
                    if (row.has("complete")) {
                        doc.put("complete", row.optBoolean("complete"));
                        doc.put("stopped", row.optLong("stopped"));
                        doc.put("warning", row.optString("warning"));
                        continue;
                    }
                    rows.put(row);
                    long seconds = row.optLong("startMs") / 1000;
                    lines.append(String.format(Locale.ROOT, "%02d:%02d   ", seconds / 60, seconds % 60))
                        .append(row.optString("speaker", row.optString("displayName", "发言"))).append('\n')
                        .append(row.optString("text")).append('\n');
                    JSONObject translation = row.optJSONObject("translation");
                    if (translation != null && !translation.optString("text").isEmpty()) lines.append(translation.optString("text")).append('\n');
                    lines.append('\n');
                }
            }
            doc.put("rows", rows);
            String content = lines.toString().trim();
            String export = doc.optString("name") + "\n" + date(doc) + "\n\n" + content;
            String raw = doc.toString(2);
            return () -> {
                ui.space(sheet.body, 12);
                if (!doc.optBoolean("complete")) sheet.body.addView(ui.label(
                    active.contains(id) ? "仍在整理，稍后重新打开查看完整内容" : "转录曾中断，仅显示已保存内容", 14, ui.sub, false));
                if (!doc.optString("warning").isEmpty()) sheet.body.addView(ui.label(doc.optString("warning"), 14, ui.sub, false));
                if (!content.isEmpty()) {
                    LinearLayout actions = ui.row();
                    String title = "Flow-" + doc.optString("room") + "-逐字稿";
                    ui.flex(actions, ui.button("导出文本", () -> export(ui, title + ".txt", "text/plain", export)));
                    ui.space(actions, 10);
                    ui.flex(actions, ui.secondary("导出 JSON", () -> export(ui, title + ".json", "application/json", raw)));
                    sheet.body.addView(actions);
                    ui.space(sheet.body, 16);
                }
                TextView body = ui.label(content.isEmpty() ? "尚无已识别的发言" : content, 16, ui.ink, false);
                body.setTextIsSelectable(true);
                body.setLineSpacing(ui.dp(3), 1);
                sheet.body.addView(body);
                if (!active.contains(id)) {
                    ui.space(sheet.body, 22);
                    sheet.body.addView(ui.action("删除本机逐字稿", ui.bg, ui.red, () -> {
                        UI.Sheet confirm = ui.sheet("删除这份逐字稿？");
                        confirm.body.addView(ui.label("删除后无法撤销，请先导出需要保留的文字。", 15, ui.sub, false));
                        ui.space(confirm.body, 16);
                        confirm.body.addView(ui.action("确认删除", ui.bg, ui.red, () -> {
                            confirm.dismiss();
                            if (file.delete()) { ui.dismissSheets(); history(ui, account); }
                            else ui.toast("删除失败");
                        }));
                        confirm.show();
                    }));
                }
            };
        });
    }

    static void credits(UI ui) {
        UI.Sheet sheet = ui.sheet("字幕模型与许可");
        sheet.show();
        async(ui, sheet, () -> {
            StringBuilder text = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(ui.getAssets().open("captions/credits.txt"), StandardCharsets.UTF_8))) {
                for (String line; (line = r.readLine()) != null;) text.append(line).append('\n');
            }
            return () -> sheet.body.addView(ui.label(text.toString(), 14, ui.sub, false));
        });
    }

    private static void export(UI ui, String title, String mime, String data) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, title);
        try { exports.put(ui, data); ui.startActivityForResult(intent, EXPORT); }
        catch (RuntimeException unavailable) { exports.remove(ui); ui.toast("无法打开文件选择器"); }
    }

    static boolean exportResult(UI ui, int request, int result, Intent data) {
        if (request != EXPORT) return false;
        String text = exports.remove(ui);
        Uri uri = data == null ? null : data.getData();
        if (result == Activity.RESULT_OK && uri != null && "content".equals(uri.getScheme()) && text != null)
            IO.execute(() -> {
                try (OutputStream out = ui.getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException("Cannot export");
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                    ui.runOnUiThread(() -> ui.toast("逐字稿已导出"));
                } catch (IOException | RuntimeException e) {
                    ui.runOnUiThread(() -> ui.toast("导出失败，请重试"));
                }
            });
        return true;
    }

    // IndexedDB is isolated to the original origin. This one-shot, detached
    // reader has no navigation, network, microphone, Java bridge or remote JS.
    private static void legacy(UI ui, String account) {
        if (!account.matches("[1-9][0-9]*")) return;
        UI.Sheet progress = ui.sheet("导入旧版逐字稿");
        progress.body.addView(ui.label("正在读取此账号的旧版数据…", 15, ui.sub, false));
        progress.show();
        try {
            WebView reader = new WebView(ui);
            WebSettings settings = reader.getSettings();
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setBlockNetworkLoads(true);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            Handler tick = new Handler(Looper.getMainLooper());
            progress.setOnDismissListener(d -> { tick.removeCallbacksAndMessages(null); reader.destroy(); });
            Consumer<String> done = message -> {
                if (!progress.isShowing()) return;
                progress.dismiss();
                ui.toast(message);
                history(ui, account);
            };
            tick.postDelayed(() -> done.accept("读取超时，旧数据已保留"), 30000);
            reader.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView v, String url) {
                    if (!progress.isShowing()) return;
                    v.evaluateJavascript("window.docs=null;let q=indexedDB.open('flow-transcripts-v1');"
                        + "q.onerror=()=>docs=false;q.onupgradeneeded=()=>q.transaction.abort();"
                        + "q.onsuccess=()=>{let db=q.result;"
                        + "let req=db.transaction('sessions','readonly').objectStore('sessions').index('account').getAll('" + account + "');"
                        + "req.onsuccess=()=>docs=req.result;req.onerror=()=>docs=false;db.close()}", null);
                    tick.postDelayed(new Runnable() {
                        int index, count;
                        @Override public void run() {
                            if (!progress.isShowing()) return;
                            v.evaluateJavascript("window.docs===null?null:(!docs||docs.length<=" + index + "?false:docs[" + index + "])",
                                value -> {
                                    if (!progress.isShowing()) return;
                                    if ("null".equals(value)) tick.postDelayed(this, 100);
                                    else if ("false".equals(value)) done.accept(count > 0 ? "已导入 " + count + " 份逐字稿" : "未发现新的旧版逐字稿");
                                    else IO.execute(() -> {
                                        try {
                                            if (importOne(ui, account, new JSONObject(value))) count++;
                                            index++;
                                            tick.post(this);
                                        } catch (Exception e) {
                                            tick.post(() -> done.accept("无法导入部分逐字稿，旧数据已保留"));
                                        }
                                    });
                                });
                        }
                    }, 100);
                }
            });
            reader.loadDataWithBaseURL(ORIGIN, "<!doctype html><title>Local archive</title>", "text/html", "UTF-8", ORIGIN);
        } catch (RuntimeException e) { progress.dismiss(); ui.toast("旧版存储暂时不可用"); }
    }

    private static boolean importOne(UI ui, String account, JSONObject doc) throws Exception {
        if (!account.equals(doc.optString("account"))) return false;
        File file = path(ui, account, doc.getString("key"));
        if (file.exists()) return false;
        JSONArray rows = doc.getJSONArray("rows");
        doc.remove("rows");
        File part = File.createTempFile("legacy", ".part", folder(ui, account));
        try {
            try (BufferedWriter out = new BufferedWriter(new FileWriter(part))) {
                out.write(doc.toString()); out.newLine();
                for (int i = 0; i < rows.length(); i++) {
                    out.write(rows.getJSONObject(i).toString()); out.newLine();
                }
            }
            if (!part.renameTo(file)) throw new IOException("Import failed");
            return true;
        } finally { if (part.exists()) part.delete(); }
    }
}
