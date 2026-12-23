package space.plainlist.flow;

import android.media.*;
import android.os.Build;

/** Owns focus and the communication route during one meeting. All calls are on main. */
final class MeetingAudio {
    private final MainActivity a;
    private final AudioManager audio;
    private final AudioFocusRequest focus;
    private final AudioDeviceCallback devices;
    private final boolean wasSpeaker;
    private int preferred = -1, external = -1;
    private boolean speaker, focused, lostRoute, ownsMode, closed;

    MeetingAudio(MainActivity a, boolean speaker) {
        this.a = a;
        this.speaker = speaker;
        audio = a.getSystemService(AudioManager.class);
        wasSpeaker = audio.isSpeakerphoneOn();
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setOnAudioFocusChangeListener(this::focusChanged, a.handler).build();
        devices = new AudioDeviceCallback() {
            @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added) { refreshRoute(); }
            @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) {
                if (closed) return;
                for (AudioDeviceInfo device : removed) {
                    if (device.getId() == external) {
                        preferred = external = -1;
                        pauseRoute();
                        return;
                    }
                }
                refreshRoute();
            }
        };
    }

    void start() {
        a.setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        audio.registerAudioDeviceCallback(devices, a.handler);
        restore();
    }

    private Meeting owner() {
        Meeting meeting = a.meeting;
        return !closed && meeting != null && meeting.audio == this ? meeting : null;
    }

    private void syncAudio() {
        Meeting meeting = owner();
        if (meeting == null) return;
        boolean available = focused && !lostRoute;
        if (!available) meeting.cancelPendingMic();
        meeting.media.setAudioAvailable(available);
    }

    private void focusChanged(int state) {
        if (closed) return;
        boolean wasFocused = focused;
        focused = state == AudioManager.AUDIOFOCUS_GAIN;
        if (!focused) {
            syncAudio();
            if (wasFocused) a.toast("音频已暂停，恢复收听后请手动开麦");
            return;
        }
        // Recover playout only. Neither route nor focus changes can open a microphone.
        refreshRoute();
    }

    private void restore() {
        if (closed) return;
        if (!focused) focused = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        if (!focused) {
            syncAudio();
            a.toast("暂时无法使用音频，稍后可在「音频」中恢复收听");
            return;
        }
        if (!ownsMode) {
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            ownsMode = true;
        }
        lostRoute = false;
        refreshRoute();
    }

    boolean allowMic() {
        if (closed) return false;
        if (focused && !lostRoute) return true;
        a.toast("请先在「音频」中恢复收听");
        return false;
    }

    private void pauseRoute() {
        if (lostRoute) return;
        lostRoute = true;
        syncAudio();
        a.toast("音频设备已断开，请在「音频」中选择输出");
    }

    private static String name(AudioDeviceInfo d) {
        switch (d.getType()) {
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: return "扬声器";
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE: return "听筒";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
            case AudioDeviceInfo.TYPE_BLE_HEADSET: return "蓝牙耳机";
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
            case AudioDeviceInfo.TYPE_WIRED_HEADSET: return "有线耳机";
            case AudioDeviceInfo.TYPE_USB_HEADSET: return "USB 耳机";
            default: return "外接音频设备";
        }
    }

    private static boolean external(AudioDeviceInfo d) {
        return d.getType() != AudioDeviceInfo.TYPE_BUILTIN_SPEAKER &&
            d.getType() != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
    }

    private void refreshRoute() {
        if (closed || !focused || lostRoute) return;
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo target = null;
            int fallback = speaker ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
            boolean stillPresent = external == -1;
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                if (device.getId() == external) stillPresent = true;
                if (preferred >= 0) {
                    if (device.getId() == preferred) target = device;
                } else if (target == null || external(device) ||
                        (!external(target) && device.getType() == fallback)) {
                    target = device;
                }
            }
            // A removal and an addition callback may arrive in either order.
            if (!stillPresent || target == null) { pauseRoute(); return; }
            try {
                if (!audio.setCommunicationDevice(target)) { pauseRoute(); return; }
            } catch (IllegalArgumentException | SecurityException unavailable) {
                pauseRoute();
                return;
            }
            external = external(target) ? target.getId() : -1;
        } else {
            // API 29–30 provide no communication device picker. Observe the
            // active wired or SCO route to catch unplug before enabling speaker.
            int active = -1;
            boolean sco = audio.isBluetoothScoOn();
            for (AudioDeviceInfo device : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int type = device.getType();
                if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                        type == AudioDeviceInfo.TYPE_USB_HEADSET || (sco && type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO)) {
                    active = device.getId();
                    break;
                }
            }
            if (external != -1 && active == -1) { external = -1; pauseRoute(); return; }
            external = active;
            audio.setSpeakerphoneOn(speaker && active == -1 && !sco);
        }
        syncAudio();
    }

    private void select(int device) {
        preferred = device;
        external = -1;
        restore();
    }

    void show() {
        UI.Sheet sheet = a.sheet("音频输出");
        if (lostRoute || !focused) {
            sheet.option("恢复收听", "麦克风将保持关闭", () -> select(-1));
        }
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo current = audio.getCommunicationDevice();
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                boolean active = focused && !lostRoute && current != null && device.getId() == current.getId();
                sheet.option(name(device), active ? "使用中" : null, () -> select(device.getId()));
            }
            sheet.option("自动选择", "优先使用耳机", () -> select(-1));
        } else {
            sheet.option("扬声器", null, () -> { speaker = true; select(-1); });
            sheet.option("听筒或耳机", null, () -> { speaker = false; select(-1); });
        }
        sheet.show();
    }

    void close() {
        if (closed) return;
        closed = true;
        audio.unregisterAudioDeviceCallback(devices);
        if (ownsMode) {
            if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice();
            else audio.setSpeakerphoneOn(wasSpeaker);
            audio.setMode(AudioManager.MODE_NORMAL);
        }
        audio.abandonAudioFocusRequest(focus);
        a.setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
    }
}
