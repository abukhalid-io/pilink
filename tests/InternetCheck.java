import com.pilink.remote.core.InternetRelay;
import com.pilink.remote.core.Link;

import java.net.Socket;
import java.util.Collections;

/** Plays the tablet's side of "internet": InternetCheck <port>. Runs until stdin is closed. */
public class InternetCheck {
    public static void main(String[] a) throws Exception {
        Socket s = new Socket("127.0.0.1", Integer.parseInt(a[0]));
        Link link = new Link(s.getInputStream(), s.getOutputStream());
        link.start(reason -> System.out.println("link lost: " + reason));
        InternetRelay relay = new InternetRelay(link, Link.CH_INTERNET, Collections.emptyList(),
                reason -> System.out.println("internet ended: " + reason));
        relay.start();
        while (System.in.read() >= 0) { }
        relay.stop();
        s.close();
    }
}
