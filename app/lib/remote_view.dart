import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'pilink.dart';

enum InputMode { touch, trackpad }

enum _S { none, pending, pan, move, long, drag, twoPending, pinch, scroll, twoDone }

/// Shows the Pi desktop and turns touches into mouse events.
///
/// Touch mode:    tap = click there, one-finger swipe = pan (when zoomed), long press = right click,
///                long press then move = left drag.
/// Trackpad mode: one finger moves the cursor, tap = click at the cursor, long press = right click,
///                long press then move = drag. The view follows the cursor when zoomed.
/// Both:          pinch = zoom, two-finger swipe = scroll wheel, two-finger tap = right click.
class RemoteView extends StatefulWidget {
  const RemoteView({super.key, required this.link, required this.screen, required this.mode});

  final PiLink link;
  final Size screen; // Pi framebuffer size in pixels
  final InputMode mode;

  @override
  State<RemoteView> createState() => RemoteViewState();
}

class RemoteViewState extends State<RemoteView> {
  static const _left = 1, _right = 4, _wheelUp = 8, _wheelDown = 16;
  static const _maxZoom = 8.0, _trackpadSpeed = 1.6, _slop = 10.0;

  Size _view = Size.zero;
  double _zoom = 1, _tx = 0, _ty = 0;
  double _cx = 0, _cy = 0;
  bool _cursorShown = false;

  final Map<int, Offset> _pts = {};
  _S _s = _S.none;
  Offset _down = Offset.zero, _last = Offset.zero;
  Offset _focal0 = Offset.zero, _lastFocal = Offset.zero;
  double _span0 = 0, _lastSpan = 0, _scrollAcc = 0;
  DateTime _twoStart = DateTime.now();
  Timer? _longTimer;

  @override
  void initState() {
    super.initState();
    _cx = widget.screen.width / 2;
    _cy = widget.screen.height / 2;
  }

