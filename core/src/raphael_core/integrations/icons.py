import base64
import os
import re
import stat
from xml.etree import ElementTree

from ..protocol import invalid_params
from ..services.attachments import IMAGE_TYPES, sniff_ok


MAX_ICON_BYTES = 256 * 1024
MAX_ENCODED_ICON = 4 * ((MAX_ICON_BYTES + 2) // 3)
TOO_LARGE = "An icon must be at most 256 KB"
WRONG_TYPE = "An icon must be a PNG, JPEG, WebP, GIF or SVG image"
CSS_TOKENS = re.compile(
    r"""(?P<ignored>/\*.*?(?:\*/|\Z)|"[^"\\\r\n\f]*"|'[^'\\\r\n\f]*')"""
    r"""|(?P<url>\burl[ \t\r\n\f]*\()|@import\b|\\""", re.IGNORECASE | re.DOTALL,
)
CSS_URL_TARGET = re.compile(r"""[ \t\r\n\f]*("[^"\\\r\n\f]*"|'[^'\\\r\n\f]*'|[^\s\\"'()]+)[ \t\r\n\f]*\)""")


class SvgTree(ElementTree.TreeBuilder):
    def doctype(self, name, public_id, system_id):
        raise ValueError("An SVG icon cannot contain a document type")

    def pi(self, target, text):
        if target.lower() == "xml-stylesheet":
            raise ValueError("An SVG icon cannot link a stylesheet")


def local_image_reference(target):
    target = target.strip(" \t\r\n\f")
    return (target.startswith("#") and len(target) > 1) or target.lower().startswith("data:image/")


def safe_svg_style(style):
    for token in CSS_TOKENS.finditer(style):
        if token["ignored"]:
            continue
        if not token["url"]:
            return False
        match = CSS_URL_TARGET.match(style, token.end())
        if match is None:
            return False
        target = match[1]
        if not local_image_reference(target[1:-1] if target[0] in "\"'" else target):
            return False
    return True


def safe_svg_element(element):
    tag = element.tag.rsplit("}", 1)[-1].lower()
    if tag in ("script", "foreignobject"):
        return False
    for key, value in element.attrib.items():
        name = key.rsplit("}", 1)[-1].lower()
        if key == "{http://www.w3.org/XML/1998/namespace}base" or name.startswith("on"):
            return False
        if name == "href" and not local_image_reference(value):
            return False
        if name == "style" and not safe_svg_style(value):
            return False
    return tag != "style" or safe_svg_style("".join(element.itertext()))


def icon_mime(data):
    for mime in IMAGE_TYPES:
        if sniff_ok(mime, data):
            return mime
    try:
        root = ElementTree.fromstring(data, parser=ElementTree.XMLParser(target=SvgTree()))
    except (ElementTree.ParseError, LookupError, ValueError):
        return None
    if root.tag in ("svg", "{http://www.w3.org/2000/svg}svg") and all(safe_svg_element(element) for element in root.iter()):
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
