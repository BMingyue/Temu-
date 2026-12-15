"""Serve the prebuilt workbench on loopback, proxying only its local API."""
import http.client
import json
import os
from pathlib import Path
from http.server import SimpleHTTPRequestHandler
from urllib.parse import unquote, urlsplit
from backend import BoundedThreadingHTTPServer, MAX_REQUEST_BYTES, local_request_headers, request_size
from workbench_version import health_identity

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / 'web-dist'
BACKEND_PORT = int(os.environ.get('TEMU_WORKBENCH_PORT', '18769'))
WEB_PORT = int(os.environ.get('TEMU_WORKBENCH_WEB_PORT', '5173'))
HOP_HEADERS = {'connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailers','transfer-encoding','upgrade'}


class Handler(SimpleHTTPRequestHandler):
    timeout = 30
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml'}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def log_message(self, *args):
        pass

    def local_host(self):
        return local_request_headers(self.headers)

    def _body_chunks(self, remaining):
        while remaining:
            chunk = self.rfile.read(min(remaining, 65536))
            if not chunk:
                raise EOFError("Incomplete request")
            remaining -= len(chunk)
            yield chunk

    def proxy(self):
        if not self.local_host():
            return self.send_error(403)
        try:
            size = request_size(self.headers)
        except ValueError:
            return self.send_error(400)
        if size > MAX_REQUEST_BYTES:
            return self.send_error(413)
        body = self._body_chunks(size) if size else None
        headers = {k:v for k,v in self.headers.items() if k.lower() not in HOP_HEADERS | {'host'}}
        # The native picker may wait 120 seconds and batches can contain 5,000 images.
        timeout = {
            '/api/launch/image-stamp/pick': 130,
            '/api/launch/image-stamp/scan': 180,
            '/api/launch/image-stamp/run': 7200,
        }.get(self.path, 60)
        connection = http.client.HTTPConnection('127.0.0.1', BACKEND_PORT, timeout=timeout)
        started = False
        try:
            connection.request(self.command, self.path, body=body, headers=headers)
            response = connection.getresponse()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in HOP_HEADERS | {'server','date'}:
                    self.send_header(key, value)
            self.send_header('Connection', 'close')
            self.end_headers()
            started = True
            if self.command != 'HEAD':
                while chunk := response.read(65536):
                    self.wfile.write(chunk)
        except EOFError:
            if not started:
                self.send_error(400, 'Incomplete request')
        except (OSError, http.client.HTTPException):
            if not started:
                self.send_error(502, 'Local data service unavailable')
        finally:
            connection.close()
            self.close_connection = True

    def end_headers(self):
        # HTML must be revalidated after an in-place upgrade.
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def version(self, head=False):
        data = json.dumps({'service':'temu-workbench-web', **health_identity()}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if not head:
            self.wfile.write(data)

    def do_GET(self):
        if not self.local_host():
            return self.send_error(403)
        if urlsplit(self.path).path == '/__workbench__/version':
            return self.version()
        if urlsplit(self.path).path.startswith('/api/'):
            return self.proxy()
        self.static()

    def do_HEAD(self):
        if not self.local_host():
            return self.send_error(403)
        if urlsplit(self.path).path == '/__workbench__/version':
            return self.version(head=True)
        if urlsplit(self.path).path.startswith('/api/'):
            return self.proxy()
        self.static(head=True)

    def static(self, head=False):
        route = unquote(urlsplit(self.path).path)
        candidate = (STATIC / ('index.html' if route == '/' else route.lstrip('/'))).resolve()
        if not candidate.is_relative_to(STATIC.resolve()) or not candidate.is_file():
            return self.send_error(404)
        self.path = '/' + candidate.relative_to(STATIC.resolve()).as_posix()
        return super().do_HEAD() if head else super().do_GET()

    def do_POST(self):
        if urlsplit(self.path).path.startswith('/api/'):
            return self.proxy()
        self.send_error(404)

    def do_OPTIONS(self):
        if urlsplit(self.path).path.startswith('/api/'):
            return self.proxy()
        self.send_error(404)


if __name__ == '__main__':
    if not (STATIC / 'index.html').is_file():
        raise SystemExit('Missing web-dist/index.html')
    BoundedThreadingHTTPServer(('127.0.0.1', WEB_PORT), Handler).serve_forever()
