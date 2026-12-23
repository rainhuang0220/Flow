package space.plainlist.flow;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.webrtc.*;
import org.webrtc.audio.JavaAudioDeviceModule;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

import static space.plainlist.flow.FlowApi.json;

/** One native WebRTC connection per seat. All signaling and WebRTC mutations run
 * on the media thread. Activity callbacks run on main, PCM taps on audio threads. */
final class FlowMedia {
    interface Listener {
        void onState(String state);
        void onEvent(JSONObject packet);
        default void onShare(String peerId, boolean available) {}
        default void onLocalShare(boolean sharing) {}
        default void onMuted(boolean muted) {}
        default void onNotice(String message) {}
        default void onLevel(String peerId, float level) {}
    }

    interface PcmSink {
        // Must return immediately. Audio can arrive concurrently from mic and playout.
        void pcm(String peerId, byte[] pcm16le, int sampleRate, int channels);
    }

    private static final String ORIGIN = "https://flow.plainlist.space";
    private static final OkHttpClient SOCKETS = new OkHttpClient.Builder()
        .pingInterval(10, TimeUnit.SECONDS).followRedirects(false).build();
    private static boolean initialized;

    private final Context app;
    private final String roomId;
    private final FlowApi api;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final HandlerThread thread = new HandlerThread("FlowMedia");
    private final Handler worker;
    private volatile boolean closed;
    private volatile Session current;
    private volatile PcmSink pcmSink;
    // Focus loss and device transfer independently suppress playout. Keep
    // both gates across ticket refreshes and new peer connections.
    private volatile boolean audioAvailable = true, playout = true, transferring;
    private SurfaceViewRenderer bound;
    private int attempts;
    private boolean terminal;

    FlowMedia(Context context, String roomId, FlowApi api, Listener listener) {
        app = context.getApplicationContext();
        this.roomId = roomId;
        this.api = api;
        this.listener = listener;
        thread.start();
        worker = new Handler(thread.getLooper());
    }

