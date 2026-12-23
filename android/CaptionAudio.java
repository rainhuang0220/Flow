package space.plainlist.flow;

import java.util.function.LongSupplier;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/** Serializes tiny WebRTC frames only. Never wait on inference, storage or UI here. */
final class CaptionAudio {
    interface Sink {
        void accept(String name, long participant, String archive, long at, short[] audio, boolean preview);
    }
    private final Sink sink;
    private final LongSupplier elapsed;
    private final Map<String, Turn> peers = new HashMap<>();
    private String key;
    private long checked;
    private long floor;
    private boolean live;

    CaptionAudio(Sink sink, LongSupplier elapsed) { this.sink = sink; this.elapsed = elapsed; }

    synchronized void add(String peer, long participant, String name) {
        if (peer.isEmpty() || participant <= 0) return;
        remove(peer);
        peers.put(peer, new Turn(name.trim().isEmpty() ? "参会者" : name, participant));
    }

    synchronized void remove(String peer) {
        Turn old = peers.remove(peer);
        if (old != null) old.flush();
    }

    synchronized void floor(long holder) {
        if (floor != holder) {
            flush();
            floor = holder;
        }
    }

    synchronized void live(boolean on) {
        if (live != on) flush();
        live = on;
    }

    synchronized void consent(String id, Map<String, Long> allowed) {
        checked = elapsed.getAsLong();
        for (Map.Entry<String, Turn> entry : peers.entrySet()) {
            Turn turn = entry.getValue();
            Long member = allowed.get(entry.getKey());
            boolean approved = id != null && member != null && member == turn.participant;
            if (approved != turn.approved || !java.util.Objects.equals(id, key)) turn.flush();
            turn.approved = approved;
        }
        key = id;
    }

    synchronized void reset() {
        flush();
        key = null;
        live = false;
        floor = 0;
        peers.clear();
    }

    synchronized void idle() {
        long now = elapsed.getAsLong();
        for (Turn t : peers.values()) if (t.size > 0 && now - t.last > 450) t.flush();
    }

    private void flush() { for (Turn t : peers.values()) t.flush(); }

    synchronized void pcm(String peer, byte[] pcm, int rate, int channels) {
        Turn turn = peers.get(peer);
        if (turn == null || (floor != 0 && floor != turn.participant) || channels <= 0 || rate <= 0) return;
        long now = elapsed.getAsLong();
        // Stop saving even if a busy UI thread misses its timeout. A later
        // authorization never retroactively includes personal subtitle audio.
        String doc = turn.approved && now - checked < 9000 ? key : null;
        if (!live && doc == null) return;
        if (turn.size > 0 && (now - turn.last > 450 || !java.util.Objects.equals(turn.archive, doc))) turn.flush();
        turn.last = now;
        turn.archive = doc;
        turn.push(pcm, rate, channels);
    }

    private final class Turn {
        final String name;
        final long participant;
        short[] audio;
        int size, quiet, nextPreview = 24000;
        long last, start;
        boolean approved;
        String archive;

        Turn(String name, long participant) { this.name = name; this.participant = participant; }

        void push(byte[] bytes, int rate, int channels) {
            int stride = channels * 2;
            int frames = bytes.length / stride;
            if (frames == 0) return;
            int count = (int) Math.round(frames * 16000.0 / rate);
            if (count <= 0 || count > 16000 * 8) return;
            if (audio == null) audio = new short[16000 * 8];
            if (size + count > audio.length) flush();
            long energy = 0;
            for (int i = 0; i < count; i++) {
                int from = i * frames / count;
                int to = Math.max(from + 1, (i + 1) * frames / count);
                int sum = 0;
                for (int j = from * stride; j < to * stride; j += 2)
                    sum += (bytes[j] & 255) | (bytes[j+1] << 8);
                short sample = (short) (sum / ((to - from) * channels));
                audio[size + i] = sample;
                energy += sample * sample;
            }
            boolean silent = energy < 42L * 42 * count;
            if (size == 0) {
                if (silent) return;
                start = last;
            }
            size += count;
            quiet = silent ? quiet + count : 0;
            if (quiet >= 9600 || (size >= 80000 && quiet >= 3200)) flush();
            else if (live && size >= nextPreview && quiet < 1600) {
                nextPreview = size + 24000;
                sink.accept(name, participant, null, start, Arrays.copyOf(audio, size), true);
            }
        }

        void flush() {
            if (size >= 4000 && size - quiet >= 1600)
                sink.accept(name, participant, archive, start, Arrays.copyOf(audio, size), false);
            if (size > 0) Arrays.fill(audio, 0, size, (short) 0);
            size = quiet = 0;
            nextPreview = 24000;
        }
    }
}
