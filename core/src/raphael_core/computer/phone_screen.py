import base64
import socket
import threading
import zlib

from .rfb_view import Rfb, WebSocket


class Screen:
    def __init__(self):
        self.socket = None
        self.closed = threading.Event()
        self.write_lock = threading.Lock()
        self.pixels = None

    def connect(self, origin, token, revision, password):
        host = origin.removeprefix("http://")
        port = int(host.rsplit(":", 1)[1])
        self.socket = sock = socket.create_connection(("127.0.0.1", port), timeout=10)
        if self.closed.is_set():
            sock.close()
            raise EOFError
        self.stream = WebSocket(sock, host, f"/{token}/websockify/{revision}", origin=origin)
        self.rfb = Rfb(self)
        self.width, self.height = self.rfb.authenticate(password)
        sock.settimeout(None)

    def sendall(self, data):
        with self.write_lock:
            if self.closed.is_set():
                raise EOFError
            self.stream.sendall(data)

    def recv(self, size):
        return self.stream.recv(size)

    def picture(self):
        if self.pixels is None:
            self.pixels = bytearray(self.rfb.frame())
        else:
            for update in self.rfb.updates((0, 0, self.width, self.height), incremental=True):
                if update is None:
                    break
                x, y, w, h, data = update
                for row in range(h):
                    start = ((y + row) * self.width + x) * 4
                    self.pixels[start:start + w*4] = data[row*w*4:(row+1)*w*4]
        image = zlib.compress(self.pixels, level=1)
        return base64.b64encode(image).decode("ascii"), None

    def close(self):
        self.closed.set()
        if self.socket:
            try:
                self.socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.socket.close()
