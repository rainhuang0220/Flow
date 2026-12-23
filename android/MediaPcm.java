package space.plainlist.flow;

import android.os.SystemClock;
import java.nio.ByteBuffer;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.webrtc.AudioTrackSink;
import org.webrtc.audio.JavaAudioDeviceModule;

/** One tap per actual track. Do not infer the speaker from the active tile. */
final class MediaPcm implements AudioTrackSink {
    private final Supplier<FlowMedia.PcmSink> sink;
    private final String peer;
    private final Consumer<Float> meter;
    private volatile boolean stopped;
    private long last;
    private int peak;
    private boolean wasAudible;

    MediaPcm(Supplier<FlowMedia.PcmSink> sink, String peer, Consumer<Float> meter) {
        this.sink = sink;
        this.peer = peer;
        this.meter = meter;
    }

    void stop() {
        stopped = true;
        meter.accept(0f);
    }

    void local(JavaAudioDeviceModule.AudioSamples samples) {
        if (stopped) return;
        byte[] bytes = samples.getData();
        for (int i = 0; i + 1 < bytes.length; i += 8) sample(bytes[i], bytes[i + 1]);
        level();
        FlowMedia.PcmSink callback = sink.get();
        if (callback != null && !stopped) callback.pcm(peer, bytes, samples.getSampleRate(), samples.getChannelCount());
    }

    @Override public void onData(ByteBuffer bytes, int bits, int rate, int channels, int frames, long timestamp) {
        if (bits != 16 || stopped) return;
        int length = Math.min(bytes.remaining(), frames * channels * 2);
        int start = bytes.position();
        for (int i = start; i + 1 < start + length; i += 8) sample(bytes.get(i), bytes.get(i + 1));
        level();
        FlowMedia.PcmSink callback = sink.get();
        if (callback == null || stopped) return;
        // WebRTC owns the native buffer until this callback returns.
        byte[] copy = new byte[length];
        bytes.get(copy);
        callback.pcm(peer, copy, rate, channels);
    }

    private void sample(byte lo, byte hi) {
        peak = Math.max(peak, Math.abs((hi << 8) | (lo & 255)));
    }

    private void level() {
        long now = SystemClock.elapsedRealtime();
        if (now - last < 180) return;
        last = now;
        boolean audible = peak > 350;
        if (!stopped && (audible || wasAudible)) meter.accept(audible ? Math.min(1f, peak / 10000f) : 0f);
        wasAudible = audible;
        peak = 0;
    }
}
