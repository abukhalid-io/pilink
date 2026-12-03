package com.pilink.pilink;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;

import com.pilink.remote.core.Link;

import java.io.IOException;

/** Sends the tablet microphone (PCM s16le, 48 kHz, mono) to the Pi, where it shows up as an input device. */
final class MicStreamer implements Link.Channel {
    private static final int RATE = 48000;
    private final AudioPlayer.Ended ended;
    private volatile boolean running;

    MicStreamer(AudioPlayer.Ended ended) { this.ended = ended; }

    @SuppressLint("MissingPermission") // checked by MainActivity before start()
    void start(Link link) throws IOException {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        // VOICE_COMMUNICATION turns on echo cancellation, which helps while the Pi's sound plays here.
        AudioRecord rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, 3840 * 2));
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
            rec.release();
            throw new IOException("microphone is not available");
        }
        link.open(Link.CH_MIC, "mic", this);
        rec.startRecording();
        running = true;
        new Thread(() -> {
            byte[] buf = new byte[1920]; // 20 ms
            try {
                while (running) {
                    int n = rec.read(buf, 0, buf.length);
                    if (n > 0) link.send(Link.DATA, Link.CH_MIC, buf, 0, n);
                }
            } catch (IOException e) {
                running = false;
            }
            rec.stop();
            rec.release();
        }, "pilink-mic").start();
    }

    void stop(Link link) {
        running = false;
        if (link != null) link.close(Link.CH_MIC);
    }

    @Override public void onData(byte[] b, int off, int len) {}

    @Override public void onClosed(String reason) {
        running = false;
        ended.onEnded(reason);
    }
}
