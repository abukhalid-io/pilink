package com.pilink.pilink;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.hardware.ConsumerIrManager;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.location.GnssStatus;
import android.media.AudioManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.Settings;
import android.telephony.CellInfo;
import android.telephony.CellInfoGsm;
import android.telephony.CellInfoLte;
import android.telephony.CellInfoWcdma;
import android.telephony.CellSignalStrength;
import android.telephony.SignalStrength;
import android.telephony.TelephonyManager;

import com.pilink.remote.core.Link;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The "device" channel: JSON-line requests from the Pi (PiLink Hub) for what the tablet has:
 * GPS, Wi-Fi and Bluetooth scans, cellular info, NFC tags, infrared, battery, and switching the
 * other PiLink features. Each request {"id", "cmd", ...} gets one reply {"id", "ok", ...};
 * lines without "id" are events (location fixes, found devices, tags, feature changes).
 */
final class DeviceService implements Link.Channel {
    private final MainActivity app;
    private final Link link;
    private final HandlerThread thread = new HandlerThread("pilink-device");
    private final Handler h;
    private final StringBuilder buf = new StringBuilder();

    private LocationListener location;
    private GnssStatus.Callback gnss;
    private ScanCallback bleScan;
    private BroadcastReceiver btReceiver;
    private Runnable btDone;
    private boolean nfcOn;

    DeviceService(MainActivity app, Link link) {
        this.app = app;
        this.link = link;
        thread.start();
        h = new Handler(thread.getLooper());
    }

    void start() throws IOException {
        link.open(Link.CH_DEVICE, "device", this);
    }

    void stop(boolean closeChannel) {
        h.post(this::stopAll);
        thread.quitSafely();
        if (closeChannel) link.close(Link.CH_DEVICE);
    }

    // ---- link

    @Override public void onData(byte[] b, int off, int len) {
        String s = new String(b, off, len, StandardCharsets.UTF_8);
        h.post(() -> {
            buf.append(s);
            int nl;
            while ((nl = buf.indexOf("\n")) >= 0) {
                String line = buf.substring(0, nl);
                buf.delete(0, nl + 1);
                handle(line);
            }
        });
    }

    @Override public void onClosed(String reason) {
        h.post(this::stopAll);
    }

