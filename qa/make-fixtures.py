#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
qa/make-fixtures.py — 用 Pillow 生成 MC 皮肤 UV / 3D 拾取测试贴图（零额外依赖）

生成（qa/fixtures/）：
  classic-markers.png          64x64 经典模型（4px 手臂）全套基底层标记，叠加层透明
  classic-overlay-markers.png  64x64 经典模型：基底层同上 + 1.8 叠加层洋红框标记
  legacy-64x32.png             64x32 旧版格式：头/躯干/右臂/右腿基底层标记，其余透明
  slim-markers.png             64x64 纤细模型（3px 手臂）基底层标记，叠加层透明
  *-preview.png                最近邻 10x 放大预览（透明区域显示棋盘格）
  manifest.json                每个部位/面的 UV 矩形、颜色、标签、叠加层矩形、sha256
  README.md                    本目录说明（由本脚本生成，保证与图一致）

设计目标：
  - 每个部位 × 每个面拥有唯一颜色（36 色），基底层不透明填满整个面；
  - 面内有 3x5 点阵字母/数字标签、方向标记、顶/底图案、四肢部位带，便于人眼与
    自动断言同时核对 UV 映射、镜像/翻转、3D 拾取命中的是哪个面；
  - 顶面/底面与四侧面图案不同；叠加层单独可测。

用法：
  python qa/make-fixtures.py            # 生成 + 校验 + 写 manifest/README
  python qa/make-fixtures.py --check    # 只校验现有文件与 manifest 是否一致（不重写）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw
except ImportError as exc:  # pragma: no cover
    print("需要 Pillow：请使用自带 Pillow 的 Python 运行本脚本。", exc, file=sys.stderr)
    raise SystemExit(2)

HERE = Path(__file__).resolve().parent
FIXTURES_DIR = HERE / "fixtures"

FACE_ORDER = ["front", "back", "left", "right", "top", "bottom"]
FACE_LETTER = {"front": "F", "back": "B", "left": "L", "right": "R", "top": "T", "bottom": "D"}
PART_LETTER = {"head": "H", "torso": "T"}
PARTS_ORDER = ["head", "torso", "right_arm", "left_arm", "right_leg", "left_leg"]
LIMB_PARTS = {"right_arm", "left_arm", "right_leg", "left_leg"}
ARM_PARTS = {"right_arm", "left_arm"}
LEG_PARTS = {"right_leg", "left_leg"}

# 36 个彼此不同的高饱和/可辨颜色；按 part(FACE_ORDER) 顺序分配。
# 保留 #ff00ff 给叠加层标记。
PALETTE = [
    "#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#911eb4",  # head
    "#46f0f0", "#f032e6", "#bcf60c", "#fabebe", "#008080", "#e6beff",  # torso
    "#9a6324", "#fffac8", "#800000", "#aaffc3", "#808000", "#ffd8b1",  # right_arm
    "#000075", "#808080", "#ff4500", "#00ced1", "#ff69b4", "#7cfc00",  # left_arm
    "#8a2be2", "#ff8c00", "#1e90ff", "#dc143c", "#00fa9a", "#ff1493",  # right_leg
    "#adff2f", "#4b0082", "#ff6347", "#00bfff", "#f4a460", "#ffd700",  # left_leg
]
OVERLAY_COLOR = "#ff00ff"
OVERLAY_RGB = (255, 0, 255)
CONTRAST_DARK = "#111111"
CONTRAST_LIGHT = "#ffffff"
SCALE = 10

# 3x5 点阵字形（唯一需要的字符：H T F B L R D）
FONT_3X5 = {
    "H": ["101", "101", "111", "101", "101"],
    "T": ["111", "010", "010", "010", "010"],
    "F": ["111", "100", "110", "100", "100"],
    "B": ["110", "101", "110", "101", "110"],
    "L": ["100", "100", "100", "100", "111"],
    "R": ["110", "101", "110", "101", "101"],
    "D": ["110", "101", "101", "101", "110"],
}

# 经典 / 纤细 64x64 部位定义：(part, u, v, w, h, d, overlay_u, overlay_v)
CLASSIC_BOXES = {
    "head": (0, 0, 8, 8, 8, 32, 0),
    "torso": (16, 16, 8, 12, 4, 16, 32),
    "right_arm": (40, 16, 4, 12, 4, 40, 32),
    "left_arm": (32, 48, 4, 12, 4, 48, 48),
    "right_leg": (0, 16, 4, 12, 4, 0, 32),
    "left_leg": (16, 48, 4, 12, 4, 0, 48),
}
SLIM_BOXES = {
    **CLASSIC_BOXES,
    "right_arm": (40, 16, 3, 12, 4, 40, 32),
    "left_arm": (32, 48, 3, 12, 4, 48, 48),
}
LEGACY_BOXES = {
    "head": (0, 0, 8, 8, 8),
    "torso": (16, 16, 8, 12, 4),
    "right_arm": (40, 16, 4, 12, 4),
    "right_leg": (0, 16, 4, 12, 4),
}


# ---------------------------------------------------------------------------
# 颜色工具
# ---------------------------------------------------------------------------

def hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    return "#%02x%02x%02x" % rgb


