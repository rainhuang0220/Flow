package space.plainlist.flow;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;
import org.webrtc.*;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;

import static space.plainlist.flow.FlowApi.json;

/**
 * One paired device per handoff. The data channel carries the target device
 * capability only after explicit confirmation. Never forward an SFU ticket.
 */
final class Devices {
    private static final String CHANNEL = "flow-device-v1";
    private static final String PATH = "/meeting/devices/v1/";
    private final MainActivity a;
    private final FlowApi api;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final String device;
    private Pair pair;

    Devices(MainActivity a, FlowApi api) {
        this.a = a;
        this.api = api;
        device = a.getSharedPreferences("flow.native", Context.MODE_PRIVATE).getString("device", "");
    }

    private enum Phase { DIALING, PAIRED, REQUESTED, SENDING, RECEIVING }

    boolean moving() { return pair != null && pair.phase == Phase.SENDING; }
    boolean receiving() { return pair != null && pair.phase == Phase.RECEIVING; }

    void connect() {
        if (!api.loggedIn()) { a.requireLogin(this::connect); return; }
        if (a.meeting != null || !available()) return;
        pair = new Pair("", 0, null);
        pair.prompt();
    }

    void show(String roomId, long participantId, Runnable transferred) {
        if (a.meeting == null || a.meeting.seat != participantId || !available()) return;
        pair = new Pair(roomId, participantId, transferred);
        pair.start("");
    }

    private boolean available() {
        if (api.isGuest() || !device.matches("[0-9a-f]{32}")) {
            a.toast("当前账号无法连接设备");
            return false;
        }
        if (moving() || receiving()) {
            a.toast("正在交接，请稍候");
            return false;
        }
        close();
        return true;
    }

    /** Called when WebRTC reports connected, not when HTTP hands out a ticket. */
    void connected(String room) {
        if (receiving() && pair.room.equals(room) && !pair.confirming) {
            pair.confirming = true;
            pair.confirm(0);
        }
    }

    void close() {
        Pair old = pair;
        pair = null;
        main.removeCallbacksAndMessages(null);
        if (old == null) return;
        if (old.primary && !old.code.isEmpty() && old.owner == api.userId()) {
            api.post(PATH + "cancel", json("device", device, "code", old.code), null);
        }
        old.disconnect();
        old.sheet.dismiss();
    }

    private final class Pair {
        final long owner = api.userId(), seat;
        final boolean primary;
        final Runnable transferred;
        final UI.Sheet sheet;
        final TextView status = a.label("", 15, a.sub, false);
        final LinearLayout body = a.col();
        final Runnable timeout = () -> fail("配对超时，请重新连接");
        final MediaScreen.Outlet outlet = new MediaScreen.Outlet();
        String room, code = "";
        Phase phase = Phase.DIALING;
        boolean confirming, notified, hasVideo;
        Link link;
        SurfaceViewRenderer video;

        Pair(String room, long seat, Runnable transferred) {
            this.room = room;
            this.seat = seat;
            this.transferred = transferred;
            primary = transferred != null;
            sheet = a.sheet(primary ? "连接其他设备" : "连接设备");
            sheet.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            sheet.body.addView(status);
            a.space(sheet.body, 12);
            sheet.body.addView(body);
            sheet.setOnDismissListener(d -> {
                if (current() && !moving() && !receiving()) close();
            });
        }

        boolean current() { return pair == this && owner == api.userId(); }

        void fail(String message) {
            if (!current()) return;
            close();
            a.toast(message);
        }