    private void write(JSONObject o) {
        byte[] b = (o.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        try {
            link.send(Link.DATA, Link.CH_DEVICE, b, 0, b.length);
        } catch (IOException ignored) {}
    }

    /** An event for every Pi program listening (any thread). */
    void event(String name, Object... kv) {
        try {
            JSONObject o = new JSONObject().put("event", name);
            for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1] == null ? JSONObject.NULL : kv[i + 1]);
            write(o);
        } catch (JSONException ignored) {}
    }

    private void handle(String line) {
        JSONObject req;
        try {
            req = new JSONObject(line);
        } catch (JSONException e) {
            return;
        }
        JSONObject res = new JSONObject();
        try {
            res.put("id", req.opt("id"));
            String err = run(req.optString("cmd"), req, res);
            res.put("ok", err == null);
            if (err != null) res.put("error", err);
        } catch (JSONException | RuntimeException e) {
            try {
                res.put("ok", false).put("error", e.getMessage() == null ? e.toString() : e.getMessage());
            } catch (JSONException ignored) {}
        }
        write(res);
    }

    /** Fills res for one request; returns an error message or null. */
    private String run(String cmd, JSONObject req, JSONObject res) throws JSONException {
        switch (cmd) {
            case "info": return info(res);
            case "feature":
                String name = req.getString("name");
                boolean on = req.getBoolean("on");
                app.runOnUiThread(() -> app.setFeature(name, on));
                return null;
            case "camera_front":
                boolean front = req.getBoolean("front");
                app.runOnUiThread(() -> app.setCameraFront(front));
                return null;
            case "gps": return gps(req.optBoolean("on", true));
            case "cell": return cell(res);
            case "wifi": return wifi(req.optBoolean("scan"), res);
            case "bt_scan": return btScan(req.optInt("seconds", 10), res);
            case "nfc": return nfc(req.optBoolean("on", true));
            case "ir": return ir(req.getInt("freq"), req.getJSONArray("pattern"));
            case "volume": return volume(req, res);
            case "fs_list": return fsList(req, res);
            default: return "perintah tidak dikenal: " + cmd;
        }
    }

    // ---- permissions

    private boolean granted(String p) {
        return app.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    /** Null if all are granted; otherwise asks on the tablet and returns a message for the Pi. */
    private String need(String what, String... perms) {
        List<String> missing = new ArrayList<>();
        for (String p : perms) if (!granted(p)) missing.add(p);
        if (missing.isEmpty()) return null;
        app.runOnUiThread(() -> app.requestPermissions(missing.toArray(new String[0]), MainActivity.REQ_DEVICE));
        return "Izinkan akses " + what + " di tablet, lalu coba lagi";
    }

    // ---- info

    private String info(JSONObject res) throws JSONException {
        PackageManager pm = app.getPackageManager();
        Intent bat = app.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (bat != null) {
            int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            res.put("battery", level < 0 ? JSONObject.NULL : (Object) (level * 100 / Math.max(1, scale)));
            res.put("charging", bat.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
        }
        res.put("model", Build.MODEL).put("maker", Build.MANUFACTURER).put("android", Build.VERSION.RELEASE);
        res.put("link", app.linkMode());
        res.put("has", new JSONObject()
                .put("gps", pm.hasSystemFeature(PackageManager.FEATURE_LOCATION_GPS))
                .put("cell", pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY))
                .put("wifi", pm.hasSystemFeature(PackageManager.FEATURE_WIFI))
                .put("bt", pm.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH))
                .put("nfc", pm.hasSystemFeature(PackageManager.FEATURE_NFC))
                .put("ir", pm.hasSystemFeature(PackageManager.FEATURE_CONSUMER_IR))
                .put("camera", pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)));
        res.put("on", new JSONObject(app.featureStates()));
        res.put("camera_front", app.cameraFront());
        JSONArray sensors = new JSONArray();
        SensorManager sm = (SensorManager) app.getSystemService(Context.SENSOR_SERVICE);
        for (Sensor s : sm.getSensorList(Sensor.TYPE_ALL)) sensors.put(s.getName());
        res.put("sensors", sensors);
        return null;
    }

    // ---- GPS

    @SuppressLint("MissingPermission")
    private String gps(boolean on) {
        LocationManager lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
        stopGps(lm);
        if (!on) return null;
        String err = need("lokasi", Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION);
        if (err != null) return err;
        if (!lm.isProviderEnabled(LocationManager.GPS_PROVIDER) && !lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            return "Lokasi di tablet mati. Nyalakan Lokasi di pengaturan cepat tablet";
        }
        location = new LocationListener() {
            @Override public void onLocationChanged(Location l) { sendLocation(l); }
            @Override public void onStatusChanged(String p, int s, Bundle e) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
        };
        for (String p : new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            if (!lm.isProviderEnabled(p)) continue;
            lm.requestLocationUpdates(p, 1000, 0, location, thread.getLooper());
            Location last = lm.getLastKnownLocation(p);
            if (last != null) sendLocation(last);
        }
        if (Build.VERSION.SDK_INT >= 24) {
            gnss = new GnssStatus.Callback() {
                @Override public void onSatelliteStatusChanged(GnssStatus s) {
                    int used = 0;
                    for (int i = 0; i < s.getSatelliteCount(); i++) if (s.usedInFix(i)) used++;
                    event("gnss", "visible", s.getSatelliteCount(), "used", used);
                }
            };
            lm.registerGnssStatusCallback(gnss, h);
        }
        return null;
    }

    private void sendLocation(Location l) {
        event("location", "lat", l.getLatitude(), "lon", l.getLongitude(),
                "alt", l.hasAltitude() ? l.getAltitude() : null,
                "acc", l.hasAccuracy() ? (double) l.getAccuracy() : null,
                "speed", l.hasSpeed() ? (double) l.getSpeed() : null,
                "bearing", l.hasBearing() ? (double) l.getBearing() : null,
                "provider", l.getProvider(), "t", l.getTime());
    }

    private void stopGps(LocationManager lm) {
        if (location != null) lm.removeUpdates(location);
        if (gnss != null && Build.VERSION.SDK_INT >= 24) lm.unregisterGnssStatusCallback(gnss);
        location = null;
        gnss = null;
    }

    // ---- cellular

    @SuppressLint("MissingPermission")
    private String cell(JSONObject res) throws JSONException {
        TelephonyManager tm = (TelephonyManager) app.getSystemService(Context.TELEPHONY_SERVICE);
        if (tm == null) return "Tablet ini tidak punya modem seluler";
        String err = need("lokasi dan telepon", Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.READ_PHONE_STATE);
        if (err != null) return err;
        res.put("operator", tm.getNetworkOperatorName());
        res.put("sim", simState(tm.getSimState()));
        try {
            res.put("network", networkType(tm.getDataNetworkType()));
        } catch (SecurityException e) {
            res.put("network", "?");
        }
        res.put("data", tm.getDataState() == TelephonyManager.DATA_CONNECTED ? "tersambung"
                : tm.getDataState() == TelephonyManager.DATA_DISCONNECTED ? "putus" : "menyambung");
        if (Build.VERSION.SDK_INT >= 28) {
            SignalStrength ss = tm.getSignalStrength();
            if (ss != null) {
                res.put("level", ss.getLevel());
                if (Build.VERSION.SDK_INT >= 29) {
                    for (CellSignalStrength c : ss.getCellSignalStrengths()) {
                        res.put("dbm", c.getDbm());
                        break;
                    }
                }
            }
        }
        JSONArray cells = new JSONArray();
        List<CellInfo> all = tm.getAllCellInfo();
        if (all != null) {
            for (CellInfo ci : all) {
                JSONObject c = new JSONObject().put("registered", ci.isRegistered());
                if (ci instanceof CellInfoLte) {
                    CellInfoLte l = (CellInfoLte) ci;
                    c.put("type", "LTE").put("id", l.getCellIdentity().getCi()).put("pci", l.getCellIdentity().getPci())
                            .put("dbm", l.getCellSignalStrength().getDbm());
                } else if (ci instanceof CellInfoWcdma) {
                    CellInfoWcdma w = (CellInfoWcdma) ci;
                    c.put("type", "3G").put("id", w.getCellIdentity().getCid()).put("dbm", w.getCellSignalStrength().getDbm());
                } else if (ci instanceof CellInfoGsm) {
                    CellInfoGsm g = (CellInfoGsm) ci;
                    c.put("type", "2G").put("id", g.getCellIdentity().getCid()).put("dbm", g.getCellSignalStrength().getDbm());
                } else {
                    c.put("type", ci.getClass().getSimpleName().replace("CellInfo", ""));
                }
                cells.put(c);
            }
        }
        res.put("cells", cells);
        return null;
    }

    private static String simState(int s) {
        switch (s) {
            case TelephonyManager.SIM_STATE_READY: return "siap";
            case TelephonyManager.SIM_STATE_ABSENT: return "tidak ada kartu SIM";
            case TelephonyManager.SIM_STATE_PIN_REQUIRED: return "perlu PIN";
            default: return "tidak siap";
        }
    }

    private static String networkType(int t) {
        switch (t) {
            case TelephonyManager.NETWORK_TYPE_NR: return "5G";
            case TelephonyManager.NETWORK_TYPE_LTE: return "4G LTE";
            case TelephonyManager.NETWORK_TYPE_HSPAP: case TelephonyManager.NETWORK_TYPE_HSPA:
            case TelephonyManager.NETWORK_TYPE_HSDPA: case TelephonyManager.NETWORK_TYPE_HSUPA:
            case TelephonyManager.NETWORK_TYPE_UMTS: return "3G";
            case TelephonyManager.NETWORK_TYPE_EDGE: return "2G EDGE";
            case TelephonyManager.NETWORK_TYPE_GPRS: return "2G GPRS";
            case TelephonyManager.NETWORK_TYPE_GSM: return "2G";
            case TelephonyManager.NETWORK_TYPE_UNKNOWN: return "tidak ada";
            default: return "tipe " + t;
        }
    }

    // ---- Wi-Fi

    @SuppressWarnings("deprecation")
    @SuppressLint("MissingPermission")
    private String wifi(boolean scan, JSONObject res) throws JSONException {
        WifiManager wm = (WifiManager) app.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        String err = need("lokasi", Manifest.permission.ACCESS_FINE_LOCATION);
        if (err != null) return err;
        res.put("enabled", wm.isWifiEnabled());
        WifiInfo wi = wm.getConnectionInfo();
        if (wi != null && wi.getNetworkId() != -1) {
            res.put("current", new JSONObject().put("ssid", wi.getSSID().replace("\"", "")).put("bssid", wi.getBSSID())
                    .put("rssi", wi.getRssi()).put("freq", wi.getFrequency()).put("mbps", wi.getLinkSpeed()));
        }
        if (scan) {
            wm.startScan();  // throttled by Android (4 per 2 min); the results below are the latest ones
            try { Thread.sleep(2500); } catch (InterruptedException ignored) {}
        }
        JSONArray nets = new JSONArray();
        for (android.net.wifi.ScanResult r : wm.getScanResults()) {
            String caps = r.capabilities == null ? "" : r.capabilities;
            nets.put(new JSONObject().put("ssid", r.SSID).put("bssid", r.BSSID).put("rssi", r.level)
                    .put("freq", r.frequency).put("secure", caps.contains("WPA") || caps.contains("WEP") || caps.contains("SAE")));
        }
        res.put("networks", nets);
        return null;
    }

    // ---- Bluetooth

    @SuppressWarnings("deprecation")
    @SuppressLint("MissingPermission")
    private String btScan(int seconds, JSONObject res) throws JSONException {
        BluetoothAdapter bt = BluetoothAdapter.getDefaultAdapter();
        if (bt == null) return "Tablet ini tidak punya Bluetooth";
        String err = Build.VERSION.SDK_INT >= 31
                ? need("Bluetooth", Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
                : need("lokasi", Manifest.permission.ACCESS_FINE_LOCATION);
        if (err != null) return err;
        if (!bt.isEnabled()) return "Bluetooth tablet mati. Nyalakan dulu di tablet";
        stopBt(bt);
        JSONArray bonded = new JSONArray();
        for (BluetoothDevice d : bt.getBondedDevices()) {
            bonded.put(new JSONObject().put("name", d.getName()).put("address", d.getAddress()));
        }
        res.put("bonded", bonded);

        BluetoothLeScanner le = bt.getBluetoothLeScanner();
        if (le != null) {
            bleScan = new ScanCallback() {
                @Override public void onScanResult(int type, ScanResult r) {
                    BluetoothDevice d = r.getDevice();
                    String name = r.getScanRecord() != null ? r.getScanRecord().getDeviceName() : null;
                    event("bt_device", "address", d.getAddress(), "name", name, "rssi", r.getRssi(), "ble", true);
                }
            };
            le.startScan(bleScan);
        }
        btReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (d == null) return;
                short rssi = i.getShortExtra(BluetoothDevice.EXTRA_RSSI, Short.MIN_VALUE);
                event("bt_device", "address", d.getAddress(), "name", d.getName(),
                        "rssi", rssi == Short.MIN_VALUE ? null : (Object) (int) rssi, "ble", false);
            }
        };
        IntentFilter found = new IntentFilter(BluetoothDevice.ACTION_FOUND);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(btReceiver, found, null, h, Context.RECEIVER_EXPORTED);
        else app.registerReceiver(btReceiver, found, null, h);
        bt.startDiscovery();
        btDone = () -> { stopBt(bt); event("bt_done"); };
        h.postDelayed(btDone, seconds * 1000L);
        return null;
    }

    @SuppressLint("MissingPermission")
    private void stopBt(BluetoothAdapter bt) {
        if (btDone != null) h.removeCallbacks(btDone);
        btDone = null;
        try {
            if (bleScan != null && bt.getBluetoothLeScanner() != null) bt.getBluetoothLeScanner().stopScan(bleScan);
            bt.cancelDiscovery();
        } catch (SecurityException | IllegalStateException ignored) {}
        if (btReceiver != null) {
            try { app.unregisterReceiver(btReceiver); } catch (IllegalArgumentException ignored) {}
        }
        bleScan = null;
        btReceiver = null;
    }

    // ---- NFC

    private String nfc(boolean on) {
        NfcAdapter nfc = NfcAdapter.getDefaultAdapter(app);
        if (nfc == null) return "Tablet ini tidak punya NFC";
        if (on && !nfc.isEnabled()) return "NFC tablet mati. Nyalakan dulu di tablet";
        nfcOn = on;
        app.runOnUiThread(() -> {
            if (!on) {
                nfc.disableReaderMode(app);
                return;
            }
            int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F
                    | NfcAdapter.FLAG_READER_NFC_V;
            nfc.enableReaderMode(app, this::onTag, flags, null);
        });
        return null;
    }

    private void onTag(Tag tag) {
        JSONArray tech = new JSONArray();
        for (String t : tag.getTechList()) tech.put(t.substring(t.lastIndexOf('.') + 1));
        JSONArray records = new JSONArray();
        Ndef ndef = Ndef.get(tag);
        NdefMessage msg = ndef == null ? null : ndef.getCachedNdefMessage();
        if (msg != null) {
            for (NdefRecord r : msg.getRecords()) {
                JSONObject o = new JSONObject();
                try {
                    android.net.Uri uri = r.toUri();
                    o.put("text", uri != null ? uri.toString() : ndefText(r));
                    records.put(o);
                } catch (JSONException ignored) {}
            }
        }
        event("nfc_tag", "uid", hex(tag.getId()), "tech", tech, "ndef", records);
    }

    private static String ndefText(NdefRecord r) {
        byte[] p = r.getPayload();
        if (r.getTnf() == NdefRecord.TNF_WELL_KNOWN && java.util.Arrays.equals(r.getType(), NdefRecord.RTD_TEXT) && p.length > 0) {
            int langLen = p[0] & 0x3F;
            return new String(p, 1 + langLen, p.length - 1 - langLen, (p[0] & 0x80) != 0 ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8);
        }
        return new String(r.getType(), StandardCharsets.US_ASCII) + " (" + p.length + " byte)";
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) {
            if (sb.length() > 0) sb.append(':');
            sb.append(String.format("%02X", x));
        }
        return sb.toString();
    }

    // ---- infrared

    private String ir(int freq, JSONArray pattern) throws JSONException {
        ConsumerIrManager ir = (ConsumerIrManager) app.getSystemService(Context.CONSUMER_IR_SERVICE);
        if (ir == null || !ir.hasIrEmitter()) return "Tablet ini tidak punya pemancar inframerah";
        int[] p = new int[pattern.length()];
        for (int i = 0; i < p.length; i++) p[i] = pattern.getInt(i);
        ir.transmit(freq, p);
        return null;
    }

    // ---- speaker volume (media stream, which carries the Pi's sound)

    private String volume(JSONObject req, JSONObject res) throws JSONException {
        AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        int level = am.getStreamVolume(AudioManager.STREAM_MUSIC);
        if (req.has("level")) level = req.getInt("level");
        else if (req.has("step")) level += req.getInt("step");
        level = Math.max(0, Math.min(max, level));
        if (req.has("level") || req.has("step")) am.setStreamVolume(AudioManager.STREAM_MUSIC, level, 0);
        res.put("level", am.getStreamVolume(AudioManager.STREAM_MUSIC)).put("max", max);
        return null;
    }

    // ---- file explorer (tablet's own storage, Hub reads it to browse the phone like a file manager)

    private String fsList(JSONObject req, JSONObject res) throws JSONException {
        if (!Environment.isExternalStorageManager()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:" + app.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                app.startActivity(i);
            } catch (Exception ignored) {}
            return "izin akses file belum diberikan - buka layar tablet, izinkan \"Akses semua file\" untuk PiLink, lalu coba lagi";
        }
        File root = Environment.getExternalStorageDirectory();
        String path = req.optString("path", "");
        File dir = path.isEmpty() ? root : new File(path);
        File real;
        try {
            real = dir.getCanonicalFile();
        } catch (IOException e) {
            return "path tidak valid";
        }
        if (!real.getPath().equals(root.getPath()) && !real.getPath().startsWith(root.getPath() + File.separator)) {
            return "di luar penyimpanan HP";
        }
        if (!real.isDirectory()) return "bukan folder: " + real.getPath();
        File[] files = real.listFiles();
        if (files == null) return "tidak bisa membaca folder ini";
        Arrays.sort(files, (a, b) -> a.isDirectory() != b.isDirectory()
                ? (a.isDirectory() ? -1 : 1) : a.getName().compareToIgnoreCase(b.getName()));
        JSONArray entries = new JSONArray();
        for (File f : files) {
            entries.put(new JSONObject().put("name", f.getName()).put("dir", f.isDirectory())
                    .put("size", f.isFile() ? f.length() : 0));
        }
        res.put("path", real.getPath());
        res.put("parent", real.getPath().equals(root.getPath()) ? "" : real.getParent());
        res.put("entries", entries);
        return null;
    }

    // ----

    private void stopAll() {
        stopGps((LocationManager) app.getSystemService(Context.LOCATION_SERVICE));
        BluetoothAdapter bt = BluetoothAdapter.getDefaultAdapter();
        if (bt != null) stopBt(bt);
        if (nfcOn) nfc(false);
    }
}
