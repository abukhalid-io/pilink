import com.pilink.remote.core.Discovery;

import java.util.Collections;
import java.util.List;

/** Runs the app's Pi search against the test responder: DiscoveryCheck <host> <port> <expected name>. */
public class DiscoveryCheck {
    public static void main(String[] a) throws Exception {
        List<Discovery.Found> found = Discovery.scan(Collections.singletonList(a[0]), Integer.parseInt(a[1]), 1000);
        for (Discovery.Found f : found) {
            System.out.println("found " + f.name + " at " + f.host + ":" + f.port);
            if (f.name.equals(a[2]) && f.host.equals(a[0]) && f.port == Integer.parseInt(a[1])) return;
        }
        System.exit(1);
    }
}
