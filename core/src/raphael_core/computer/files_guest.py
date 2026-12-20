import base64
import codecs
import contextlib
import difflib
import errno
import hashlib
import json
import os
import secrets
import stat
import sys
import tempfile
import threading
import time

CHUNK = 1 << 20
SAFE = hasattr(os, "O_NOFOLLOW") and os.open in os.supports_dir_fd
WRITING = [threading.Lock() for _ in range(64)]
ALONE_SECONDS = 5
LOCKS = 64
NO_LOCKS = {getattr(errno, name, None) for name in ("EOPNOTSUPP", "ENOTSUP", "ENOSYS", "EINVAL", "ENOLCK")}


def locked(descriptor, until):
    import fcntl
    while True:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            if time.monotonic() >= until:
                raise
            time.sleep(0.02)
        except OSError as error:
            if error.errno in NO_LOCKS:
                return False
            raise


def common_lock(descriptor):
    path = os.path.join(tempfile.gettempdir(), f".raphael-writing-{os.fstat(descriptor).st_ino % LOCKS}.lock")
    return os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)


@contextlib.contextmanager
def alone(folder, path):
    until, stripe, other = time.monotonic() + ALONE_SECONDS, WRITING[hash(os.path.normcase(os.path.realpath(path))) % len(WRITING)], None
    if not stripe.acquire(timeout=ALONE_SECONDS):
        raise BlockingIOError(errno.EAGAIN, "busy")
    try:
        if SAFE:
            other = common_lock(folder.ref)
            if not locked(other, until):
                raise BlockingIOError(errno.EAGAIN, "no lock")
            locked(folder.ref, until)
        yield
    finally:
        if other is not None:
            os.close(other)
        stripe.release()


def linked(path):
    return os.path.islink(path) or getattr(os.path, "isjunction", lambda _: False)(path)


class Folder:
    def __init__(self, path, parts, *, nofollow, create=False):
        self.nofollow = nofollow
        if not SAFE:
            for index in range(len(parts)):
                here = os.path.join(path, *parts[:index + 1])
                if nofollow and linked(here):
                    raise OSError(errno.ELOOP, "link")
                if create and not os.path.exists(here):
                    os.mkdir(here, 0o755)
            self.ref = os.path.join(path, *parts)
            return
        self.ref = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        flags = os.O_RDONLY | os.O_DIRECTORY | (os.O_NOFOLLOW if nofollow else 0)
        for part in parts:
            try:
                child = os.open(part, flags, dir_fd=self.ref)
            except FileNotFoundError:
                if not create:
                    self.close()
                    raise
                os.mkdir(part, 0o755, dir_fd=self.ref)
                child = os.open(part, flags, dir_fd=self.ref)
            except NotADirectoryError:
                if nofollow and stat.S_ISLNK(os.lstat(part, dir_fd=self.ref).st_mode):
                    self.close()
                    raise OSError(errno.ELOOP, "link") from None
                self.close()
                raise
            os.close(self.ref)
            self.ref = child

    def close(self):
        if SAFE and self.ref is not None:
            os.close(self.ref)
        self.ref = None

    def stat(self, name):
        if SAFE:
            return os.stat(name, dir_fd=self.ref, follow_symlinks=not self.nofollow)
        path = os.path.join(self.ref, name)
        return os.lstat(path) if self.nofollow else os.stat(path)

    def open(self, name, flags, mode=0o644):
        flags |= os.O_NOFOLLOW if self.nofollow and SAFE else 0
        if SAFE:
            return os.open(name, flags, mode, dir_fd=self.ref)
        return os.open(os.path.join(self.ref, name), flags | getattr(os, "O_BINARY", 0), mode)

    def names(self):
        return os.listdir(self.ref)

    def replace(self, source, name):
        if SAFE:
            os.replace(source, name, src_dir_fd=self.ref, dst_dir_fd=self.ref)
        else:
            os.replace(os.path.join(self.ref, source), os.path.join(self.ref, name))

    def link(self, source, name):
        if SAFE:
            os.link(source, name, src_dir_fd=self.ref, dst_dir_fd=self.ref, follow_symlinks=False)
        else:
            os.link(os.path.join(self.ref, source), os.path.join(self.ref, name))

    def remove(self, name):
        if SAFE:
            os.unlink(name, dir_fd=self.ref)
        else:
            os.unlink(os.path.join(self.ref, name))


def locate(path, roots, *, create=False):
    for root in roots:
        if path == root or path.startswith(root.rstrip("/") + "/"):
            parts = [part for part in path[len(root):].split("/") if part]
            if not parts or ".." in parts:
                raise OSError(errno.EISDIR if not parts else errno.EINVAL, "path")
            return Folder(root, parts[:-1], nofollow=True, create=create), parts[-1]
    head, _, name = path.rpartition("/")
    if not name:
        raise OSError(errno.EISDIR, "path")
    parts = [part for part in head.split("/") if part]
    return Folder("/", parts, nofollow=False, create=create), name


def kind_of(mode):
    return ("file" if stat.S_ISREG(mode) else "directory" if stat.S_ISDIR(mode)
            else "link" if stat.S_ISLNK(mode) else "other")


