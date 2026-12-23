package space.plainlist.flow;

import java.util.Arrays;

/** Kaldi 25ms log-mel features with SenseVoice's 7-frame stacking and CMVN. */
final class CaptionSpeech {
    private final double[] window = new double[400], cos = new double[256], sin = new double[256];
    private final int[] reverse = new int[512], left = new int[256];
    private final double[] fraction = new double[256];

    private static double mel(double hz) { return 1127 * Math.log1p(hz / 700); }

    CaptionSpeech() {
        for (int i = 0; i < 512; i++) reverse[i] = Integer.reverse(i) >>> 23;
        for (int i = 0; i < 400; i++) window[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / 399);
        for (int i = 0; i < 256; i++) {
            cos[i] = Math.cos(i * Math.PI / 256);
            sin[i] = -Math.sin(i * Math.PI / 256);
            double pos = (mel(i * 16000.0 / 512) - mel(20)) * 81 / (mel(8000) - mel(20));
            left[i] = (int) Math.floor(pos);
            fraction[i] = pos - left[i];
        }
    }

    private void spectrum(short[] pcm, int offset, double[] re, double[] im) {
        Arrays.fill(re, 0);
        Arrays.fill(im, 0);
        double mean = 0;
        for (int i = offset; i < offset + 400; i++) mean += pcm[i];
        mean /= 400;
        double prev = pcm[offset] - mean;
        for (int i = 0; i < 400; i++) {
            double x = pcm[offset + i] - mean;
            re[reverse[i]] = (x - 0.97 * prev) * window[i];
            prev = x;
        }
        for (int step = 1; step < 512; step *= 2) {
            for (int start = 0; start < 512; start += 2 * step) {
                for (int j = 0; j < step; j++) {
                    int a = start + j, b = a + step, k = j * 256 / step;
                    double r = cos[k] * re[b] - sin[k] * im[b];
                    double v = sin[k] * re[b] + cos[k] * im[b];
                    re[b] = re[a] - r;
                    im[b] = im[a] - v;
                    re[a] += r;
                    im[a] += v;
                }
            }
        }
    }

    float[] features(short[] pcm, float[] mean, float[] scale) {
        int count = (pcm.length - 400) / 160 + 1;
        if (pcm.length < 400) return new float[0];
        float[] frames = new float[count * 80];
        double[] re = new double[512], im = new double[512], bins = new double[82];
        for (int i = 0; i < count; i++) {
            spectrum(pcm, i * 160, re, im);
            Arrays.fill(bins, 0);
            for (int k = 1; k < 256; k++) {
                double energy = re[k] * re[k] + im[k] * im[k];
                bins[left[k]] += energy * (1 - fraction[k]);
                bins[left[k] + 1] += energy * fraction[k];
            }
            for (int j = 0; j < 80; j++)
                frames[i * 80 + j] = (float) Math.log(Math.max(1.1920929e-7, bins[j + 1]));
        }
        float[] out = new float[(count + 5) / 6 * 560];
        for (int i = 0; 6 * i < count; i++) {
            for (int j = 0; j < 7; j++) {
                int frame = Math.max(0, Math.min(count - 1, 6 * i + j - 3));
                for (int k = 0; k < 80; k++) {
                    int n = 80 * j + k;
                    out[i * 560 + n] = (frames[frame * 80 + k] + mean[n]) * scale[n];
                }
            }
        }
        return out;
    }
}
