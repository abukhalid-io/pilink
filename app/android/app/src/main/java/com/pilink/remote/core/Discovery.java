package com.pilink.remote.core;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Finds PiLink Pis: sends "PILINK?" by UDP to every broadcast address (same Wi-Fi) and to the
 * given hosts (e.g. a remembered Tailscale address), and collects the answers
 * "PILINK 1 &lt;port&gt; &lt;name&gt;" for the given time.
 */
public final class Discovery {
    public static final class Found {
        public final String name, host;
        public final int port;

        Found(String name, String host, int port) {
            this.name = name;
            this.host = host;
            this.port = port;
        }
    }

    private Discovery() {}

    public static List<Found> scan(List<String> hosts, int port, int timeoutMs) throws IOException {
        Set<InetAddress> targets = new LinkedHashSet<>();
        targets.add(InetAddress.getByName("255.255.255.255"));
        java.util.Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
        for (NetworkInterface ni : all == null ? Collections.<NetworkInterface>emptyList() : Collections.list(all)) {
            if (!ni.isUp() || ni.isLoopback()) continue;
            for (InterfaceAddress a : ni.getInterfaceAddresses()) {
                if (a.getBroadcast() != null) targets.add(a.getBroadcast());
            }
        }
        for (String h : hosts) {
            try {
                targets.add(InetAddress.getByName(h));
            } catch (IOException ignored) {
                // a remembered name that no longer resolves
            }
        }

        Map<String, Found> found = new LinkedHashMap<>();
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true);
            byte[] q = "PILINK?".getBytes(StandardCharsets.US_ASCII);
            for (InetAddress t : targets) {
                try {
                    s.send(new DatagramPacket(q, q.length, t, port));
                } catch (IOException ignored) {
                    // e.g. no route for one of the addresses; the others may still work
                }
            }
            long end = System.currentTimeMillis() + timeoutMs;
            byte[] buf = new byte[256];
            while (true) {
                long left = end - System.currentTimeMillis();
                if (left <= 0) break;
                s.setSoTimeout((int) left);
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    s.receive(p);
                } catch (SocketTimeoutException e) {
                    break;
                }
                Found f = parse(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8),
                        p.getAddress().getHostAddress());
                if (f != null) found.putIfAbsent(f.host + ":" + f.port, f);
            }
        }
        return new ArrayList<>(found.values());
    }

    static Found parse(String reply, String host) {
        String[] p = reply.trim().split(" ", 4);
        if (p.length < 4 || !p[0].equals("PILINK")) return null;
        try {
            return new Found(p[3], host, Integer.parseInt(p[2]));
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
