package com.pilink.pilink;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.SensorManager;
import android.hardware.usb.UsbAccessory;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.speech.RecognizerIntent;
import android.view.WindowManager;

import androidx.annotation.NonNull;

import com.pilink.remote.core.Discovery;
import com.pilink.remote.core.InternetRelay;
import com.pilink.remote.core.Link;
import com.pilink.remote.core.RfbClient;

import android.content.pm.ApplicationInfo;

import java.io.Closeable;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodCall;
import io.flutter.plugin.common.MethodChannel;

/**
 * Native side of PiLink: owns the USB accessory link, the VNC client, the screen texture and the
 * audio/mic/sensor channels. The Flutter UI talks to it over the "pilink" method channel.
 */
public class MainActivity extends FlutterActivity {
    private static final String ACTION_PERMISSION = "com.pilink.pilink.USB_PERMISSION";
    private static final int REQ_PERMISSION = 1, REQ_VOICE = 2;
    static final int REQ_DEVICE = 3;
    private static final int MOD_SHIFT = 1, MOD_CTRL = 2, MOD_ALT = 4, MOD_SUPER = 8;
    private static final String[] FEATURES = {"audio", "mic", "sensors", "camera", "internet"};
    private static final String IDLE = "Colok kabel USB ke Raspberry Pi yang sudah terpasang PiLink,\n"
            + "atau pilih \"Sambung lewat jaringan\" untuk Tailscale.";

    private final Handler main = new Handler(Looper.getMainLooper());
    private MethodChannel channel;
    private FrameRenderer renderer;
    private UsbManager usb;
    private SharedPreferences prefs;
    private HandlerThread sendThread;
    private Handler sender;

