/// X11 keysyms used by VNC.
class Ks {
  static const backspace = 0xff08, tab = 0xff09, enter = 0xff0d, escape = 0xff1b, delete = 0xffff;
  static const home = 0xff50, left = 0xff51, up = 0xff52, right = 0xff53, down = 0xff54;
  static const pageUp = 0xff55, pageDown = 0xff56, end = 0xff57, insert = 0xff63;
  static const space = 0x20;
  static int f(int n) => 0xffbe + n - 1; // F1..F12

  static int forChar(int cp) {
    if (cp == 10) return enter;
    if (cp == 9) return tab;
    return cp < 0x100 ? cp : 0x01000000 | cp;
  }
}
