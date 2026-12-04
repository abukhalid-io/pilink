package com.pilink.pilink;

import android.annotation.SuppressLint;
import android.content.Context;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;

import androidx.annotation.NonNull;

import com.pilink.remote.core.Link;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Collections;

/**
 * Sends a tablet camera to the Pi as an H.264 stream (hardware encoder fed straight from the
 * camera). On the Pi, ffmpeg writes it to a v4l2loopback device, so apps there see a webcam.
 */
final class CameraStreamer implements Link.Channel {
    private final Context ctx;
    private final boolean front;
    private final AudioPlayer.Ended ended;
    private final HandlerThread thread = new HandlerThread("pilink-camera");
    private Handler handler;
    private volatile boolean running;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private MediaCodec codec;
    private Surface input;
    private final java.util.concurrent.CountDownLatch released = new java.util.concurrent.CountDownLatch(1);

    CameraStreamer(Context ctx, boolean front, AudioPlayer.Ended ended) {
        this.ctx = ctx;
        this.front = front;
        this.ended = ended;
    }

    /** displayDegrees: how far the screen is rotated (0/90/180/270), so the Pi gets an upright picture. */
    @SuppressLint("MissingPermission") // checked by MainActivity before start()
    void start(Link link, int displayDegrees) throws IOException {
        CameraManager cm = ctx.getSystemService(CameraManager.class);
        String id = null;
        CameraCharacteristics cc = null;
        try {
            for (String c : cm.getCameraIdList()) { // the wanted side, else any camera
                CameraCharacteristics ch = cm.getCameraCharacteristics(c);
                if (id == null || isFront(ch) == front) {
                    id = c;
                    cc = ch;
                }
                if (isFront(ch) == front) break;
            }
        } catch (CameraAccessException e) {
            throw new IOException("kamera tidak bisa dibuka: " + e.getMessage());
        }
        if (id == null) throw new IOException("perangkat ini tidak punya kamera");

        Size size = pickSize(cc.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP));
        Integer sensor = cc.get(CameraCharacteristics.SENSOR_ORIENTATION);
        int s = sensor == null ? 0 : sensor;
        int rotation = isFront(cc) ? (s + displayDegrees) % 360 : (s - displayDegrees + 360) % 360;

        MediaFormat fmt = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, size.getWidth(), size.getHeight());
        fmt.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        fmt.setInteger(MediaFormat.KEY_BIT_RATE, 2_500_000);
        fmt.setInteger(MediaFormat.KEY_FRAME_RATE, 30);
        fmt.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        input = codec.createInputSurface();
        codec.start();

        thread.start();
        handler = new Handler(thread.getLooper());
        running = true;
        new Thread(() -> drain(link), "pilink-camera-out").start(); // releases everything when it ends
        try {
            link.open(Link.CH_CAMERA, "camera:" + rotation, this);
            cm.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(@NonNull CameraDevice d) {
                    if (!running) { d.close(); return; }
                    camera = d;
                    startCapture();
                }
                @Override public void onDisconnected(@NonNull CameraDevice d) {
                    d.close();
                    fail("kamera dipakai aplikasi lain");
                }
                @Override public void onError(@NonNull CameraDevice d, int error) {
                    d.close();
                    fail("kamera error " + error);
                }
            }, handler);
        } catch (CameraAccessException | IOException | RuntimeException e) {
            stop(link);
            throw new IOException("kamera tidak bisa dibuka: " + e.getMessage());
        }
    }

    private static boolean isFront(CameraCharacteristics cc) {
        Integer f = cc.get(CameraCharacteristics.LENS_FACING);
        return f != null && f == CameraCharacteristics.LENS_FACING_FRONT;
    }

    /** 1280x720 when available, else the largest size that fits in it. */
    private static Size pickSize(StreamConfigurationMap map) {
        Size best = new Size(640, 480);
        if (map == null) return best;
        long bestArea = 0;
        for (Size z : map.getOutputSizes(MediaCodec.class)) {
            if (z.getWidth() == 1280 && z.getHeight() == 720) return z;
            long area = (long) z.getWidth() * z.getHeight();
            if (z.getWidth() <= 1280 && z.getHeight() <= 720 && area > bestArea) {
                best = z;
                bestArea = area;
            }
        }
        return best;
    }

    @SuppressWarnings("deprecation") // the list-of-surfaces form works on every Android version we support
    private void startCapture() {
        try {
            camera.createCaptureSession(Collections.singletonList(input), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(@NonNull CameraCaptureSession s) {
                    session = s;
                    if (!running) return;
                    try {
                        CaptureRequest.Builder b = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
                        b.addTarget(input);
                        s.setRepeatingRequest(b.build(), null, handler);
                    } catch (CameraAccessException | IllegalStateException e) {
                        fail("kamera berhenti: " + e.getMessage());
                    }
                }
                @Override public void onConfigureFailed(@NonNull CameraCaptureSession s) {
                    fail("kamera tidak mendukung mode ini");
                }
            }, handler);
        } catch (CameraAccessException | IllegalStateException e) {
            fail("kamera berhenti: " + e.getMessage());
        }
    }

    /** Sends encoder output; the stream settings (SPS/PPS) go again before every key frame so the Pi can (re)start decoding at any key frame. */
    private void drain(Link link) {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        byte[] buf = new byte[0], config = null;
        try {
            while (running) {
                int i = codec.dequeueOutputBuffer(info, 100_000);
                if (i < 0) continue;
                ByteBuffer b = codec.getOutputBuffer(i);
                if (info.size > 0 && b != null) {
                    if (buf.length < info.size) buf = new byte[info.size];
                    b.position(info.offset);
                    b.get(buf, 0, info.size);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                        config = java.util.Arrays.copyOf(buf, info.size);
                    } else {
                        if ((info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0 && config != null) {
                            link.send(Link.DATA, Link.CH_CAMERA, config, 0, config.length);
                        }
                        link.send(Link.DATA, Link.CH_CAMERA, buf, 0, info.size);
                    }
                }
                codec.releaseOutputBuffer(i, false);
            }
        } catch (IOException | IllegalStateException e) {
            if (running) fail("kamera berhenti: " + e.getMessage());
        }
        running = false;
        handler.post(this::release);
    }

    private void fail(String reason) {
        if (!running) return;
        running = false;
        ended.onEnded(reason);
    }

    /** Runs on the camera thread, after the encoder loop has stopped. */
    private void release() {
        if (session != null) { session.close(); session = null; }
        if (camera != null) { camera.close(); camera = null; }
        if (codec != null) {
            try { codec.stop(); } catch (IllegalStateException ignored) {}
            codec.release();
            codec = null;
        }
        if (input != null) { input.release(); input = null; }
        thread.quitSafely();
        released.countDown();
    }

    void stop(Link link) {
        running = false;
        if (link != null) link.close(Link.CH_CAMERA);
    }

    /**
     * Waits until the camera is really closed. This tablet cannot open the front and back camera
     * at once, so switching must wait for the old one.
     */
    void awaitReleased() {
        if (handler == null) return; // never started
        try {
            released.await(3, java.util.concurrent.TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    @Override public void onData(byte[] b, int off, int len) {}

    @Override public void onClosed(String reason) {
        fail(reason);
    }
}