  @override
  void didUpdateWidget(RemoteView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.screen != widget.screen) {
      _zoom = 1;
      _cx = widget.screen.width / 2;
      _cy = widget.screen.height / 2;
      _clamp();
    }
    if (widget.mode == InputMode.trackpad) _cursorShown = true;
  }

  @override
  void dispose() {
    _longTimer?.cancel();
    super.dispose();
  }

  void resetZoom() => setState(() {
        _zoom = 1;
        _clamp();
      });

  // ---- geometry

  double get _fit => _view.isEmpty
      ? 1
      : math.min(_view.width / widget.screen.width, _view.height / widget.screen.height);

  double get _scale => _fit * _zoom;

  void _clamp() {
    final s = _scale, w = widget.screen.width * s, h = widget.screen.height * s;
    _tx = w <= _view.width ? (_view.width - w) / 2 : _tx.clamp(_view.width - w, 0.0);
    _ty = h <= _view.height ? (_view.height - h) / 2 : _ty.clamp(_view.height - h, 0.0);
  }

  void _zoomAt(double factor, Offset f) {
    final old = _scale;
    _zoom = (_zoom * factor).clamp(1.0, _maxZoom);
    final s = _scale;
    _tx = f.dx - (f.dx - _tx) * s / old;
    _ty = f.dy - (f.dy - _ty) * s / old;
    _clamp();
  }

  void _cursorAt(Offset p) {
    _cx = ((p.dx - _tx) / _scale).clamp(0.0, widget.screen.width - 1);
    _cy = ((p.dy - _ty) / _scale).clamp(0.0, widget.screen.height - 1);
    _cursorShown = true;
  }

  void _moveCursor(Offset d) {
    _cx = (_cx + d.dx * _trackpadSpeed / _scale).clamp(0.0, widget.screen.width - 1);
    _cy = (_cy + d.dy * _trackpadSpeed / _scale).clamp(0.0, widget.screen.height - 1);
    _cursorShown = true;
    // keep the cursor on screen when zoomed in
    const m = 48.0;
    final sx = _tx + _cx * _scale, sy = _ty + _cy * _scale;
    if (sx < m) _tx += m - sx;
    if (sx > _view.width - m) _tx -= sx - (_view.width - m);
    if (sy < m) _ty += m - sy;
    if (sy > _view.height - m) _ty -= sy - (_view.height - m);
    _clamp();
  }

  // ---- pointer output

  void _send(int mask) => widget.link.pointer(mask, _cx.toInt(), _cy.toInt());

  void _click(int button) {
    _send(0);
    _send(button);
    _send(0);
  }

  // ---- touch

  bool get _touch => widget.mode == InputMode.touch;

  Offset get _focal {
    final p = _pts.values.take(2).toList();
    return (p[0] + p[1]) / 2;
  }

  double get _span {
    final p = _pts.values.take(2).toList();
    return (p[0] - p[1]).distance;
  }

  void _onDown(PointerDownEvent e) {
    _pts[e.pointer] = e.localPosition;
    setState(() {
      if (_pts.length == 1) {
        _s = _S.pending;
        _down = _last = e.localPosition;
        _longTimer?.cancel();
        _longTimer = Timer(const Duration(milliseconds: 450), () {
          if (_s == _S.pending) {
            _s = _S.long;
            HapticFeedback.mediumImpact();
          }
        });
      } else if (_pts.length == 2) {
        _longTimer?.cancel();
        if (_s == _S.drag) _send(0);
        _s = _S.twoPending;
        _twoStart = DateTime.now();
        _span0 = _lastSpan = _span;
        _focal0 = _lastFocal = _focal;
        _scrollAcc = 0;
      }
    });
  }

  void _onMove(PointerMoveEvent e) {
    if (!_pts.containsKey(e.pointer)) return;
    _pts[e.pointer] = e.localPosition;
    setState(() {
      if (_pts.length >= 2) {
        _twoMove();
      } else {
        _oneMove(e.localPosition);
      }
    });
  }

  void _oneMove(Offset p) {
    final d = p - _last;
    final moved = (p - _down).distance > _slop;
    if (_s == _S.pending && moved) {
      _longTimer?.cancel();
      _s = _touch ? _S.pan : _S.move;
    } else if (_s == _S.long && moved) {
      _s = _S.drag;
      if (_touch) _cursorAt(_down);
      _send(0);
      _send(_left);
    }
    switch (_s) {
      case _S.pan:
        _tx += d.dx;
        _ty += d.dy;
        _clamp();
      case _S.move:
        _moveCursor(d);
        _send(0);
      case _S.drag:
        if (_touch) {
          _cursorAt(p);
        } else {
          _moveCursor(d);
        }
        _send(_left);
      default:
        break;
    }
    _last = p;
  }

  void _twoMove() {
    final sp = _span, f = _focal;
    if (_s == _S.twoPending) {
      if ((sp - _span0).abs() > 3 * _slop) {
        _s = _S.pinch;
      } else if ((f - _focal0).distance > _slop) {
        _s = _S.scroll;
      }
    }
    if (_s == _S.pinch) {
      if (_lastSpan > 0) _zoomAt(sp / _lastSpan, f);
      _tx += f.dx - _lastFocal.dx;
      _ty += f.dy - _lastFocal.dy;
      _clamp();
    } else if (_s == _S.scroll) {
      _scrollAcc += f.dy - _lastFocal.dy;
      const step = 30.0;
      if (_touch) _cursorAt(f);
      while (_scrollAcc.abs() >= step) {
        _click(_scrollAcc > 0 ? _wheelUp : _wheelDown); // fingers down = content down
        _scrollAcc -= _scrollAcc.sign * step;
      }
    }
    _lastSpan = sp;
    _lastFocal = f;
  }

  void _onUp(PointerEvent e, {bool cancel = false}) {
    if (!_pts.containsKey(e.pointer)) return;
    setState(() {
      if (_pts.length == 2) {
        if (!cancel && _s == _S.twoPending && DateTime.now().difference(_twoStart).inMilliseconds < 300) {
          if (_touch) _cursorAt(_lastFocal);
          _click(_right);
        }
        if (_s == _S.twoPending || _s == _S.pinch || _s == _S.scroll) _s = _S.twoDone;
      }
      _pts.remove(e.pointer);
      if (_pts.isEmpty) {
        _longTimer?.cancel();
        if (!cancel && _s == _S.pending) {
          if (_touch) _cursorAt(e.localPosition);
          _click(_left);
        } else if (!cancel && _s == _S.long) {
          if (_touch) _cursorAt(_down);
          _click(_right);
        } else if (_s == _S.drag) {
          _send(0);
        }
        _s = _S.none;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, box) {
      final size = Size(box.maxWidth, box.maxHeight);
      if (size != _view) {
        _view = size;
        _clamp();
      }
      final s = _scale;
      return Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: _onDown,
        onPointerMove: _onMove,
        onPointerUp: _onUp,
        onPointerCancel: (e) => _onUp(e, cancel: true),
        child: Stack(children: [
          Positioned(
            left: _tx,
            top: _ty,
            width: widget.screen.width * s,
            height: widget.screen.height * s,
            child: Texture(
              textureId: widget.link.textureId!,
              filterQuality: s < 1.5 ? FilterQuality.medium : FilterQuality.none,
            ),
          ),
          if (_cursorShown)
            Positioned(
              left: _tx + _cx * s,
              top: _ty + _cy * s,
              child: const IgnorePointer(child: CustomPaint(size: Size(14, 22), painter: _ArrowPainter())),
            ),
        ]),
      );
    });
  }
}

class _ArrowPainter extends CustomPainter {
  const _ArrowPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final path = Path()
      ..moveTo(0, 0)
      ..lineTo(0, 18)
      ..lineTo(4.5, 13.5)
      ..lineTo(8, 21)
      ..lineTo(11, 19.5)
      ..lineTo(7.5, 12.5)
      ..lineTo(13, 12.5)
      ..close();
    canvas.drawPath(path, Paint()..color = Colors.white);
    canvas.drawPath(
        path,
        Paint()
          ..color = Colors.black
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.5);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
