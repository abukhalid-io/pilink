package com.pilink.remote.core;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * The Pi uses this device's internet. The Pi sends each of its TCP connections and DNS queries
 * inside one channel (message: op u8, connection id u16, body; see pilinkd.InternetService) and
 * this class makes the real connection here.
 */
public final class InternetRelay implements Link.Channel {
    static final int CONNECT = 1, DATA = 2, EOF = 3, RESET = 4, DNS = 5;
    private static final int CHUNK = 16000 - 3;
    private static final byte[] END = new byte[0];

    private final Link link;
    private final int ch;
    private final List<InetAddress> dnsServers;
    private final Link.LostListener ended;
    private final Map<Integer, Conn> conns = new ConcurrentHashMap<>();
    private final ExecutorService dnsPool = Executors.newFixedThreadPool(4);
    private volatile boolean on = true;

    /** dnsServers: this device's DNS servers (public ones are tried after them). */
    public InternetRelay(Link link, int ch, List<InetAddress> dnsServers, Link.LostListener ended) {
        this.link = link;
        this.ch = ch;
        this.dnsServers = new ArrayList<>(dnsServers);
        try {
            this.dnsServers.add(InetAddress.getByName("1.1.1.1"));
            this.dnsServers.add(InetAddress.getByName("8.8.8.8"));
        } catch (IOException ignored) {}
        this.ended = ended;
    }

    public void start() throws IOException {
        link.open(ch, "internet", this);
    }

    public void stop() {
        shutdown();
        link.close(ch);
    }

    private void shutdown() {
        on = false;
        dnsPool.shutdownNow();
        for (Conn c : conns.values()) c.abort(false);
        conns.clear();
    }

    private void out(int op, int id, byte[] b, int off, int len) {
        byte[] m = new byte[3 + len];
        m[0] = (byte) op;
        m[1] = (byte) (id >> 8);
        m[2] = (byte) id;
        System.arraycopy(b, off, m, 3, len);
        try {
            link.send(Link.DATA, ch, m, 0, m.length);
        } catch (IOException ignored) {}
    }

    @Override public void onData(byte[] b, int off, int len) {
        if (len < 3 || !on) return;
        int op = b[off] & 0xff;
        int id = ((b[off + 1] & 0xff) << 8) | (b[off + 2] & 0xff);
        int bodyOff = off + 3, bodyLen = len - 3;
        if (op == DNS) {
            byte[] q = new byte[bodyLen];
            System.arraycopy(b, bodyOff, q, 0, bodyLen);
            try { dnsPool.execute(() -> dns(q)); } catch (RuntimeException ignored) {}
            return;
        }
        if (op == CONNECT) {
            String target = new String(b, bodyOff, bodyLen, StandardCharsets.UTF_8);
            Conn old = conns.remove(id);
            if (old != null) old.abort(false);
            Conn c = new Conn(id, target);
            conns.put(id, c);
            c.start();
            return;
        }
        Conn c = conns.get(id);
        if (c == null) return;
        if (op == RESET) {
            c.abort(false);
        } else if (op == DATA || op == EOF) {
            byte[] d = END;
            if (op == DATA) {
                d = new byte[bodyLen];
                System.arraycopy(b, bodyOff, d, 0, bodyLen);
            }
            // Blocks the link while the website is slow to take data; give up on it after 10 s.
            boolean queued;
            try {
                queued = c.up.offer(d, 10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                queued = false;
            }
            if (!queued) c.abort(true);
        }
    }

    @Override public void onClosed(String reason) {
        boolean wasOn = on;
        shutdown();
        if (wasOn && ended != null) ended.onLost(reason);
    }

    private void dns(byte[] q) {
        for (InetAddress server : dnsServers) {
            try (DatagramSocket s = new DatagramSocket()) {
                s.setSoTimeout(2500);
                s.send(new DatagramPacket(q, q.length, server, 53));
                byte[] buf = new byte[4096];
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                s.receive(p);
                if (p.getLength() >= 2 && buf[0] == q[0] && buf[1] == q[1]) {
                    out(DNS, 0, buf, 0, p.getLength());
                    return;
                }
            } catch (IOException ignored) {
                // try the next server
            }
            if (!on) return;
        }
    }

    private final class Conn {
        final int id;
        final String target;
        final BlockingQueue<byte[]> up = new ArrayBlockingQueue<>(64);  // Pi -> website
        private volatile Socket sock;
        private volatile boolean dead;

        Conn(int id, String target) {
            this.id = id;
            this.target = target;
        }

        void start() {
            Thread t = new Thread(this::upload, "pilink-net-" + id);
            t.setDaemon(true);
            t.start();
        }

        /** Connects, then sends what the Pi sends. */
        private void upload() {
            try {
                int colon = target.lastIndexOf(':');
                Socket s = new Socket();
                sock = s;
                s.connect(new InetSocketAddress(target.substring(0, colon),
                        Integer.parseInt(target.substring(colon + 1))), 15000);
                s.setTcpNoDelay(true);
                if (dead) { s.close(); return; }
                Thread r = new Thread(this::download, "pilink-net-r" + id);
                r.setDaemon(true);
                r.start();
                OutputStream o = s.getOutputStream();
                while (true) {
                    byte[] d = up.take();
                    if (d == END) { s.shutdownOutput(); finished(); return; }
                    if (dead) return;
                    o.write(d);
                }
            } catch (IOException | RuntimeException | InterruptedException e) {
                abort(true);
            }
        }

        /** Website -> Pi. */
        private void download() {
            byte[] buf = new byte[CHUNK];
            try {
                InputStream in = sock.getInputStream();
                int n;
                while ((n = in.read(buf)) > 0) out(DATA, id, buf, 0, n);
                if (!dead) { out(EOF, id, END, 0, 0); finished(); }
            } catch (IOException e) {
                abort(true);
            }
        }

        private int ends;

        /** Both directions are done: forget the connection. */
        private synchronized void finished() {
            if (++ends < 2 || dead) return;
            dead = true;
            conns.remove(id, this);
            try { sock.close(); } catch (IOException ignored) {}
        }

        synchronized void abort(boolean tell) {
            if (dead) return;
            dead = true;
            conns.remove(id, this);
            up.clear();
            up.offer(END);
            Socket s = sock;
            if (s != null) try { s.close(); } catch (IOException ignored) {}
            if (tell && on) out(RESET, id, END, 0, 0);
        }
    }
}
