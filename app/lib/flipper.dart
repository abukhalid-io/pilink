import 'dart:async';

import 'package:flutter/material.dart';

// The look of PiLink Hub on the Pi: an orange one-bit LCD, dark body, Unifont pixel text.
const fOrange = Color(0xFFFF8200);
const fInk = Color(0xFF180A00);
const fBody = Color(0xFF2B2B2B);
const fPanel = Color(0xFF1F1F1F);

ThemeData flipperTheme() {
  final scheme = ColorScheme.fromSeed(seedColor: fOrange, brightness: Brightness.dark).copyWith(
    primary: fOrange,
    onPrimary: fInk,
    surface: fPanel,
    onSurface: const Color(0xFFE8E8E8),
  );
  final lcd = RoundedRectangleBorder(
    borderRadius: BorderRadius.circular(12),
    side: const BorderSide(color: fOrange, width: 2),
  );
  return ThemeData(
    colorScheme: scheme,
    fontFamily: 'Unifont',
    scaffoldBackgroundColor: Colors.black,
    dialogTheme: DialogThemeData(backgroundColor: fPanel, shape: lcd),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: fOrange,
      contentTextStyle: const TextStyle(color: fInk, fontFamily: 'Unifont', fontSize: 16),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      behavior: SnackBarBehavior.floating,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: fOrange,
        foregroundColor: fInk,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    ),
    tooltipTheme: const TooltipThemeData(
      decoration: BoxDecoration(color: fOrange, borderRadius: BorderRadius.all(Radius.circular(6))),
      textStyle: TextStyle(color: fInk, fontFamily: 'Unifont', fontSize: 14),
    ),
  );
}

/// The sleeping Flipper dolphin (frames from the Flipper Zero firmware), drawn pixel-sharp.
class SleepingDolphin extends StatefulWidget {
  const SleepingDolphin({super.key, this.scale = 3});

  final double scale;

  @override
  State<SleepingDolphin> createState() => _SleepingDolphinState();
}

class _SleepingDolphinState extends State<SleepingDolphin> {
  static const _order = [0, 1, 0, 1, 0, 1, 2, 3, 2, 3]; // from its meta.txt, 2 frames per second
  late final Timer _timer;
  int _step = 0;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(milliseconds: 500), (_) => setState(() => _step++));
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      'assets/dolphin/sleep-${_order[_step % _order.length]}.png',
      width: 128 * widget.scale,
      height: 64 * widget.scale,
      filterQuality: FilterQuality.none,
      // The PNGs are black on white: multiplying keeps the black and turns white into LCD orange.
      color: fOrange,
      colorBlendMode: BlendMode.multiply,
    );
  }
}

/// An orange LCD panel in a dark bezel, like the hub's screen.
class LcdCard extends StatelessWidget {
  const LcdCard({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: fBody, borderRadius: BorderRadius.circular(24)),
      child: Container(
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: const Color(0xFF0C0C0C), borderRadius: BorderRadius.circular(12)),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
          decoration: BoxDecoration(color: fOrange, borderRadius: BorderRadius.circular(4)),
          child: DefaultTextStyle(
            style: const TextStyle(color: fInk, fontFamily: 'Unifont', fontSize: 20),
            textAlign: TextAlign.center,
            child: child,
          ),
        ),
      ),
    );
  }
}
