"""Regenerate the 1 s, 96×64 VP8 WebM fixture with Pillow's WebP encoder."""

from io import BytesIO
from pathlib import Path
import struct

from PIL import Image, ImageDraw


def element(code, payload):
    for length in range(1, 9):
        marker = 1 << (7 * length)
        if len(payload) < marker - 1:
            return bytes.fromhex(code) + (marker | len(payload)).to_bytes(length, 'big') + payload
    raise ValueError('Fixture element is too large')


def number(code, value):
    return element(code, value.to_bytes(max(1, (value.bit_length() + 7) // 8), 'big'))


def vp8(index, color):
    image = Image.new('RGB', (96, 64), color)
    drawing = ImageDraw.Draw(image)
    x = 8 + index * 17
    drawing.rectangle((x, 15, x + 24, 48), fill='#ffecaf')
    buffer = BytesIO()
    image.save(buffer, format='WEBP', lossless=False, quality=85)
    riff = buffer.getvalue()
    if riff[12:16] != b'VP8 ':
        raise ValueError('Expected a single opaque VP8 frame')
    return riff[20:20 + int.from_bytes(riff[16:20], 'little')]


def make_video():
    header = element('1a45dfa3', number('4286', 1) + number('42f7', 1) + number('42f2', 4)
                     + number('42f3', 8) + element('4282', b'webm') + number('4287', 4) + number('4285', 2))
    info = element('1549a966', number('2ad7b1', 1_000_000) + element('4489', struct.pack('>d', 1000.0))
                   + element('4d80', b'GaoJiaYao test') + element('5741', b'GaoJiaYao test'))
    video = element('e0', number('b0', 96) + number('ba', 64))
    track = element('1654ae6b', element('ae', number('d7', 1) + number('73c5', 1) + number('83', 1)
                                         + number('9c', 0) + number('23e383', 250_000_000) + element('86', b'V_VP8') + video))
    segment = bytearray(info + track)
    cues = bytearray()
    for index, color in enumerate(('#285a75', '#674973', '#466c50', '#935d50')):
        timestamp = 250 * index
        position = element('b7', number('f7', 1) + number('f1', len(segment)))
        cues.extend(element('bb', number('b3', timestamp) + position))
        block = element('a3', b'\x81\x00\x00\x80' + vp8(index, color))
        segment.extend(element('1f43b675', number('e7', timestamp) + block))
    segment.extend(element('1c53bb6b', cues))
    return header + element('18538067', segment)


if __name__ == '__main__':
    Path(__file__).with_name('synthetic-96x64.webm').write_bytes(make_video())