        void prompt() {
            status.setText("在同一账号的会议中选择「连接设备」，输入主设备显示的配对码。");
            EditText input = a.input("8 位配对码");
            input.setInputType(InputType.TYPE_CLASS_NUMBER);
            input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(8)});
            input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            input.setLetterSpacing(.12f);
            body.addView(input);
            a.space(body, 10);
            Runnable submit = () -> {
                if (!current() || !input.isEnabled()) return;
                String digits = input.getText().toString().trim();
                if (!digits.matches("[0-9]{8}")) { input.setError("请输入 8 位配对码"); return; }
                input.setEnabled(false);
                a.getSystemService(android.view.inputmethod.InputMethodManager.class)
                    .hideSoftInputFromWindow(input.getWindowToken(), 0);
                start(digits);
            };
            a.submit(input, submit);
            body.addView(a.button("连接", submit));
            sheet.show();
            sheet.focus(input);
        }

        void start(String digits) {
            code = digits;
            status.setText(primary ? "正在生成配对码…" : "正在连接主设备…");
            body.removeAllViews();
            if (primary) sheet.show();
            main.postDelayed(timeout, 25000);
            if (primary) prepare(null);
            else exchange("read", null, null, (data, error) -> {
                if (error != null) { fail(error); return; }
                room = data.optString("room");
                if (!room.matches("[0-9]{9}") || !data.optString("sdp").startsWith("v=0")) {
                    fail("配对信息无效，请重新连接");
                    return;
                }
                prepare(data.optString("sdp"));
            });
        }

        void exchange(String action, String sdp, String next, FlowApi.Callback cb) {
            api.post(PATH + action, json("device", device, "room", room.isEmpty() ? null : room,
                "code", code.isEmpty() ? null : code, "sdp", sdp, "next", next), (data, error) -> {
                if (!current()) {
                    if ("offer".equals(action) && error == null && owner == api.userId())
                        api.post(PATH + "cancel", json("device", device, "code", data.optString("code")), null);
                    return;
                }
                cb.done(data, error);
            });
        }

        void prepare(String offer) {
            api.ice((cfg, error) -> {
                if (!current() || !sheet.isShowing()) return;
                if (error != null) { fail(error); return; }
                link = new Link(this);
                link.setup(FlowMedia.iceServers(cfg.optJSONArray("iceServers")), offer);
            });
        }

        void local(String sdp) {
            exchange(primary ? "offer" : "answer", sdp, null, (data, error) -> {
                if (error != null) { fail(error); return; }
                if (!primary) return;
                code = data.optString("code");
                if (!code.matches("[0-9]{8}")) { fail("服务端未返回配对码"); return; }
                status.setText("在另一台设备登录同一账号，打开「连接设备」。配对码 90 秒内有效，请勿转发。");
                TextView digits = a.label(code.substring(0, 4) + " " + code.substring(4), 30, a.blue, true);
                digits.setLetterSpacing(.08f);
                digits.setGravity(Gravity.CENTER);
                a.pad(digits, 0, 12);
                body.addView(digits);
                body.addView(a.secondary("取消配对", sheet::dismiss));
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 90000);
                main.postDelayed(this::poll, 1000);
            });
        }

        void poll() {
            if (!current() || phase != Phase.DIALING) return;
            exchange("poll", null, null, (data, error) -> {
                if (error != null) { fail(error); return; }
                if (data.isNull("sdp") || data.optString("sdp").isEmpty()) {
                    main.postDelayed(this::poll, 1000);
                    return;
                }
                code = "";
                body.removeAllViews();
                status.setText("正在建立设备连接…");
                link.answer(data.optString("sdp"));
            });
        }

        void opened() {
            if (phase != Phase.DIALING) return;
            phase = Phase.PAIRED;
            main.removeCallbacks(timeout);
            code = "";
            body.removeAllViews();
            if (primary) {
                status.setText("已配对。在另一台设备确认接管后，本机将退出会议并停止共享。");
                link.send("state", json("room", room, "peer", Long.toString(seat),
                    "canTalk", false, "canListen", false, "canDraw", false));
            } else {
                status.setText("已连接会议 " + MainActivity.pretty(room) + "。接管前本机不播放或采集音频。");
                if (link.egl != null) {
                    video = new SurfaceViewRenderer(a);
                    video.init(link.egl.getEglBaseContext(), null);
                    video.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT);
                    video.setVisibility(hasVideo ? View.VISIBLE : View.GONE);
                    body.addView(video, UI.F, a.dp(200));
                    outlet.bind("relay", video);
                }
                body.addView(a.button("在本机接管会议", this::request));
                a.space(body, 8);
            }
            body.addView(a.secondary("断开设备", sheet::dismiss));
        }

        void request() {
            if (!current() || phase != Phase.PAIRED) return;
            UI.Sheet action = a.sheet("在本机继续会议？");
            action.body.addView(a.label("原设备会退出会议并停止共享。本机以静音状态加入，接管成功后开始收听。", 16, a.ink, false));
            a.space(action.body, 18);
            action.body.addView(a.button("确认接管", () -> {
                action.dismiss();
                if (!current() || phase != Phase.PAIRED) return;
                phase = Phase.REQUESTED;
                status.setText("正在请求主设备交接…");
                link.send("transfer", device);
                main.postDelayed(timeout, 15000);
            }));
            action.show();
        }

        void receive(JSONObject packet) {
            String kind = packet.optString("type");
            if ("state".equals(kind) && !primary) {
                JSONObject state = packet.optJSONObject("data");
                if (state == null || !room.equals(state.optString("room"))) return;
                hasVideo = !state.isNull("source") && !state.optString("source").isEmpty();
                if (video != null) video.setVisibility(hasVideo ? View.VISIBLE : View.GONE);
                return;
            }
            if ("audio".equals(kind) && primary) { link.send("busy", null); return; }
            if (!"transfer".equals(kind)) return;
            String value = packet.optString("data");
            if (primary && phase == Phase.PAIRED && value.matches("[0-9a-f]{32}") && !device.equals(value)
                    && a.meeting != null && a.meeting.seat == seat) begin(value);
            else if (!primary && phase == Phase.REQUESTED && room.equals(value)) take();
        }

        void begin(String next) {
            phase = Phase.SENDING;
            status.setText("正在交接，等待新设备连接…");
            body.removeAllViews();
            FlowMedia media = a.meeting.media;
            media.setTransferring(true);
            media.setPlayout(false);
            exchange("transfer", null, next, (data, error) -> {
                if (error != null && !temporary(data)) { restore(error); return; }
                if ("pending".equals(data.optString("state"))) notifyTarget();
                main.postDelayed(this::status, 1100);
            });
        }

        void notifyTarget() {
            if (!notified && link != null) {
                notified = true;
                link.send("transfer", room);
            }
        }

        void status() {
            if (!current()) return;
            exchange("status", null, null, (data, error) -> {
                if (error != null && temporary(data)) {
                    status.setText("网络异常，正在确认接管结果…");
                    main.postDelayed(this::status, 2000);
                } else if ("pending".equals(data.optString("state"))) {
                    // An HTTP timeout may have hidden an accepted transfer.
                    notifyTarget();
                    main.postDelayed(this::status, 1100);
                } else if ("primary".equals(data.optString("state"))) {
                    restore("交接未完成，已恢复本机");
                } else {
                    close();
                    a.toast(error == null ? "会议已转移到新设备" : error);
                    transferred.run();
                }
            });
        }

        void restore(String reason) {
            if (a.meeting != null && a.meeting.seat == seat) {
                a.meeting.media.setTransferring(false);
                a.meeting.media.setPlayout(true);
            }
            fail(reason);
        }

        void take() {
            phase = Phase.RECEIVING;
            main.removeCallbacks(timeout);
            status.setText("正在接管会议…");
            disconnect();
            body.removeAllViews();
            // Only the target device can obtain a ticket while the transfer is pending.
            api.ticket(room, (data, error) -> {
                if (!current()) return;
                JSONObject result = data.optJSONObject("room");
                if (error != null || result == null || !room.equals(result.optString("roomId"))
                    || data.optLong("participantId") <= 0 || data.optInt("deviceVersion") != 1
                    || data.isNull("joinToken") || data.optString("joinToken").isEmpty()) {
                    fail(error == null ? "无法验证交接凭证，请返回原设备" : error);
                    return;
                }
                a.receiveMeeting(data);
            });
        }

        void confirm(int n) {
            if (!current()) return;
            boolean verify = n >= 10;
            exchange(verify ? "status" : "complete", null, null, (data, error) -> {
                if (error == null && "primary".equals(data.optString("state"))) {
                    close();
                    if (a.meeting != null) a.meeting.media.setPlayout(true);
                    a.toast("已接管会议，麦克风已关闭");
                } else if ("moved".equals(data.optString("state")) || (verify && error != null && !temporary(data))) {
                    if (a.meeting != null) a.meeting.finish(false);
                    fail("接管未完成，请返回原设备");
                } else {
                    if (n == 10) a.toast("正在确认接管结果，请保持连接");
                    main.postDelayed(() -> confirm(n + 1), verify ? 3000 : 600);
                }
            });
        }

        boolean temporary(JSONObject data) {
            int code = data.optInt("code");
            return code == 0 || code >= 500;
        }

        void lost() {
            if (moving() || receiving()) disconnect();
            else fail("设备连接已断开");
        }

        void disconnect() {
            outlet.bind(null, null);
            if (video != null) {
                video.release();
                video = null;
            }
            if (link != null) {
                link.stop();
                link = null;
            }
        }
    }

    /** A separate signaling worker keeps native SDP and ICE off the Android main thread. */
    private final class Link implements PeerConnection.Observer, DataChannel.Observer {
        final Pair owner;
        final HandlerThread thread = new HandlerThread("FlowPairing");
        final Handler worker;
        volatile boolean stopped;
        PeerConnectionFactory factory;
        PeerConnection pc;
        DataChannel channel;
        EglBase egl;
        boolean localSet, submitted, opened;

        Link(Pair owner) {
            this.owner = owner;
            thread.start();
            worker = new Handler(thread.getLooper());
        }

        void work(Runnable task) {
            if (stopped) return;
            worker.post(() -> {
                if (stopped) return;
                try { task.run(); }
                catch (RuntimeException | LinkageError error) { ui(owner::lost); }
            });
        }

        void ui(Runnable task) {
            main.post(() -> {
                if (!stopped && owner.current() && owner.link == this) task.run();
            });
        }

        void setup(List<PeerConnection.IceServer> ice, String offer) {
            work(() -> {
                FlowMedia.initialize(a.getApplicationContext());
                PeerConnectionFactory.Builder builder = PeerConnectionFactory.builder();
                if (offer != null && offer.contains("m=video ")) {
                    egl = EglBase.create();
                    builder.setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()));
                }
                factory = builder.createPeerConnectionFactory();
                PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(ice);
                config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
                pc = factory.createPeerConnection(config, this);
                if (pc == null) { ui(owner::lost); return; }
                pc.setAudioRecording(false);
                pc.setAudioPlayout(false);
                if (owner.primary) {
                    bind(pc.createDataChannel(CHANNEL, new DataChannel.Init()));
                    // The web companion expects an audio transceiver. A handoff never
                    // acquires or relays the microphone on the pairing connection.
                    pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO,
                        new RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.INACTIVE,
                            Collections.emptyList()));
                    pc.createOffer(new Description(null), new MediaConstraints());
                } else {
                    pc.setRemoteDescription(new Description(() ->
                        pc.createAnswer(new Description(null), new MediaConstraints())),
                        new SessionDescription(SessionDescription.Type.OFFER, offer));
                }
            });
        }

        void answer(String sdp) {
            work(() -> pc.setRemoteDescription(new Description(null),
                new SessionDescription(SessionDescription.Type.ANSWER, sdp)));
        }

        final class Description implements SdpObserver {
            final Runnable done;
            Description(Runnable done) { this.done = done; }

            @Override public void onCreateSuccess(SessionDescription description) {
                work(() -> pc.setLocalDescription(new Description(() -> {
                    localSet = true;
                    if (pc.iceGatheringState() == PeerConnection.IceGatheringState.COMPLETE) submit();
                    else worker.postDelayed(() -> work(Link.this::submit), 4000);
                }), description));
            }
            @Override public void onSetSuccess() { if (done != null) work(done); }
            @Override public void onSetFailure(String reason) { ui(owner::lost); }
            @Override public void onCreateFailure(String reason) { ui(owner::lost); }
        }

        // The device endpoint accepts one non-trickle description per participant.
        void submit() {
            if (submitted || !localSet) return;
            submitted = true;
            String sdp = pc.getLocalDescription().description;
            ui(() -> owner.local(sdp));
        }

        void bind(DataChannel candidate) {
            if (channel != null || !CHANNEL.equals(candidate.label())) {
                candidate.close();
                candidate.dispose();
                return;
            }
            channel = candidate;
            channel.registerObserver(this);
            onStateChange();
        }

        void send(String type, Object data) {
            work(() -> {
                byte[] bytes = json("type", type, "data", data).toString().getBytes(StandardCharsets.UTF_8);
                if (channel == null || channel.state() != DataChannel.State.OPEN
                        || !channel.send(new DataChannel.Buffer(ByteBuffer.wrap(bytes), false))) ui(owner::lost);
            });
        }

        @Override public void onStateChange() {
            work(() -> {
                if (channel == null) return;
                DataChannel.State state = channel.state();
                if (state == DataChannel.State.OPEN && !opened) {
                    opened = true;
                    ui(owner::opened);
                } else if (state == DataChannel.State.CLOSED || state == DataChannel.State.CLOSING) ui(owner::lost);
            });
        }

        @Override public void onMessage(DataChannel.Buffer buffer) {
            if (buffer.binary || buffer.data.remaining() > 32000) return;
            byte[] bytes = new byte[buffer.data.remaining()];
            buffer.data.get(bytes);
            try {
                JSONObject packet = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                ui(() -> owner.receive(packet));
            } catch (org.json.JSONException ignored) { }
        }

        @Override public void onDataChannel(DataChannel ch) { work(() -> bind(ch)); }
        @Override public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) {
            MediaStreamTrack track = receiver.track();
            if (!owner.primary && track instanceof VideoTrack)
                ((VideoTrack) track).addSink(frame -> owner.outlet.frame("relay", frame));
        }
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) work(this::submit);
        }
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
            if (state == PeerConnection.IceConnectionState.DISCONNECTED ||
                state == PeerConnection.IceConnectionState.FAILED) ui(owner::lost);
        }
        @Override public void onSignalingChange(PeerConnection.SignalingState state) {}
        @Override public void onIceConnectionReceivingChange(boolean receiving) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
        @Override public void onIceCandidate(IceCandidate candidate) {}
        @Override public void onAddStream(MediaStream stream) {}
        @Override public void onRemoveStream(MediaStream stream) {}
        @Override public void onRenegotiationNeeded() {}
        @Override public void onBufferedAmountChange(long previous) {}

        void stop() {
            stopped = true;
            worker.removeCallbacksAndMessages(null);
            worker.post(() -> {
                if (channel != null) {
                    channel.unregisterObserver();
                    channel.close();
                    channel.dispose();
                }
                if (pc != null) pc.dispose();
                if (factory != null) factory.dispose();
                if (egl != null) egl.release();
                thread.quitSafely();
            });
        }
    }
}
