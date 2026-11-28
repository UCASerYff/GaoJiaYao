"""Lay out exact ICO frames from the V1.01 release and the current artwork."""

import argparse
from io import BytesIO
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont


HERE = Path(__file__).resolve().parent
SIZES = (16, 24, 48, 72)


def ico_frames(ico):
    with Image.open(ico, formats=['ICO']) as source:
        available = source.ico.sizes()
        return {size: source.ico.getimage((size, size)).convert('RGBA') for size in SIZES if (size, size) in available}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--font', default='C:/Windows/Fonts/msyh.ttc', help='Path to a CJK sans serif font')
    args = parser.parse_args()
    original = subprocess.check_output(['git', 'show', 'a066f40:branding/GaoJiaYao.ico'], cwd=HERE)
    original_frames = ico_frames(BytesIO(original))
    current_frames = ico_frames(HERE / 'GaoJiaYao.ico')
    if tuple(original_frames) != SIZES or tuple(current_frames) != SIZES:
        raise ValueError('Both ICOs must contain all four comparison frames')

    sheet = Image.new('RGBA', (632, 410), '#f2f4f4')
    draw = ImageDraw.Draw(sheet)
    title = ImageFont.truetype(args.font, 20)
    regular = ImageFont.truetype(args.font, 13)
    draw.text((20, 15), '搞佳肴 / 笔画与底色', font=title, fill='#1d2629')
    for left, fill, ink in ((95, '#f7f7f6', '#263136'), (355, '#222631', '#f1f4f6')):
        draw.rounded_rectangle((left, 42, left + 240, 355), radius=11, fill=fill)
        for index, (label, frames) in enumerate((('V1.01', original_frames), ('细笔画 + 浅金底', current_frames))):
            center = left + 60 + index * 120
            draw.text((center, 64), label, font=regular, fill=ink, anchor='mm')
            for size, y in zip(SIZES, (102, 152, 214, 306)):
                frame = frames[size]
                sheet.alpha_composite(frame, (center - frame.width // 2, y - frame.height // 2))
    for size, y in zip(SIZES, (102, 152, 214, 306)):
        draw.text((36, y), f'{size}px', font=regular, fill='#3b464a', anchor='lm')
    draw.text((20, 374), 'Windows ICO 原生帧，按标注尺寸绘制。新版底色 #F7E7B6。', font=regular, fill='#3b464a')
    sheet.convert('RGB').save(HERE / 'Icon-comparison.png', optimize=True)


if __name__ == '__main__':
    main()
