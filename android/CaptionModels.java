package space.plainlist.flow;

import ai.onnxruntime.*;
import java.io.*;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;

/** One background worker owns all ORT sessions. Neither audio nor text enters the model cache. */
final class CaptionModels implements AutoCloseable {
    interface Assets { InputStream open(String name) throws IOException; }

    private final Assets assets;
    private final File cache;
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final CaptionSpeech speech = new CaptionSpeech();
    private final String[] tokens = new String[25055];
    private final float[] mean = new float[560], scale = new float[560];
    private OrtSession voice;
    private Translator translation;

    CaptionModels(Assets assets, File cache) {
        this.assets = assets;
        this.cache = cache;
    }

    private DataInputStream vocabulary(String name) throws IOException {
        return new DataInputStream(new BufferedInputStream(assets.open(name + ".bin")));
    }

    private static String readWord(DataInputStream data) throws IOException {
        byte[] bytes = new byte[data.readUnsignedShort()];
        data.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private OrtSession model(DataInputStream data) throws IOException, OrtException {
        // Model filenames contain the build-verified digest. Extract lazily to a
        // private, evictable cache to avoid a 230 MiB Java heap allocation.
        String name = readWord(data);
        int size = data.readInt();
        File ready = new File(cache, name);
        if (ready.length() != size) {
            if (!cache.isDirectory() && !cache.mkdirs()) throw new IOException("Model cache unavailable");
            File part = File.createTempFile("load", ".part", cache);
            try {
                try (InputStream in = assets.open(name); FileOutputStream out = new FileOutputStream(part)) {
                    byte[] chunk = new byte[65536];
                    for (int n; (n = in.read(chunk)) != -1;) out.write(chunk, 0, n);
                }
                if (part.length() != size || !part.renameTo(ready)) throw new IOException("Model extraction failed");
            } finally {
                if (part.exists()) part.delete();
            }
        }
        try (OrtSession.SessionOptions options = new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(2);
            options.setInterOpNumThreads(1);
            options.addConfigEntry("session.intra_op.allow_spinning", "0");
            options.setCPUArenaAllocator(false);
            return env.createSession(ready.getAbsolutePath(), options);
        }
    }

    void prepare() throws IOException, OrtException {
        if (voice != null) return;
        try (DataInputStream data = vocabulary("speech")) {
            voice = model(data);
            for (int i = 0; i < 560; i++) mean[i] = data.readFloat();
            for (int i = 0; i < 560; i++) scale[i] = data.readFloat();
            for (int i = 0; i < tokens.length; i++) tokens[i] = readWord(data);
        } catch (IOException | OrtException problem) {
            close();
            throw problem;
        }
    }

    String recognize(short[] pcm) throws IOException, OrtException {
        prepare();
        float[] frames = speech.features(pcm, mean, scale);
        int length = frames.length / 560;
        if (length < 4) return "";
        try (OnnxTensor x = OnnxTensor.createTensor(env, FloatBuffer.wrap(frames), new long[]{1, length, 560});
             OnnxTensor count = OnnxTensor.createTensor(env, new int[]{length});
             OnnxTensor lang = OnnxTensor.createTensor(env, new int[]{0});
             OnnxTensor norm = OnnxTensor.createTensor(env, new int[]{14})) {
            Map<String, OnnxTensor> input = new HashMap<>();
            input.put("x", x);
            input.put("x_length", count);
            input.put("language", lang);
            input.put("text_norm", norm);
            try (OrtSession.Result result = voice.run(input)) {
                FloatBuffer logits = ((OnnxTensor) result.get(0)).getFloatBuffer();
                StringBuilder text = new StringBuilder();
                int prev = -1;
                // First four predictions are language/emotion/event/ITN control codes.
                for (int i = tokens.length * 4; i + tokens.length <= logits.limit(); i += tokens.length) {
                    int best = 0;
                    float max = logits.get(i);
                    for (int j = 1; j < tokens.length; j++) {
                        float score = logits.get(i + j);
                        if (score > max) { max = score; best = j; }
                    }
                    if (best != 0 && best != prev) text.append(tokens[best]);
                    prev = best;
                }
                return text.toString().replaceAll("<\\|[^|]*\\|>", "").replace('▁', ' ').trim();
            }
        }
    }

    private static final Pattern HAN = Pattern.compile("[\u3400-\u9fff]");

    String translate(String text, String target) throws OrtException, IOException {
        boolean fromChinese = HAN.matcher(text).find();
        if (target.isEmpty() || (fromChinese && target.equals("zh")) || (!fromChinese && target.equals("en"))) return "";
        String direction = fromChinese ? "zh-en" : "en-zh";
        if (translation == null || !translation.direction.equals(direction)) {
            releaseTranslation();
            translation = new Translator(direction);
        }
        // A trailing correction often follows without punctuation in ASR.
        String[] units = fromChinese ? text.split("(?<=[\u3400-\u9fff，。！？])(?=(?:先别|请先不要|暂时不要|千万不要|切勿))") : new String[]{text};
        if (units.length > 12) throw new IOException("Too many translation units");
        StringBuilder parts = new StringBuilder();
        for (int i = 0; i < units.length; i++) {
            String unit = units[i].trim();
            if (i + 1 < units.length) unit = unit.replaceAll("[，,]$", "").replaceAll("([^。？！])$", "$1。");
            if (parts.length() > 0) parts.append(' ');
            parts.append(translation.translate(unit));
        }
        String answer = parts.toString();
        if (answer.isEmpty() || (fromChinese ? !answer.matches(".*[a-zA-Z].*") : !HAN.matcher(answer).find()))
            throw new IOException("Missing target language");
        return answer;
    }

    void releaseTranslation() {
        if (translation != null) translation.close();
        translation = null;
    }

    @Override public void close() {
        releaseTranslation();
        closeModel(voice);
        voice = null;
    }

    private static void closeModel(OrtSession session) {
        if (session != null) try { session.close(); } catch (OrtException ignored) {}
    }

    /** OPUS-MT unigram segmentation and greedy Marian decoding with cached K/V. */
    private final class Translator implements AutoCloseable {
        final String direction;
        private OrtSession encoder, decoder;
        private final String[] words = new String[65001];
        private final float[] scores = new float[65001];
        private final Map<String, Integer> index = new HashMap<>(88000);
        private int maxWord;
        private final List<String> cacheKeys = new ArrayList<>();

        Translator(String direction) throws IOException, OrtException {
            this.direction = direction;
            try (DataInputStream data = vocabulary(direction)) {
                encoder = model(data);
                decoder = model(data);
                for (int i = 0; i < words.length; i++) {
                    words[i] = readWord(data);
                    scores[i] = data.readFloat();
                    if (i > 1 && i < 65000 && scores[i] > -100) {
                        maxWord = Math.max(maxWord, words[i].length());
                        index.put(words[i], i);
                    }
                }
                for (String name : decoder.getInputNames())
                    if (name.startsWith("past_key_values.")) cacheKeys.add(name.substring(16));
            } catch (IOException | OrtException e) {
                close();
                throw e;
            }
        }

        private long[] encode(String text) throws IOException {
            String input = "▁" + Normalizer.normalize(text.trim(), Normalizer.Form.NFKC).replaceAll("\\s+", "▁");
            int n = input.length();
            if (n > 768) throw new IOException("Translation too long");
            float[] best = new float[n + 1];
            Arrays.fill(best, Float.NEGATIVE_INFINITY);
            best[0] = 0;
            int[] from = new int[n + 1], ids = new int[n + 1];
            for (int i = 0; i < n; i++) {
                if (best[i] == Float.NEGATIVE_INFINITY) continue;
                int next = input.offsetByCodePoints(i, 1);
                for (int j = next; j <= Math.min(n, i + maxWord); j++) {
                    Integer id = index.get(input.substring(i, j));
                    if (id == null && j != next) continue;
                    float score = best[i] + (id == null ? -50 : scores[id]);
                    if (score > best[j]) {
                        best[j] = score;
                        ids[j] = id == null ? 1 : id;
                        from[j] = i;
                    }
                }
            }
            int count = 0;
            for (int i = n; i > 0; i = from[i]) count++;
            if (count > 510) throw new IOException("Translation too long");
            long[] result = new long[count + 1]; // </s> = 0
            for (int i = n; i > 0; i = from[i]) result[--count] = ids[i];
            return result;
        }

        String translate(String text) throws OrtException, IOException {
            long[] ids = encode(text);
            long[] mask = new long[ids.length];
            Arrays.fill(mask, 1L);
            Map<String, OnnxTensor> inputs = new HashMap<>();
            try (OnnxTensor source = OnnxTensor.createTensor(env, new long[][]{ids});
                 OnnxTensor attention = OnnxTensor.createTensor(env, new long[][]{mask});
                 OnnxTensor empty = OnnxTensor.createTensor(env, FloatBuffer.allocate(0), new long[]{1, 8, 0, 64});
                 OnnxTensor start = OnnxTensor.createTensor(env, new boolean[]{false});
                 OnnxTensor more = OnnxTensor.createTensor(env, new boolean[]{true})) {
                inputs.put("input_ids", source);
                inputs.put("attention_mask", attention);
                try (OrtSession.Result encoded = encoder.run(inputs)) {
                    inputs.clear();
                    inputs.put("encoder_attention_mask", attention);
                    inputs.put("encoder_hidden_states", (OnnxTensor) encoded.get(0));
                    inputs.put("use_cache_branch", start);
                    for (String key : cacheKeys) inputs.put("past_key_values." + key, empty);
                    int token = 65000;
                    StringBuilder out = new StringBuilder();
                    OrtSession.Result first = null, previous = null;
                    try {
                        for (int i = 0; i < Math.min(160, ids.length * 4 + 12); i++) {
                            try (OnnxTensor word = OnnxTensor.createTensor(env, new long[][]{{token}})) {
                                inputs.put("input_ids", word);
                                OrtSession.Result step = decoder.run(inputs);
                                if (first == null) first = step;
                                if (previous != null && previous != first) previous.close();
                                previous = step;
                                FloatBuffer logits = ((OnnxTensor) step.get("logits").get()).getFloatBuffer();
                                token = 0;
                                float max = logits.get(0);
                                for (int j = 2; j < 65000; j++) {
                                    float value = logits.get(j);
                                    if (value > max) { token = j; max = value; }
                                }
                                if (token == 0) return out.toString().replace('▁', ' ').trim();
                                out.append(words[token]);
                                inputs.put("use_cache_branch", more);
                                for (String key : cacheKeys) {
                                    // Later cached branches return empty encoder K/V.
                                    if (i != 0 && key.contains(".encoder.")) continue;
                                    inputs.put("past_key_values." + key, (OnnxTensor) step.get("present." + key).get());
                                }
                            }
                        }
                        throw new IOException("Translation did not finish");
                    } finally {
                        if (first != null) first.close();
                        if (previous != null && previous != first) previous.close();
                    }
                }
            }
        }

        @Override public void close() { closeModel(encoder); closeModel(decoder); }
    }
}
