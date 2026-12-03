package com.pilink.pilink;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

import com.pilink.remote.core.Link;

import java.io.IOException;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Plays the Pi's sound (PCM s16le, 48 kHz, stereo) on the tablet speaker. */
final class AudioPlayer implements Link.Channel {
    interface Ended { void onEnded(String reason); }

    private static final int RATE = 48000;
    // ~240 ms of audio at most; older chunks are dropped so the sound stays close to the screen.
    private final ArrayBlockingQueue<byte[]> queue = new ArrayBlockingQueue<>(12);
    private final Ended ended;
    private volatile boolean running;
    private AudioTrack track;

    AudioPlayer(Ended ended) { this.ended = ended; }

    void start(Link link) throws IOException {
        int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT);
        track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setSampleRate(RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(Math.max(min * 2, 3840 * 4))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();
        track.play();
        running = true;
        AudioTrack t = track;
        new Thread(() -> {
            while (running) {
                try {
                    byte[] b = queue.poll(200, TimeUnit.MILLISECONDS);
                    if (b != null) t.write(b, 0, b.length);
                } catch (InterruptedException e) {
                    break;
                }
            }
            t.release();
        }, "pilink-audio").start();
        link.open(Link.CH_AUDIO, "audio", this);
    }

    void stop(Link link) {
        if (link != null) link.close(Link.CH_AUDIO);
        running = false;
        queue.clear();
    }

    @Override public void onData(byte[] b, int off, int len) {
        byte[] copy = new byte[len];
        System.arraycopy(b, off, copy, 0, len);
        if (!queue.offer(copy)) {
            queue.poll();
            queue.offer(copy);
        }
    }

    @Override public void onClosed(String reason) {
        running = false;
        ended.onEnded(reason);
    }
}
