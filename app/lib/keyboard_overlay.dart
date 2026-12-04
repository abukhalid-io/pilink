import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'keysyms.dart';
import 'pilink.dart';

enum _Mod { shift, ctrl, alt, win, fn }

class _K {
  const _K(this.label, this.keysym, {this.fnLabel, this.fnKeysym, this.flex = 1, this.mod})
      : shiftLabel = null,
        shiftKeysym = null;

  /// A printable key: [base] and its shifted character.
  _K.ch(String base, String shifted, {this.fnLabel, this.fnKeysym})
      : label = base,
        keysym = base.codeUnitAt(0),
        shiftLabel = shifted,
        shiftKeysym = shifted.codeUnitAt(0),
        flex = 1,
        mod = null;

  final String label;
  final int keysym;
  final String? shiftLabel, fnLabel;
  final int? shiftKeysym, fnKeysym;
  final double flex;
  final _Mod? mod;
}

const _hide = -1;

List<_K> _letters(String s) => [for (final c in s.split('')) _K.ch(c, c.toUpperCase())];

final _rows = <List<_K>>[
  [
    _K.ch('`', '~', fnLabel: 'Esc', fnKeysym: Ks.escape),
    for (var i = 1; i <= 10; i++)
      _K.ch('${i % 10}', '!@#\$%^&*()'[i - 1], fnLabel: 'F$i', fnKeysym: Ks.f(i)),
    _K.ch('-', '_', fnLabel: 'F11', fnKeysym: Ks.f(11)),
    _K.ch('=', '+', fnLabel: 'F12', fnKeysym: Ks.f(12)),
    const _K('⌫', Ks.backspace, flex: 1.5),
  ],
  [
    const _K('Tab', Ks.tab, flex: 1.5),
    ..._letters('qwertyuiop'),
    _K.ch('[', '{'),
    _K.ch(']', '}'),
    _K.ch('\\', '|'),
  ],
  [
    const _K('Esc', Ks.escape, flex: 1.75),
    ..._letters('asdfghjkl'),
    _K.ch(';', ':'),
    _K.ch("'", '"'),
    const _K('Enter', Ks.enter, flex: 1.75),
  ],
  [
    const _K('Shift', 0, flex: 2.5, mod: _Mod.shift),
    ..._letters('zxcvbnm'),
    _K.ch(',', '<'),
    _K.ch('.', '>'),
    _K.ch('/', '?'),
    const _K('↑', Ks.up, fnLabel: 'PgUp', fnKeysym: Ks.pageUp),
    const _K('Del', Ks.delete, fnLabel: 'Ins', fnKeysym: Ks.insert),
  ],
  [
    const _K('Ctrl', 0, flex: 1.5, mod: _Mod.ctrl),
    const _K('Fn', 0, mod: _Mod.fn),
    const _K('Win', 0, flex: 1.25, mod: _Mod.win),
    const _K('Alt', 0, flex: 1.25, mod: _Mod.alt),
    const _K('Spasi', Ks.space, flex: 5.5),
    const _K('←', Ks.left, fnLabel: 'Home', fnKeysym: Ks.home),
    const _K('↓', Ks.down, fnLabel: 'PgDn', fnKeysym: Ks.pageDown),
    const _K('→', Ks.right, fnLabel: 'End', fnKeysym: Ks.end),
    const _K('⌄', _hide),
  ],
];

/// A see-through PC keyboard drawn over the Pi screen.
/// Shift, Ctrl, Alt and Win apply to the next key; Fn stays on until tapped again.
/// Long-press ⌄ to change how see-through it is.
class KeyboardOverlay extends StatefulWidget {
  const KeyboardOverlay({super.key, required this.link, required this.onHide});

  final PiLink link;
  final VoidCallback onHide;

  @override
  State<KeyboardOverlay> createState() => _KeyboardOverlayState();
}

class _KeyboardOverlayState extends State<KeyboardOverlay> {
  static const _opacities = [0.9, 0.6, 0.35];
  final _mods = <_Mod>{};
  int _opacity = 1;