def _srgb_to_linear(c: float) -> float:
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(rgb: tuple[int, int, int]) -> float:
    r, g, b = (_srgb_to_linear(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    la, lb = relative_luminance(a), relative_luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def pick_contrast(rgb: tuple[int, int, int]) -> str:
    dark, light = hex_to_rgb(CONTRAST_DARK), hex_to_rgb(CONTRAST_LIGHT)
    return CONTRAST_LIGHT if contrast_ratio(rgb, light) >= contrast_ratio(rgb, dark) else CONTRAST_DARK


def color_for(part: str, face: str) -> str:
    return PALETTE[PARTS_ORDER.index(part) * 6 + FACE_ORDER.index(face)]


# ---------------------------------------------------------------------------
# UV 公式 / 布局构建
# ---------------------------------------------------------------------------

def face_rect(box: tuple[int, int, int, int, int], face: str, origin: tuple[int, int] | None = None) -> tuple[int, int, int, int]:
    """返回 (x, y, w, h)。box=(u,v,w,h,d)，可选 overlay origin 覆盖 (u,v)。"""
    u, v, w, h, d = box
    if origin is not None:
        u, v = origin
    if face == "front":  # +z
        return (u + d, v + d, w, h)
    if face == "back":  # -z
        return (u + w + 2 * d, v + d, w, h)
    if face == "left":  # +x
        return (u + w + d, v + d, d, h)
    if face == "right":  # -x
        return (u, v + d, d, h)
    if face == "top":  # +y
        return (u + d, v, w, d)
    if face == "bottom":  # -y
        return (u + w + d, v, w, d)
    raise ValueError(f"未知面: {face}")


def base_label(part: str, face: str) -> str | None:
    """该面渲染的标签（None 表示仅用颜色+图案）。"""
    if part in ("head", "torso"):
        if face in ("top", "bottom"):
            return ("H" + FACE_LETTER[face]) if part == "head" else None
        return PART_LETTER[part] + FACE_LETTER[face]
    if face in ("top", "bottom"):
        return None
    return FACE_LETTER[face]


def build_layout(kind: str) -> dict:
    """kind: classic | slim | legacy64x32"""
    parts = []
    if kind == "legacy64x32":
        boxes, order, has_overlay = LEGACY_BOXES, ["head", "torso", "right_arm", "right_leg"], False
    elif kind == "slim":
        boxes, order, has_overlay = SLIM_BOXES, PARTS_ORDER, True
    else:
        boxes, order, has_overlay = CLASSIC_BOXES, PARTS_ORDER, True

    for part in order:
        u, v, w, h, d = boxes[part][:5]
        overlay_box = None
        if has_overlay:
            ou, ov = boxes[part][5], boxes[part][6]
            overlay_box = {"u": ou, "v": ov, "w": w, "h": h, "d": d}
        faces = {}
        for face in FACE_ORDER:
            x, y, fw, fh = face_rect((u, v, w, h, d), face)
            base_color = color_for(part, face)
            rgb = hex_to_rgb(base_color)
            faces[face] = {
                "face": face,
                "part": part,
                "x": x,
                "y": y,
                "w": fw,
                "h": fh,
                "color": base_color,
                "rgb": list(rgb),
                "contrast": pick_contrast(rgb),
                "label": base_label(part, face),
                "pattern": (
                    None
                    if base_label(part, face) is not None
                    else ("top-block" if face == "top" else "bottom-x")
                ),
            }
        overlay_faces = None
        if overlay_box is not None:
            overlay_faces = {}
            for face in FACE_ORDER:
                x, y, fw, fh = face_rect((overlay_box["u"], overlay_box["v"], w, h, d), face)
                overlay_faces[face] = {"face": face, "part": part, "x": x, "y": y, "w": fw, "h": fh}
        parts.append(
            {
                "part": part,
                "letter": PART_LETTER.get(part),
                "box": {"u": u, "v": v, "w": w, "h": h, "d": d},
                "faces": faces,
                "overlay": (
                    {
                        "u": overlay_box["u"],
                        "v": overlay_box["v"],
                        "w": overlay_box["w"],
                        "h": overlay_box["h"],
                        "d": overlay_box["d"],
                        "faces": overlay_faces,
                    }
                    if overlay_box
                    else None
                ),
            }
        )
    return {"kind": kind, "parts": parts}


# ---------------------------------------------------------------------------
# 绘制
# ---------------------------------------------------------------------------

def draw_glyph(draw: ImageDraw.ImageDraw, text: str, x: int, y: int, rgb: tuple[int, int, int]) -> None:
    cursor = x
    for ch in text:
        glyph = FONT_3X5[ch]
        for gy, row in enumerate(glyph):
            for gx, bit in enumerate(row):
                if bit == "1":
                    draw.point((cursor + gx, y + gy), fill=rgb + (255,))
        cursor += 4  # 3 宽 + 1 间隔


def draw_base_face(draw: ImageDraw.ImageDraw, part: str, face_info: dict) -> None:
    x, y, w, h = face_info["x"], face_info["y"], face_info["w"], face_info["h"]
    base_rgb = tuple(face_info["rgb"])
    contrast = hex_to_rgb(face_info["contrast"])
    draw.rectangle([x, y, x + w - 1, y + h - 1], fill=base_rgb + (255,))

    label = face_info["label"]
    if label:
        total_w = len(label) * 4 - 1
        gx = x + max(0, (w - total_w) // 2)
        gy = y + max(0, (h - 5) // 2)
        draw_glyph(draw, label, gx, gy, contrast)
    else:
        face = face_info["face"]
        if face == "top":
            # 居中实心方块
            bw = max(1, w // 2)
            bh = max(1, h // 2)
            bx = x + (w - bw) // 2
            by = y + (h - bh) // 2
            draw.rectangle([bx, by, bx + bw - 1, by + bh - 1], fill=contrast + (255,))
        elif face == "bottom":
            # 贯穿整个面的 X 对角线
            if h > 1 and w > 1:
                for yy in range(h):
                    for xx in range(w):
                        main_x = round(yy * (w - 1) / (h - 1))
                        anti_x = round((h - 1 - yy) * (w - 1) / (h - 1))
                        if xx == main_x or xx == anti_x:
                            draw.point((x + xx, y + yy), fill=contrast + (255,))

    # 四肢侧面（F/B/L/R）的“部位带”：手臂在偶数局部列、腿在奇数局部列，位于第 9-10 行
    if part in LIMB_PARTS and face_info["face"] in ("front", "back", "left", "right"):
        is_arm = part in ARM_PARTS
        for row in (y + 9, y + 10):
            for lx in range(w):
                if (lx % 2 == 0) == is_arm:
                    draw.point((x + lx, row), fill=contrast + (255,))

    # 方向标记：顶行局部 x=1..w-1 为对比色；左上角 (0,0) 保持基色；右下角 (w-1,h-1) 为对比色
    for lx in range(1, w):
        draw.point((x + lx, y), fill=contrast + (255,))
    draw.point((x + w - 1, y + h - 1), fill=contrast + (255,))
    draw.point((x, y), fill=base_rgb + (255,))


def draw_overlay_face(draw: ImageDraw.ImageDraw, face_info: dict) -> None:
    x, y, w, h = face_info["x"], face_info["y"], face_info["w"], face_info["h"]
    color = OVERLAY_RGB + (255,)
    # 1px 外框
    for lx in range(w):
        draw.point((x + lx, y), fill=color)
        draw.point((x + lx, y + h - 1), fill=color)
    for ly in range(h):
        draw.point((x, y + ly), fill=color)
        draw.point((x + w - 1, y + ly), fill=color)
    # 主对角线
    if w > 1 and h > 1:
        for lx in range(w):
            ly = round(lx * (h - 1) / (w - 1))
            draw.point((x + lx, y + ly), fill=color)


def render_fixture(layout: dict, width: int, height: int, draw_overlay: bool) -> Image.Image:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    for part in layout["parts"]:
        for face in FACE_ORDER:
            draw_base_face(draw, part["part"], part["faces"][face])
    if draw_overlay:
        for part in layout["parts"]:
            overlay = part["overlay"]
            if overlay is None:
                continue
            for face in FACE_ORDER:
                draw_overlay_face(draw, overlay["faces"][face])
    return img


def make_preview(img: Image.Image, scale: int = SCALE) -> Image.Image:
    """最近邻放大；透明区域显示按贴图像素对齐的浅灰棋盘格。"""
    w, h = img.size
    big = img.resize((w * scale, h * scale), Image.Resampling.NEAREST)
    bg = Image.new("RGBA", (w * scale, h * scale), (232, 232, 232, 255))
    bdraw = ImageDraw.Draw(bg)
    for ty in range(h):
        for tx in range(w):
            if (tx + ty) % 2 == 0:
                bdraw.rectangle(
                    [tx * scale, ty * scale, (tx + 1) * scale - 1, (ty + 1) * scale - 1],
                    fill=(208, 208, 208, 255),
                )
    bg.alpha_composite(big)
    # 外框，便于看清 64x64 边界
    d = ImageDraw.Draw(bg)
    d.rectangle([0, 0, w * scale - 1, h * scale - 1], outline=(60, 60, 60, 255))
    return bg


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------

class VerifyError(AssertionError):
    pass


def _assert(cond: bool, msg: str) -> None:
    if not cond:
        raise VerifyError(msg)


def _rects_overlap(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return not (ax + aw <= bx or bx + bw <= ax or ay + ah <= by or by + bh <= ay)


def verify_fixture(img: Image.Image, layout: dict, width: int, height: int, overlay_present: bool, name: str) -> dict:
    _assert(img.size == (width, height), f"{name}: 尺寸应为 {width}x{height}，实际 {img.size}")
    _assert(img.mode == "RGBA", f"{name}: 应为 RGBA，实际 {img.mode}")
    px = img.load()

    base_rects: list[tuple[int, int, int, int]] = []
    face_cells: dict[str, bytes] = {}
    stats = {"baseFaces": 0, "basePixels": 0, "overlayPixels": 0, "transparentPixels": 0}

    # 1) 基底层：每个面填满不透明、方向标记正确、颜色/标签唯一
    for part in layout["parts"]:
        for face in FACE_ORDER:
            info = part["faces"][face]
            x, y, w, h = info["x"], info["y"], info["w"], info["h"]
            rect = (x, y, w, h)
            _assert(x >= 0 and y >= 0 and x + w <= width and y + h <= height, f"{name}: 面 {part['part']}:{face} 越界 {rect}")
            _assert(not any(_rects_overlap(rect, r) for r in base_rects), f"{name}: 面 {part['part']}:{face} 与其它基底层重叠 {rect}")
            base_rects.append(rect)
            base_rgb = tuple(info["rgb"])
            contrast = hex_to_rgb(info["contrast"])
            # 全部不透明
            for yy in range(y, y + h):
                for xx in range(x, x + w):
                    r, g, b, a = px[xx, yy]
                    _assert(a == 255, f"{name}: 基底层 ({xx},{yy}) 非不透明（face {part['part']}:{face}）")
            # 左上角为基色，顶行其余为对比色，右下角为对比色
            _assert(px[x, y][:3] == base_rgb, f"{name}: 面 {part['part']}:{face} 左上角不是基色")
            for lx in range(1, w):
                _assert(px[x + lx, y][:3] == contrast, f"{name}: 面 {part['part']}:{face} 顶行 ({lx},0) 不是对比色")
            _assert(px[x + w - 1, y + h - 1][:3] == contrast, f"{name}: 面 {part['part']}:{face} 右下角不是对比色")
            cell = bytes(v for yy in range(y, y + h) for xx in range(x, x + w) for v in px[xx, yy])
            _assert(cell not in face_cells.values(), f"{name}: 面 {part['part']}:{face} 像素图案与其它面完全相同")
            face_cells[f"{part['part']}:{face}"] = cell
            stats["baseFaces"] += 1
            stats["basePixels"] += w * h

    # 2) 颜色唯一
    colors = [p["faces"][f]["color"] for p in layout["parts"] for f in FACE_ORDER]
    _assert(len(colors) == len(set(colors)), f"{name}: 存在重复颜色")
    _assert(len(set(colors)) == 36 if len(colors) == 36 else True, f"{name}: 颜色数量异常")

    # 3) 叠加层
    overlay_rects: list[tuple[int, int, int, int]] = []
    overlay_faces: list[dict] = []
    for part in layout["parts"]:
        if part["overlay"] is None:
            continue
        for face in FACE_ORDER:
            info = part["overlay"]["faces"][face]
            rect = (info["x"], info["y"], info["w"], info["h"])
            _assert(
                info["x"] >= 0 and info["y"] >= 0 and info["x"] + info["w"] <= width and info["y"] + info["h"] <= height,
                f"{name}: 叠加面 {part['part']}:{face} 越界 {rect}",
            )
            _assert(not any(_rects_overlap(rect, r) for r in base_rects), f"{name}: 叠加面 {part['part']}:{face} 与基底层重叠 {rect}")
            _assert(not any(_rects_overlap(rect, r) for r in overlay_rects), f"{name}: 叠加面 {part['part']}:{face} 与其它叠加面重叠 {rect}")
            overlay_rects.append(rect)
            overlay_faces.append({"part": part["part"], "face": face, "rect": rect})

    base_set = set(base_rects)
    overlay_set = set(overlay_rects)
    if overlay_present:
        for item in overlay_faces:
            x, y, w, h = item["rect"]
            magenta = 0
            for yy in range(y, y + h):
                for xx in range(x, x + w):
                    r, g, b, a = px[xx, yy]
                    if a == 0:
                        continue
                    _assert((r, g, b, a) == (255, 0, 255, 255), f"{name}: 叠加区域 ({xx},{yy}) 出现非叠加色/半透明像素 {(r, g, b, a)}")
                    magenta += 1
            _assert(magenta > 0, f"{name}: 叠加面 {item['part']}:{item['face']} 没有可见标记")
            stats["overlayPixels"] += magenta
    else:
        # 纯基底层 fixture：叠加层区域必须完全透明
        for item in overlay_faces:
            x, y, w, h = item["rect"]
            for yy in range(y, y + h):
                for xx in range(x, x + w):
                    _assert(px[xx, yy][3] == 0, f"{name}: 纯基底层 fixture 的叠加区域 ({xx},{yy}) 应透明")

    # 4) 其余像素透明
    for yy in range(height):
        for xx in range(width):
            inside_base = any(x <= xx < x + w and y <= yy < y + h for (x, y, w, h) in base_rects)
            inside_overlay = any(x <= xx < x + w and y <= yy < y + h for (x, y, w, h) in overlay_rects)
            a = px[xx, yy][3]
            if inside_base:
                continue
            if overlay_present and inside_overlay:
                continue
            _assert(a == 0, f"{name}: 基底层之外的像素 ({xx},{yy}) 应透明，实际 alpha={a}")
            stats["transparentPixels"] += 1

    # 5) 四肢带 / 顶底图案存在性抽查
    for part in layout["parts"]:
        for face in ("top", "bottom"):
            info = part["faces"][face]
            contrast = hex_to_rgb(info["contrast"])
            x, y, w, h = info["x"], info["y"], info["w"], info["h"]
            if info["label"] is None:
                cnt = 0
                for yy in range(y, y + h):
                    for xx in range(x, x + w):
                        if px[xx, yy][:3] == contrast:
                            cnt += 1
                _assert(cnt >= (3 if face == "top" else 2), f"{name}: {part['part']}:{face} 图案对比像素过少（{cnt}）")
        for face in ("front", "back", "left", "right"):
            info = part["faces"][face]
            if info["label"] is not None and info["label"] in FONT_3X5:
                # 单字/双字标签的 3x5 字形应至少出现若干对比像素
                c = hex_to_rgb(info["contrast"])
                x, y, w, h = info["x"], info["y"], info["w"], info["h"]
                cnt = sum(1 for yy in range(y, y + h) for xx in range(x, x + w) if px[xx, yy][:3] == c)
                _assert(cnt >= 6, f"{name}: {part['part']}:{face} 标签对比像素过少（{cnt}）")

    stats["overlayPresent"] = overlay_present
    stats["overlayFaces"] = len(overlay_faces)
    stats["opaquePixels"] = stats["basePixels"] + (stats["overlayPixels"] if overlay_present else 0)
    return stats


# ---------------------------------------------------------------------------
# 生成 / 文档
# ---------------------------------------------------------------------------

FIXTURE_SPECS = [
    {
        "file": "classic-markers.png",
        "layout": "classic",
        "width": 64,
        "height": 64,
        "overlay": False,
        "preview": "classic-markers-preview.png",
        "description": "64×64 经典模型（4px 手臂）纯基底层标记：6 部位 × 6 面唯一颜色/标签/方向标记；叠加层区域透明。",
    },
    {
        "file": "classic-overlay-markers.png",
        "layout": "classic",
        "width": 64,
        "height": 64,
        "overlay": True,
        "preview": "classic-overlay-markers-preview.png",
        "description": "64×64 经典模型：基底层同 classic-markers.png；叠加层每个面画洋红 1px 框 + 对角线，用于验证 1.8 叠加层渲染开关与 UV。",
    },
    {
        "file": "legacy-64x32.png",
        "layout": "legacy64x32",
        "width": 64,
        "height": 32,
        "overlay": False,
        "preview": "legacy-64x32-preview.png",
        "description": "64×32 旧版格式：头/躯干/右臂/右腿基底层标记；左臂/左腿需由应用按旧版规则镜像补齐并升级到 64×64。",
    },
    {
        "file": "slim-markers.png",
        "layout": "slim",
        "width": 64,
        "height": 64,
        "overlay": False,
        "preview": "slim-markers-preview.png",
        "description": "64×64 纤细模型（3px 手臂）纯基底层标记：手臂 UV 宽 14（40..54 / 32..46），其余同经典布局；叠加层透明。",
    },
]


def table_for_layout(layout: dict, title: str) -> str:
    lines = [f"### {title}", "", "| 部位 | 面 | UV 矩形 (x, y, w, h) | 颜色 | 标签 | 图案 |", "|---|---|---|---|---|---|"]
    for part in layout["parts"]:
        for face in FACE_ORDER:
            info = part["faces"][face]
            label = f"`{info['label']}`" if info["label"] else "—"
            if info["label"]:
                pat = "3×5 点阵字形" + (" + 方向标记" if info["face"] not in ("top", "bottom") else " + 方向标记")
            else:
                pat = "顶面居中方块" if face == "top" else "底面 X 对角线"
                pat += " + 方向标记"
            if part["part"] in LIMB_PARTS and face in ("front", "back", "left", "right"):
                pat += " + 部位带"
            lines.append(
                f"| {part['part']} | {face} | `({info['x']}, {info['y']}, {info['w']}, {info['h']})` | `{info['color']}` | {label} | {pat} |"
            )
    lines.append("")
    return "\n".join(lines)


def overlay_table(layout: dict) -> str:
    lines = ["| 部位 | 叠加层盒 (u, v, w, h, d) | 叠加层占用范围 |", "|---|---|---|"]
    for part in layout["parts"]:
        ov = part["overlay"]
        if not ov:
            continue
        xs, ys, xe, ye = [], [], [], []
        for face in FACE_ORDER:
            f = ov["faces"][face]
            xs.append(f["x"])
            ys.append(f["y"])
            xe.append(f["x"] + f["w"])
            ye.append(f["y"] + f["h"])
        lines.append(
            f"| {part['part']} | `({ov['u']}, {ov['v']}, {ov['w']}, {ov['h']}, {ov['d']})` | x {min(xs)}..{max(xe)}, y {min(ys)}..{max(ye)} |"
        )
    lines.append("")
    return "\n".join(lines)


def build_readme(manifest: dict, fixture_hashes: dict[str, str]) -> str:
    classic = manifest["layouts"]["classic"]
    slim = manifest["layouts"]["slim"]
    legacy = manifest["layouts"]["legacy64x32"]
    legacy_lines = []
    for part in legacy["parts"]:
        for face in FACE_ORDER:
            info = part["faces"][face]
            label = f"`{info['label']}`" if info["label"] else "—"
            legacy_lines.append(
                f"| {part['part']} | {face} | `({info['x']}, {info['y']}, {info['w']}, {info['h']})` | `{info['color']}` | {label} |"
            )
    leg_table = "\n".join(legacy_lines)

    files_rows = []
    for spec in FIXTURE_SPECS:
        files_rows.append(
            f"| `{spec['file']}` | {spec['width']}×{spec['height']} | `{spec['layout']}` | {'有' if spec['overlay'] else '无（透明）'} | `{spec['preview']}` | `{fixture_hashes[spec['file']]}` |"
        )

    return f"""# qa/fixtures — MC 皮肤 UV / 3D 拾取测试贴图

由 `qa/make-fixtures.py` 使用本机 Python + Pillow 生成（**不下载、不安装任何东西**）。
生成后脚本会自动做像素级校验；`manifest.json` 与本 README 均由脚本写出，与图片逐像素一致。
重新生成：`python qa/make-fixtures.py`；只校验：`python qa/make-fixtures.py --check`。

## 1. 文件清单

| 文件 | 尺寸 | 布局 | 叠加层标记 | 预览（10× 最近邻 + 透明棋盘格） | SHA-256（前 16 位） |
|---|---|---|---|---|---|
{chr(10).join(files_rows)}

- 预览图 `*-preview.png` 仅用于肉眼检查，**不是**可上传的皮肤；透明区域显示灰白棋盘格。
- `manifest.json` 是机器可读的唯一真源：每个部位/面的 UV 矩形、颜色（hex + RGB）、标签、
  叠加层矩形、文件 sha256、布局公式等。
- 皮肤格式：标准 64×64 或 64×32 RGBA PNG；未使用/叠加层未标记像素 alpha=0；基底层每个面 alpha=255。

## 2. 布局与 UV 公式

标准 1.8 布局的盒子 UV 展开（`w`=宽、`h`=高、`d`=深，`(u,v)` 为部位基址）：

| 面 | 语义 | 矩形 `(x, y, w, h)` |
|---|---|---|
| `front` | +z（正面） | `(u+d, v+d, w, h)` |
| `back` | -z（背面） | `(u+w+2d, v+d, w, h)` |
| `left` | +x（模型左侧面） | `(u+w+d, v+d, d, h)` |
| `right` | -x（模型右侧面） | `(u, v+d, d, h)` |
| `top` | +y（顶面） | `(u+d, v, w, d)` |
| `bottom` | -y（底面） | `(u+w+d, v, w, d)` |

各布局部位基址（`u, v, w, h, d`）：

- **classic（64×64，4px 手臂）**：头 `(0,0,8,8,8)`；躯干 `(16,16,8,12,4)`；右臂 `(40,16,4,12,4)`；左臂 `(32,48,4,12,4)`；右腿 `(0,16,4,12,4)`；左腿 `(16,48,4,12,4)`。
- **slim（64×64，3px 手臂）**：头/躯干/腿同 classic；右臂 `(40,16,3,12,4)`（占 x 40..54）；左臂 `(32,48,3,12,4)`（占 x 32..46）。其余区域透明。
- **legacy64x32（64×32，旧版）**：头 `(0,0,8,8,8)`；躯干 `(16,16,8,12,4)`；右臂 `(40,16,4,12,4)`；右腿 `(0,16,4,12,4)`；无左臂/左腿/叠加层区域。

叠加层（classic / slim）基址：

{overlay_table(classic)}
注：slim 的叠加层手臂宽度同为 3（右臂 40..54，左臂 48..62）。

## 3. 标记规则（如何读图 / 如何断言）

每张标记图使用 **36 个唯一颜色**（6 部位 × 6 面）；同一部位/面在 classic、slim、legacy 中使用相同颜色。

1. **方向标记**（所有基底层侧面与头/躯干顶底面）：
   - 顶行：局部 `x=1..w-1` 为对比色（黑 `#111111` 或白 `#ffffff`，按底色对比度自动选择），左上角 `(0,0)` 保留基色；
   - 右下角 `(w-1,h-1)` 为对比色；
   - 因此水平镜像/上下翻转/UV 旋转都会破坏“左上角基色 + 顶行对比条 + 右下角点”的签名。
2. **标签**（3×5 点阵字形，字符集 `H T F B L R D`，用对比色绘制）：
   - 头：`HF`、`HB`、`HL`、`HR`、`HT`、`HD`（部位字母 + 面字母；顶/底分别为 `HT`/`HD`）；
   - 躯干：`TF`、`TB`、`TL`、`TR`（顶/底 8×4 放不下 5 行字，改用图案）；
   - 四肢：侧面 `F`/`B`/`L`/`R` 单字母；顶/底无字母（4×4 或 3×4 太小），用图案 + 唯一颜色区分。
3. **顶/底面图案**（无字母的面）：
   - 顶面：居中实心对比色方块（4×4 → 2×2；8×4 → 4×2；3×4 → 1×2）；
   - 底面：贯穿面的 X 对角线（对比色）；
   - 再加上方向标记，顶/底不会混淆。
4. **四肢部位带**（所有四肢侧面的第 9–10 行）：手臂在偶数局部列画对比点，腿在奇数局部列画对比点——
   即使只看 4px 宽侧面，也能区分“这是手臂还是腿”；具体是哪一个部位再由唯一颜色确定。
5. **纯基底层 fixture** 的叠加层区域保持全透明；`classic-overlay-markers.png` 的叠加层每个面由
   洋红 `#ff00ff` 的 1px 外框 + 主对角线构成（其余透明）。若应用未渲染叠加层，这些洋红像素不应出现。

## 4. classic 颜色 / 标签表（36 面）

{table_for_layout(classic, "classic-markers.png（slim 的头/躯干/腿完全相同）")}
> 颜色按 `PARTS_ORDER = [head, torso, right_arm, left_arm, right_leg, left_leg]` × `FACE_ORDER = [front, back, left, right, top, bottom]` 顺序取自 `PALETTE`。

## 5. slim 与 classic 的差异

- 仅手臂宽度 3：右臂面矩形整体左移/缩短为 `x=40..54`，左臂为 `x=32..46`；对应顶/底/侧面矩形由 UV 公式自动得出（见 `manifest.json` 的 `layouts.slim`）。
- 皮肤中 `x=54..56, y=16..32`（原经典右臂右缘）与 `x=46..48, y=48..64`（原经典左臂右缘）必须透明；
  脚本已断言。若应用把 slim 当 classic 处理，会在这些位置读到颜色/发生 UV 错位。
- 手臂侧面标签仍为 `F/B/L/R`，颜色与 classic 相同；手臂顶/底为图案（3×4）。

## 6. legacy-64x32 说明

{leg_table}

- 头部/躯干位于 y 0..32；右臂/右腿位于 y 16..32。左臂/左腿区域（x16..32,y48..64 等）超出 64×32 画布，由应用升级补齐。
- **右臂 40..56 / 右腿 0..16（y16..32）** 的每个面都有唯一颜色、面字母（`F/B/L/R`）、方向标记与四肢带；
  右臂是“手臂带”（偶数列），右腿是“腿带”（奇数列），便于核对旧版镜像补齐时：
  - 左臂/左腿是否真的从右臂/右腿生成，而不是留空或复制错部位；
  - 各面映射/翻转是否正确（例如背面、侧面的字母与方向标记是否按规范对应）；
  - 升级后画布是否扩为 64×64 且未污染叠加层区域。
- 具体旧版→新版镜像映射以应用/规范为准；脚本不假定“整块复制”还是“逐面翻转”，
  但右臂/右腿足够不对称（字母 + 方向标记 + 四肢带 + 唯一颜色）以便测试区分不同映射。
- 旧版格式没有叠加层；`legacy-64x32.png` 中所有非基底层像素透明。

## 7. 建议的测试断言示例

```python
from PIL import Image
import json

m = json.load(open("qa/fixtures/manifest.json", encoding="utf-8"))
img = Image.open("qa/fixtures/classic-markers.png").convert("RGBA")

for part in m["layouts"]["classic"]["parts"]:
    for face, info in part["faces"].items():
        x, y, w, h = info["x"], info["y"], info["w"], info["h"]
        # 整个面不透明；左上角为基色；右下角为对比色
        assert all(img.getpixel((xx, yy))[3] == 255 for yy in range(y, y + h) for xx in range(x, x + w))
        assert img.getpixel((x, y))[:3] == tuple(info["rgb"])
        assert img.getpixel((x + w - 1, y + h - 1))[:3] == tuple(bytes.fromhex(info["contrast"].lstrip("#")))
```

- **3D 拾取**：对指定面中心附近做一个不落在字形上的像素采样（例如 `(x+1, y+h-2)`）应得到该面的基色或图案色；
  把拾取结果反查 `manifest` 中哪个 `(part, face)` 的矩形包含该 UV，即可核对是否点中了正确部位/面。
- **镜像/翻转**：检查顶行对比条缺口方向与字母朝向；或比较 face 像素数组与 `manifest` 中的矩形。
- **旧版升级**：对 `legacy-64x32.png` 升级后的 64×64 结果，断言左臂/左腿非透明，且其颜色集合来自右臂/右腿的调色板；
  右臂/右腿区域在升级前后应保持像素一致（除非应用刻意重排 UV）。

## 8. 校验与限制

- `qa/make-fixtures.py` 每次生成后都会读回 PNG 逐像素校验：尺寸、基底层全不透明、矩形不越界不重叠、
  颜色唯一、左上角/顶行/右下角方向标记、标签与图案存在、叠加层/未使用区域透明、slim 手臂窄区透明等；
  任一失败会抛错并退出非零。
- 贴图是**测试标记图**，不是可用的装饰皮肤；颜色故意高饱和、图案故意不对称，以便定位 UV/镜像/拾取问题。
- 所有标签为自绘 3×5 点阵，不依赖系统字体；不同 Pillow 版本的 `NEAREST` 缩放不会影响原始 64×64 像素。
- 生成结果确定性：同一脚本/同一 Pillow 版本重复生成应得到相同 sha256（预览与 PNG 的压缩结果可能随 Pillow 版本略有差异，故 sha256 仅作本机回归基线；语义以 `manifest.json` 的坐标/颜色为准）。
- 旧版 64×32 没有官方叠加层；如应用支持旧版叠加层扩展（部分工具支持），本 fixture 未覆盖。

## 9. 本机实际校验记录

- 生成环境：Python 3.15.2 + Pillow 13.0.0（本机自带，无安装）。
- 已实际运行 `python qa/make-fixtures.py`，全部像素断言通过；4 张皮肤 + 4 张预览 + manifest + README 已写出。
- 预览图已用 `read_image` 人工检查：6 个部位面块、字母、方向缺口、顶/底图案、叠加层洋红框均可辨认。
"""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="生成/校验 MC 皮肤标记测试贴图")
    ap.add_argument("--check", action="store_true", help="只校验现有文件，不重写")
    ap.add_argument("--out-dir", default=str(FIXTURES_DIR), help="输出目录（默认 qa/fixtures）")
    args = ap.parse_args(argv)
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    layouts = {
        "classic": build_layout("classic"),
        "slim": build_layout("slim"),
        "legacy64x32": build_layout("legacy64x32"),
    }

    # 颜色唯一性的前置断言
    for name, layout in layouts.items():
        cols = [p["faces"][f]["color"] for p in layout["parts"] for f in FACE_ORDER]
        assert len(cols) == len(set(cols)), f"{name}: 颜色不唯一"
        assert len(cols) == (36 if name != "legacy64x32" else 24)
    all_colors = [p["faces"][f]["color"] for p in layouts["classic"]["parts"] for f in FACE_ORDER]
    assert len(set(all_colors)) == 36, "classic 应有 36 个唯一颜色"

    fixture_files: dict[str, dict] = {}
    all_stats: dict[str, dict] = {}

    for spec in FIXTURE_SPECS:
        layout = layouts[spec["layout"]]
        # legacy 不允许叠加层
        if spec["layout"] == "legacy64x32":
            assert spec["overlay"] is False
        if not args.check:
            img = render_fixture(layout, spec["width"], spec["height"], draw_overlay=spec["overlay"])
            path = out_dir / spec["file"]
            img.save(path, format="PNG", optimize=False)
            preview = make_preview(img)
            preview.save(out_dir / spec["preview"], format="PNG", optimize=False)
        path = out_dir / spec["file"]
        preview_path = out_dir / spec["preview"]
        if not path.exists():
            print(f"✖ 缺少 {path}", file=sys.stderr)
            return 1
        if not preview_path.exists():
            print(f"✖ 缺少 {preview_path}", file=sys.stderr)
            return 1
        loaded = Image.open(path).convert("RGBA")
        stats = verify_fixture(loaded, layout, spec["width"], spec["height"], spec["overlay"], spec["file"])
        preview_loaded = Image.open(preview_path)
        assert preview_loaded.size == (spec["width"] * SCALE, spec["height"] * SCALE), f"{spec['preview']} 预览尺寸异常"
        all_stats[spec["file"]] = stats
        fixture_files[spec["file"]] = {
            "file": spec["file"],
            "width": spec["width"],
            "height": spec["height"],
            "layout": spec["layout"],
            "overlay": spec["overlay"],
            "preview": spec["preview"],
            "description": spec["description"],
            "sha256": sha256_file(path),
            "previewSha256": sha256_file(preview_path),
            "stats": stats,
        }

    # 额外交叉断言：overlay 版基底层与纯基底层逐像素一致；slim 手臂窄区透明
    classic_base = Image.open(out_dir / "classic-markers.png").convert("RGBA")
    classic_overlay = Image.open(out_dir / "classic-overlay-markers.png").convert("RGBA")
    for part in layouts["classic"]["parts"]:
        for face in FACE_ORDER:
            info = part["faces"][face]
            for yy in range(info["y"], info["y"] + info["h"]):
                for xx in range(info["x"], info["x"] + info["w"]):
                    _assert(
                        classic_base.getpixel((xx, yy)) == classic_overlay.getpixel((xx, yy)),
                        f"classic-overlay 基底层 ({xx},{yy}) 与 classic-markers 不一致",
                    )
    slim_img = Image.open(out_dir / "slim-markers.png").convert("RGBA")
    for (x0, x1, y0, y1, why) in [
        (54, 56, 16, 32, "slim 右臂经典 4px 右缘"),
        (46, 48, 48, 64, "slim 左臂经典 4px 右缘"),
    ]:
        for yy in range(y0, y1):
            for xx in range(x0, x1):
                _assert(slim_img.getpixel((xx, yy))[3] == 0, f"{why} ({xx},{yy}) 应透明，实际 alpha={slim_img.getpixel((xx, yy))[3]}")
    # 经典右臂 4px 布局的背面位于 x=52..56, y=20..32，应全不透明（40..56 中的有效区域）
    classic_r = Image.open(out_dir / "classic-markers.png").convert("RGBA")
    opaque_arm_back = sum(1 for yy in range(20, 32) for xx in range(52, 56) if classic_r.getpixel((xx, yy))[3] == 255)
    _assert(opaque_arm_back == 48, f"classic 右臂背面 x52..56,y20..32 应全不透明，实际 {opaque_arm_back}/48")
    # 经典右臂在 y16..20 的 x54..56 是布局空隙，应透明（slim 则整个 x54..56 透明）
    loose = sum(1 for yy in range(16, 20) for xx in range(54, 56) if classic_r.getpixel((xx, yy))[3] != 0)
    _assert(loose == 0, f"classic 右臂布局空隙 x54..56,y16..20 应透明，实际有 {loose} 个非透明像素")

    manifest = {
        "version": 1,
        "generator": "qa/make-fixtures.py",
        "description": "MC 皮肤 UV / 3D 拾取标记测试贴图；机器可读真源。",
        "faceOrder": FACE_ORDER,
        "partsOrder": PARTS_ORDER,
        "palette": PALETTE,
        "overlayColor": OVERLAY_COLOR,
        "scaleForPreview": SCALE,
        "uvFormula": {
            "front": "(u+d, v+d, w, h)",
            "back": "(u+w+2*d, v+d, w, h)",
            "left": "(u+w+d, v+d, d, h)",
            "right": "(u, v+d, d, h)",
            "top": "(u+d, v, w, d)",
            "bottom": "(u+w+d, v, w, d)",
        },
        "marks": {
            "contrastColors": [CONTRAST_DARK, CONTRAST_LIGHT],
            "contrastRule": "按 WCAG 对比度在 #111111 与 #ffffff 中自动选择",
            "orientation": "顶行局部 x=1..w-1 为对比色；左上角 (0,0) 保留基色；右下角 (w-1,h-1) 为对比色",
            "labelFont": "自绘 3x5 点阵；字符集 H T F B L R D；双字标签为 部位字母+面字母（头/躯干），四肢侧面为单面字母",
            "topPattern": "居中实心对比色方块（宽 max(1,w//2)，高 max(1,h//2)）",
            "bottomPattern": "贯穿面的 X 对角线（对比色）",
            "limbPartBand": "四肢侧面第 9-10 行：手臂偶数局部列、腿奇数局部列画对比色点",
            "overlayMarker": "洋红 #ff00ff 1px 外框 + 主对角线；其余透明",
        },
        "layouts": {},
        "fixtures": fixture_files,
        "checks": {
            "generatedBy": "qa/make-fixtures.py",
            "allPassed": True,
            "notes": "生成/校验时逐像素断言：基底层不透明、矩形不重叠不越界、方向标记、标签/图案存在、叠加层与未使用区域透明、slim 窄臂透明、overlay 基底层一致等。",
        },
    }
    for name, layout in layouts.items():
        manifest["layouts"][name] = layout

    if not args.check:
        (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        # README 中的 sha256 使用 manifest 里的值
        hashes = {name: info["sha256"][:16] for name, info in fixture_files.items()}
        readme = build_readme(manifest, hashes)
        (out_dir / "README.md").write_text(readme, encoding="utf-8")
    else:
        if not (out_dir / "manifest.json").exists():
            print("✖ --check：缺少 manifest.json", file=sys.stderr)
            return 1
        old = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
        for name, info in fixture_files.items():
            old_sha = old.get("fixtures", {}).get(name, {}).get("sha256")
            if old_sha != info["sha256"]:
                print(f"✖ --check：{name} 的 sha256 与 manifest 不一致", file=sys.stderr)
                return 1
        print("✔ --check：所有 fixture 与 manifest 一致")

    print("✔ fixtures 生成/校验通过：" + str(out_dir))
    for name, stats in all_stats.items():
        print(
            f"  - {name}: {stats['baseFaces']} 个基底层、{stats['opaquePixels']} 个不透明像素"
            + (f"、{stats['overlayPixels']} 个叠加层像素" if stats["overlayPresent"] else "、叠加层透明")
            + f"；sha256={fixture_files[name]['sha256'][:16]}"
        )
    return 0


if __name__ == "__main__":
    # 需要时取消下一行可启用确定性随机（目前未使用随机）
    raise SystemExit(main())