def digest_of(folder, name, limit):
    fd = folder.open(name, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
    digest, head = hashlib.sha256(), bytearray()
    with os.fdopen(fd, "rb") as stream:
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
            if len(head) < limit:
                head.extend(chunk[:limit - len(head)])
    return digest.hexdigest(), bytes(head)


def scan(folder, name, limit, line, text=False):
    fd = folder.open(name, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
    digest, head, newlines, last, seen, cut, wide = hashlib.sha256(), bytearray(), 0, b"", 1, False, None
    with os.fdopen(fd, "rb") as stream:
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
            if wide is None:
                wide = chunk.startswith((b"\xff\xfe", b"\xfe\xff"))
                decode = codecs.getincrementaldecoder("utf-16")().decode if wide and text else None
                line = 1 if wide and not text else line
            if decode:
                chunk = decode(chunk).encode("utf-8", "surrogatepass")
            start, position = 0, -1
            while seen < line:
                position = chunk.find(b"\n", position + 1)
                if position < 0:
                    start = len(chunk)
                    break
                seen += 1
                start = position + 1
            if seen >= line:
                piece = chunk[start:]
                room = max(0, limit - len(head))
                head.extend(piece[:room])
                cut = cut or len(piece) > room
            newlines += chunk.count(b"\n")
            last = chunk[-1:] or last
    if wide and text:
        decode(b"", True)
        wide = False
    return {"sha256": digest.hexdigest(), "data": base64.b64encode(head).decode(), "cut": cut,
            "start_line": line if seen >= line else None,
            "total_lines": None if wide else newlines + (1 if last and last != b"\n" else 0)}


def read(request):
    try:
        folder, name = locate(request["path"], request["roots"])
    except FileNotFoundError:
        return {"exists": False, "near": []}
    try:
        try:
            info = folder.stat(name)
        except FileNotFoundError:
            try:
                near = difflib.get_close_matches(name, folder.names(), n=5, cutoff=0.5)
            except FileNotFoundError:
                near = []
            return {"exists": False, "near": sorted(near)}
        kind = kind_of(info.st_mode)
        answer = {"exists": True, "kind": kind, "size": info.st_size, "mtime": info.st_mtime}
        if kind == "directory":
            answer["names"] = sorted(os.listdir(request["path"]))[:50]
        if kind == "file":
            limit, line = int(request.get("limit", 0)), max(1, int(request.get("line", 1)))
            try:
                answer.update(scan(folder, name, limit, line, request.get("text", False)))
            except UnicodeDecodeError:
                answer.update(scan(folder, name, limit, line))
        return answer
    finally:
        folder.close()


def under(path, root):
    path, root = os.path.normcase(path), os.path.normcase(root).rstrip("/\\")
    return path == root or path.startswith(root + os.sep)


def refusing(request):
    path = request["path"]
    return any(under(where, folder) and not any(under(where, work) for work in request.get("inside") or ())
               for where in (os.path.normpath(path), os.path.realpath(path)) for folder in request.get("refused") or ())


def confined(request):
    allowed = request.get("allowed")
    if allowed is None:
        return True
    path = request["path"]
    for where in (os.path.normpath(path), os.path.realpath(path)):
        if any(under(where, root) for root in request["roots"]) and not any(under(where, folder) for folder in allowed):
            return False
    return True


def replaceable(folder, name, request):
    try:
        info = folder.stat(name)
    except FileNotFoundError:
        return None, None if request["expected"] == "absent" else {"error": "changed", "sha256": None}
    if request.get("refuse_links") and (kind_of(info.st_mode) == "link" or not SAFE and linked(os.path.join(folder.ref, name))):
        return info, {"error": "ELOOP"}
    if request["expected"] == "absent":
        return info, {"error": "changed"}
    if kind_of(info.st_mode) != "file":
        return info, {"error": "not_a_file", "kind": kind_of(info.st_mode)}
    current = digest_of(folder, name, 0)[0]
    return info, None if current == request["expected"] else {"error": "changed", "sha256": current}


def write(request):
    data = base64.b64decode(request["data"], validate=True)
    if refusing(request):
        return {"error": "unchosen"}
    if not confined(request):
        return {"error": "outside"}
    folder, name = locate(request["path"], request["roots"], create=True)
    temporary = f".raphael-{secrets.token_hex(6)}.tmp"
    try:
        info, refused = replaceable(folder, name, request)
        if refused:
            return refused
        fd = folder.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, stat.S_IMODE(info.st_mode) if info else 0o644)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                with alone(folder, request["path"]):
                    info, refused = replaceable(folder, name, request)
                    if refused:
                        return refused
                    if info and hasattr(os, "chmod") and SAFE:
                        os.chmod(temporary, stat.S_IMODE(info.st_mode), dir_fd=folder.ref)
                    if info is None:
                        try:
                            folder.link(temporary, name)
                        except FileExistsError:
                            return {"error": "changed"}
                    else:
                        folder.replace(temporary, name)
            except BlockingIOError:
                return {"error": "busy"}
        finally:
            try:
                folder.remove(temporary)
            except OSError:
                pass
        return {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "created": info is None}
    finally:
        folder.close()


ACTIONS = {"read": read, "write": write}
ERRORS = {getattr(errno, name): name for name in ("EACCES", "EPERM", "ELOOP", "ENOTDIR", "EISDIR", "ENOSPC", "EROFS",
                                                  "EINVAL", "ENOENT", "EEXIST", "ENAMETOOLONG") if hasattr(errno, name)}


def handle(request):
    try:
        return ACTIONS[request["action"]](request)
    except OSError as error:
        return {"error": ERRORS.get(error.errno, "os_error")}


if __name__ == "__main__":
    sys.stdout.write(json.dumps(handle(json.loads(sys.stdin.buffer.read()))))
