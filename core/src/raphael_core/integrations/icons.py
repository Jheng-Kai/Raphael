import base64
import os
import stat
from xml.etree import ElementTree

from ..protocol import invalid_params
from ..services.attachments import IMAGE_TYPES, sniff_ok


MAX_ICON_BYTES = 256 * 1024
MAX_ENCODED_ICON = 4 * ((MAX_ICON_BYTES + 2) // 3)
TOO_LARGE = "An icon must be at most 256 KB"
WRONG_TYPE = "An icon must be a PNG, JPEG, WebP, GIF or SVG image"


class SvgTree(ElementTree.TreeBuilder):
    def doctype(self, name, public_id, system_id):
        raise ValueError("An SVG icon cannot contain a document type")


def icon_mime(data):
    for mime in IMAGE_TYPES:
        if sniff_ok(mime, data):
            return mime
    try:
        root = ElementTree.fromstring(data, parser=ElementTree.XMLParser(target=SvgTree()))
    except (ElementTree.ParseError, LookupError, ValueError):
        return None
    if root.tag in ("svg", "{http://www.w3.org/2000/svg}svg"):
        return "image/svg+xml"
    return None


def decode_icon(value):
    if not isinstance(value, str) or not value:
        raise invalid_params("image must be a base64 string")
    if len(value) > MAX_ENCODED_ICON:
        raise invalid_params(TOO_LARGE)
    try:
        return base64.b64decode(value, validate=True)
    except ValueError:
        raise invalid_params("image must be a base64 string") from None


def read_icon_file(path):
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise OSError("Icon source is not a regular file")
        if info.st_size > MAX_ICON_BYTES:
            raise invalid_params(TOO_LARGE)
        return stream.read(MAX_ICON_BYTES + 1)
