package com.pilink.remote.core;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * The link to the Pi (USB accessory or a network socket), shared by several channels.
 * Over the network the first frame is HELLO carrying the PIN.
 * Frame: type u8, channel u8, length u16 big-endian, payload. Same as pi/pilinkd.py.
 */
public final class Link {
    public static final int OPEN = 1, DATA = 2, CLOSE = 3, ERROR = 4, HELLO = 5;
    public static final int CH_VNC = 1, CH_AUDIO = 2, CH_MIC = 3, CH_SENSORS = 4, CH_CAMERA = 5, CH_INTERNET = 6, CH_DEVICE = 7;
    private static final int MAX_PAYLOAD = 16000;

    public interface Channel {
        /** Called on the link's reader thread; must not block for long. */
        void onData(byte[] b, int off, int len);
        void onClosed(String reason);
    }

    /** Message of the IOException that ends a link when the Pi's daemon restarted. */
    public static final String RESTARTED = "PiLink on the Pi restarted";

    public interface LostListener { void onLost(String reason); }

    private final DataInputStream in;
    private final OutputStream out;
    private final Map<Integer, Channel> channels = new ConcurrentHashMap<>();

    public Link(InputStream rawIn, OutputStream rawOut) {
        // Android accessory reads must use a buffer of at least 16 KiB.
        in = new DataInputStream(new java.io.BufferedInputStream(rawIn, 16384));
        out = rawOut;
    }

    private volatile boolean alive = true;

    /** False once the link itself is gone (as opposed to a single channel being closed). */
    public boolean isAlive() { return alive; }

    private volatile byte[] syncFrame;
    private volatile boolean synced;

    /** True once the Pi answered the sync of {@link #startSynced} (always true after {@link #start}). */
    public boolean isSynced() { return synced; }

    public void start(LostListener lost) {
        synced = true;
        startReader(lost);
    }

    /**
     * For USB: the cable may still hold bytes of an earlier session, and the Pi may still have
     * channels open from an earlier app. Asks the Pi to start over (HELLO "sync:<nonce>") and
     * ignores everything until the Pi's echo, so frames are read from a clean boundary.
     */
    public void startSynced(LostListener lost) throws IOException {
        byte[] p = ("sync:" + Long.toHexString(System.nanoTime() ^ new java.util.Random().nextLong()))
                .getBytes(StandardCharsets.US_ASCII);
        byte[] f = new byte[4 + p.length];
        f[0] = HELLO;
        f[3] = (byte) p.length;
        System.arraycopy(p, 0, f, 4, p.length);
        syncFrame = f;
        startReader(lost);
        send(HELLO, 0, p, 0, p.length);
    }

    private void skipToSync() throws IOException {
        byte[] want = syncFrame;
        byte[] win = new byte[want.length];
        int n = 0;
        while (true) {
            int b = in.read();
            if (b < 0) throw new IOException("link closed");
            if (n == win.length) {
                System.arraycopy(win, 1, win, 0, n - 1);
                n--;
            }
            win[n++] = (byte) b;
            if (n == win.length && java.util.Arrays.equals(win, want)) return;
        }
    }

    private void startReader(LostListener lost) {
        Thread t = new Thread(() -> {
            String reason;
            try {
                if (!synced) {
                    skipToSync();
                    synced = true;
                }
                readLoop();
                reason = "link closed";
            } catch (IOException e) {
                reason = e.getMessage() == null ? "link closed" : e.getMessage();
            }
            alive = false;
            for (Integer ch : channels.keySet()) {
                Channel c = channels.remove(ch);
                if (c != null) c.onClosed(reason);
            }
            if (lost != null) lost.onLost(reason);
        }, "pilink-link");
        t.setDaemon(true);
        t.start();
    }

    private void readLoop() throws IOException {
        byte[] buf = new byte[65535];
        while (true) {
            int type = in.readUnsignedByte();
            int ch = in.readUnsignedByte();
            int len = in.readUnsignedShort();
            in.readFully(buf, 0, len);
            // An error on channel 0 is about the whole link (e.g. a wrong network PIN).
            if (ch == 0 && type == ERROR) throw new IOException(new String(buf, 0, len, StandardCharsets.UTF_8));
            // The Pi started a new session (pilinkd restarted): this one is over.
            if (ch == 0 && type == HELLO && len == 5 && new String(buf, 0, 5, StandardCharsets.US_ASCII).equals("reset")) {
                throw new IOException(RESTARTED);
            }
            Channel c = channels.get(ch);
            if (c == null) continue;
            if (type == DATA) {
                c.onData(buf, 0, len);
            } else if (type == CLOSE || type == ERROR) {
                channels.remove(ch, c);
                c.onClosed(type == ERROR ? new String(buf, 0, len, StandardCharsets.UTF_8) : "closed by the Pi");
            }
        }
    }

    public void open(int ch, String service, Channel handler) throws IOException {
        channels.put(ch, handler);
        byte[] p = service.getBytes(StandardCharsets.UTF_8);
        send(OPEN, ch, p, 0, p.length);
    }

    public void close(int ch) {
        if (channels.remove(ch) == null) return;
        try { send(CLOSE, ch, new byte[0], 0, 0); } catch (IOException ignored) {}
    }

    public synchronized void send(int type, int ch, byte[] b, int off, int len) throws IOException {
        do {
            int n = Math.min(len, MAX_PAYLOAD);
            byte[] f = new byte[4 + n];
            f[0] = (byte) type;
            f[1] = (byte) ch;
            f[2] = (byte) (n >> 8);
            f[3] = (byte) n;
            System.arraycopy(b, off, f, 4, n);
            out.write(f); // one frame per write = one USB transfer
            out.flush();
            off += n;
            len -= n;
        } while (len > 0);
    }

    /** Everything written becomes DATA frames on the channel. */
    public OutputStream output(int ch) {
        return new OutputStream() {
            @Override public void write(int b) throws IOException { write(new byte[] {(byte) b}, 0, 1); }
            @Override public void write(byte[] b, int off, int len) throws IOException {
                if (len > 0) send(DATA, ch, b, off, len);
            }
        };
    }

    /** A channel read as a blocking InputStream (for the VNC client). */
    public static final class StreamChannel extends InputStream implements Channel {
        private static final byte[] END = new byte[0];
        private final LinkedBlockingQueue<byte[]> queue = new LinkedBlockingQueue<>();
        private byte[] cur = new byte[0];
        private int pos;
        private volatile String closedReason;

        @Override public void onData(byte[] b, int off, int len) {
            byte[] copy = new byte[len];
            System.arraycopy(b, off, copy, 0, len);
            queue.add(copy);
        }

        @Override public void onClosed(String reason) {
            closedReason = reason;
            queue.add(END);
        }

        private boolean fill() throws IOException {
            while (pos >= cur.length) {
                try {
                    cur = queue.take();
                } catch (InterruptedException e) {
                    throw new java.io.InterruptedIOException();
                }
                pos = 0;
                if (cur == END) {
                    queue.add(END);
                    throw new IOException(closedReason);
                }
            }
            return true;
        }

        @Override public int read() throws IOException {
            fill();
            return cur[pos++] & 0xFF;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (len == 0) return 0;
            fill();
            int n = Math.min(len, cur.length - pos);
            System.arraycopy(cur, pos, b, off, n);
            pos += n;
            return n;
        }
    }
}
