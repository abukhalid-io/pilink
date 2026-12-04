import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Modifier bits understood by the native side's "key" call.
class Mods {
  static const shift = 1, ctrl = 2, alt = 4, superKey = 8;
}

/// A Pi that answered the search.
class FoundPi {
  final String name, host;
  final int port;
  const FoundPi(this.name, this.host, this.port);
}

/// Bridge to the native side (USB link, VNC client, audio, mic, sensors).
class PiLink {
  static const _ch = MethodChannel('pilink');

  final status = ValueNotifier<String?>('Menyiapkan…');
  final screenSize = ValueNotifier<Size?>(null);
  final features = ValueNotifier<Map<String, bool>>({'audio': true, 'mic': false, 'sensors': false, 'camera': false, 'internet': false});
  final cameraFront = ValueNotifier<bool>(false);

  /// 'usb', 'net' or null when not connected.
  final connection = ValueNotifier<String?>(null);
  void Function(String message)? onMessage;
  int? textureId;

  /// Last network address used (Tailscale IP or name of the Pi), port and PIN.
  String host = '', pin = '';
  int port = 7777;

  Future<void> init() async {
    _ch.setMethodCallHandler(_onCall);
    final m = await _ch.invokeMapMethod<String, dynamic>('init');
    textureId = m!['textureId'] as int;
    features.value = {for (final f in ['audio', 'mic', 'sensors', 'camera', 'internet']) f: m[f] as bool};
    cameraFront.value = m['cameraFront'] as bool;
    host = m['host'] as String;
    port = m['port'] as int;
    pin = m['pin'] as String;
  }

  Future<dynamic> _onCall(MethodCall c) async {
    switch (c.method) {
      case 'status':
        status.value = c.arguments as String?;
      case 'resize':
        final a = c.arguments as Map;
        screenSize.value = Size((a['w'] as int).toDouble(), (a['h'] as int).toDouble());
      case 'feature':
        final a = c.arguments as Map;
        final name = a['name'] as String;
        features.value = {...features.value, name: a['on'] as bool};
        final err = a['error'] as String?;
        if (err != null) onMessage?.call('${_featureName(name)}: $err');
      case 'link':
        connection.value = c.arguments as String?;
      case 'cameraFront':
        cameraFront.value = c.arguments as bool;
    }
  }

  static String _featureName(String n) =>
      const {'audio': 'Suara Pi', 'mic': 'Mikrofon', 'sensors': 'Sensor', 'camera': 'Kamera', 'internet': 'Internet'}[n] ?? n;

  void connectNet(String host, int port, String pin) {
    this.host = host;
    this.port = port;
    this.pin = pin;
    _ch.invokeMethod('connectNet', {'host': host, 'port': port, 'pin': pin});
  }

  void disconnect() => _ch.invokeMethod('disconnect');

  /// Looks for Pis on the same Wi-Fi, plus the last address used (takes about 1.5 s).
  Future<List<FoundPi>> scan() async {
    final list = await _ch.invokeListMethod<Map>('scan') ?? const [];
    return [for (final m in list) FoundPi(m['name'] as String, m['host'] as String, m['port'] as int)];
  }

  void setCameraFront(bool front) {
    cameraFront.value = front;
    _ch.invokeMethod('cameraFront', {'front': front});
  }

  void pointer(int mask, int x, int y) => _ch.invokeMethod('pointer', [mask, x, y]);

  void key(int keysym, [int mods = 0]) => _ch.invokeMethod('key', {'keysym': keysym, 'mods': mods});

  void type(String text) => _ch.invokeMethod('type', {'text': text});

  void setFeature(String name, bool on) => _ch.invokeMethod('setFeature', {'name': name, 'on': on});

  /// Opens the system speech recognizer; returns the recognized text or null.
  Future<String?> voice() => _ch.invokeMethod<String>('voice');
}
