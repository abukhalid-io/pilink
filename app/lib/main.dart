import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'flipper.dart';
import 'keyboard_overlay.dart';
import 'keysyms.dart';
import 'pilink.dart';
import 'remote_view.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setPreferredOrientations([DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  runApp(const PiLinkApp());
}

class PiLinkApp extends StatelessWidget {
  const PiLinkApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PiLink',
      debugShowCheckedModeBanner: false,
      theme: flipperTheme(),
      home: const RemotePage(),
    );
  }
}

class RemotePage extends StatefulWidget {
  const RemotePage({super.key});

  @override
  State<RemotePage> createState() => _RemotePageState();
}

class _RemotePageState extends State<RemotePage> {
  final _link = PiLink();
  final _remoteKey = GlobalKey<RemoteViewState>();
  bool _ready = false;
  bool _toolbarOpen = true;
  bool _keyboard = false;
  InputMode _mode = InputMode.touch;

  // Off-screen text field for the system keyboard (the "Aa" button).
  static const _sentinel = '​​';
  final _ime = TextEditingController(text: _sentinel);
  final _imeFocus = FocusNode();

  @override
  void initState() {
    super.initState();
    _link.onMessage = _toast;
    _link.init().then((_) => setState(() => _ready = true));
  }

  void _toast(String msg) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), duration: const Duration(seconds: 3)));
  }

  void _onImeChanged(String v) {
    if (v.startsWith(_sentinel)) {
      final added = v.substring(_sentinel.length);
      if (added.isNotEmpty) _link.type(added);
    } else {
      var common = 0;
      while (common < v.length && common < _sentinel.length && v[common] == _sentinel[common]) {
        common++;
      }
      for (var i = common; i < _sentinel.length; i++) {
        _link.key(Ks.backspace);
      }
      if (v.length > common) _link.type(v.substring(common));
    }
    _ime.value = const TextEditingValue(
      text: _sentinel,
      selection: TextSelection.collapsed(offset: _sentinel.length),
    );
  }

  Future<void> _voice() async {
    try {
      final text = await _link.voice();
      if (text != null && text.isNotEmpty) {
        _link.type(text);
        _toast('Diketik: $text');
      }
    } on PlatformException catch (e) {
      _toast(e.message ?? 'Input suara gagal');
    }
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      resizeToAvoidBottomInset: false,
      body: !_ready
          ? const SizedBox()
          : Stack(
              children: [
                ValueListenableBuilder<Size?>(
                  valueListenable: _link.screenSize,
                  builder: (context, size, _) =>
                      size == null ? const SizedBox() : RemoteView(key: _remoteKey, link: _link, screen: size, mode: _mode),
                ),
                ValueListenableBuilder<String?>(
                  valueListenable: _link.status,
                  builder: (context, text, _) => text == null
                      ? const SizedBox()
                      : Container(
                          color: Colors.black.withValues(alpha: 0.85),
                          alignment: Alignment.center,
                          padding: const EdgeInsets.all(32),
                          child: LcdCard(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const SleepingDolphin(),
                                const SizedBox(height: 12),
                                Text(text),
                                const SizedBox(height: 16),
                                FilledButton.icon(
                                  style: FilledButton.styleFrom(backgroundColor: fInk, foregroundColor: fOrange),
                                  icon: const Icon(Icons.wifi_find),
                                  label: const Text('Cari Pi (Wi‑Fi / Tailscale)', style: TextStyle(fontSize: 18)),
                                  onPressed: _netDialog,
                                ),
                              ],
                            ),
                          ),
                        ),
                ),
                Positioned(
                  left: -1000,
                  child: SizedBox(
                    width: 10,
                    child: TextField(
                      controller: _ime,
                      focusNode: _imeFocus,
                      keyboardType: TextInputType.visiblePassword,
                      autocorrect: false,
                      enableSuggestions: false,
                      onChanged: _onImeChanged,
                      onSubmitted: (_) => _link.key(Ks.enter),
                      onEditingComplete: () {}, // keep the keyboard open after Enter
                    ),
                  ),
                ),
                if (_keyboard)
                  Positioned(
                    left: 0,
                    right: 0,
                    bottom: 0,
                    height: MediaQuery.of(context).size.height * 0.42,
                    child: KeyboardOverlay(link: _link, onHide: () => setState(() => _keyboard = false)),
                  ),
                // Bottom right, within reach of the right thumb; above the transparent keyboard when it is open.
                Positioned(
                  right: 8,
                  bottom: _keyboard ? MediaQuery.of(context).size.height * 0.42 + 8 : 8,
                  child: _toolbar(),
                ),
              ],
            ),
    );
  }

  Widget _toolbar() {
    return ValueListenableBuilder<Map<String, bool>>(
      valueListenable: _link.features,
      builder: (context, f, _) => Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: fPanel.withValues(alpha: 0.92),
          borderRadius: BorderRadius.circular(26),
          border: Border.all(color: fOrange, width: 2),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            // Reversed: the most used buttons (touch mode, fit, keyboard) end up next to the thumb.
            if (_toolbarOpen) ...<Widget>[
              _btn(
                _mode == InputMode.touch ? Icons.touch_app : Icons.mouse,
                _mode == InputMode.touch ? 'Mode sentuh (ketuk = klik di situ)' : 'Mode trackpad (geser = gerakkan kursor)',
                _mode == InputMode.trackpad,
                () => setState(() => _mode = _mode == InputMode.touch ? InputMode.trackpad : InputMode.touch),
              ),
              _btn(Icons.zoom_out_map, 'Pas layar (reset zoom)', false, () => _remoteKey.currentState?.resetZoom()),
              _btn(Icons.keyboard, 'Keyboard transparan', _keyboard, () => setState(() => _keyboard = !_keyboard)),
              _btn(Icons.text_fields, 'Keyboard sistem', false, () {
                _imeFocus.requestFocus();
                SystemChannels.textInput.invokeMethod('TextInput.show');
              }),
              _btn(Icons.keyboard_voice, 'Ketik dengan suara', false, _voice),
              _btn(
                f['audio'] == true ? Icons.volume_up : Icons.volume_off,
                'Suara Pi ke tablet',
                f['audio'] == true,
                () => _link.setFeature('audio', f['audio'] != true),
              ),
              _btn(
                f['mic'] == true ? Icons.mic : Icons.mic_off,
                'Mikrofon tablet ke Pi',
                f['mic'] == true,
                () => _link.setFeature('mic', f['mic'] != true),
              ),
              _btn(Icons.sensors, 'Sensor tablet ke Pi', f['sensors'] == true, () => _link.setFeature('sensors', f['sensors'] != true)),
              _btn(
                f['camera'] == true ? Icons.videocam : Icons.videocam_off,
                'Kamera tablet jadi webcam Pi',
                f['camera'] == true,
                () => _link.setFeature('camera', f['camera'] != true),
              ),
              _btn(Icons.public, 'Internet tablet ke Pi (USB)', f['internet'] == true,
                  () => _link.setFeature('internet', f['internet'] != true)),
              ValueListenableBuilder<bool>(
                valueListenable: _link.cameraFront,
                builder: (context, front, _) =>
                    _btn(Icons.cameraswitch, front ? 'Kamera depan' : 'Kamera belakang', front, () => _link.setCameraFront(!front)),
              ),
              ValueListenableBuilder<String?>(
                valueListenable: _link.connection,
                builder: (context, conn, _) => conn == 'net'
                    ? _btn(Icons.link_off, 'Putuskan jaringan', false, _link.disconnect)
                    : _btn(Icons.wifi_find, 'Cari Pi (Wi‑Fi / Tailscale)', false, _netDialog),
              ),
            ].reversed,
            // Last, so the button that opens and closes the bar sits right under the thumb.
            _btn(_toolbarOpen ? Icons.chevron_right : Icons.menu, 'Menu', false, () => setState(() => _toolbarOpen = !_toolbarOpen)),
          ],
        ),
      ),
    );
  }

  Future<void> _netDialog() async {
    final host = TextEditingController(text: _link.host);
    final port = TextEditingController(text: '${_link.port}');
    final pin = TextEditingController(text: _link.pin);
    var search = _link.scan();
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialog) => AlertDialog(
          title: const Text('Cari Pi'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                FutureBuilder<List<FoundPi>>(
                  future: search,
                  builder: (context, snap) {
                    final done = snap.connectionState == ConnectionState.done;
                    final found = snap.data ?? const <FoundPi>[];
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(child: Text(done ? 'Pi yang ditemukan: ${found.length}' : 'Mencari Pi di Wi‑Fi ini…')),
                            if (done)
                              IconButton(
                                icon: const Icon(Icons.refresh),
                                tooltip: 'Cari lagi',
                                onPressed: () => setDialog(() => search = _link.scan()),
                              )
                            else
                              const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                          ],
                        ),
                        if (done && found.isEmpty)
                          const Text('Tidak ada. Pastikan tablet dan Pi di Wi‑Fi yang sama, atau isi alamat Tailscale Pi di bawah.'),
                        for (final f in found)
                          ListTile(
                            dense: true,
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.developer_board),
                            title: Text(f.name),
                            subtitle: Text('${f.host}:${f.port}'),
                            selected: host.text == f.host && port.text == '${f.port}',
                            onTap: () => setDialog(() {
                              host.text = f.host;
                              port.text = '${f.port}';
                            }),
                          ),
                      ],
                    );
                  },
                ),
                const Divider(),
                const Text(
                  'Pilih Pi di atas, atau isi alamatnya (Tailscale: 100.x.y.z).\n'
                  'PIN tampil di akhir instalasi PiLink di Pi.',
                ),
                TextField(
                  controller: host,
                  decoration: const InputDecoration(labelText: 'Alamat Pi (mis. 192.168.1.20 atau 100.x.y.z)'),
                  keyboardType: TextInputType.url,
                  autocorrect: false,
                ),
                TextField(
                  controller: port,
                  decoration: const InputDecoration(labelText: 'Port'),
                  keyboardType: TextInputType.number,
                ),
                TextField(
                  controller: pin,
                  decoration: const InputDecoration(labelText: 'PIN'),
                  keyboardType: TextInputType.number,
                  obscureText: true,
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Batal')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Sambung')),
          ],
        ),
      ),
    );
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    final p = int.tryParse(port.text.trim());
    if (ok == true && host.text.trim().isNotEmpty && p != null) {
      _link.connectNet(host.text.trim(), p, pin.text.trim());
    }
  }

  Widget _btn(IconData icon, String tip, bool on, VoidCallback onTap) {
    // Like the hub's selected row: an active button is inverted, orange with a dark icon.
    return IconButton(
      icon: Icon(icon, color: on ? fInk : fOrange),
      style: IconButton.styleFrom(backgroundColor: on ? fOrange : Colors.transparent),
      tooltip: tip,
      onPressed: onTap,
    );
  }
}
