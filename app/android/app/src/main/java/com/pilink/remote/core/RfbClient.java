package com.pilink.remote.core;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.zip.DataFormatException;
import java.util.zip.Inflater;

/** Minimal VNC (RFB 3.3-3.8) client: no-auth security, 32-bit pixels, ZRLE + CopyRect + Raw + DesktopSize. */
public final class RfbClient {
    public interface Listener {
        void onResize(int width, int height);
        void onUpdate(int x, int y, int w, int h);
    }

    private static final int ENC_RAW = 0, ENC_COPYRECT = 1, ENC_ZRLE = 16, ENC_DESKTOP_SIZE = -223;
    private final Inflater inflater = new Inflater(); // one zlib stream for the whole connection
    private byte[] zbuf = new byte[0], ubuf = new byte[65536];
    private int upos, ulen;

    private final DataInputStream in;
    private final DataOutputStream out;
    public volatile int width, height;
    public volatile int[] pixels = new int[0];
    public String name = "";
    private byte[] row = new byte[0];

    public RfbClient(InputStream in, OutputStream out) {
        this.in = new DataInputStream(in);
        // Buffered so each message leaves as one link frame on flush().
        this.out = new DataOutputStream(new java.io.BufferedOutputStream(out, 16384));
    }

    public void handshake() throws IOException {
        byte[] ver = new byte[12];
        in.readFully(ver);
        String v = new String(ver, StandardCharsets.US_ASCII);
        if (!v.startsWith("RFB ")) throw new IOException("Not a VNC server: " + v.trim());
        int minor = Integer.parseInt(v.substring(8, 11));
        if (minor >= 8) minor = 8; else if (minor >= 7) minor = 7; else minor = 3;
        out.write(("RFB 003.00" + minor + "\n").getBytes(StandardCharsets.US_ASCII));
        out.flush();

        if (minor == 3) {
            int type = in.readInt();
            if (type == 0) throw new IOException("VNC refused: " + readString());
            if (type != 1) throw new IOException("VNC server asks for a password (security type " + type + ")");
        } else {
            int n = in.readUnsignedByte();
            if (n == 0) throw new IOException("VNC refused: " + readString());
            boolean none = false;
            for (int i = 0; i < n; i++) if (in.readUnsignedByte() == 1) none = true;
            if (!none) throw new IOException("VNC server asks for a password");
            out.writeByte(1);
            out.flush();
            if (minor == 8 && in.readInt() != 0) throw new IOException("VNC refused: " + readString());
        }

        out.writeByte(1); // ClientInit: shared
        out.flush();
        int w = in.readUnsignedShort(), h = in.readUnsignedShort();
        in.skipBytes(16); // server pixel format, replaced below
        name = readString();
        resize(w, h);

        synchronized (out) {
            // SetPixelFormat: 32 bpp, depth 24, little endian, true colour, R<<16 G<<8 B -> bytes B,G,R,X
            out.writeByte(0);
            out.write(new byte[3]);
            out.write(new byte[] {32, 24, 0, 1, 0, (byte) 255, 0, (byte) 255, 0, (byte) 255, 16, 8, 0, 0, 0, 0});
            // SetEncodings
            out.writeByte(2);
            out.writeByte(0);
            out.writeShort(4);
            out.writeInt(ENC_ZRLE);
            out.writeInt(ENC_COPYRECT);
            out.writeInt(ENC_RAW);
            out.writeInt(ENC_DESKTOP_SIZE);
            out.flush();
        }
        requestUpdate(false);
    }

    private String readString() throws IOException {
        int len = in.readInt();
        byte[] b = new byte[len];
        in.readFully(b);
        return new String(b, StandardCharsets.UTF_8);
    }

    private void resize(int w, int h) {
        width = w;
        height = h;
        pixels = new int[w * h];
    }

    /** Reads server messages until the stream fails. */
    public void run(Listener l) throws IOException {
        l.onResize(width, height);
        while (true) {
            int type = in.readUnsignedByte();
            switch (type) {
                case 0: {
                    long t1 = System.nanoTime();
                    long area = readUpdate(l);
                    long t2 = System.nanoTime();
                    if (area > 100_000 || ++stat % 100 == 0) {
                        System.out.println("PiLink-stats update " + area + " px, wait " + (t1 - requested) / 1_000_000
                                + " ms, read+decode " + (t2 - t1) / 1_000_000 + " ms");
                    }
                    requestUpdate(true);
                    break;
                }
                case 1: in.skipBytes(3); in.skipBytes(in.readUnsignedShort() * 6); break; // colour map
                case 2: break; // bell
                case 3: in.skipBytes(3); in.skipBytes(in.readInt()); break; // clipboard
                default: throw new IOException("Unknown VNC message " + type);
            }
        }
    }

    private long requested;
    private int stat;

    private long readUpdate(Listener l) throws IOException {
        long area = 0;
        in.skipBytes(1);
        int rects = in.readUnsignedShort();
        for (int r = 0; r < rects; r++) {
            int x = in.readUnsignedShort(), y = in.readUnsignedShort();
            int w = in.readUnsignedShort(), h = in.readUnsignedShort();
            int enc = in.readInt();
            area += (long) w * h;
            if (enc == ENC_RAW) {
                readRaw(x, y, w, h);
            } else if (enc == ENC_ZRLE) {
                readZrle(x, y, w, h);
            } else if (enc == ENC_COPYRECT) {
                copyRect(in.readUnsignedShort(), in.readUnsignedShort(), x, y, w, h);
            } else if (enc == ENC_DESKTOP_SIZE) {
                resize(w, h);
                l.onResize(w, h);
                continue;
            } else {
                throw new IOException("Unsupported VNC encoding " + enc);
            }
            l.onUpdate(x, y, w, h);
        }
        return area;
    }

