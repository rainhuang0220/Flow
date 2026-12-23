package space.plainlist.flow;

import android.app.Activity;
import android.util.Log;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;

/** Debug APK only. The fixture is 16kHz mono signed LE PCM in cache/fixture.pcm. */
public final class CaptionSmoke {
    public static void run(Activity activity) {
        new Thread(() -> {
            try (CaptionModels m = new CaptionModels(name -> activity.getAssets().open("captions/" + name),
                    new File(activity.getCacheDir(), "caption-models"))) {
                byte[] bytes = Files.readAllBytes(new File(activity.getCacheDir(), "fixture.pcm").toPath());
                short[] samples = new short[bytes.length / 2];
                ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples);
                String text = m.recognize(samples);
                if (text.isEmpty()) throw new AssertionError("Empty recognition");
                Log.i("CaptionSmoke", "ASR: " + text);
                Log.i("CaptionSmoke", "MT: " + m.translate(text, "auto"));
                Log.i("CaptionSmoke", "EN: " + m.translate("请大家明天早上九点参加会议。", "auto"));
                Log.i("CaptionSmoke", "PASS");
            } catch (Throwable failure) {
                Log.e("CaptionSmoke", "FAIL", failure);
            }
        }, "CaptionSmoke").start();
    }
}
