package space.plainlist.flow;

import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.regex.Pattern;

import static space.plainlist.flow.FlowApi.json;

/** Native, on-device captions and optional host transcription. No credentials or audio on disk. */
final class Captions {
    private final UI ui;
    private final FlowMedia media;
    private final String account, room, name;
    private final Runnable leave;
    private final Consumer<String> display;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicInteger queued = new AtomicInteger();
    private final CaptionAudio audio = new CaptionAudio(this::enqueue, SystemClock::elapsedRealtime);
    private CaptionModels models;
    private volatile boolean closed;
    private volatile String mode;
    private volatile int revision;
    private String pending, session;
    private volatile String recording;
    private long received, checked, started;
    private UI.Sheet approval;
    private boolean accepted;
    private final Runnable clear = () -> line("");
    private static final Pattern CAUTION = Pattern.compile("(?i)[0-9不未别没]|禁止|\\b(not|never|no|cannot|unless)\\b|n't");

    Captions(UI ui, FlowMedia media, String account, String room, String name,
             Runnable leaveMeeting, Consumer<String> onLine) {
        this.ui = ui;
        this.media = media;
        this.account = account;
        this.room = room;
        this.name = name;
        this.leave = leaveMeeting;
        this.display = onLine;
    }

    boolean isRecording() { return recording != null; }
    boolean isOn() { return mode != null; }

    private void line(String value) {
        main.removeCallbacks(clear);
        if (!closed) display.accept(value);
        if (!value.isEmpty() && !closed) main.postDelayed(clear, 10000);
    }

    void show(boolean host) {
        UI.Sheet sheet = ui.sheet("字幕与转录");
        sheet.body.addView(ui.label("个人字幕仅你可见，音频由这部手机处理。", 14, ui.sub, false));
        ui.space(sheet.body, 10);
        option(sheet, "原文字幕", "");
        option(sheet, "双语字幕 · 中英互译", "auto");
        option(sheet, "译为中文", "zh");
        option(sheet, "译为英文", "en");
        if (isOn()) sheet.option("关闭个人字幕", "", () -> setMode(null));
        if (host || isRecording() || pending != null) {
            ui.space(sheet.body, 10);
            if (isRecording() || pending != null) {
                sheet.body.addView(ui.action(isRecording() ? "停止转录" : "取消开启转录", ui.bg, ui.red,
                    () -> { sheet.dismiss(); stop(); }));
            } else {
                sheet.body.addView(ui.button("开启会议转录", () -> {
                    sheet.dismiss();
                    UI.Sheet confirm = ui.sheet("开启会议转录？");
                    confirm.body.addView(ui.label("其他参会者会收到提示。只有同意者的发言会写入逐字稿，文字仅保存在你的手机上。", 16, ui.ink, false));
                    ui.space(confirm.body, 22);
                    confirm.body.addView(ui.button("通知大家并开始", () -> { confirm.dismiss(); request(); }));
                    confirm.show();
                }));
            }
        }
        ui.space(sheet.body, 8);
        sheet.option("模型说明与许可", "SenseVoice · OPUS-MT · ONNX Runtime", () -> CaptionArchive.credits(ui));
        sheet.show();
    }

    private void option(UI.Sheet sheet, String title, String value) {
        sheet.option(title, value.equals(mode) ? "使用中" : "", () -> setMode(value));
    }

    private void setMode(String value) {
        if (closed) return;
        mode = value;
        revision++;
        audio.live(value != null);
        line(value == null ? "" : "正在准备本机字幕…");
        sync();
    }

