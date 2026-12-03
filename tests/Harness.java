import com.pilink.remote.core.Link;
import com.pilink.remote.core.RfbClient;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;

/** Desktop stand-in for the Android app: talks to the Pi daemon's Session over TCP instead of USB. */
public class Harness {
    public static void main(String[] args) throws Exception {
        Socket s = new Socket("127.0.0.1", Integer.parseInt(args[0]));
        Link link = new Link(s.getInputStream(), s.getOutputStream());
        link.start(null);

        AtomicInteger audioBytes = new AtomicInteger();
        link.open(Link.CH_AUDIO, "audio", new Link.Channel() {
            public void onData(byte[] b, int off, int len) { audioBytes.addAndGet(len); }
            public void onClosed(String reason) {}
        });
        Link.Channel ignore = new Link.Channel() {
            public void onData(byte[] b, int off, int len) {}
            public void onClosed(String reason) {}
        };
        link.open(Link.CH_SENSORS, "sensors", ignore);
        byte[] line = "{\"sensor\":\"accelerometer\",\"values\":[0.5,9.8,0.1],\"t\":1}\n".getBytes(StandardCharsets.UTF_8);
        link.send(Link.DATA, Link.CH_SENSORS, line, 0, 20);              // split across two frames on purpose
        link.send(Link.DATA, Link.CH_SENSORS, line, 20, line.length - 20);

        final String[] unknownErr = {null};
        link.open(9, "nope", new Link.Channel() {
            public void onData(byte[] b, int off, int len) {}
            public void onClosed(String reason) { unknownErr[0] = reason; }
        });

        Link.StreamChannel vnc = new Link.StreamChannel();
        link.open(Link.CH_VNC, "vnc", vnc);
        RfbClient rfb = new RfbClient(vnc, link.output(Link.CH_VNC));
        rfb.handshake();
        System.out.println("connected to '" + rfb.name + "' " + rfb.width + "x" + rfb.height);

        final boolean[] ok = {false};
        try {
            rfb.run(new RfbClient.Listener() {
                public void onResize(int w, int h) {}
                public void onUpdate(int x, int y, int w, int h) {
                    if (x != 32 || y != 0) return; // the CopyRect rect arrives after the raw one
                    int[] p = rfb.pixels;
                    int expect00 = 0xFF000033, expect53 = 0xFF000000 | (5 * 4) << 16 | (3 * 5) << 8 | 0x33;
                    boolean raw = p[0] == expect00 && p[3 * 64 + 5] == expect53;
                    boolean copy = p[3 * 64 + 32 + 5] == expect53;
                    System.out.printf("raw pixels ok=%b, copyrect ok=%b%n", raw, copy);
                    ok[0] = raw && copy;
                    try (java.io.DataOutputStream d = new java.io.DataOutputStream(new java.io.FileOutputStream(args[1]))) {
                        for (int v : p) d.writeInt(v);
                    } catch (java.io.IOException e) {
                        throw new RuntimeException(e);
                    }
                    try {
                        rfb.pointer(1, 10, 20);
                        rfb.key(0x61, true);
                    } catch (Exception e) {
                        throw new RuntimeException(e);
                    }
                }
            });
        } catch (java.io.IOException end) {
            System.out.println("vnc stream ended: " + end.getMessage());
        }
        System.out.println("audio bytes=" + audioBytes.get() + ", unknown service error=" + unknownErr[0]);
        boolean all = ok[0] && audioBytes.get() == 3 * 3840 && unknownErr[0] != null && unknownErr[0].contains("unknown");
        System.exit(all ? 0 : 1);
    }
}
