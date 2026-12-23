import io
from collections.abc import Iterator, Sequence
from typing import Any

import numpy as np

from ..device.cloud_stt import heard_no_words
from ..textjoin import join_segments
from .core import VoiceTooLarge

SAMPLE_RATE = 16_000
MAX_CHANNELS = 2
BLOCK_SECONDS = 10


def decoded_blocks(data: bytes) -> Iterator[np.ndarray]:
    import soundfile
    import soxr

    with soundfile.SoundFile(io.BytesIO(data)) as clip:
        if clip.channels > MAX_CHANNELS:
            raise VoiceTooLarge
        rate = clip.samplerate
        resampler = (
            None if rate == SAMPLE_RATE else soxr.ResampleStream(rate, SAMPLE_RATE, 1, dtype="float32")
        )
        for block in clip.blocks(blocksize=rate * BLOCK_SECONDS, dtype="float32", always_2d=True):
            mono = np.ascontiguousarray(block.mean(axis=1), dtype=np.float32)
            if resampler is not None:
                mono = resampler.resample_chunk(mono)
            if mono.size:
                yield mono
        if resampler is not None:
            rest = resampler.resample_chunk(np.zeros(0, dtype=np.float32), last=True)
            if rest.size:
                yield rest


def decode(data: bytes) -> np.ndarray:
    blocks = list(decoded_blocks(data))
    return np.concatenate(blocks) if blocks else np.zeros(0, dtype=np.float32)


def transcribe_voice(data: bytes, engine: Any, segmenter: Any, hints: Sequence[str] = ()) -> str:
    texts: list[str] = []

    def hear(segments: Sequence[np.ndarray]) -> None:
        for segment in segments:
            try:
                texts.append(str(engine.transcribe(segment, hints=list(hints))).strip())
            except Exception as error:
                if not heard_no_words(error):
                    raise

    for block in decoded_blocks(data):
        hear(segmenter.accept(block))
    hear(segmenter.flush())
    return join_segments(texts)


_SELF_CHECK_CLIP = (
    "T2dnUwACAAAAAAAAAAAPzr09AAAAAPiyHtwBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAA/OvT0BAAAAf9xzlwE9T3B1c1RhZ3MM"
    "AAAATGF2ZjYxLjcuMTAwAQAAAB0AAABlbmNvZGVyPUxhdmM2MS4xOS4xMDEgbGlib3B1c09nZ1MABHg5AAAAAAAAD869PQIAAADROHzREBgaExMS"
    "ExYSERMVEhITFQ8IguI0RUVYmrXIAta13jPFojARNHYlQIAIo0Dn/y/8jzMkk0Un6n0z85S6Rwr/yDGY1AidSG8MidvU3uDhQ0RC1F1E2LIInJAr"
    "405aeiaTDNcBCbiAZ3bLCJyQK+NOWngTuMy2NK0+bU0wCJyQK+NLm0xeYbfB5lvvmfY8DAickCtYcM5qqBUdod52Snea7poPM4AInJAr405aeuSk"
    "KkITwq5aETAInJAr405aeyahpwKW+bGYPAickCvjTlp6+wg2DgmhB9/MXWwInJAr405aewSWZYVyqdZO7cU0l4AInJAr405aeBF+xhPZnno6JbAIn"
    "JAr405aevqu/suHmgS4gyIInJAr405aeByZn4DZJ4fn8JOhCJyQK+NOWnr6/Nvs4to3lfvMGapACAYmzYJhnP5DbwYxHKTQ"
)


def self_check() -> int:
    import base64

    samples = decode(base64.b64decode(_SELF_CHECK_CLIP))
    ok = abs(samples.size - int(0.3 * SAMPLE_RATE)) <= 200 and float(np.abs(samples).max()) > 0.05
    print("voice decoder ok" if ok else "voice decoder failed")
    return 0 if ok else 1
