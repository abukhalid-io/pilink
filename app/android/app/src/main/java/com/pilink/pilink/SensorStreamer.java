package com.pilink.pilink;

import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Handler;
import android.os.HandlerThread;

import com.pilink.remote.core.Link;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Streams the tablet's sensors to the Pi as JSON lines, at most 10 readings per second per sensor. */
final class SensorStreamer implements SensorEventListener, Link.Channel {
    private static final int[] TYPES = {
        Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_MAGNETIC_FIELD, Sensor.TYPE_LIGHT,
        Sensor.TYPE_PROXIMITY, Sensor.TYPE_PRESSURE, Sensor.TYPE_GRAVITY, Sensor.TYPE_LINEAR_ACCELERATION,
        Sensor.TYPE_ROTATION_VECTOR, Sensor.TYPE_AMBIENT_TEMPERATURE, Sensor.TYPE_RELATIVE_HUMIDITY,
    };
    private static final String[] NAMES = {
        "accelerometer", "gyroscope", "magnetometer", "light", "proximity", "pressure", "gravity",
        "linear_acceleration", "rotation_vector", "temperature", "humidity",
    };

    private final SensorManager sm;
    private final AudioPlayer.Ended ended;
    private final long[] lastSent = new long[64];
    private HandlerThread thread;
    private Link link;

    SensorStreamer(SensorManager sm, AudioPlayer.Ended ended) {
        this.sm = sm;
        this.ended = ended;
    }

    void start(Link link) throws IOException {
        this.link = link;
        link.open(Link.CH_SENSORS, "sensors", this);
        thread = new HandlerThread("pilink-sensors");
        thread.start();
        Handler h = new Handler(thread.getLooper());
        for (int type : TYPES) {
            Sensor s = sm.getDefaultSensor(type);
            if (s != null) sm.registerListener(this, s, 50_000, h);
        }
    }

    void stop(Link link) {
        sm.unregisterListener(this);
        if (thread != null) thread.quitSafely();
        if (link != null) link.close(Link.CH_SENSORS);
        this.link = null;
    }

    @Override public void onSensorChanged(SensorEvent e) {
        int type = e.sensor.getType();
        long now = System.currentTimeMillis();
        if (type < lastSent.length) {
            if (now - lastSent[type] < 100) return;
            lastSent[type] = now;
        }
        String name = "sensor_" + type;
        for (int i = 0; i < TYPES.length; i++) if (TYPES[i] == type) name = NAMES[i];
        StringBuilder sb = new StringBuilder("{\"sensor\":\"").append(name).append("\",\"values\":[");
        for (int i = 0; i < e.values.length; i++) {
            float v = e.values[i];
            if (i > 0) sb.append(',');
            sb.append(Float.isFinite(v) ? Float.toString(v) : "null");
        }
        sb.append("],\"accuracy\":").append(e.accuracy).append(",\"t\":").append(now).append("}\n");
        Link l = link;
        if (l == null) return;
        byte[] b = sb.toString().getBytes(StandardCharsets.UTF_8);
        try {
            l.send(Link.DATA, Link.CH_SENSORS, b, 0, b.length);
        } catch (IOException ignored) {}
    }

    @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override public void onData(byte[] b, int off, int len) {}

    @Override public void onClosed(String reason) {
        sm.unregisterListener(this);
        link = null;
        ended.onEnded(reason);
    }
}
