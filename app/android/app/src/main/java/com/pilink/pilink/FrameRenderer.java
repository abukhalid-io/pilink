package com.pilink.pilink;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.Surface;

import com.pilink.remote.core.RfbClient;

import io.flutter.view.TextureRegistry;

/** Draws the VNC framebuffer into a Flutter texture, coalescing updates on its own thread. */
final class FrameRenderer implements RfbClient.Listener {
    interface SizeListener { void onSize(int w, int h); }

    private final TextureRegistry.SurfaceProducer producer;
    private final SizeListener sizeListener;
    private final HandlerThread thread = new HandlerThread("pilink-render");
    private final Handler handler;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Rect dirty = new Rect();
    private volatile RfbClient rfb;
    private Bitmap bmp;
    private boolean scheduled;
    private int draws;

    FrameRenderer(TextureRegistry.SurfaceProducer producer, SizeListener sizeListener) {
        this.producer = producer;
        this.sizeListener = sizeListener;
        thread.start();
        handler = new Handler(thread.getLooper());
        producer.setCallback(new TextureRegistry.SurfaceProducer.Callback() {
            @Override public void onSurfaceAvailable() {
                handler.post(() -> { markAllDirty(); draw(); });
            }
        });
    }

    long textureId() { return producer.id(); }

    void attach(RfbClient client) { rfb = client; }

    void release() {
        thread.quitSafely();
        producer.release();
    }

    @Override public void onResize(int w, int h) {
        handler.post(() -> {
            bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            producer.setSize(w, h);
            markAllDirty();
            draw();
        });
        sizeListener.onSize(w, h);
    }

    @Override public void onUpdate(int x, int y, int w, int h) {
        synchronized (dirty) {
            dirty.union(x, y, x + w, y + h);
            if (scheduled) return;
            scheduled = true;
        }
        handler.post(this::draw);
    }

    private void markAllDirty() {
        if (bmp != null) synchronized (dirty) { dirty.set(0, 0, bmp.getWidth(), bmp.getHeight()); }
    }

    private void draw() {
        Rect d = new Rect();
        synchronized (dirty) {
            scheduled = false;
            d.set(dirty);
            dirty.setEmpty();
        }
        RfbClient r = rfb;
        Bitmap b = bmp;
        if (r == null || b == null) return;
        int[] px = r.pixels;
        if (px.length != b.getWidth() * b.getHeight()) return; // a resize is on its way
        if (!d.isEmpty() && d.intersect(0, 0, b.getWidth(), b.getHeight())) {
            b.setPixels(px, d.top * b.getWidth() + d.left, b.getWidth(), d.left, d.top, d.width(), d.height());
        }
        Surface s = producer.getSurface();
        if (draws++ < 5) android.util.Log.i("PiLink", "draw " + d + " bmp " + b.getWidth() + "x" + b.getHeight()
                + " px0=" + Integer.toHexString(px[px.length / 2]) + " surface " + (s == null ? "null" : s.isValid()));
        if (s == null || !s.isValid()) return;
        Canvas c;
        try {
            c = s.lockHardwareCanvas();
        } catch (RuntimeException e) {
            return; // surface went away (app in background); redrawn when it is available again
        }
        c.drawBitmap(b, 0, 0, null);
        s.unlockCanvasAndPost(c);
        main.post(producer::scheduleFrame); // must run on the main thread
    }
}
