package space.plainlist.flow;

import java.util.*;

/** Plain JVM regression test, no Android, media server or microphone required. */
public final class CaptionGate {
    private static long now;
    private static final List<String> events = new ArrayList<>();
    private static final CaptionAudio audio = new CaptionAudio((name, pid, key, at, data, preview) -> {
        if (preview && key != null) throw new AssertionError("Preview cannot enter archive");
        if (!preview) events.add(pid + ":" + key + ":" + data[0] + ":" + data.length);
    }, () -> now);

    private static void send(String peer, int level, int frames) {
        byte[] pcm = new byte[480 * 2 * 2];
        for (int i = 0; i < pcm.length; i += 2) {
            pcm[i] = (byte) level;
            pcm[i + 1] = (byte) (level >> 8);
        }
        for (int i = 0; i < frames; i++) {
            audio.pcm(peer, pcm, 48000, 2);
            now += 10;
        }
    }

    private static void check(String... expected) {
        if (!events.equals(Arrays.asList(expected)))
            throw new AssertionError("got " + events + " expected " + Arrays.toString(expected));
        events.clear();
    }

    public static void main(String[] args) {
        audio.add("A", 100, "A");
        audio.add("B", 101, "B");
        audio.consent("rolling", Collections.singletonMap("A", 101L));
        send("A", 250, 80);
        send("B", 300, 80);
        audio.idle();
        check();

        audio.live(true);
        send("A", 200, 40);
        audio.consent("rolling", Collections.singletonMap("A", 100L));
        check("100:null:200:6400");
        send("A", 255, 40);
        send("B", 310, 40);
        audio.floor(100);
        check("100:rolling:255:6400", "101:null:310:6400");
        send("B", 300, 40);
        send("A", 400, 40);
        audio.floor(-1);
        check("100:rolling:400:6400");
        send("B", 310, 40);
        send("A", 410, 40);
        audio.floor(0);
        check();

        now += 9000;
        send("A", 350, 40);
        audio.consent("rolling", Collections.singletonMap("A", 100L));
        send("A", 500, 40);
        audio.live(false);
        check("100:null:350:6400", "100:rolling:500:6400");
        send("A", 830, 40);
        audio.remove("A");
        check("100:rolling:830:6400");
        audio.add("A", 100, "A");
        send("A", 459, 40);
        audio.reset();
        check();

        audio.add("A", 100, "A");
        audio.consent("next", Collections.singletonMap("A", 100L));
        send("A", 700, 40);
        now += 500;
        audio.idle();
        check("100:next:700:6400");
        send("A", 920, 40);
        audio.consent(null, Collections.emptyMap());
        check("100:next:920:6400");
        send("A", 580, 40);
        audio.reset();
        check();
        System.out.println("PASS consent, stream isolation, floor, resampling, expiry, rejoin and reset");
    }
}
