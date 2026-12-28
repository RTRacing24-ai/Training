#!/usr/bin/env python3
"""TrainLog live wallpaper helper (Windows).

Hands out your CURRENT desktop wallpaper to the TrainLog app, on this computer only.
Read-only: it never changes any file. Stop it with Ctrl+C (or end pythonw in Task Manager).

Safety: listens on 127.0.0.1 only, accepts only Host localhost/127.0.0.1, requires the
header X-App: 1, and only lets the TrainLog site (and localhost for testing) read the answer.

Usage:  python wallpaper_server.py                       (port 8765)
        python wallpaper_server.py 8765 C:\\test.jpg        (fixed file, for testing)
"""
import os, sys, glob
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
FIXED = sys.argv[2] if len(sys.argv) > 2 else None
SITE = 'https://rtracing24-ai.github.io'


def wallpaper_path():
    if FIXED:
        return FIXED
    th = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Themes')
    # several screens: TranscodedWallpaper plus Transcoded_000, _001 ... -> newest wins
    files = [f for f in glob.glob(os.path.join(th, 'Transcoded*')) if os.path.isfile(f)]
    if files:
        return max(files, key=os.path.getmtime)
    try:
        import ctypes
        buf = ctypes.create_unicode_buffer(520)
        ctypes.windll.user32.SystemParametersInfoW(0x0073, 520, buf, 0)  # SPI_GETDESKWALLPAPER
        if buf.value and os.path.isfile(buf.value):
            return buf.value
    except Exception:
        pass
    return None


def kind(head):
    if head.startswith(b'\x89PNG'): return 'image/png'
    if head.startswith(b'BM'): return 'image/bmp'
    if head[:4] == b'RIFF' and head[8:12] == b'WEBP': return 'image/webp'
    return 'image/jpeg'  # TranscodedWallpaper is a JPEG without a file ending


def origin_ok(o):
    if not o: return True
    if o == SITE: return True
    h = urlparse(o).hostname
    return h in ('localhost', '127.0.0.1')


class H(BaseHTTPRequestHandler):
    def _host_ok(self):
        return (self.headers.get('Host') or '').split(':')[0] in ('localhost', '127.0.0.1')

    def _cors(self):
        o = self.headers.get('Origin')
        if o and origin_ok(o):
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'X-App, X-Have')
        self.send_header('Access-Control-Expose-Headers', 'X-Sig')
        self.send_header('Cache-Control', 'no-store')

    def _end(self, code):
        self.send_response(code); self._cors(); self.send_header('Content-Length', '0'); self.end_headers()

    def do_OPTIONS(self):
        if not self._host_ok() or not origin_ok(self.headers.get('Origin')): return self._end(403)
        self._end(204)

    def do_GET(self):
        if not self._host_ok() or not origin_ok(self.headers.get('Origin')) or self.headers.get('X-App') != '1':
            return self._end(403)
        if not self.path.startswith('/desktop'): return self._end(404)
        p = wallpaper_path()
        if not p: return self._end(404)
        try:
            st = os.stat(p)
            sig = f'{st.st_mtime_ns}-{st.st_size}'
            if self.headers.get('X-Have') == sig: return self._end(204)  # nothing new
            with open(p, 'rb') as f: data = f.read()
        except OSError:
            return self._end(404)
        self.send_response(200); self._cors(); self.send_header('X-Sig', sig)
        self.send_header('Content-Type', kind(data[:16])); self.send_header('Content-Length', str(len(data)))
        self.end_headers(); self.wfile.write(data)

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    print(f'TrainLog wallpaper helper on http://127.0.0.1:{PORT}  (wallpaper: {wallpaper_path()})')
    print('Leave this window open. Press Ctrl+C to stop.')
    ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