  void _press(_K k) {
    if (k.keysym == _hide) {
      widget.onHide();
      return;
    }
    if (k.mod != null) {
      setState(() => _mods.contains(k.mod) ? _mods.remove(k.mod) : _mods.add(k.mod!));
      return;
    }
    final shift = _mods.contains(_Mod.shift);
    final combo = _mods.contains(_Mod.ctrl) || _mods.contains(_Mod.alt) || _mods.contains(_Mod.win);
    var ks = k.keysym;
    var mods = 0;
    if (_mods.contains(_Mod.fn) && k.fnKeysym != null) {
      ks = k.fnKeysym!;
      if (shift) mods |= Mods.shift;
    } else if (shift && k.shiftKeysym != null && !combo) {
      ks = k.shiftKeysym!; // type the shifted character itself
    } else if (shift) {
      mods |= Mods.shift; // Shift+arrow, Ctrl+Shift+T, ...
    }
    if (_mods.contains(_Mod.ctrl)) mods |= Mods.ctrl;
    if (_mods.contains(_Mod.alt)) mods |= Mods.alt;
    if (_mods.contains(_Mod.win)) mods |= Mods.superKey;
    widget.link.key(ks, mods);
    if (_mods.any((m) => m != _Mod.fn)) setState(() => _mods.removeWhere((m) => m != _Mod.fn));
  }

  @override
  Widget build(BuildContext context) {
    final shift = _mods.contains(_Mod.shift), fn = _mods.contains(_Mod.fn);
    return Opacity(
      opacity: _opacities[_opacity],
      child: Container(
        color: Colors.black.withValues(alpha: 0.25),
        padding: const EdgeInsets.all(4),
        child: Column(children: [
          for (final row in _rows)
            Expanded(
              child: Row(children: [
                for (final k in row)
                  Expanded(
                    flex: (k.flex * 100).round(),
                    child: _KeyButton(
                      label: fn && k.fnLabel != null ? k.fnLabel! : (shift && k.shiftLabel != null ? k.shiftLabel! : k.label),
                      active: k.mod != null && _mods.contains(k.mod),
                      repeat: k.mod == null && k.keysym != _hide,
                      onPress: () => _press(k),
                      onLongPress: k.keysym == _hide ? () => setState(() => _opacity = (_opacity + 1) % _opacities.length) : null,
                    ),
                  ),
              ]),
            ),
        ]),
      ),
    );
  }
}

class _KeyButton extends StatefulWidget {
  const _KeyButton({required this.label, required this.active, required this.repeat, required this.onPress, this.onLongPress});

  final String label;
  final bool active, repeat;
  final VoidCallback onPress;
  final VoidCallback? onLongPress;

  @override
  State<_KeyButton> createState() => _KeyButtonState();
}

class _KeyButtonState extends State<_KeyButton> {
  bool _down = false;
  Timer? _timer;

  void _start() {
    setState(() => _down = true);
    HapticFeedback.selectionClick();
    if (widget.onLongPress != null) {
      _timer = Timer(const Duration(milliseconds: 500), () {
        _timer = null;
        widget.onLongPress!();
      });
      return; // fires on release unless it was a long press
    }
    widget.onPress();
    if (widget.repeat) {
      _timer = Timer(const Duration(milliseconds: 400), () {
        _timer = Timer.periodic(const Duration(milliseconds: 60), (_) => widget.onPress());
      });
    }
  }

  void _end() {
    if (widget.onLongPress != null && _timer != null) widget.onPress();
    _timer?.cancel();
    _timer = null;
    if (mounted) setState(() => _down = false);
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final fill = _down
        ? Colors.white.withValues(alpha: 0.5)
        : widget.active
            ? const Color(0xFFFF8200).withValues(alpha: 0.75)
            : Colors.white.withValues(alpha: 0.12);
    return Listener(
      onPointerDown: (_) => _start(),
      onPointerUp: (_) => _end(),
      onPointerCancel: (_) => _end(),
      child: Container(
        margin: const EdgeInsets.all(2),
        decoration: BoxDecoration(
          color: fill,
          borderRadius: BorderRadius.circular(6),
          border: Border.all(color: Colors.white.withValues(alpha: 0.35)),
        ),
        alignment: Alignment.center,
        child: Text(
          widget.label,
          maxLines: 1,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 16,
            shadows: [Shadow(blurRadius: 3, color: Colors.black)],
          ),
        ),
      ),
    );
  }
}
