#!/usr/bin/env python3
"""TrainLog live wallpaper helper (Windows).

Hands out your CURRENT desktop wallpaper to the TrainLog app, on this computer only.
Read-only: it never changes any file. Stop it with Ctrl+C (or end pythonw in Task Manager).

Safety: listens on 127.0.0.1 only, accepts only Host localhost/127.0.0.1, requires the
header X-App: 1, and only lets the TrainLog site (and localhost for testing) read the answer.

Usage:  python wallpaper_server.py                       (port 47615)
        python wallpaper_server.py 47615 C:\\test.jpg        (fixed file, for testing)
"""
import os, sys, glob, time, subprocess, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

BACKGROUND = '--background' in sys.argv
ARGS = [a for a in sys.argv[1:] if a != '--background']
PORT = int(ARGS[0]) if ARGS else 47615
FIXED = ARGS[1] if len(ARGS) > 1 else None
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


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # on Windows, reuse would let two helpers share the port


HERE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(HERE, 'helper_log.txt')


def log(msg):
    line = time.strftime('%Y-%m-%d %H:%M:%S  ') + str(msg)
    try:
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except OSError:
        pass
    if sys.stdout:
        print(msg)


def probe():
    """Ask the helper for the picture the way TrainLog does. Returns (ok, text)."""
    req = urllib.request.Request(f'http://127.0.0.1:{PORT}/desktop', headers={'X-App': '1', 'Origin': SITE})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=4) as r:
            n = len(r.read())
            return r.status == 200 and n > 0, f'picture received, {n // 1024} KB'
    except urllib.error.HTTPError as e:
        return False, f'the helper answered {e.code}' + (' (no wallpaper picture found)' if e.code == 404 else '')
    except Exception as e:
        return False, f'no answer ({e})'


def start_background():
    try:
        open(LOG, 'w').close()
    except OSError:
        pass
    log(f'Python {sys.version.split()[0]} at {sys.executable}')
    log(f'Wallpaper file: {wallpaper_path()}')
    if probe()[0]:
        log('OK: the helper was already running.')
        return True
    exe = os.path.join(os.path.dirname(sys.executable), 'pythonw.exe')
    exe = exe if os.path.isfile(exe) else sys.executable
    flags = 0x00000008 | 0x00000200 if os.name == 'nt' else 0  # detached, own process group
    subprocess.Popen([exe, os.path.abspath(__file__), str(PORT)] + ([FIXED] if FIXED else []), cwd=HERE, creationflags=flags,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    text = ''
    for _ in range(16):
        time.sleep(.5)
        ok, text = probe()
        if ok:
            log('OK: the helper is running, ' + text + '.')
            return True
    log('PROBLEM: ' + text)
    return False


if __name__ == '__main__':
    if BACKGROUND:
        sys.exit(0 if start_background() else 1)
    try:
        srv = Server(('127.0.0.1', PORT), H)
    except OSError as e:
        log(f'PROBLEM: could not open port {PORT}: {e}')
        sys.exit(1)
    log(f'Serving on http://127.0.0.1:{PORT}')
    srv.serve_forever()
