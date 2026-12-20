import struct
import zlib

MAX_SIDE = 2400
MAX_PIXELS = 80_000_000
LOSSLESS = {"/FlateDecode", "/LZWDecode", "/RunLengthDecode", "/ASCII85Decode", "/ASCIIHexDecode"}
_CHANNELS = {"/DeviceGray": 1, "/CalGray": 1, "/G": 1, "/DeviceRGB": 3, "/CalRGB": 3, "/RGB": 3, "/DeviceCMYK": 4, "/CMYK": 4}


def _channels(space):
    space = space.get_object()
    if not isinstance(space, list):
        return _CHANNELS[str(space)]
    if space[0] != "/ICCBased":
        return _CHANNELS[str(space[0])]
    if (count := int(space[1].get_object()["/N"])) not in (1, 3, 4):
        raise ValueError("channels")
    return count


def _ranges(image, channels):
    decode = image.get("/Decode")
    decode = [float(value) for value in decode.get_object()] if decode is not None else []
    return [(decode[2 * at], decode[2 * at + 1]) for at in range(channels)] if len(decode) >= 2 * channels else None


def _looked_up(table, places):
    import numpy as np

    found = np.empty(places.shape + table.shape[1:], np.uint8)
    for start in range(0, len(places), 64):
        found[start:start + 64] = table[places[start:start + 64]]
    return found


def _ranged(pixels, ranges, top, full):
    import numpy as np

    samples = np.arange(top + 1)
    tables = [np.clip(np.rint((low + samples * (high - low) / top) * full), 0, 255).astype(np.uint8) for low, high in ranges]
    return np.stack([_looked_up(table, pixels[:, :, at]) for at, table in enumerate(tables)], axis=2)


def _palette(space):
    import numpy as np

    space = space.get_object() if space is not None else None
    if not isinstance(space, list) or space[0] not in ("/Indexed", "/I"):
        return None
    table = space[3].get_object()
    raw = table.get_data() if hasattr(table, "get_data") else getattr(table, "original_bytes", table)
    channels = _channels(space[1])
    return np.frombuffer(raw, np.uint8)[:len(raw) // channels * channels].reshape(-1, channels)


def _samples(data, width, height, channels, bits):
    import numpy as np

    stride = (width * channels * bits + 7) // 8
    rows = np.frombuffer(data, np.uint8, count=stride * height).reshape(height, stride)
    if bits == 8:
        return rows.reshape(height, width, channels)
    if bits == 16:
        return np.frombuffer(data, ">u2", count=height * width * channels).reshape(height, width, channels)
    places = np.unpackbits(rows, axis=1)[:, :width * channels * bits].reshape(height, width * channels, bits)
    return np.packbits(places, axis=2)[:, :, 0].reshape(height, width, channels) >> (8 - bits)


def _smaller(pixels):
    import numpy as np

    height, width, channels = pixels.shape
    step = -(-max(height, width) // MAX_SIDE)
    if step <= 1:
        return pixels
    wide = np.uint16 if step <= 257 else np.uint32
    for axis, length in sorted(enumerate((height, width)), key=lambda side: -side[1]):
        starts = np.arange(0, length, step)
        counts = np.diff(np.append(starts, length)).reshape((-1, 1, 1) if axis == 0 else (1, -1, 1))
        pixels = (np.add.reduceat(pixels, starts, axis=axis, dtype=wide) // counts).astype(np.uint8)
    return pixels


def _png(pixels):
    import numpy as np

    height, width, channels = pixels.shape
    lines = np.zeros((height, 1 + width * channels), np.uint8)
    lines[:, 1:] = pixels.reshape(height, -1)

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 0 if channels == 1 else 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(lines.tobytes(), 6)) + chunk(b"IEND", b"")


def lossless_png(image):
    import numpy as np
    from pypdf.filters import decode_stream_data

    width, height = int(image["/Width"]), int(image["/Height"])
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        return None
    mask = image.get("/ImageMask") == True  # noqa: E712
    bits = 1 if mask else int(image.get("/BitsPerComponent", 8))
    palette = None if mask else _palette(image.get("/ColorSpace"))
    channels = 1 if mask or palette is not None else _channels(image["/ColorSpace"])
    pixels = _samples(decode_stream_data(image), width, height, channels, bits)
    top = (1 << bits) - 1
    ranges = _ranges(image, channels)
    if palette is not None:
        pixels = _ranged(pixels, ranges, top, 1) if ranges else pixels
        pixels = _looked_up(palette, np.minimum(pixels[:, :, 0], len(palette) - 1))
    elif ranges:
        pixels = _ranged(pixels, ranges, top, 255)
    elif bits == 16:
        pixels = (pixels >> 8).astype(np.uint8)
    elif bits < 8:
        pixels = pixels * (255 // top)
    pixels = _smaller(pixels)
    if pixels.shape[2] == 4:
        ink = pixels.astype(np.uint16)
        pixels = ((255 - ink[:, :, :3]) * (255 - ink[:, :, 3:]) // 255).astype(np.uint8)
    return _png(pixels)