    private void readRaw(int x, int y, int w, int h) throws IOException {
        if (row.length < w * 4) row = new byte[w * 4];
        int[] px = pixels;
        int stride = width;
        for (int j = 0; j < h; j++) {
            in.readFully(row, 0, w * 4);
            int o = (y + j) * stride + x;
            for (int i = 0, b = 0; i < w; i++, b += 4) {
                px[o + i] = 0xFF000000 | (row[b + 2] & 0xFF) << 16 | (row[b + 1] & 0xFF) << 8 | (row[b] & 0xFF);
            }
        }
    }

    // ---- ZRLE (RFC 6143 7.7.6): zlib data holding 64x64 tiles of 3-byte pixels (B, G, R)

    private void readZrle(int x, int y, int w, int h) throws IOException {
        int n = in.readInt();
        if (zbuf.length < n) zbuf = new byte[n];
        in.readFully(zbuf, 0, n);
        inflater.setInput(zbuf, 0, n);
        upos = ulen = 0;
        try {
            while (true) {
                if (ulen == ubuf.length) ubuf = Arrays.copyOf(ubuf, ubuf.length * 2);
                int k = inflater.inflate(ubuf, ulen, ubuf.length - ulen);
                if (k == 0) break; // the server flushes at the end of each rectangle
                ulen += k;
            }
        } catch (DataFormatException e) {
            throw new IOException("bad ZRLE data", e);
        }
        for (int ty = y; ty < y + h; ty += 64) {
            for (int tx = x; tx < x + w; tx += 64) {
                tile(tx, ty, Math.min(64, x + w - tx), Math.min(64, y + h - ty));
            }
        }
    }

    private int u8() throws IOException {
        if (upos >= ulen) throw new IOException("short ZRLE data");
        return ubuf[upos++] & 0xFF;
    }

    private int cpixel() throws IOException {
        int b = u8(), g = u8(), r = u8();
        return 0xFF000000 | r << 16 | g << 8 | b;
    }

    private int[] palette(int n) throws IOException {
        int[] p = new int[n];
        for (int i = 0; i < n; i++) p[i] = cpixel();
        return p;
    }

    private int runLength() throws IOException {
        int r = 1, b;
        do { b = u8(); r += b; } while (b == 255);
        return r;
    }

    private void tile(int tx, int ty, int tw, int th) throws IOException {
        int[] px = pixels;
        int stride = width;
        int sub = u8();
        if (sub == 0) {
            for (int j = 0; j < th; j++) for (int i = 0; i < tw; i++) px[(ty + j) * stride + tx + i] = cpixel();
        } else if (sub == 1) {
            int c = cpixel();
            for (int j = 0; j < th; j++) Arrays.fill(px, (ty + j) * stride + tx, (ty + j) * stride + tx + tw, c);
        } else if (sub <= 16) {
            int[] pal = palette(sub);
            int bits = sub == 2 ? 1 : sub <= 4 ? 2 : 4, mask = (1 << bits) - 1;
            for (int j = 0; j < th; j++) {
                int b = 0, left = 0; // each row starts on a new byte
                for (int i = 0; i < tw; i++) {
                    if (left == 0) { b = u8(); left = 8; }
                    left -= bits;
                    px[(ty + j) * stride + tx + i] = pal[(b >> left) & mask];
                }
            }
        } else if (sub == 128 || sub >= 130) {
            int[] pal = sub == 128 ? null : palette(sub - 128);
            int total = tw * th;
            for (int i = 0; i < total; ) {
                int c, run;
                if (pal == null) {
                    c = cpixel();
                    run = runLength();
                } else {
                    int idx = u8();
                    c = pal[idx & 127];
                    run = (idx & 128) != 0 ? runLength() : 1;
                }
                if (i + run > total) throw new IOException("ZRLE run past the tile");
                for (; run > 0; run--, i++) px[(ty + i / tw) * stride + tx + i % tw] = c;
            }
        } else {
            throw new IOException("bad ZRLE subencoding " + sub);
        }
    }

    private void copyRect(int sx, int sy, int x, int y, int w, int h) {
        int[] px = pixels;
        int stride = width;
        if (sy < y) {
            for (int j = h - 1; j >= 0; j--) System.arraycopy(px, (sy + j) * stride + sx, px, (y + j) * stride + x, w);
        } else {
            for (int j = 0; j < h; j++) System.arraycopy(px, (sy + j) * stride + sx, px, (y + j) * stride + x, w);
        }
    }

    public void requestUpdate(boolean incremental) throws IOException {
        requested = System.nanoTime();
        synchronized (out) {
            out.writeByte(3);
            out.writeByte(incremental ? 1 : 0);
            out.writeShort(0);
            out.writeShort(0);
            out.writeShort(width);
            out.writeShort(height);
            out.flush();
        }
    }

    /** mask bits: 1 left, 2 middle, 4 right, 8 wheel up, 16 wheel down. */
    public void pointer(int mask, int x, int y) throws IOException {
        synchronized (out) {
            out.writeByte(5);
            out.writeByte(mask);
            out.writeShort(Math.max(0, Math.min(x, width - 1)));
            out.writeShort(Math.max(0, Math.min(y, height - 1)));
            out.flush();
        }
    }

    public void key(int keysym, boolean down) throws IOException {
        synchronized (out) {
            out.writeByte(4);
            out.writeByte(down ? 1 : 0);
            out.writeShort(0);
            out.writeInt(keysym);
            out.flush();
        }
    }
}
