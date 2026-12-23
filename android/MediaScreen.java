package space.plainlist.flow;

import android.content.Context;
import android.content.Intent;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjection;
import android.os.Build;
import android.os.Handler;
import android.view.Display;

import org.json.JSONObject;
import org.webrtc.*;
import java.util.UUID;

final class MediaScreen {
    private final String share = UUID.randomUUID().toString();
    private final RtpSender sender;
    private final Handler worker;
    private ScreenCapturerAndroid capturer;
    private SurfaceTextureHelper helper;
    private VideoSource source;
    private VideoTrack video;
    private DisplayManager displays;
    private int width, height;

    MediaScreen(RtpSender sender, Handler worker) {
        this.sender = sender;
        this.worker = worker;
    }

    JSONObject packet(boolean start, boolean ink) {
        String type = start ? "screen-share-start" : "screen-share-stop";
        return ink ? FlowApi.json("type", type, "share", share, "rev", 0) : FlowApi.json("type", type);
    }

    // Android 14+ can capture a single app. Follow the captured area in that
    // case, including rotations, without reusing the projection consent token.
    void start(Context context, PeerConnectionFactory factory, EglBase egl, Intent data, Runnable ended) {
        displays = context.getSystemService(DisplayManager.class);
        Point size = displaySize();
        dimensions(size.x, size.y);
        source = factory.createVideoSource(true);
        helper = SurfaceTextureHelper.create("FlowProjection", egl.getEglBaseContext());
        if (helper == null) throw new IllegalStateException("No capture surface");
        capturer = new ScreenCapturerAndroid(data, new MediaProjection.Callback() {
            @Override public void onStop() { worker.post(ended); }
            @Override public void onCapturedContentResize(int w, int h) {
                worker.post(() -> resize(w, h));
            }
        });
        capturer.initialize(helper, context, source.getCapturerObserver());
        capturer.startCapture(width, height, 24);
        if (Build.VERSION.SDK_INT < 34) displays.registerDisplayListener(rotation, worker);
        video = factory.createVideoTrack("screen", source);
        if (!sender.setTrack(video, false)) throw new IllegalStateException("No video sender");
        RtpParameters params = sender.getParameters();
        params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION;
        for (RtpParameters.Encoding layer : params.encodings) {
            layer.maxBitrateBps = 3500000;
            layer.maxFramerate = 24;
        }
        sender.setParameters(params);
    }

    private final DisplayManager.DisplayListener rotation = new DisplayManager.DisplayListener() {
        public void onDisplayAdded(int id) {}
        public void onDisplayRemoved(int id) {}
        public void onDisplayChanged(int id) {
            if (id != Display.DEFAULT_DISPLAY || capturer == null) return;
            Point size = displaySize();
            resize(size.x, size.y);
        }
    };

    @SuppressWarnings("deprecation")
    private Point displaySize() {
        Point size = new Point();
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealSize(size);
        return size;
    }

    private void dimensions(int w, int h) {
        float factor = Math.min(1f, 1920f / Math.max(w, h));
        width = Math.max(2, (int)(w * factor) & ~1);
        height = Math.max(2, (int)(h * factor) & ~1);
    }

    private void resize(int w, int h) {
        if (capturer == null || w < 1 || h < 1) return;
        int oldW = width, oldH = height;
        dimensions(w, h);
        if (oldW != width || oldH != height) capturer.changeCaptureFormat(width, height, 24);
    }

    void stop() {
        if (displays != null && Build.VERSION.SDK_INT < 34) displays.unregisterDisplayListener(rotation);
        if (video != null) {
            video.setEnabled(false);
            sender.setTrack(null, false);
            video.dispose();
        }
        if (capturer != null) {
            if (capturer.getMediaProjection() != null) capturer.stopCapture();
            capturer.dispose();
            capturer = null;
        }
        if (source != null) source.dispose();
        if (helper != null) helper.dispose();
    }

    static final class Outlet {
        private String peer;
        private VideoSink sink;

        synchronized void bind(String peer, VideoSink sink) {
            this.peer = peer;
            this.sink = sink;
        }

        synchronized void frame(String publisher, VideoFrame frame) {
            if (sink != null && publisher.equals(peer)) sink.onFrame(frame);
        }
    }
}
