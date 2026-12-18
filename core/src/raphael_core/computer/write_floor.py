import ntpath
import os
import posixpath
import re
from fnmatch import fnmatchcase
from functools import cached_property


CREDENTIALS = (".ssh", ".aws", ".azure", ".kube", ".gnupg", ".docker/config.json", ".config/gh", ".config/gcloud",
               ".git-credentials", ".netrc", ".npmrc", ".pypirc")
STREAM_WORDS = "This write was refused because a file path cannot contain a stream name."
CREDENTIAL_WORDS = "This write was refused because changing files here could expose keys or change the owner's sign-ins."
DELETE_WORDS = "Refused to delete a drive, home folder or system folder and its contents because this could erase personal files or break the computer."
FORMAT_WORDS = "Refused to format a drive because formatting would erase its files."
_HOME = re.compile(r"^(?:~|%userprofile%|\$(?:env:)?(?:userprofile|home)|\$\{(?:env:)?(?:userprofile|home)\})(?=[\\/]|$)", re.I)


def has_stream(path):
    if os.name != "nt":
        return False
    text = str(path)
    drive, tail = ntpath.splitdrive(text)
    if ":" not in tail:
        return False
    if drive:
        return True
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://|^[^@:/\\]+@[^/\\]+:|^[\w-][\w.-]*:/", text):
        return False
    return "/" in text or "\\" in text or "." in text.partition(":")[0]


def _key(path):
    text = str(path).replace("\\", "/")
    if text.startswith(("//?/", "//./")):
        text = text[4:]
    if ntpath.splitdrive(text)[0]:
        text = ntpath.normpath(text).replace("\\", "/")
    else:
        text = posixpath.normpath(text)
    return text.rstrip("/").casefold()


class WriteFloor:
    def __init__(self, home, *, mount=None):
        self.home = str(home)
        self.mount = mount

    def path(self, text, folder=None):
        text = _HOME.sub(lambda _: self.home, text)
        base = str(folder or self.home)
        if self.mount:
            return posixpath.normpath(posixpath.join(base, text))
        if ntpath.splitdrive(text)[0] or ntpath.splitdrive(base)[0]:
            return ntpath.normpath(ntpath.join(base, text))
        return posixpath.normpath(posixpath.join(base, text.replace("\\", "/")))

    def keys(self, path):
        yield _key(path)
        if not self.mount and os.path.isabs(path):
            try:
                real = os.path.realpath(path)
            except (OSError, ValueError):
                return
            if real != path:
                yield _key(real)

    @cached_property
    def credentials(self):
        return {key for place in CREDENTIALS for key in self.keys(self.path(place))}

    @cached_property
    def homes(self):
        return set(self.keys(self.home))

    def critical(self, target, folder=None):
        held = self.homes | (set(self.keys(self.path(folder))) if folder else set())
        return (not target or re.fullmatch(r"[a-z]:", target) is not None
                or not self.mount and re.fullmatch(r"(?:[a-z]:)?/[^/]+", target) is not None
                or any(place == target or place.startswith(target + "/") for place in held))

    def matches_credentials(self, pattern):
        parts = pattern.split("/")
        for root in self.credentials:
            names = root.split("/")
            if len(names) <= len(parts) and all(fnmatchcase(name, part) for name, part in zip(names, parts)):
                return True
        return False

    def refusal(self, text, folder=None, *, delete=False, recursive=False):
        if not self.mount and has_stream(_HOME.sub(lambda _: self.home, text)):
            return STREAM_WORDS
        path = self.path(text, folder)
        if self.mount and (words := self.mount(path, delete, recursive)):
            return words
        key = _key(path)
        wild = re.search(r"[*?\[]", key)
        if wild:
            path = key[:wild.start()].rpartition("/")[0] or "/"
        for target in self.keys(path):
            if delete and (recursive or wild) and self.critical(target, folder):
                return DELETE_WORDS
            if any(target == root or target.startswith(root + "/") for root in self.credentials):
                return CREDENTIAL_WORDS
        if wild and self.matches_credentials(key):
            return CREDENTIAL_WORDS
        return None
