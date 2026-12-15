"""Local, fixed-position product image stamps for the launch workbench."""
from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageFilter, ImageFont, ImageOps, ImageStat

DEFAULT_TEXT = '2D Flat Print'
REL_X = 0.0175
REL_Y = 0.0225
REL_TEXT_H = 0.0235
RED = (214, 27, 25, 255)
OUTLINE = (255, 255, 255, 210)
FONT_PATHS = tuple(Path(r'C:\Windows\Fonts') / name for name in (
    'impact.ttf', 'ariblk.ttf', 'arialbd.ttf', 'msyhbd.ttc',
))
SUPPORTED_EXTS = {'.png', '.jpg', '.jpeg', '.webp'}
DEFAULT_PREFIXES = ('01_', '02_', '03_')
MAX_FILES = 5000
SAMPLE_LIMIT = 25
LANCZOS = Image.Resampling.LANCZOS


def _clean_text(text):
    if not isinstance(text, str) or not text.strip():
        raise ValueError('角标文案不能为空')
    text = text.strip()
    if len(text) > 40 or not text.isprintable():
        raise ValueError('请输入最多 40 个字符的单行角标文案')
    return text


def _font_source(text):
    for path in FONT_PATHS:
        try:
            font = ImageFont.truetype(str(path), 32)
        except OSError:
            continue
        # A missing character would otherwise be printed as an empty square.
        missing = bytes(font.getmask('\uffff'))
        if all(bytes(font.getmask(char)) != missing for char in set(text) if not char.isspace()):
            return str(path)
    return None


def _load_font(source, size):
    if source:
        return ImageFont.truetype(source, size)
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow 10.0
        return ImageFont.load_default()


@lru_cache(maxsize=32)
def _ink_mask(text, height):
    """Match actual painted pixels, excluding font bearings and line spacing."""
    source = _font_source(text)
    low, high = 1, max(16, 4 * height)
    best = None
    while low <= high:
        size = (low + high) // 2
        font = _load_font(source, size)
        glyphs = font.getmask(text, mode='L')
        box = glyphs.getbbox()
        actual = box[3] - box[1] if box else 0
        distance = abs(actual - height)
        if box and (best is None or distance < best[0]):
            best = distance, glyphs, box
        if actual == height:
            break
        if actual < height:
            low = size + 1
        else:
            high = size - 1
    if not best:
        raise ValueError('所选文案没有可绘制的字形')
    _, glyphs, box = best
    mask = Image.frombytes('L', glyphs.size, bytes(glyphs)).crop(box)
    if mask.height != height:
        width = max(1, round(mask.width * height / mask.height))
        mask = mask.resize((width, height), LANCZOS)
    return mask


def _render(im, text, rel_x, rel_y, rel_text_h):
    result = im.convert('RGBA')
    side = min(result.size)
    x, y = round(side * rel_x), round(side * rel_y)
    height = max(1, round(side * rel_text_h))
    mask = _ink_mask(_clean_text(text), height * 2)
    width = (mask.width + 1) // 2
    if x + width > result.width or y + height > result.height:
        raise ValueError('角标超出图片边界，请缩短文案')
    area = result.crop((x, y, x + width, y + height))
    dark = ImageStat.Stat(area.convert('L')).mean[0] < 95
    # Only supersample the stamp. Keep every pixel outside its bounds intact.
    layer = Image.new('RGBA', (width * 2 + 4, height * 2 + 4), RED)
    alpha = Image.new('L', layer.size)
    alpha.paste(mask, (2, 2))
    layer.putalpha(alpha)
    if dark:
        outline = Image.new('RGBA', layer.size, OUTLINE)
        expanded = alpha.filter(ImageFilter.MaxFilter(5))
        outline.putalpha(expanded.point(lambda value: value * OUTLINE[3] / 255))
        layer = Image.alpha_composite(outline, layer)
    result.alpha_composite(layer.resize((width + 2, height + 2), LANCZOS), (x - 1, y - 1))
    return result, (x, y, width, height)


def stamp_pil_image(im, text=DEFAULT_TEXT, rel_x=REL_X, rel_y=REL_Y, rel_text_h=REL_TEXT_H):
    return _render(im, text, rel_x, rel_y, rel_text_h)[0]


def _read_image(path):
    with Image.open(path, formats=('PNG', 'JPEG', 'WEBP')) as image:
        if getattr(image, 'is_animated', False):
            raise ValueError('暂不支持动图')
        return ImageOps.exif_transpose(image)