    private Closeable pfd; // the open USB accessory or network socket
    private boolean overNetwork;
    private volatile Link link;
    private volatile RfbClient rfb;
    private AudioPlayer audio;
    private MicStreamer mic;
    private SensorStreamer sensors;
    private CameraStreamer camera;
    private InternetRelay internet;
    private volatile DeviceService device;
    private MethodChannel.Result pendingVoice;
    private String pendingPermission; // feature waiting for a runtime permission
    // Set once Flutter asked for "init": messages sent to it before that are lost, so no session starts earlier.
    private boolean dartReady;

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            UsbAccessory acc = i.getParcelableExtra(UsbManager.EXTRA_ACCESSORY);
            if (ACTION_PERMISSION.equals(i.getAction())) {
                if (i.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) && acc != null) connect(acc);
                else status("Izin USB ditolak. Cabut lalu colok lagi kabelnya.");
            } else if (UsbManager.ACTION_USB_ACCESSORY_DETACHED.equals(i.getAction())) {
                if (overNetwork) return;
                disconnect();
                status("Kabel dicabut. Colok ke port USB Raspberry Pi.");
            }
        }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        usb = (UsbManager) getSystemService(USB_SERVICE);
        prefs = getSharedPreferences("pilink", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sendThread = new HandlerThread("pilink-send");
        sendThread.start();
        sender = new Handler(sendThread.getLooper());
        IntentFilter f = new IntentFilter(ACTION_PERMISSION);
        f.addAction(UsbManager.ACTION_USB_ACCESSORY_DETACHED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(receiver, f, RECEIVER_NOT_EXPORTED);
        else registerReceiver(receiver, f);
    }

    @Override public void configureFlutterEngine(@NonNull FlutterEngine engine) {
        super.configureFlutterEngine(engine);
        channel = new MethodChannel(engine.getDartExecutor().getBinaryMessenger(), "pilink");
        channel.setMethodCallHandler(this::onCall);
        renderer = new FrameRenderer(engine.getRenderer().createSurfaceProducer(), (w, h) -> {
            Map<String, Object> m = new HashMap<>();
            m.put("w", w);
            m.put("h", h);
            main.post(() -> channel.invokeMethod("resize", m));
        });
    }

    @Override protected void onNewIntent(@NonNull Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);  // "init" handles it if Flutter is not ready yet
        if (dartReady) handleIntent(intent);
    }

    @Override protected void onResume() {
        super.onResume();
        if (pfd == null && dartReady) findAccessory();
    }

    @Override protected void onDestroy() {
        unregisterReceiver(receiver);
        disconnect();
        sendThread.quitSafely();
        if (renderer != null) renderer.release();
        super.onDestroy();
    }

    // ---- calls from Flutter

    private void onCall(MethodCall call, MethodChannel.Result result) {
        switch (call.method) {
            case "init": {
                Map<String, Object> m = new HashMap<>();
                m.put("textureId", renderer.textureId());
                for (String f : FEATURES) m.put(f, wanted(f));
                m.put("cameraFront", prefs.getBoolean("camera_front", false));
                m.put("host", prefs.getString("net_host", ""));
                m.put("port", prefs.getInt("net_port", 7777));
                m.put("pin", prefs.getString("net_pin", ""));
                result.success(m);
                dartReady = true;
                status(IDLE);
                handleIntent(getIntent());
                if (pfd == null) findAccessory();
                debugTcpConnect(getIntent());
                break;
            }
            case "connectNet": {
                String host = call.argument("host"), pin = call.argument("pin");
                Integer port = call.argument("port");
                prefs.edit().putString("net_host", host).putInt("net_port", port).putString("net_pin", pin).apply();
                connectNet(host, port, pin);
                result.success(null);
                break;
            }
            case "scan": {
                String saved = prefs.getString("net_host", "");
                int port = prefs.getInt("net_port", 7777);
                new Thread(() -> {
                    List<Map<String, Object>> out = new ArrayList<>();
                    try {
                        List<String> hosts = saved.isEmpty() ? new ArrayList<>() : java.util.Collections.singletonList(saved);
                        for (Discovery.Found f : Discovery.scan(hosts, port, 1500)) {
                            Map<String, Object> m = new HashMap<>();
                            m.put("name", f.name);
                            m.put("host", f.host);
                            m.put("port", f.port);
                            out.add(m);
                        }
                    } catch (IOException e) {
                        android.util.Log.w("PiLink", "search failed", e);
                    }
                    main.post(() -> result.success(out));
                }, "pilink-scan").start();
                break;
            }
            case "disconnect":
                disconnect(); // pfd becomes null first, so the ending session shows no error
                status(IDLE);
                result.success(null);
                break;
            case "cameraFront": {
                Boolean front = call.argument("front");
                setCameraFront(front != null && front);
                result.success(null);
                break;
            }
            case "pointer": {
                List<Integer> a = call.arguments();
                RfbClient c = rfb;
                if (c != null) sender.post(() -> {
                    try { c.pointer(a.get(0), a.get(1), a.get(2)); } catch (IOException ignored) {}
                });
                result.success(null);
                break;
            }
            case "key": {
                Integer ks = call.argument("keysym"), mods = call.argument("mods");
                sendKey(ks, mods == null ? 0 : mods);
                result.success(null);
                break;
            }
            case "type": {
                String text = call.argument("text");
                if (text != null) text.codePoints().forEach(cp -> sendKey(cp == '\n' ? 0xff0d : cp < 0x100 ? cp : 0x01000000 | cp, 0));
                result.success(null);
                break;
            }
            case "setFeature": {
                String name = call.argument("name");
                Boolean on = call.argument("on");
                setFeature(name, on != null && on);
                result.success(null);
                break;
            }
            case "voice":
                startVoice(result);
                break;
            default:
                result.notImplemented();
        }
    }

    private void sendKey(int ks, int mods) {
        RfbClient c = rfb;
        if (c == null) return;
        sender.post(() -> {
            try {
                if ((mods & MOD_CTRL) != 0) c.key(0xffe3, true);
                if ((mods & MOD_ALT) != 0) c.key(0xffe9, true);
                if ((mods & MOD_SUPER) != 0) c.key(0xffeb, true);
                if ((mods & MOD_SHIFT) != 0) c.key(0xffe1, true);
                c.key(ks, true);
                c.key(ks, false);
                if ((mods & MOD_SHIFT) != 0) c.key(0xffe1, false);
                if ((mods & MOD_SUPER) != 0) c.key(0xffeb, false);
                if ((mods & MOD_ALT) != 0) c.key(0xffe9, false);
                if ((mods & MOD_CTRL) != 0) c.key(0xffe3, false);
            } catch (IOException ignored) {}
        });
    }

    private void status(String text) {
        main.post(() -> { if (channel != null) channel.invokeMethod("status", text); });
    }

    private void featureState(String name, boolean on, String error) {
        DeviceService d = device;
        if (d != null) d.event("feature", "name", name, "on", on, "error", error);
        Map<String, Object> m = new HashMap<>();
        m.put("name", name);
        m.put("on", on);
        m.put("error", error);
        main.post(() -> { if (channel != null) channel.invokeMethod("feature", m); });
    }

    // ---- audio / mic / sensors

    private boolean wanted(String name) {
        return prefs.getBoolean(name, name.equals("audio"));
    }

    /** Also called by the Pi through the device channel. */
    void setCameraFront(boolean front) {
        prefs.edit().putBoolean("camera_front", front).apply();
        if (camera != null) setFeature("camera", true);
        main.post(() -> { if (channel != null) channel.invokeMethod("cameraFront", front); });
        DeviceService d = device;
        if (d != null) d.event("camera_front", "front", front);
    }

    boolean cameraFront() {
        return prefs.getBoolean("camera_front", false);
    }

    /** Which features are running now. */
    Map<String, Boolean> featureStates() {
        Map<String, Boolean> m = new HashMap<>();
        m.put("audio", audio != null);
        m.put("mic", mic != null);
        m.put("sensors", sensors != null);
        m.put("camera", camera != null);
        m.put("internet", internet != null);
        return m;
    }

    String linkMode() {
        return overNetwork ? "net" : "usb";
    }

    /** Must run on the UI thread (it may ask for a permission). */
    void setFeature(String name, boolean on) {
        String perm = name.equals("mic") ? Manifest.permission.RECORD_AUDIO
                : name.equals("camera") ? Manifest.permission.CAMERA : null;
        if (on && perm != null && checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
            pendingPermission = name;
            requestPermissions(new String[] {perm}, REQ_PERMISSION);
            return;
        }
        prefs.edit().putBoolean(name, on).apply();
        // Opening a channel writes to the link, which must not happen on the UI thread.
        sender.post(() -> {
            String err = applyFeature(name, on);
            featureState(name, on && err == null, err);
        });
    }

    @Override public void onRequestPermissionsResult(int code, @NonNull String[] perms, @NonNull int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        String name = pendingPermission;
        pendingPermission = null;
        if (code != REQ_PERMISSION || name == null) return;
        boolean ok = res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED;
        if (ok) setFeature(name, true);
        else featureState(name, false, name.equals("camera") ? "Izin kamera ditolak" : "Izin mikrofon ditolak");
    }

    @SuppressWarnings("deprecation")
    private int displayDegrees() {
        return getWindowManager().getDefaultDisplay().getRotation() * 90;
    }

    /**
     * Starts or stops one feature on the current link (no-op when not connected).
     * Runs on the sender thread. Returns an error message, or null.
     */
    private synchronized String applyFeature(String name, boolean on) {
        Link l = link;
        AudioPlayer.Ended ended = reason -> sender.post(() -> {
            // A channel closed while the link is still up means the Pi refused it: switch it off.
            if (l.isAlive() && link == l) {
                prefs.edit().putBoolean(name, false).apply();
                applyFeature(name, false);
                featureState(name, false, reason);
            }
        });
        try {
            switch (name) {
                case "audio":
                    if (audio != null) { audio.stop(l); audio = null; }
                    if (on && l != null) { audio = new AudioPlayer(ended); audio.start(l); }
                    break;
                case "mic":
                    if (mic != null) { mic.stop(l); mic = null; }
                    if (on && l != null) { mic = new MicStreamer(ended); mic.start(l); }
                    break;
                case "sensors":
                    if (sensors != null) { sensors.stop(l); sensors = null; }
                    if (on && l != null) {
                        sensors = new SensorStreamer((SensorManager) getSystemService(SENSOR_SERVICE), ended);
                        sensors.start(l);
                    }
                    break;
                case "camera":
                    if (camera != null) {
                        camera.stop(l);
                        if (on) camera.awaitReleased();
                        camera = null;
                    }
                    if (on && l != null) {
                        CameraStreamer c = new CameraStreamer(this, prefs.getBoolean("camera_front", false), ended);
                        c.start(l, displayDegrees());
                        camera = c;
                    }
                    break;
                case "internet":
                    if (internet != null) { internet.stop(); internet = null; }
                    if (on && l != null) {
                        InternetRelay r = new InternetRelay(l, Link.CH_INTERNET, dnsServers(), ended::onEnded);
                        r.start();
                        internet = r;
                    }
                    break;
            }
        } catch (IOException | RuntimeException e) {
            return e.getMessage() == null ? e.toString() : e.getMessage();
        }
        return null;
    }

    private List<java.net.InetAddress> dnsServers() {
        android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        android.net.LinkProperties lp = cm.getLinkProperties(cm.getActiveNetwork());
        return lp == null ? new ArrayList<>() : lp.getDnsServers();
    }

    // ---- voice typing

    private void startVoice(MethodChannel.Result result) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PROMPT, "Bicara, teksnya akan diketik di Raspberry Pi");
        try {
            pendingVoice = result;
            startActivityForResult(i, REQ_VOICE);
        } catch (ActivityNotFoundException e) {
            pendingVoice = null;
            result.error("no_recognizer", "Pengenal suara tidak tersedia di perangkat ini", null);
        }
    }

    @Override protected void onActivityResult(int code, int resultCode, Intent data) {
        super.onActivityResult(code, resultCode, data);
        if (code != REQ_VOICE || pendingVoice == null) return;
        ArrayList<String> r = data == null ? null : data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        pendingVoice.success(r == null || r.isEmpty() ? null : r.get(0));
        pendingVoice = null;
    }

    // ---- USB accessory

    private void handleIntent(Intent intent) {
        UsbAccessory acc = intent.getParcelableExtra(UsbManager.EXTRA_ACCESSORY);
        if (acc != null) connect(acc);
    }

    private void findAccessory() {
        UsbAccessory[] list = usb.getAccessoryList();
        if (list == null || list.length == 0) return;
        if (usb.hasPermission(list[0])) {
            connect(list[0]);
        } else {
            Intent i = new Intent(ACTION_PERMISSION).setPackage(getPackageName());
            usb.requestPermission(list[0], PendingIntent.getBroadcast(this, 0, i, PendingIntent.FLAG_MUTABLE));
        }
    }

    private synchronized void connect(UsbAccessory acc) {
        if (pfd != null || renderer == null) return;
        pfd = usb.openAccessory(acc);
        if (pfd == null) {
            status("Gagal membuka koneksi USB. Cabut lalu colok lagi kabelnya.");
            return;
        }
        ParcelFileDescriptor mine = (ParcelFileDescriptor) pfd;
        overNetwork = false;
        status("Menghubungkan ke Raspberry Pi…");
        new Thread(() -> session(mine, new FileInputStream(mine.getFileDescriptor()),
                new FileOutputStream(mine.getFileDescriptor()), null), "pilink-session").start();
    }

    // ---- network (Tailscale or any network the tablet can reach the Pi on)

    private synchronized void connectNet(String host, int port, String pin) {
        if (pfd != null) disconnect();
        Socket s = new Socket();
        pfd = s;
        overNetwork = true;
        status("Menghubungkan ke " + host + ":" + port + "…");
        new Thread(() -> {
            try {
                s.connect(new InetSocketAddress(host, port), 10000);
                s.setTcpNoDelay(true);
                session(s, s.getInputStream(), s.getOutputStream(), pin);
            } catch (IOException e) {
                if (pfd == s) {
                    status("Tidak bisa terhubung ke " + host + ":" + port + " (" + e.getMessage() + ").\n\n"
                            + "Pastikan Tailscale aktif di tablet dan Pi, dan PiLink terpasang di Pi.");
                    main.post(() -> { synchronized (this) { if (pfd == s) disconnect(); } });
                }
            }
        }, "pilink-session").start();
    }

    /**
     * Debug builds only: "adb shell am start -n com.pilink.pilink/.MainActivity --ei pilink_tcp 7777 --es pilink_pin 123456"
     * connects to tests/fake_pi.py through "adb reverse tcp:7777 tcp:7777", so the whole app can be
     * exercised on an emulator without a Pi or a USB cable.
     */
    private void debugTcpConnect(Intent intent) {
        int port = intent.getIntExtra("pilink_tcp", 0);
        if (port == 0 || (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0 || pfd != null) return;
        String pin = intent.getStringExtra("pilink_pin");
        connectNet("127.0.0.1", port, pin == null ? "" : pin);
    }

    private void session(Closeable mine, InputStream in, OutputStream out, String pin) {
        Link l = new Link(in, out);
        boolean usbSession = pin == null;
        try {
            if (usbSession) {
                l.startSynced(null);
                main.postDelayed(() -> {
                    if (pfd == mine && !l.isSynced()) {
                        status("Raspberry Pi belum menjawab. Pastikan PiLink di Pi versi terbaru:\n"
                                + "sudo apt install ./pilink.deb  (lihat README)");
                    }
                }, 4000);
            } else {
                l.start(null);
            }
            if (pin != null) {
                byte[] p = pin.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                l.send(Link.HELLO, 0, p, 0, p.length);
            }
            Link.StreamChannel vnc = new Link.StreamChannel();
            l.open(Link.CH_VNC, "vnc", vnc);
            RfbClient client = new RfbClient(vnc, l.output(Link.CH_VNC));
            client.handshake();
            android.util.Log.i("PiLink", "VNC handshake done");
            renderer.attach(client);
            synchronized (this) {
                link = l;
                rfb = client;
            }
            sender.post(() -> {
                for (String f : FEATURES) {
                    if (!wanted(f)) continue;
                    String err = applyFeature(f, true);
                    if (err != null) featureState(f, false, err);
                }
            });
            DeviceService dev = new DeviceService(this, l);
            dev.start();
            device = dev;
            status(null);
            connected(pin != null ? "net" : "usb");
            client.run(renderer);
        } catch (IOException | RuntimeException e) {
            android.util.Log.w("PiLink", "session ended", e);
            if (pfd == mine) {
                String msg = e.getMessage();
                if (usbSession) status("Menyambung ulang ke Raspberry Pi…");
                else if ("Wrong PIN".equals(msg)) status("PIN salah. Lihat PIN di Pi:  sudo grep PIN /etc/pilink/pilink.conf");
                else status("Terputus: " + msg + (pin != null ? "\n\nSambungkan lagi lewat menu." : "\n\nCabut lalu colok lagi kabelnya."));
            }
        } finally {
            main.post(() -> {
                synchronized (this) {
                    if (pfd != mine) return;
                    disconnect();
                }
                // The cable is still in (a detach would have cleared pfd first): pilinkd restarted
                // or the link hiccuped, so open the accessory again instead of asking to replug.
                if (usbSession) main.postDelayed(() -> { if (pfd == null) findAccessory(); }, 700);
            });
        }
    }

    private synchronized void disconnect() {
        // The link is going away, so the channels are not closed one by one (stop(null)).
        if (audio != null) { audio.stop(null); audio = null; }
        if (mic != null) { mic.stop(null); mic = null; }
        if (sensors != null) { sensors.stop(null); sensors = null; }
        if (camera != null) { camera.stop(null); camera = null; }
        if (internet != null) { internet.stop(); internet = null; }
        if (device != null) { device.stop(false); device = null; }
        rfb = null;
        link = null;
        if (pfd != null) {
            Closeable old = pfd;
            pfd = null;
            try { old.close(); } catch (IOException ignored) {}
            connected(null);
        }
    }

    private void connected(String mode) {
        main.post(() -> { if (channel != null) channel.invokeMethod("link", mode); });
    }
}
