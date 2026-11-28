"""Build the master PNG and native Windows and macOS icon representations."""

from __future__ import annotations

import argparse
import io
from pathlib import Path
import struct

from PIL import Image, ImageDraw, ImageFilter, ImageFont


HERE = Path(__file__).resolve().parent
CANVAS = 1024
TILE_WIDTH = 860
TILE_RADIUS = 189
TILE_COLOR = "#F1DA9A"
INK_COLOR = "#000000"
LETTER_HEIGHT = 630
WINDOWS_SIZES = (16, 20, 24, 28, 30, 32, 36, 40, 42, 44, 48, 56, 60, 64, 72, 80, 84, 96, 128, 256)
MAC_VARIANTS = (
    ("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128),
    ("ic08", 256), ("ic09", 512), ("ic10", 1024), ("ic11", 32),
    ("ic12", 64), ("ic13", 256), ("ic14", 512),
)


def make_lettering(font_path: Path) -> Image.Image:
    font = ImageFont.truetype(str(font_path), 400)
    glyphs = []
    for glyph in "佳肴":
        left, top, right, bottom = font.getbbox(glyph)
        padding = 4
        mask = Image.new("L", (right - left + 2 * padding, bottom - top + 2 * padding))
        ImageDraw.Draw(mask).text((padding - left, padding - top), glyph, font=font, fill=255)
        mask = mask.filter(ImageFilter.MaxFilter(5))
        bounds = mask.getbbox()
        if bounds is None:
            raise ValueError(f"Missing glyph {glyph}")
        glyphs.append(mask.crop(bounds))

    width = max(glyph.width for glyph in glyphs)
    gap = 28
    lettering = Image.new("L", (width, sum(glyph.height for glyph in glyphs) + gap))
    top = 0
    for glyph in glyphs:
        lettering.paste(glyph, ((width - glyph.width) // 2, top))
        top += glyph.height + gap
    lettering = lettering.resize((round(width * LETTER_HEIGHT / lettering.height), LETTER_HEIGHT),
                                 Image.Resampling.LANCZOS)
    # Thin the strokes while retaining the top and bottom terminals that set the visual height.
    fade = Image.new("L", (1, LETTER_HEIGHT))
    fade.putdata([
        round(195 * max(0, min(1, (min(y, LETTER_HEIGHT - 1 - y) - 16) / 24)))
        for y in range(LETTER_HEIGHT)
    ])
    narrow = lettering.filter(ImageFilter.MinFilter(3))
    return Image.composite(narrow, lettering, fade.resize(lettering.size, Image.Resampling.NEAREST))


def compose(lettering: Image.Image) -> Image.Image:
    margin = (CANVAS - TILE_WIDTH) // 2
    oversample = 4
    alpha = Image.new("L", (CANVAS * oversample, CANVAS * oversample))
    ImageDraw.Draw(alpha).rounded_rectangle(
        (margin * oversample, margin * oversample,
         (CANVAS - margin) * oversample - 1, (CANVAS - margin) * oversample - 1),
        radius=TILE_RADIUS * oversample,
        fill=255,
    )
    artwork = Image.new("RGBA", (CANVAS, CANVAS), TILE_COLOR)
    artwork.putalpha(alpha.resize(artwork.size, Image.Resampling.LANCZOS))
    ink = Image.new("RGBA", lettering.size, INK_COLOR)
    ink.putalpha(lettering)
    artwork.alpha_composite(ink, ((CANVAS - lettering.width) // 2,
                                  (CANVAS - lettering.height) // 2 - 4))
    return artwork


def png_bytes(frame: Image.Image) -> bytes:
    with io.BytesIO() as output:
        frame.save(output, format="PNG", optimize=True)
        return output.getvalue()


def resize_icon(artwork: Image.Image, size: int) -> Image.Image:
    frame = artwork.resize((size, size), Image.Resampling.LANCZOS)
    # Clip the faint Lanczos halo outside the curved silhouette.
    frame.putalpha(frame.getchannel("A").point(lambda alpha: 0 if alpha <= 2 else alpha))
    return frame


def windows_bitmap(frame: Image.Image) -> bytes:
    size = frame.width
    pixels = frame.tobytes("raw", "BGRA", 0, -1)
    # The legacy AND mask is bottom-up and each row is padded to four bytes.
    mask_stride = (size + 31) // 32 * 4
    mask = bytearray(mask_stride * size)
    alpha = frame.getchannel("A").tobytes()
    for y in range(size):
        row = (size - 1 - y) * mask_stride
        for x in range(size):
            if alpha[y * size + x] == 0:
                mask[row + x // 8] |= 0x80 >> (x % 8)
    header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(pixels), 0, 0, 0, 0)
    return header + pixels + mask


def make_ico(artwork: Image.Image) -> bytes:
    # Match the portal's Windows framing by using 96% of the canvas for the tile.
    side = round(TILE_WIDTH / 0.96)
    start = (CANVAS - side) // 2
    shell_artwork = artwork.crop((start, start, start + side, start + side))
    directory = bytearray(struct.pack("<HHH", 0, 1, len(WINDOWS_SIZES)))
    frames = bytearray()
    offset = 6 + 16 * len(WINDOWS_SIZES)
    for size in WINDOWS_SIZES:
        frame = resize_icon(shell_artwork, size)
        payload = png_bytes(frame) if size == 256 else windows_bitmap(frame)
        directory.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0,
                                     1, 32, len(payload), offset))
        frames.extend(payload)
        offset += len(payload)
    return directory + frames


def make_icns(artwork: Image.Image) -> bytes:
    representations = {
        size: png_bytes(resize_icon(artwork, size))
        for size in sorted({size for _, size in MAC_VARIANTS})
    }
    chunks = []
    for tag, size in MAC_VARIANTS:
        payload = representations[size]
        chunks.append(struct.pack(">4sI", tag.encode("ascii"), len(payload) + 8) + payload)
    body = b"".join(chunks)
    return struct.pack(">4sI", b"icns", len(body) + 8) + body


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--font", type=Path, help="Replace Lettering.png using the specified STXINGKA font")
    args = parser.parse_args()
    lettering_path = HERE / "Lettering.png"
    if args.font:
        lettering_path.write_bytes(png_bytes(make_lettering(args.font)))
    with Image.open(lettering_path) as lettering:
        artwork = compose(lettering.convert("L"))
    (HERE / "AppIcon.png").write_bytes(png_bytes(artwork))
    (HERE / "AppIcon-128.png").write_bytes(png_bytes(resize_icon(artwork, 128)))
    (HERE / "GaoJiaYao.ico").write_bytes(make_ico(artwork))
    (HERE / "GaoJiaYao.icns").write_bytes(make_icns(artwork))


if __name__ == "__main__":
    main()
