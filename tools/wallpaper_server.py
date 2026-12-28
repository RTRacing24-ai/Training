#!/usr/bin/env python3
"""TrainLog live wallpaper helper (Windows).

Serves your CURRENT desktop wallpaper on this computer only (127.0.0.1), so the
TrainLog web app can show it as its background and follow it when it changes.
Nothing leaves your computer. Stop it with Ctrl+C (or end pythonw in Task Manager).

Usage:  python wallpaper_server.py            (port 8765)
        python wallpaper_server.py 8765 C:\\path\\to\\test.jpg   (fixed file, for testing)
"""
import os, sys, json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
FIXED = sys.argv[2] if len(sys.argv) > 2 else None


def wallpaper_path():
    if FIXED:
        return FIXED
    try:
        import ctypes
        buf = ctypes.create_unicode_buffer(520)
        ctypes.windll.user32.SystemParametersInfoW(0x0073, 520, buf, 0)  # SPI_GETDESKWALLPAPER
        if buf.value and os.path.isfile(buf.value):
            return buf.value
    except Exception:
        pass
    alt = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper')
    return alt if os.path.isfile(alt) else None


def kind(head):
    if head.startswith(b'\xff\xd8'): return 'image/jpeg'
    if head.startswith(b'\x89PNG'): return 'image/png'
    if head.startswith(b'BM'): return 'image/bmp'
    if head[:4] == b'RIFF' and head[8:12] == b'WEBP': return 'image/webp'
    return 'image/jpeg'  # TranscodedWallpaper is a JPEG without extension


class H(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Cache-Control', 'no-store')

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def do_GET(self):
        p = wallpaper_path()
        if self.path.startswith('/info'):
            body = b'{"ok":false}'
            if p:
                st = os.stat(p)
                body = json.dumps({'ok': True, 'sig': f'{p}|{st.st_mtime_ns}|{st.st_size}'}).encode()
            self.send_response(200); self._cors(); self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body); return
        if self.path.startswith('/wallpaper') and p:
            try:
                with open(p, 'rb') as f: data = f.read()
            except OSError:
                data = None
            if data:
                self.send_response(200); self._cors(); self.send_header('Content-Type', kind(data[:16]))
                self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data); return
        self.send_response(404); self._cors(); self.end_headers()

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    print(f'TrainLog wallpaper helper running on http://127.0.0.1:{PORT}  (wallpaper: {wallpaper_path()})')
    print('Leave this window open. Press Ctrl+C to stop.')
    ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