def stamp_file(src, dst, text=DEFAULT_TEXT, rel_x=REL_X, rel_y=REL_Y, rel_text_h=REL_TEXT_H):
    src, dst = Path(src), Path(dst)
    if src.suffix.lower() not in SUPPORTED_EXTS or dst.suffix.lower() not in SUPPORTED_EXTS:
        raise ValueError('仅支持 PNG、JPG、JPEG 和 WebP 图片')
    with _read_image(src) as image:
        stamped = stamp_pil_image(image, text, rel_x, rel_y, rel_text_h)
    options = {}
    if dst.suffix.lower() in ('.jpeg', '.jpg'):
        stamped = stamped.convert('RGB')
        options = {'quality': 96, 'subsampling': 0}
    elif dst.suffix.lower() == '.webp':
        options = {'lossless': True}
    dst.parent.mkdir(parents=True, exist_ok=True)
    # Never truncate an original until the encoder has finished successfully.
    with tempfile.NamedTemporaryFile(dir=dst.parent, suffix=dst.suffix, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        stamped.save(temporary, **options)
        temporary.replace(dst)
    finally:
        temporary.unlink(missing_ok=True)
    return dst


def _path(value):
    if not isinstance(value, (str, Path)):
        raise ValueError('请填写本地路径')
    raw = str(value).strip().strip('"').strip()
    if not raw:
        raise ValueError('请填写本地路径')
    try:
        return Path(raw).resolve()
    except (OSError, ValueError, RuntimeError) as exc:
        raise ValueError('本地路径无效') from exc


def _collect(target_path, scope, prefixes):
    target = _path(target_path)
    if scope not in ('prefixes', 'all'):
        raise ValueError('请选择有效的作用范围')
    if not isinstance(prefixes, (tuple, list)) or not prefixes or not all(
        isinstance(item, str) and item.strip() for item in prefixes
    ):
        raise ValueError('图片前缀必须是非空字符串列表')
    prefixes = tuple(item.strip() for item in prefixes)
    if target.is_file():
        if target.suffix.lower() not in SUPPORTED_EXTS:
            raise ValueError('仅支持 PNG、JPG、JPEG 和 WebP 图片')
        # An explicitly selected single image need not follow batch naming rules.
        return target, [target], 0
    if not target.is_dir() or target == target.parent:
        raise ValueError('请选择存在的图片或文件夹，不能选择磁盘根目录')

    matched = []
    total = 0

    def inaccessible(error):
        raise ValueError('无法读取文件夹，请检查权限') from error

    is_junction = getattr(os.path, 'isjunction', os.path.islink)
    for root, dirs, names in os.walk(target, onerror=inaccessible):
        dirs[:] = sorted(name for name in dirs if not is_junction(Path(root) / name))
        for name in sorted(names):
            path = Path(root) / name
            if path.suffix.lower() not in SUPPORTED_EXTS or path.is_symlink():
                continue
            total += 1
            if total > MAX_FILES:
                raise ValueError(f'图片超过 {MAX_FILES} 张，请选择更小的文件夹')
            if scope == 'all' or name.startswith(prefixes):
                matched.append(path)
    return target, matched, total - len(matched)


def _data_url(image):
    stream = io.BytesIO()
    image.save(stream, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(stream.getvalue()).decode('ascii')


def _preview(path, text):
    with _read_image(path) as before:
        after, (x, y, width, height) = _render(before, text, REL_X, REL_Y, REL_TEXT_H)
        corner = after.crop((0, 0, min(after.width, width + 2*x), min(after.height, height + 2*y)))
        zoom = corner.resize((round(corner.width * 2.5), round(corner.height * 2.5)), LANCZOS)
        before.thumbnail((900, 900), LANCZOS)
        after.thumbnail((900, 900), LANCZOS)
        return {
            'preview_sample_path': str(path),
            'before_data_url': _data_url(before.convert('RGBA')),
            'after_data_url': _data_url(after),
            'corner_zoom_data_url': _data_url(zoom),
        }


def scan_target(target_path, *, scope='prefixes', prefixes=DEFAULT_PREFIXES, text=DEFAULT_TEXT):
    text = _clean_text(text)
    target, files, skipped = _collect(target_path, scope, prefixes)
    folder = target.is_dir()
    result = {
        'kind': 'folder' if folder else 'file',
        'matched_count': len(files), 'skipped_count': skipped,
        'matched_samples': [p.relative_to(target).as_posix() if folder else p.name
                            for p in files[:SAMPLE_LIMIT]],
        'preview_sample_path': '', 'before_data_url': '', 'after_data_url': '',
        'corner_zoom_data_url': '',
    }
    for path in files:
        try:
            result.update(_preview(path, text))
            break
        except (OSError, SyntaxError, Image.DecompressionBombError, ValueError) as exc:
            if not folder:
                raise ValueError(f'无法预览图片：{exc}') from exc
    if files and not result['preview_sample_path']:
        raise ValueError('没有可预览的图片，请检查图片是否损坏或角标文案是否过长')
    return result


def _reserve_output(target, folder, output_dir):
    if not isinstance(output_dir, (str, Path)):
        raise ValueError('输出目录无效')
    base = _path(output_dir) if output_dir else target.parent
    if folder and output_dir and base == base.parent:
        raise ValueError('不能将磁盘根目录作为输出文件夹')
    if folder and base.is_relative_to(target):
        raise ValueError('输出目录不能放在原图文件夹内')
    if base.exists() and not base.is_dir():
        raise ValueError('输出目录必须为文件夹')
    if folder:
        destination = base if output_dir else base / (target.name + '_2DStamped')
        stem, suffix = destination.name, ''
    else:
        destination = base / (target.stem + '_2DStamped' + target.suffix)
        stem, suffix = destination.stem, target.suffix
    destination.parent.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime('_%H%M%S')
    index = 0
    while True:
        try:
            if folder:
                destination.mkdir()
            else:
                destination.touch(exist_ok=False)
            return destination
        except FileExistsError:
            index += 1
            extra = timestamp if index == 1 else f'{timestamp}_{index}'
            destination = destination.with_name(stem + extra + suffix)


def run_stamp(target_path, *, scope='prefixes', prefixes=DEFAULT_PREFIXES, text=DEFAULT_TEXT,
              output_mode='new_folder', output_dir=''):
    text = _clean_text(text)
    if output_mode not in ('new_folder', 'in_place'):
        raise ValueError('请选择有效的输出方式')
    target, files, skipped = _collect(target_path, scope, prefixes)
    folder = target.is_dir()
    output = target
    if files and output_mode == 'new_folder':
        try:
            output = _reserve_output(target, folder, output_dir)
        except OSError as exc:
            raise ValueError(f'无法创建输出位置：{exc}') from exc
    samples, errors = [], []
    for source in files:
        destination = output / source.relative_to(target) if folder else output
        try:
            stamp_file(source, destination, text)
            if len(samples) < SAMPLE_LIMIT:
                samples.append(str(destination))
        except (OSError, SyntaxError, Image.DecompressionBombError, ValueError) as exc:
            if not folder and output_mode == 'new_folder':
                destination.unlink(missing_ok=True)
            errors.append({'path': str(source), 'error': f'图片处理失败：{exc}'})
    return {
        'stamped_count': len(files) - len(errors), 'skipped_count': skipped,
        'output_path': str(output) if samples else '',
        'sample_outputs': samples, 'errors': errors,
    }


_PICKER = """
import json
import sys
import tkinter as tk
from tkinter import filedialog

root = tk.Tk()
root.withdraw()
root.attributes('-topmost', True)
try:
    if sys.argv[1] == 'folder':
        path = filedialog.askdirectory(parent=root, title='选择图片文件夹', mustexist=True)
    else:
        path = filedialog.askopenfilename(parent=root, title='选择单张图',
            filetypes=[('图片', '*.png *.jpg *.jpeg *.webp')])
    print(json.dumps(path or ''))
finally:
    root.destroy()
"""


def pick_local_path(mode='folder'):
    if mode not in ('folder', 'file'):
        raise ValueError('请选择文件夹或单张图')
    try:
        process = subprocess.run(
            [sys.executable, '-c', _PICKER, mode], capture_output=True, check=True,
            timeout=120, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        path = json.loads(process.stdout)
    except subprocess.TimeoutExpired as exc:
        raise ValueError('选择路径超时，请重新选择') from exc
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise ValueError('无法打开选择窗口，请手动粘贴路径') from exc
    return {'path': path, 'cancelled': not path}


def open_output_path(path_str):
    path = _path(path_str)
    if path.is_file():
        path = path.parent
    if not path.is_dir():
        raise ValueError('输出位置不存在')
    try:
        os.startfile(str(path))
    except OSError as exc:
        raise ValueError('无法打开输出文件夹') from exc
    return {'ok': True}