    private void sync() {
        boolean active = isOn() || isRecording();
        media.setPcmSink(active ? audio::pcm : null);
        main.removeCallbacks(tick);
        if (active || session != null) main.postDelayed(tick, 350);
        int token = revision;
        worker.execute(() -> {
            if (!active) {
                if (models != null) models.close();
                models = null;
                return;
            }
            try {
                if (models == null) models = new CaptionModels(
                    file -> ui.getAssets().open("captions/" + file), new File(ui.getCacheDir(), "caption-models"));
                models.prepare();
                if (mode == null || mode.isEmpty()) models.releaseTranslation();
                main.post(() -> {
                    if (token == revision && isOn() && !closed) line("字幕已开启，等待发言");
                });
            } catch (Exception | LinkageError | OutOfMemoryError error) {
                main.post(() -> {
                    if (!closed && token == revision) {
                        stop();
                        setMode(null);
                        ui.toast("无法准备字幕模型，请检查剩余空间和内存");
                    }
                });
            }
        });
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (closed) return;
            long now = SystemClock.elapsedRealtime();
            audio.idle();
            if (session != null) {
                if (now - received >= 9000) {
                    ui.toast("转录确认已超时");
                    stop();
                    return;
                }
                if (now - checked >= 3000) {
                    command("check", session);
                    checked = now;
                }
            }
            if (session != null || isOn()) main.postDelayed(this, 350);
        }
    };

    private void enqueue(String speaker, long pid, String key, long at, short[] samples, boolean preview) {
        String target = mode;
        int token = revision;
        long offset = Math.max(0, at - started);
        if (closed || (target == null && key == null) || (preview && queued.get() > 0)) {
            Arrays.fill(samples, (short) 0);
            return;
        }
        int count = queued.incrementAndGet();
        if (count > 28) {
            queued.decrementAndGet();
            Arrays.fill(samples, (short) 0);
            if (key != null) main.post(() -> {
                if (key.equals(recording)) {
                    ui.toast("设备处理较慢，转录已停止。已完成的发言已保存");
                    stop();
                }
            });
            return;
        }
        worker.execute(() -> {
            try {
                if (models == null || (key == null && (closed || token != revision))) return;
                String text = models.recognize(samples);
                if (text.isEmpty()) return;
                if (key != null) {
                    JSONObject row = json("kind", "segment", "displayName", speaker, "participantId", pid,
                        "speaker", speaker + "（#" + pid + "）", "text", text, "startMs", offset,
                        "endMs", offset + samples.length / 16, "id", UUID.randomUUID().toString());
                    CaptionArchive.append(ui, account, key, row);
                }
                if (target == null || token != revision || closed) return;
                String label = speaker + "  " + text;
                showLine(token, label);
                if (!target.isEmpty() && !preview && queued.get() <= 2) {
                    try {
                        String translated = models.translate(text, target);
                        if (!translated.isEmpty()) showLine(token, label + "\n" + translated +
                            (CAUTION.matcher(text).find() ? "  · 请核对原文" : ""));
                    } catch (Exception | OutOfMemoryError error) {
                        models.releaseTranslation();
                        showLine(token, label + "\n本句未能翻译");
                    }
                }
            } catch (Exception | OutOfMemoryError error) {
                main.post(() -> {
                    if (closed) return;
                    if (key != null && key.equals(recording)) {
                        stop();
                        ui.toast("转录中断，请检查设备空间。已完成的内容会保留");
                    } else if (token == revision && isOn()) line("本段未能识别");
                });
            } finally {
                queued.decrementAndGet();
                Arrays.fill(samples, (short) 0);
            }
        });
    }

    private void showLine(int token, String text) {
        main.post(() -> { if (!closed && token == revision && isOn()) line(text); });
    }

    private void request() {
        if (closed || pending != null || session != null) return;
        String nonce = UUID.randomUUID().toString();
        pending = nonce;
        command("record", nonce);
        main.postDelayed(() -> {
            if (nonce.equals(pending)) {
                stop();
                ui.toast("会议未确认转录请求，请重试");
            }
        }, 10000);
    }

    private void command(String op, String id) {
        if (id != null) media.send("note-consent", json("op", op, "id", id));
    }

    void onEvent(JSONObject packet) {
        if (closed) return;
        JSONObject data = packet.optJSONObject("data");
        if (data == null) return;
        switch (packet.optString("type")) {
            case "joined":
                JSONArray roster = data.optJSONArray("participants");
                if (roster != null) for (int i = 0; i < roster.length(); i++) add(roster.optJSONObject(i));
                break;
            case "peer-joined": add(data); break;
            case "peer-left": audio.remove(data.optString("id")); break;
            case "broadcast":
                if (!packet.optString("from").isEmpty() || !"sfu".equals(data.optString("source"))) return;
                if ("floor-state".equals(data.optString("type")))
                    audio.floor("hosted".equals(data.optString("mode")) ? data.optLong("floorParticipantId", -1) : 0);
                if ("transcript-state".equals(data.optString("type"))) consent(data);
                break;
        }
    }

    private void add(JSONObject row) {
        if (row != null) audio.add(row.optString("id"), row.optLong("participantId"), row.optString("name"));
    }

    private void consent(JSONObject data) {
        String id = data.optString("id");
        if (id.isEmpty()) return;
        if (!"active".equals(data.optString("state"))) {
            if (id.equals(session) || data.optString("nonce").equals(pending)) {
                ui.toast(isRecording() ? "会议转录已停止" : "本次转录已结束");
                stop();
            }
            return;
        }
        boolean owner = data.optBoolean("owner");
        boolean first = !id.equals(session);
        if (owner && (first ? !data.optString("nonce").equals(pending) : !id.equals(recording))) {
            command("cancel", id);
            return;
        }
        if (first && session != null) stop();
        session = id;
        received = SystemClock.elapsedRealtime();
        if (first) checked = received;
        if (owner) {
            if (first) {
                pending = null;
                recording = id;
                started = received;
                worker.execute(() -> {
                    try { CaptionArchive.create(ui, account, id, room, name); }
                    catch (Exception e) {
                        main.post(() -> {
                            if (id.equals(recording)) { stop(); ui.toast("无法创建逐字稿，请检查剩余空间"); }
                        });
                    }
                });
                line("正在转录 · 仅保存已同意的发言");
            }
            Map<String, Long> allowed = new HashMap<>();
            JSONObject peers = data.optJSONObject("allowed");
            if (peers != null) for (Iterator<String> it = peers.keys(); it.hasNext();) {
                String peer = it.next();
                allowed.put(peer, peers.optLong(peer));
            }
            audio.consent(id, allowed);
        } else {
            accepted = data.optBoolean("accepted");
            if (accepted) {
                if (approval != null) approval.dismiss();
                approval = null;
            } else if (approval == null || !approval.isShowing()) {
                approval = ui.sheet("主持人正在转录");
                approval.body.addView(ui.label("同意后，你接下来的发言会转为文字，保存在主持人的设备上。", 16, ui.ink, false));
                ui.space(approval.body, 20);
                approval.body.addView(ui.button("同意并继续参会", () -> {
                    if (id.equals(session)) command("join-recording", id);
                }));
                ui.space(approval.body, 8);
                approval.body.addView(ui.action("不同意，离开会议", ui.bg, ui.red, leave));
                approval.setOnCancelListener(d -> { if (!accepted && id.equals(session)) leave.run(); });
                approval.setCanceledOnTouchOutside(false);
                approval.show();
            }
        }
        if (first) sync();
    }

    private void stop() {
        if (approval != null) approval.dismiss();
        approval = null;
        accepted = false;
        command("abort-request", pending);
        command("cancel", recording);
        pending = session = null;
        String key = recording;
        audio.consent(null, Collections.emptyMap());
        recording = null;
        if (key != null) {
            worker.execute(() -> {
                try {
                    CaptionArchive.finish(ui, account, key);
                    main.post(() -> { if (!ui.isDestroyed()) ui.toast("逐字稿已保存在本机"); });
                } catch (Exception e) {
                    main.post(() -> ui.toast("逐字稿未能完整保存"));
                }
            });
            line("");
        }
        sync();
    }

    void disconnect() {
        if (closed) return;
        mode = null;
        revision++;
        media.setPcmSink(null);
        stop();
        audio.reset();
        line("");
    }

    void close() {
        if (closed) return;
        disconnect();
        closed = true;
        main.removeCallbacksAndMessages(null);
        worker.shutdown();
    }

    static void history(UI ui, String account) { CaptionArchive.history(ui, account); }
    static boolean exportResult(UI ui, int request, int result, Intent data) {
        return CaptionArchive.exportResult(ui, request, result, data);
    }
}