    static synchronized void initialize(Context app) {
        if (initialized) return;
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions
            .builder(app.getApplicationContext()).createInitializationOptions());
        initialized = true;
    }

    void start(String ticket) { post(() -> connect(ticket)); }
    void retry() { post(() -> { attempts = 0; connect(null); }); }
    void setPcmSink(PcmSink sink) { pcmSink = sink; }

    void setPlayout(boolean enabled) {
        playout = enabled;
        updateAudio(false);
    }

    void setAudioAvailable(boolean available) {
        audioAvailable = available;
        updateAudio(!available);
    }

    private void updateAudio(boolean stopMic) {
        Session session = current;
        if (session != null) session.run(() -> {
            if (stopMic) session.mute(true);
            if (session.pc != null) session.pc.setAudioPlayout(audioAvailable && playout);
        });
    }

    void setTransferring(boolean active) {
        boolean wasTransferring = transferring;
        transferring = active;
        if (active) {
            setMuted(true);
            stopShare();
        } else if (wasTransferring) {
            post(() -> { if (current == null) connect(null); });
        }
    }

    private void post(Runnable r) {
        if (!closed) worker.post(() -> { if (!closed) r.run(); });
    }

    private void ui(Runnable r) {
        main.post(() -> { if (!closed) r.run(); });
    }

    // Every retry needs a fresh 90-second, single-use ticket. Never reuse a
    // socket, published track or active capture after network loss.
    private void connect(String ticket) {
        if (terminal || transferring) return;
        if (current != null) current.release();
        Session session = new Session();
        current = session;
        session.uiIfLive(() -> {
            listener.onState(ticket == null ? "reconnecting" : "connecting");
            if (ticket != null) session.fetchIce(ticket);
            else api.ticket(roomId, (data, error) -> {
                if (!session.live()) return;
                if (error == null && !data.optString("joinToken").isEmpty()) {
                    session.fetchIce(data.optString("joinToken"));
                    return;
                }
                int code = data.optInt("code");
                session.run(() -> {
                    if (transferring) { session.release(); return; }
                    if (code == 401 || code == 403 || code == 409 || code == 404) session.finish("rejected");
                    else session.failed();
                });
            });
        });
    }

    void send(String type, JSONObject data) {
        Session session = current;
        if (session != null) session.run(() -> session.send(type, data));
    }
    void broadcast(JSONObject data) { send("broadcast", data); }

    void setMuted(boolean muted) {
        Session session = current;
        if (session != null) session.run(() -> session.mute(muted));
    }

    void startShare(Intent result) {
        Session session = current;
        if (session != null) session.run(() -> session.startScreen(result));
        else ui(() -> listener.onLocalShare(false));
    }
    void stopShare() {
        Session session = current;
        if (session != null) session.run(session::stopScreen);
    }

    // Renderer creation and release require the UI thread. Its sink is a
    // forwarding proxy so view replacement never triggers renegotiation.
    void bindScreen(SurfaceViewRenderer renderer, String peerId) {
        unbindScreen();
        Session session = current;
        if (closed || session == null || session.egl == null || peerId == null) return;
        renderer.init(session.egl.getEglBaseContext(), null);
        renderer.setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FIT);
        renderer.setEnableHardwareScaler(true);
        bound = renderer;
        session.outlet.bind(peerId, renderer);
    }

    void unbindScreen() {
        if (bound == null) return;
        if (current != null) current.outlet.bind(null, null);
        bound.release();
        bound = null;
    }

    void close() {
        if (closed) return;
        closed = true;
        pcmSink = null;
        unbindScreen();
        worker.post(() -> {
            if (current != null) {
                current.send("leave", null);
                current.release();
            }
            thread.quitSafely();
        });
    }

    private final class Session extends WebSocketListener implements PeerConnection.Observer {
        private WebSocket ws;
        private PeerConnection pc;
        private volatile EglBase egl;
        private PeerConnectionFactory factory;
        private JavaAudioDeviceModule adm;
        private AudioSource micSource;
        private AudioTrack mic;
        private RtpSender audioSender, videoSender;
        private volatile MediaPcm localAudio;
        private MediaScreen screen;
        private final MediaScreen.Outlet outlet = new MediaScreen.Outlet();
        private String self;
        private long participant;
        private boolean connected, hasRemote, busy, ink, offerRequested;
        private final ArrayDeque<SessionDescription> descriptions = new ArrayDeque<>();
        private final List<IceCandidate> candidates = new ArrayList<>();
        private final Map<String, String> shares = new HashMap<>();
        private final Map<String, Runnable> detach = new HashMap<>();
        private final Map<String, String> owners = new HashMap<>();

        boolean live() { return current == this && !closed; }
        void run(Runnable r) { post(() -> { if (live()) r.run(); }); }
        void uiIfLive(Runnable r) { ui(() -> { if (live()) r.run(); }); }
        void later(long millis, Runnable r) {
            worker.postDelayed(() -> { if (live()) r.run(); }, this, millis);
        }

        void fetchIce(String ticket) {
            api.ice((data, error) -> run(() -> {
                List<PeerConnection.IceServer> servers = iceServers(data.optJSONArray("iceServers"));
                try {
                    initialize(app);
                    buildPeer(servers);
                    HttpUrl url = HttpUrl.get(ORIGIN + "/sfu/ws").newBuilder()
                        .addQueryParameter("ticket", ticket).build();
                    ws = SOCKETS.newWebSocket(new Request.Builder().url(url).header("Origin", ORIGIN).build(), this);
                    later(10000, () -> { if (self == null) failed(); });
                } catch (RuntimeException | LinkageError e) {
                    Log.w("FlowMedia", "Media initialization failed", e);
                    ui(() -> listener.onNotice("无法启动音频，请检查系统设备后重试"));
                    finish("failed");
                }
            }));
        }

        void buildPeer(List<PeerConnection.IceServer> servers) {
            egl = EglBase.create();
            adm = JavaAudioDeviceModule.builder(app)
                .setEnableVolumeLogger(false)
                .setStopRecordingOnMute(true)
                .setAudioRecordErrorCallback(new JavaAudioDeviceModule.AudioRecordErrorCallback() {
                    public void onWebRtcAudioRecordInitError(String error) { micError(); }
                    public void onWebRtcAudioRecordStartError(JavaAudioDeviceModule.AudioRecordStartErrorCode code, String error) { micError(); }
                    public void onWebRtcAudioRecordError(String error) { micError(); }
                })
                .setSamplesReadyCallback(samples -> {
                    MediaPcm tap = localAudio;
                    if (tap != null && live()) tap.local(samples);
                }).createAudioDeviceModule();
            factory = PeerConnectionFactory.builder().setAudioDeviceModule(adm)
                .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
                .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()))
                .createPeerConnectionFactory();
            PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(servers);
            config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
            config.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
            pc = factory.createPeerConnection(config, this);
            if (pc == null) throw new IllegalStateException("No peer connection");
            pc.setAudioPlayout(audioAvailable && playout);
            // An audio send section initializes Android AudioRecord even when
            // the sender has no track. Negotiate it only on explicit unmute.
            // The screen slot establishes ICE even in a listen-only room.
            pc.setAudioRecording(false);
            videoSender = sender(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO);
        }

        RtpSender sender(MediaStreamTrack.MediaType type) {
            return pc.addTransceiver(type, new RtpTransceiver.RtpTransceiverInit(
                RtpTransceiver.RtpTransceiverDirection.SEND_ONLY,
                Collections.singletonList("flow"))).getSender();
        }

        @Override public void onFailure(WebSocket socket, Throwable error, Response response) {
            if (!live()) return;
            // Never log the URL, ticket or HTTP response.
            Log.i("FlowMedia", "Socket failed " + error.getClass().getSimpleName());
            run(this::failed);
        }
        @Override public void onClosing(WebSocket socket, int code, String reason) { run(this::failed); }
        @Override public void onClosed(WebSocket socket, int code, String reason) { run(this::failed); }

        @Override public void onMessage(WebSocket socket, String text) {
            run(() -> {
                try { handle(new JSONObject(text)); }
                catch (JSONException | IllegalArgumentException e) { Log.w("FlowMedia", "Invalid signal"); }
            });
        }

        void send(String type, JSONObject data) {
            if (ws != null && !ws.send(json("type", type, "data", data).toString())) run(this::failed);
        }

        void handle(JSONObject packet) throws JSONException {
            String type = packet.optString("type");
            JSONObject data = packet.optJSONObject("data");
            if (data == null) return;
            switch (type) {
                case "joined":
                    if (self != null) return;
                    self = data.getString("peer_id");
                    ink = data.optInt("ink") == 1;
                    JSONArray roster = data.getJSONArray("participants");
                    for (int i = 0; i < roster.length(); i++) {
                        JSONObject row = roster.getJSONObject(i);
                        if (self.equals(row.optString("id"))) participant = row.optLong("participantId");
                    }
                    send("broadcast", json("type", "mute"));
                    later(15000, () -> { if (!connected) failed(); });
                    busy = true;
                    pc.createOffer(new Create(), new MediaConstraints());
                    break;
                case "peer-joined":
                    // The SFU treats unmute as explicit permission to resume
                    // after a moderation hold. A late joiner cannot grant it.
                    if (mic == null) send("broadcast", json("type", "mute"));
                    if (!ink && screen != null) send("broadcast", json("type", "screen-share-start"));
                    break;
                case "peer-left":
                    String peer = data.optString("id");
                    hide(peer);
                    for (String id : new ArrayList<>(owners.keySet())) if (peer.equals(owners.get(id))) remove(id);
                    break;
                case "offer": case "answer":
                    String sdp = data.getJSONObject("sdp").getString("sdp");
                    descriptions.add(new SessionDescription(SessionDescription.Type.fromCanonicalForm(type), sdp));
                    negotiate();
                    return;
                case "ice-candidate":
                    JSONObject ice = data.getJSONObject("candidate");
                    IceCandidate c = new IceCandidate(ice.optString("sdpMid", "0"),
                        ice.optInt("sdpMLineIndex"), ice.getString("candidate"));
                    if (hasRemote) pc.addIceCandidate(c);
                    else candidates.add(c);
                    return;
                case "broadcast":
                    String from = packet.optString("from");
                    String kind = data.optString("type");
                    if (from.isEmpty() && "sfu".equals(data.optString("source"))) {
                        if ("meeting-ended".equals(kind) && data.length() == 2) {
                            finish("ended");
                            return;
                        }
                        if ("floor-state".equals(kind) && "hosted".equals(data.optString("mode"))) {
                            if (participant == 0 || participant != data.optLong("floorParticipantId")) mute(true);
                            if (participant == 0 || participant != data.optLong("screenParticipantId")) stopScreen();
                        }
                    } else if (!from.isEmpty()) {
                        if ("screen-share-start".equals(kind)) {
                            shares.put(from, data.optString("share"));
                            uiIfLive(() -> listener.onShare(from, true));
                        } else if ("screen-share-stop".equals(kind) && data.optString("share").equals(shares.get(from))) {
                            hide(from);
                        }
                    }
                    break;
                case "chat-message":
                    if ("direct".equals(data.optString("scope"))) send("chat-ack", json("v", 1,
                        "clientMessageId", data.optString("clientMessageId"),
                        "senderParticipantId", data.optLong("senderParticipantId")));
                    break;
                case "error":
                    String message = data.optString("message");
                    if (message.startsWith("failed to process offer") || message.startsWith("failed to process answer")) {
                        failed();
                        return;
                    }
                    break;
            }
            uiIfLive(() -> listener.onEvent(packet));
        }

        void hide(String peer) {
            if (shares.remove(peer) != null) uiIfLive(() -> listener.onShare(peer, false));
        }

        // A server offer for the first subscription can follow the answer
        // immediately, before WebRTC has applied it. Serialize all SDP work.
        void negotiate() {
            if (busy) return;
            if (descriptions.isEmpty()) {
                if (offerRequested && pc.signalingState() == PeerConnection.SignalingState.STABLE) {
                    busy = true;
                    offerRequested = false;
                    pc.createOffer(new Create(), new MediaConstraints());
                }
                return;
            }
            busy = true;
            SessionDescription next = descriptions.remove();
            pc.setRemoteDescription(new Sdp() {
                public void onSetSuccess() {
                    run(() -> {
                        hasRemote = true;
                        for (IceCandidate c : candidates) pc.addIceCandidate(c);
                        candidates.clear();
                        if (next.type == SessionDescription.Type.OFFER) pc.createAnswer(new Create(), new MediaConstraints());
                        else done();
                    });
                }
            }, next);
        }

        void done() { busy = false; negotiate(); }
        class Sdp implements SdpObserver {
            public void onCreateSuccess(SessionDescription sdp) {}
            public void onSetSuccess() {}
            public void onCreateFailure(String error) { run(Session.this::failed); }
            public void onSetFailure(String error) { run(Session.this::failed); }
        }

        final class Create extends Sdp {
            public void onCreateSuccess(SessionDescription sdp) {
                run(() -> pc.setLocalDescription(new Sdp() {
                    public void onSetSuccess() {
                        run(() -> {
                            String type = sdp.type.canonicalForm();
                            send(type, json("sdp", json("type", type, "sdp", sdp.description)));
                            done();
                        });
                    }
                }, sdp));
            }
        }

        @Override public void onIceCandidate(IceCandidate c) {
            run(() -> send("ice-candidate", json("candidate", json("sdpMid", c.sdpMid,
                "sdpMLineIndex", c.sdpMLineIndex, "candidate", c.sdp))));
        }
        @Override public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            run(() -> {
                switch (state) {
                    case CONNECTED:
                        connected = true;
                        attempts = 0;
                        uiIfLive(() -> listener.onState("connected"));
                        break;
                    case DISCONNECTED:
                        later(3000, () -> {
                            if (pc.connectionState() == PeerConnection.PeerConnectionState.DISCONNECTED) failed();
                        });
                        break;
                    case FAILED: case CLOSED: failed(); break;
                    default: break;
                }
            });
        }
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
            if (state == PeerConnection.IceConnectionState.FAILED) run(this::failed);
        }
        @Override public void onSignalingChange(PeerConnection.SignalingState state) {}
        @Override public void onIceConnectionReceivingChange(boolean receiving) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] removed) {}
        @Override public void onAddStream(MediaStream stream) {}
        @Override public void onRemoveStream(MediaStream stream) {}
        @Override public void onDataChannel(DataChannel channel) {}
        @Override public void onRenegotiationNeeded() {}

        @Override public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) {
            if (streams.length == 0) return;
            String peer = streams[0].getId();
            String id = receiver.id();
            MediaStreamTrack track = receiver.track();
            run(() -> {
                remove(id);
                owners.put(id, peer);
                if (track instanceof AudioTrack) {
                    AudioTrack audio = (AudioTrack) track;
                    MediaPcm tap = tap(peer);
                    audio.addSink(tap);
                    detach.put(id, () -> { tap.stop(); audio.removeSink(tap); });
                } else if (track instanceof VideoTrack) {
                    VideoTrack video = (VideoTrack) track;
                    VideoSink sink = frame -> outlet.frame(peer, frame);
                    video.addSink(sink);
                    detach.put(id, () -> video.removeSink(sink));
                }
            });
        }
        @Override public void onRemoveTrack(RtpReceiver receiver) {
            String id = receiver.id();
            run(() -> remove(id));
        }
        void remove(String id) {
            owners.remove(id);
            Runnable reset = detach.remove(id);
            if (reset != null) reset.run();
        }

        MediaPcm tap(String peer) {
            return new MediaPcm(() -> live() ? pcmSink : null, peer,
                level -> uiIfLive(() -> listener.onLevel(peer, level)));
        }

        void micError() {
            run(() -> {
                if (mic == null) return;
                mute(true);
                uiIfLive(() -> listener.onNotice("麦克风暂不可用，仍可收听会议"));
            });
        }
        void mute(boolean muted) {
            if (!muted && (!connected || !audioAvailable || transferring ||
                    app.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED)) {
                uiIfLive(() -> listener.onMuted(true));
                return;
            }
            if ((mic == null) == muted) return;
            if (muted) {
                releaseMic();
            } else {
                try {
                    micSource = factory.createAudioSource(new MediaConstraints());
                    mic = factory.createAudioTrack("voice", micSource);
                    localAudio = tap(self);
                    if (audioSender == null) {
                        audioSender = sender(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO);
                        offerRequested = true;
                    }
                    if (!audioSender.setTrack(mic, false)) throw new IllegalStateException();
                    negotiate();
                    pc.setAudioRecording(true);
                } catch (RuntimeException e) {
                    releaseMic();
                    uiIfLive(() -> {
                        listener.onMuted(true);
                        listener.onNotice("无法打开麦克风，请重试");
                    });
                    return;
                }
            }
            send("broadcast", json("type", muted ? "mute" : "unmute"));
            uiIfLive(() -> listener.onMuted(muted));
        }

        void releaseMic() {
            if (localAudio != null) localAudio.stop();
            localAudio = null;
            if (mic != null) {
                mic.setEnabled(false);
                pc.setAudioRecording(false);
                if (audioSender != null) audioSender.setTrack(null, false);
                mic.dispose();
                mic = null;
            }
            if (micSource != null) { micSource.dispose(); micSource = null; }
        }

        void startScreen(Intent data) {
            if (screen != null) return;
            if (!connected || transferring) {
                uiIfLive(() -> listener.onLocalShare(false));
                return;
            }
            MediaScreen projection = new MediaScreen(videoSender, worker);
            screen = projection;
            try {
                projection.start(app, factory, egl, data, () -> {
                    if (live() && screen == projection) stopScreen();
                });
                send("broadcast", projection.packet(true, ink));
                uiIfLive(() -> listener.onLocalShare(true));
            } catch (RuntimeException e) {
                stopScreen();
                uiIfLive(() -> listener.onNotice("无法共享屏幕，请重新授权"));
            }
        }

        void stopScreen() {
            if (screen == null) return;
            send("broadcast", screen.packet(false, ink));
            screen.stop();
            screen = null;
            ui(() -> listener.onLocalShare(false));
        }

        void finish(String state) {
            terminal = !"failed".equals(state);
            release();
            ui(() -> listener.onState(state));
        }
        void failed() {
            if (!live()) return;
            if (transferring) { release(); return; }
            if (attempts >= 5) { finish("failed"); return; }
            release();
            ui(() -> listener.onState("reconnecting"));
            int delay = Math.min(8000, 1000 << attempts++);
            worker.postDelayed(() -> { if (!closed && !terminal && current == null) connect(null); }, delay);
        }
        void release() {
            current = null;
            worker.removeCallbacksAndMessages(this);
            outlet.bind(null, null);
            stopScreen();
            if (mic != null) ui(() -> listener.onMuted(true));
            releaseMic();
            if (ws != null) ws.close(1000, "");
            for (String peer : shares.keySet()) ui(() -> listener.onShare(peer, false));
            for (String id : new ArrayList<>(detach.keySet())) remove(id);
            if (pc != null) pc.dispose();
            if (factory != null) factory.dispose();
            if (adm != null) adm.release();
            EglBase old = egl;
            if (old != null) main.post(() -> {
                unbindScreen();
                old.release();
            });
        }
    }

    static List<PeerConnection.IceServer> iceServers(JSONArray list) {
        List<PeerConnection.IceServer> servers = new ArrayList<>();
        if (list == null) return servers;
        for (int i = 0; i < list.length(); i++) {
            JSONObject server = list.optJSONObject(i);
            if (server == null) continue;
            JSONArray urls = server.optJSONArray("urls");
            if (urls == null) urls = new JSONArray().put(server.optString("urls"));
            for (int k = 0; k < urls.length(); k++) {
                String url = urls.optString(k);
                if (!url.matches("(?i)(stun|turn)s?:.+")) continue;
                servers.add(PeerConnection.IceServer.builder(url)
                    .setUsername(server.optString("username"))
                    .setPassword(server.optString("credential")).createIceServer());
            }
        }
        return servers;
    }
}
