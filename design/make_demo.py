#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
make_demo.py — 生成原创示例皮肤「苔原旅人 / Tundra Traveler」

只用本机 Python + Pillow，不联网、不安装任何东西。

产出（写入本脚本所在目录）：
  demo-skin.png        64×64 RGBA，经典 4px 手臂布局（64×64，1.8 叠加层）
  demo-preview.png     64×64 最近邻 8× 放大，透明处显示灰白棋盘格（便于审阅）
  demo-preview-raw.png 64×64 最近邻 8× 放大，保留透明背景（纯放大图）
  demo-turnaround.png  用正交投影 + z-buffer 软渲染的 6 视角检视图
                       （几何与 UV 取自应用 dev/js/00-core.js 的 faceRects / faceCorners）
  demo-skin.b64        demo-skin.png 的单行 base64（无换行）
  demo-skin-meta.json  像素校验收据

UV 约定（与 task-2 / 应用 faceRects 一致；u,v 为盒子原点，w,h,d 为宽/高/深）：
  +x(左/角色左侧) : u+w+d .. u+w+2d , v+d .. v+d+h
  -x(右/角色右侧) : u     .. u+d    , v+d .. v+d+h
  +y(顶)          : u+d   .. u+d+w  , v   .. v+d
  -y(底)          : u+w+d .. u+2w+d , v   .. v+d     <- 宽度为 w（标准 MC / 应用实现）
  +z(前)          : u+d   .. u+d+w  , v+d .. v+d+h
  -z(后)          : u+w+2d.. u+2w+2d, v+d .. v+d+h
  注：task-2 文字中 -y 写作 u+w+d..u+w+2d；头部/四肢 w=d 时两者相同，仅 8×4 的
  躯干底面有差别。应用 00-core.js 的 faceRects()、qa/make-fixtures.py 的 bottom
  均为 (u+w+d, v, w, d) = (28,16,8,4)，故本皮肤按该标准布局绘制，未使用区透明。

运行：python design/make_demo.py  （或 py -3 design/make_demo.py）
依赖：Pillow（已安装）。脚本是确定性的，重复运行得到逐字节相同的 PNG。
"""
from __future__ import annotations

import base64
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
TEX = 64
FACE_ORDER = ["front", "back", "left", "right", "top", "bottom"]

# ---------------------------------------------------------------------------
# 调色板（所有像素均为不透明色；叠加层透明处用 '.' 表示）
# ---------------------------------------------------------------------------
PALETTE = {
    # 头发（深棕）
    "h": "#3A2A1E",  # 发底色
    "H": "#543C2A",  # 发高光
    "j": "#6B4D35",  # 发亮高光（发尾）
    "J": "#281C14",  # 发深影 / 眉毛
    # 皮肤（暖肤色）
    "s": "#E8B48C",  # 肤色底
    "S": "#F4C9A2",  # 肤色高光
    "d": "#D39A70",  # 肤色阴影 / 鼻影
    "D": "#C0825A",  # 肤色深影
    "b": "#DB9372",  # 腮红
    "l": "#B0654E",  # 唇色（暖陶土色，柔和不过深）
    # 眼睛
    "w": "#F7EFE1",  # 眼白
    "e": "#1E3A37",  # 虹膜暗部
    "E": "#3C6F66",  # 虹膜亮部（青绿）
    # 芥末黄（帽 / 围巾 / 袖口）
    "m": "#C9A227",  # 芥末底
    "M": "#E3C04A",  # 芥末高光
    "u": "#A17E1C",  # 芥末阴影
    # 奶油白（绒球 / 毛边 / 臂章 / 北欧纹）
    "c": "#EEE2C6",
    "C": "#FAF4E2",
    "Q": "#CDBB98",
    # 深青绿外套
    "t": "#1F4B46",  # 外套底
    "T": "#2F6A60",  # 外套高光
    "x": "#163834",  # 外套阴影
    # 皮革（背包 / 腰带 / 腿包 / 背带）
    "r": "#7A5230",
    "R": "#A06C40",
    "o": "#5C3C22",
    "O": "#3E2717",
    "g": "#D9B24A",  # 黄铜扣
    "G": "#9C7A24",  # 黄铜暗部
    "n": "#C9A876",  # 鞋带 / 缝线
    # 深色裤
    "p": "#2B303A",
    "P": "#39404D",
    "a": "#20242C",
    "A": "#171A20",
    # 棕靴
    "f": "#6B4226",
    "F": "#8A5832",
    "v": "#4C2F1B",
    "V": "#33200F",
}

# ---------------------------------------------------------------------------
# 部件 / 图层 / UV 原点（经典 4px 手臂；与应用 PART_META 完全一致）
# ---------------------------------------------------------------------------
PARTS = {
    "head": dict(base=(0, 0, 8, 8, 8), overlay=(32, 0), expand=1.0, pos=(0, 28, 0), label="头"),
    "body": dict(base=(16, 16, 8, 12, 4), overlay=(16, 32), expand=0.5, pos=(0, 18, 0), label="躯干"),
    "rightArm": dict(base=(40, 16, 4, 12, 4), overlay=(40, 32), expand=0.5, pos=(-6, 18, 0), label="右臂"),
    "leftArm": dict(base=(32, 48, 4, 12, 4), overlay=(48, 48), expand=0.5, pos=(6, 18, 0), label="左臂"),
    "rightLeg": dict(base=(0, 16, 4, 12, 4), overlay=(0, 32), expand=0.5, pos=(-2, 6, 0), label="右腿"),
    "leftLeg": dict(base=(16, 48, 4, 12, 4), overlay=(0, 48), expand=0.5, pos=(2, 6, 0), label="左腿"),
}


def face_rect(u, v, w, h, d, face):
    """UV 矩形 (x, y, w, h)。bottom 宽 = w（标准 MC / 应用实现）。"""
    if face == "front":
        return (u + d, v + d, w, h)
    if face == "back":
        return (u + w + 2 * d, v + d, w, h)
    if face == "left":  # +x 角色左侧
        return (u + w + d, v + d, d, h)
    if face == "right":  # -x 角色右侧
        return (u, v + d, d, h)
    if face == "top":  # +y
        return (u + d, v, w, d)
    if face == "bottom":  # -y，宽度 w
        return (u + w + d, v, w, d)
    raise ValueError(face)


# ---------------------------------------------------------------------------
# 网格小工具
# ---------------------------------------------------------------------------
def G(text, w, h, *, allow_empty=False):
    """把带空格分隔的 ASCII 画格解析成紧凑行；'.' 为透明。"""
    rows = []
    for raw in text.strip().splitlines():
        row = raw.replace(" ", "").strip()
        if not row:
            continue
        rows.append(row)
    if not allow_empty and not rows:
        raise ValueError("empty grid")
    if len(rows) != h:
        raise ValueError(f"grid rows {len(rows)} != {h}: {rows!r}")
    for i, row in enumerate(rows):
        if len(row) != w:
            raise ValueError(f"grid row {i} len {len(row)} != {w}: {row!r}")
        if not allow_empty and "." in row:
            raise ValueError(f"base grid row {i} has transparent pixel: {row!r}")
        for ch in row:
            if ch != "." and ch not in PALETTE:
                raise ValueError(f"unknown colour {ch!r} in {row!r}")
    return rows


def mirror(grid):
    """水平翻转画格（用于左臂/左腿镜像与侧面镜像）。"""
    return [row[::-1] for row in grid]


def blank(w, h, fill="."):
    return [fill * w for _ in range(h)]


def merge(layers):
    """把若干同尺寸叠加画格合并（先出现的优先，'.' 透出下层）。"""
    h = len(layers[0])
    w = len(layers[0][0])
    out = []
    for r in range(h):
        row = []
        for c in range(w):
            ch = "."
            for layer in layers:
                if layer[r][c] != ".":
                    ch = layer[r][c]
                    break
            row.append(ch)
        out.append("".join(row))
    return out


# ===========================================================================
# 1) 基础层（Base）
#    约定：front 为 +z（脸/胸/鞋尖），back 为 -z（后脑/背包），
#    left 为 +x（角色左侧），right 为 -x（角色右侧），top 为 +y，bottom 为 -y。
#    各面的 2D 朝向（按应用 faceCorners 核对）：
#      front : 列 0 = 角色右(-x) -> 列 7 = 角色左(+x)，行 0 = 上
#      back  : 列 0 = 角色左(+x) -> 列 7 = 角色右(-x)，行 0 = 上
#      left  : 列 0 = 前(+z) -> 末列 = 后(-z)，行 0 = 上
#      right : 列 0 = 后(-z) -> 列 7 = 前(+z)，行 0 = 上
#      top   : 列 0 = 角色右(x0) -> 列 7 = 角色左(x1)，行 0 = 后(z0) -> 行末 = 前(z1)
#      bottom: 列 0 = 角色右(x0) -> 列 7 = 角色左(x1)，行 0 = 后(z0) -> 行末 = 前(z1)
# ===========================================================================

# ------------------------------- 头部 --------------------------------------
# 脸（8×8）：帽檐盖住 row0-1 与 row2 两端；row2 中间露刘海；row3 深棕眉（h）；
# row4-5 青绿大眼（外眼白 + 内虹膜）；row6 腮红 + 鼻影；row7 唇（柔和陶土色）。
HEAD_FRONT = G("""
    h H h h h h H h
    h h H h h H h h
    h h H h h H h h
    d h h s s h h d
    d w e s s e w d
    s w E s s E w s
    d b s s d s b d
    d d s l l s d d
""", 8, 8)

# 头部右侧 (-x)：col0 = 后脑，col7 = 脸侧。帽层盖 row0-2 全宽 + row3 后 4 列。
HEAD_RIGHT = G("""
    h H h h h h H h
    h h H h h H h h
    h H h h H h h h
    h h h H H h h d
    h H h h d s h d
    h H h h s D h s
    h H h h h d d d
    h h h h h d d d
""", 8, 8)

# 后脑：帽层盖 row0-3；row4-7 为深棕发 + 低马尾（芥末黄发绳 + 深色勾边发束）。
HEAD_BACK = G("""
    h H h h h h H h
    h h H h h H h h
    h H h h h h H h
    h h h H h H h h
    h H h h h h H h
    h H h m M h H h
    h h J H H J h h
    h h J H j J h h
""", 8, 8)

# 头顶（base）：头发，会被帽顶完全覆盖，仍保证不透明。
HEAD_TOP_BASE = G("""
    h H h h h h H h
    H h h H H h h H
    h h H h h H h h
    h H h h h h H h
    h H h h h h H h
    h h H h h H h h
    H h h H H h h H
    h H h h h h H h
""", 8, 8)

# 头底（base）：后脑发际 + 下巴/颈部阴影（应用 bottom 朝向：行 0 后 -> 行末 前）。
HEAD_BOTTOM_BASE = G("""
    J h H h h H h J
    h H h h h h H h
    h h H h h H h h
    D d d s s d d D
    d d s s s s d d
    D d s d d s d D
    d d d s s d d d
    D D d d d d D D
""", 8, 8)

# ------------------------------- 躯干 --------------------------------------
# 外套正面：深青绿长外套，中央门襟（col3 暗缝、col4 铜扣），
# 腰带 row7-8（深皮 + 黄铜带扣），下摆 row9-11 中央开衩露深色裤。
BODY_FRONT = G("""
    x t t t t t t x
    x T t t t t T x
    x T T t t T T x
    x T T t g T T x
    x T T t T T T x
    x T T t g T T x
    x T T t T T T x
    O r o g G o r O
    O o o g G o o O
    x T T t T T T x
    x T T A A T T x
    x t t A A t t x
""", 8, 12)

# 外套背面：肩部/下摆；中段大多被背包叠层盖住，但仍按完整外套绘制。
BODY_BACK = G("""
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    O r o o o o r O
    O o o o o o o O
    x T T t t T T x
    x T T A A T T x
    x t t A A t t x
""", 8, 12)

# 躯干右侧 (-x)：col0 = 后，col3 = 前。
BODY_RIGHT = G("""
    x T T x
    x T T x
    x T T x
    x T t x
    x T t x
    x T t x
    x T t x
    O r o O
    O o o O
    x T t x
    x T t x
    x t t x
""", 4, 12)

BODY_TOP = G("""
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
    x T T t t T T x
""", 8, 4)

BODY_BOTTOM = G("""
    x t t A A t t x
    x t t A A t t x
    x t t A A t t x
    x t t A A t t x
""", 8, 4)

# ------------------------------- 右臂 --------------------------------------
# 袖子 row0-9（深青绿），手 row10-11（暖肤色）。col 朝向见文件头注释。
ARM_FRONT = G("""
    T T t t
    T T t t
    T T t t
    T T t t
    T T t t
    T T t t
    T T t t
    T T t t
    t t x x
    t t x x
    s S s d
    s s d D
""", 4, 12)

# 右臂外侧 (-x)：col0 = 后，col3 = 前。受光面。
ARM_RIGHT = G("""
    t T T T
    t T T T
    t T T T
    t T T T
    t T T T
    t T T T
    t T T T
    t T T T
    t t t t
    x t t t
    S s s s
    s s d s
""", 4, 12)

ARM_BACK = G("""
    x t t t
    x t t t
    x t t t
    x t t t
    x t t t
    x t t t
    x t t t
    x t t t
    x t t t
    x x x x
    d s s S
    d d s s
""", 4, 12)

ARM_LEFT_INNER = G("""
    t x x x
    t x x x
    t x x x
    t x x x
    t x x x
    t x x x
    t x x x
    t x x x
    x x x x
    x x x x
    d s s d
    D s s d
""", 4, 12)

ARM_TOP = G("""
    t T T t
    T T T t
    T T t t
    T T t t
""", 4, 4)

ARM_BOTTOM = G("""
    D d d D
    d s s d
    d s s d
    D d d D
""", 4, 4)

# ------------------------------- 右腿 --------------------------------------
# 裤 row0-7（深蓝灰），靴 row8-11（棕靴；row8 被靴口叠层覆盖）。
# 正面：row9 鞋带/鞋舌，row10 鞋头，row11 鞋底。
LEG_FRONT = G("""
    p p p a
    p p p a
    P p p a
    P P p a
    P P p a
    P p p a
    p p p a
    p p a a
    F f f v
    f n n v
    F F f v
    V V V V
""", 4, 12)

# 右腿外侧 (-x)：col0 = 后，col3 = 前。受光面。
LEG_RIGHT = G("""
    p p p p
    p p p p
    p P P P
    p P P P
    p P P P
    p P P P
    p p p p
    p p p p
    f F F F
    f F F f
    F F F F
    V V V V
""", 4, 12)

LEG_BACK = G("""
    a p p p
    a p p p
    a p P p
    a p P p
    a p P p
    a p P p
    a p p p
    a a p p
    f f f f
    f f f f
    f f F F
    V V V V
""", 4, 12)

LEG_LEFT_INNER = G("""
    a a a a
    a a a a
    a p p a
    a p p a
    a p p a
    a p p a
    a a a a
    a a a a
    v f f f
    v f f f
    v f f f
    V V V V
""", 4, 12)

LEG_TOP = G("""
    p p p a
    p P p a
    p P p a
    p p p a
""", 4, 4)

LEG_BOTTOM = G("""
    V V V V
    v V V v
    v V V v
    V V V V
""", 4, 4)


# ===========================================================================
# 2) 1.8 叠加层（Overlay）
#    - 头部叠加：芥末黄针织帽（覆盖头顶、上额、两侧与后脑上部；正中奶油绒球）
#    - 躯干叠加：芥末黄围巾（绕颈 3 行 + 前胸垂尾 + 流苏）、皮背包（背面+侧面，
#                含奶油/青绿铺盖卷、深皮竖带、黄铜带扣、侧袋与卷边）、
#                背包肩带（前胸 col1/col6，row5 黄铜扣）
#    - 手臂叠加：芥末黄针织袖口（双臂 4 面 row8-9）；右臂正面苔原松树臂章
#                （奶油底 + 青绿树形 + 皮色树干）；左臂上臂皮绑带（4 面环绕 + 外侧黄铜铆钉）
#    - 腿部叠加：靴口（奶油毛边 row7 + 浅皮翻边 row8，含外侧黄铜铆钉）
#                + 左腿腿包（大腿绑带 row2 + 前/外侧小皮包 row3-5）
# ===========================================================================

# ------------------------------ 帽子（头叠层）-------------------------------
# 顶部：针织帽顶 + 中央蓬松奶油绒球（6×6 圆团，位于 cols1-6 / rows1-6；
# 四角保留芥末黄针织，绒球由 C 高光 → c 过渡，避免看起来像方形贴片）。
HAT_TOP = G("""
    m M m m m m M m
    M m m c c m m M
    m m c C C c m m
    m c C C C C c m
    m c C C C C c m
    m m c C C c m m
    M m m c c m m M
    m M m m m m M m
""", 8, 8, allow_empty=True)

# 帽檐正面：row0 罗纹高光；row1 北欧提花带（奶油点 + 青绿菱形）；row2 两端下探。
HAT_FRONT = G("""
    M m M m M m M m
    u c m T T m c u
    u m . . . . u m
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 8, allow_empty=True)

# 右侧 (-x)：col0 = 后，col7 = 前；row3 后 4 列继续包住后脑。
HAT_RIGHT = G("""
    M m M m M m M m
    u c m T T m c u
    u m u m u m u m
    m u m u . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 8, allow_empty=True)

# 左侧 (+x)：col0 = 前，col7 = 后；row3 后 4 列（col4-7）继续包住后脑。
HAT_LEFT = G("""
    M m M m M m M m
    u c m T T m c u
    u m u m u m u m
    . . . . m u m u
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 8, allow_empty=True)

# 背面：col0 = 角色左，col7 = 角色右；帽子盖到 row3（后脑勺下方）。
HAT_BACK = G("""
    M m M m M m M m
    u c m T T m c u
    u m u m u m u m
    u m u m u m u m
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 8, allow_empty=True)

HAT_BOTTOM = blank(8, 8)

# ------------------------------ 围巾 + 背包 + 肩带（躯干叠层）--------------
# 正面：row0-2 绕颈围巾（罗纹）；row3-5 垂尾（cols2-3）；row6 流苏；
#       col1 / col6 为背包肩带（row3-6，row5 黄铜扣）。
SCARF_FRONT = G("""
    M m M m M m M m
    m u m u m u m u
    u m u m u m u m
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 12, allow_empty=True)

SCARF_TAIL = G("""
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . M m . . . .
    . . m u . . . .
    . . M m . . . .
    . . u m . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 12, allow_empty=True)

STRAPS_FRONT = G("""
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . R . . . . r .
    . r . . . . r .
    . g . . . . g .
    . o . . . . o .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 12, allow_empty=True)

# 背包（背面）：row0-2 为围巾（由 SCARF_BACK 提供），本格从 row3 开始。
#   row3-4  奶油色铺盖卷 + 青绿条纹 + 两条深皮绑带（cols2/5），两端 Q 卷边
#   row5    包顶（圆角，cols1-6）
#   row6-7  包盖 + 两条贯通深皮竖带（cols2/5）
#   row8    包身下沿：竖带收束处 + 中央黄铜带扣（cols3-4）
#   row9    包底阴影
# 说明：刻意避免“两个并排亮扣 + 深色中缝”的熊脸读法，改为“铺盖卷 + 竖带 + 低位中扣”。
PACK_BACK = G("""
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    Q c o T T o c Q
    Q c O t t O c Q
    . R R r r r o .
    r R o r r o o O
    o R o r r o o O
    o R O g g O o O
    O O O o o O O O
    . . . . . . . .
    . . . . . . . .
""", 8, 12, allow_empty=True)

# 围巾在背面/侧面的绕颈部分（背面 row0-2；侧面 row0-2）。
SCARF_BACK = G("""
    M m M m M m M m
    m u m u m u m u
    u m u m u m u m
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
""", 8, 12, allow_empty=True)

# 右侧面 (-x)：col0 = 后，col3 = 前。row0-2 围巾；row3-4 铺盖卷端面（奶油卷边，
# 与背面 row3-4 的 Q/c 卷边相接）；row5 空出（包顶收窄）；row6-9 包侧 + 侧袋
# （row8 黄铜铆钉）；前部 cols2-3 露出外套。
PACK_RIGHT_SIDE = G("""
    M m M m
    m u m u
    u m u m
    Q c . .
    c Q . .
    . . . .
    O r o .
    O r o .
    O g o .
    O O O .
    . . . .
    . . . .
""", 4, 12, allow_empty=True)

# 左侧面 (+x)：col0 = 前，col3 = 后。后 2 列（cols2-3）为铺盖卷端面 / 包侧 + 侧袋。
PACK_LEFT_SIDE = G("""
    M m M m
    m u m u
    u m u m
    . . c Q
    . . Q c
    . . . .
    . R r r
    . R r o
    . g r o
    . O O O
    . . . .
    . . . .
""", 4, 12, allow_empty=True)

PACK_TOP = blank(8, 4)
PACK_BOTTOM = blank(8, 4)

# ------------------------------ 手臂叠层 -----------------------------------
# 袖口：row8 高光罗纹，row9 暗罗纹（四个侧面一致，绕臂一圈）。
CUFF = G("""
    M m M m
    m u m u
""", 4, 2, allow_empty=True)


def cuff_rows():
    """返回 4×12 的袖口叠层画格（row8-9），其余透明。"""
    g = blank(4, 12)
    g[8] = CUFF[0]
    g[9] = CUFF[1]
    return g


# 右臂正面臂章：奶油布底 + 青绿三角松树 + 皮色树干（cols0-3 / row2-7）。
# 顶部留 1 行奶油布；树形为 2 行窄树尖 → 2 行宽枝 → 树干，剪影更像松树。
ARM_PATCH = G("""
    c c c c
    c T T c
    c T T c
    T T T T
    T T T T
    c r r c
""", 4, 6)


def build_arm_patch_front():
    """3×5 松树臂章放在右臂正面 cols0-2 / rows2-6。"""
    g = blank(4, 12)
    for i, row in enumerate(ARM_PATCH):
        for j, ch in enumerate(row):
            g[2 + i] = g[2 + i][:j] + ch + g[2 + i][j + 1:]
    return g


def build_arm_overlay(with_patch):
    """四个侧面的袖口（row8-9）；with_patch 时右臂正面再叠松树臂章。"""
    cu = cuff_rows()
    front = merge([cu, build_arm_patch_front()]) if with_patch else cu
    return {
        "front": front,
        "back": list(cu),
        "left": list(cu),   # 右臂：+x 为内侧
        "right": list(cu),  # 右臂：-x 为外侧
        "top": blank(4, 4),
        "bottom": blank(4, 4),
    }


# 左臂上臂皮绑带（row3-4，四面环绕；外侧 +x 带黄铜铆钉），与右臂松树臂章呼应。
LEFT_ARM_BAND = {
    "front": ("ORrO", "OroO"),
    "back": ("OrrO", "OooO"),
    "left": ("OgrO", "OooO"),   # 左臂 +x = 外侧
    "right": ("OrrO", "OooO"),  # 左臂 -x = 内侧
}


def build_left_arm_overlay():
    """左臂叠层：袖口 + 上臂皮绑带（不镜像图案；两侧袖口纹样一致）。"""
    out = {f: list(g) for f, g in build_arm_overlay(with_patch=False).items()}
    for f, rows in LEFT_ARM_BAND.items():
        out[f][3], out[f][4] = rows[0], rows[1]
    return out


# ------------------------------ 腿部叠层 -----------------------------------
# 右腿靴口：row7 奶油毛边，row8 浅皮翻边；外侧 (-x) row8 加黄铜铆钉。
LEG_FUR = {
    "front": G("C c C Q", 4, 1, allow_empty=True),
    "right": G("Q C c C", 4, 1, allow_empty=True),  # 右腿外侧 (-x)
    "back": G("C c C Q", 4, 1, allow_empty=True),
    "left": G("Q C c C", 4, 1, allow_empty=True),   # 右腿内侧 (+x)
}
LEG_BAND = {
    "front": G("R r r o", 4, 1, allow_empty=True),
    "right": G("R r g R", 4, 1, allow_empty=True),  # 外侧铆钉
    "back": G("o r r R", 4, 1, allow_empty=True),
    "left": G("o r r o", 4, 1, allow_empty=True),
}


def build_leg_cuff_overlay():
    """右腿靴口叠层（row7-8 四面），左右镜像后用于左腿。"""
    g = {}
    for f in ("front", "back", "left", "right"):
        rows = blank(4, 12)
        rows[7] = LEG_FUR[f][0]
        rows[8] = LEG_BAND[f][0]
        g[f] = rows
    g["top"] = blank(4, 4)
    g["bottom"] = blank(4, 4)
    return g


# 左腿腿包（仅左腿叠层）：row2 大腿绑带（外侧黄铜扣）；
# row3-5 小皮包：正面 cols1-3、外侧 cols0-2（绕前外角），带翻盖、黄铜扣、底影。
BAG_ROWS = {
    "front": G("""
        . . . .
        . R R R
        . r g r
        . o o O
    """, 4, 4, allow_empty=True),
    "left": G("""
        . . . .
        R R o .
        r r o .
        O o o .
    """, 4, 4, allow_empty=True),  # 左腿外侧 (+x)
}

STRAP_ROWS = {
    "front": G("O r r O", 4, 1, allow_empty=True),
    "left": G("O r g O", 4, 1, allow_empty=True),   # 外侧黄铜扣
    "back": G("O r o O", 4, 1, allow_empty=True),
    "right": G("O o r O", 4, 1, allow_empty=True),  # 内侧
}


def build_left_leg_bag_overlay():
    """左腿叠层上的腿包：绑带 row2（四面）+ 皮包 row3-5（正面/外侧）。"""
    g = {f: blank(4, 12) for f in FACE_ORDER}
    for f in ("front", "back", "left", "right"):
        g[f][2] = STRAP_ROWS[f][0]
    for f in ("front", "left"):
        for i, row in enumerate(BAG_ROWS[f]):
            g[f][3 + i] = row
    return g


# ===========================================================================
# 3) 组装：按 UV 公式把每个画格写入 64×64 画布
# ===========================================================================
def build_skin():
    """返回 (PIL RGBA 图, 覆盖台账)。"""
    buf = bytearray(TEX * TEX * 4)  # 全透明
    ledger = []  # (part, layer, face, x, y, w, h, opaque_px, transparent_px)

    def paint(part, layer, face, rows):
        u, v, w, h, d = PARTS[part]["base"]
        if layer == "overlay":
            u, v = PARTS[part]["overlay"]
        x, y, fw, fh = face_rect(u, v, w, h, d, face)
        if len(rows) != fh or any(len(r) != fw for r in rows):
            raise ValueError(f"{part}/{layer}/{face}: grid {len(rows)}x{len(rows[0])} != {fh}x{fw}")
        opaque = transparent = 0
        for r, row in enumerate(rows):
            for c, ch in enumerate(row):
                px, py = x + c, y + r
                if ch == ".":
                    transparent += 1
                    continue
                if layer == "base" and ch == ".":
                    raise ValueError(f"base hole at {part}/{face} ({c},{r})")
                R, Gc, B = (int(PALETTE[ch][i:i + 2], 16) for i in (1, 3, 5))
                o = (py * TEX + px) * 4
                buf[o:o + 4] = bytes((R, Gc, B, 255))
                opaque += 1
        ledger.append((part, layer, face, x, y, fw, fh, opaque, transparent))

    # ---- 头部 ----
    paint("head", "base", "front", HEAD_FRONT)
    paint("head", "base", "back", HEAD_BACK)
    paint("head", "base", "right", HEAD_RIGHT)
    paint("head", "base", "left", mirror(HEAD_RIGHT))
    paint("head", "base", "top", HEAD_TOP_BASE)
    paint("head", "base", "bottom", HEAD_BOTTOM_BASE)

    paint("head", "overlay", "top", HAT_TOP)
    paint("head", "overlay", "front", HAT_FRONT)
    paint("head", "overlay", "back", HAT_BACK)
    paint("head", "overlay", "right", HAT_RIGHT)
    paint("head", "overlay", "left", HAT_LEFT)
    paint("head", "overlay", "bottom", HAT_BOTTOM)

    # ---- 躯干 ----
    paint("body", "base", "front", BODY_FRONT)
    paint("body", "base", "back", BODY_BACK)
    paint("body", "base", "right", BODY_RIGHT)
    paint("body", "base", "left", mirror(BODY_RIGHT))
    paint("body", "base", "top", BODY_TOP)
    paint("body", "base", "bottom", BODY_BOTTOM)

    paint("body", "overlay", "front", merge([SCARF_FRONT, SCARF_TAIL, STRAPS_FRONT]))
    paint("body", "overlay", "back", merge([SCARF_BACK, PACK_BACK]))
    paint("body", "overlay", "right", PACK_RIGHT_SIDE)
    paint("body", "overlay", "left", PACK_LEFT_SIDE)
    paint("body", "overlay", "top", PACK_TOP)
    paint("body", "overlay", "bottom", PACK_BOTTOM)

    # ---- 右臂（base）----
    paint("rightArm", "base", "front", ARM_FRONT)
    paint("rightArm", "base", "back", ARM_BACK)
    paint("rightArm", "base", "right", ARM_RIGHT)           # -x 外侧
    paint("rightArm", "base", "left", ARM_LEFT_INNER)       # +x 内侧
    paint("rightArm", "base", "top", ARM_TOP)
    paint("rightArm", "base", "bottom", ARM_BOTTOM)

    # ---- 左臂（base）：右臂按面镜像 ----
    arm_base = {
        "front": ARM_FRONT, "back": ARM_BACK,
        "right": ARM_RIGHT, "left": ARM_LEFT_INNER,
        "top": ARM_TOP, "bottom": ARM_BOTTOM,
    }
    limb_mirror = {"front": "front", "back": "back", "top": "top", "bottom": "bottom",
                   "left": "right", "right": "left"}
    for f in FACE_ORDER:
        paint("leftArm", "base", f, mirror(arm_base[limb_mirror[f]]))

    # ---- 手臂叠层 ----
    over_r = build_arm_overlay(with_patch=True)
    for f in FACE_ORDER:
        paint("rightArm", "overlay", f, over_r[f])
    over_l = build_left_arm_overlay()  # 左臂：袖口 + 上臂皮绑带
    for f in FACE_ORDER:
        paint("leftArm", "overlay", f, over_l[f])

    # ---- 右腿（base）----
    paint("rightLeg", "base", "front", LEG_FRONT)
    paint("rightLeg", "base", "back", LEG_BACK)
    paint("rightLeg", "base", "right", LEG_RIGHT)           # -x 外侧
    paint("rightLeg", "base", "left", LEG_LEFT_INNER)       # +x 内侧
    paint("rightLeg", "base", "top", LEG_TOP)
    paint("rightLeg", "base", "bottom", LEG_BOTTOM)

    # ---- 左腿（base）：右腿按面镜像 ----
    leg_base = {
        "front": LEG_FRONT, "back": LEG_BACK,
        "right": LEG_RIGHT, "left": LEG_LEFT_INNER,
        "top": LEG_TOP, "bottom": LEG_BOTTOM,
    }
    for f in FACE_ORDER:
        paint("leftLeg", "base", f, mirror(leg_base[limb_mirror[f]]))

    # ---- 腿部叠层 ----
    cuff_r = build_leg_cuff_overlay()
    for f in FACE_ORDER:
        paint("rightLeg", "overlay", f, cuff_r[f])

    cuff_l = {f: cuff_r[limb_mirror[f]] for f in FACE_ORDER}
    cuff_l = {f: mirror(g) for f, g in cuff_l.items()}
    bag_l = build_left_leg_bag_overlay()
    over_l_leg = {f: merge([cuff_l[f], bag_l[f]]) for f in FACE_ORDER}
    for f in FACE_ORDER:
        paint("leftLeg", "overlay", f, over_l_leg[f])

    img = Image.frombytes("RGBA", (TEX, TEX), bytes(buf))
    return img, ledger


# 独立于 face_rect() 的手写 UV 区域表：与 qa/fixtures/README.md 的 classic 36 面表
# 逐项一致（QA 的 bottom 同样是 (u+w+d, v, w, d)，躯干底面为 (28,16,8,4)）。
# 叠加层面沿用相同 UV 尺寸，矩形 = 基底层矩形 + 叠加层原点位移。
QA_BASE_FACES = {
    "head": {"front": (8, 8, 8, 8), "back": (24, 8, 8, 8), "left": (16, 8, 8, 8),
             "right": (0, 8, 8, 8), "top": (8, 0, 8, 8), "bottom": (16, 0, 8, 8)},
    "body": {"front": (20, 20, 8, 12), "back": (32, 20, 8, 12), "left": (28, 20, 4, 12),
             "right": (16, 20, 4, 12), "top": (20, 16, 8, 4), "bottom": (28, 16, 8, 4)},
    "rightArm": {"front": (44, 20, 4, 12), "back": (52, 20, 4, 12), "left": (48, 20, 4, 12),
                 "right": (40, 20, 4, 12), "top": (44, 16, 4, 4), "bottom": (48, 16, 4, 4)},
    "leftArm": {"front": (36, 52, 4, 12), "back": (44, 52, 4, 12), "left": (40, 52, 4, 12),
                "right": (32, 52, 4, 12), "top": (36, 48, 4, 4), "bottom": (40, 48, 4, 4)},
    "rightLeg": {"front": (4, 20, 4, 12), "back": (12, 20, 4, 12), "left": (8, 20, 4, 12),
                 "right": (0, 20, 4, 12), "top": (4, 16, 4, 4), "bottom": (8, 16, 4, 4)},
    "leftLeg": {"front": (20, 52, 4, 12), "back": (28, 52, 4, 12), "left": (24, 52, 4, 12),
                "right": (16, 52, 4, 12), "top": (20, 48, 4, 4), "bottom": (24, 48, 4, 4)},
}
QA_OVERLAY_SHIFT = {
    "head": (32, 0), "body": (0, 16), "rightArm": (0, 16),
    "leftArm": (16, 0), "rightLeg": (0, 16), "leftLeg": (-16, 0),
}


# ===========================================================================
# 4) 校验
# ===========================================================================
def validate(img, ledger):
    """严格校验：base 不透明、未使用 UV 透明、叠加层未使用区透明、(0,0) 透明，
    并把实际绘制矩形与手写 UV 表逐项比对。"""
    px = img.load()
    base_cells = {}
    overlay_cells = {}
    for part, layer, face, x, y, w, h, opaque, transparent in ledger:
        target = base_cells if layer == "base" else overlay_cells
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                if (xx, yy) in target:
                    raise AssertionError(f"overlap at {(xx, yy)}: {target[(xx, yy)]} vs {(part, layer, face)}")
                target[(xx, yy)] = (part, layer, face)

    errors = []
    # 0) 实际 UV 矩形必须与手写 UV 表（= QA classic 36 面表）逐项一致
    for part, layer, face, x, y, w, h, opaque, transparent in ledger:
        ex, ey, ew, eh = QA_BASE_FACES[part][face]
        if layer == "overlay":
            dx, dy = QA_OVERLAY_SHIFT[part]
            ex, ey = ex + dx, ey + dy
        if (x, y, w, h) != (ex, ey, ew, eh):
            errors.append(f"UV rect mismatch {part}/{layer}/{face}: got {(x, y, w, h)} expected {(ex, ey, ew, eh)}")
    # 1) base 全部不透明
    for (xx, yy), rec in base_cells.items():
        if px[xx, yy][3] != 255:
            errors.append(f"base transparent at {(xx, yy)} ({rec})")
    # 2) 未使用像素（不在任何 base/overlay 面内）透明
    unused = []
    for yy in range(TEX):
        for xx in range(TEX):
            if (xx, yy) not in base_cells and (xx, yy) not in overlay_cells:
                unused.append((xx, yy))
                if px[xx, yy][3] != 0:
                    errors.append(f"unused pixel not transparent at {(xx, yy)}")
    # 3) 叠加层像素只可 0 或 255
    for (xx, yy), rec in overlay_cells.items():
        a = px[xx, yy][3]
        if a not in (0, 255):
            errors.append(f"overlay semi-transparent at {(xx, yy)}: {a}")
    # 4) 指定透明点
    for pt in [(0, 0), (7, 7), (24, 0), (31, 7), (32, 0), (39, 7), (56, 0), (63, 7), (63, 16), (63, 47), (36, 16), (39, 19)]:
        if px[pt][3] != 0:
            errors.append(f"expected transparent at {pt}, got alpha {px[pt][3]}")
    if errors:
        raise AssertionError("validation failed:\n" + "\n".join(errors[:30]))

    # 汇总
    unused_base = sorted((x, y) for (x, y) in unused)
    overlay_summary = {}
    for part, layer, face, x, y, w, h, opaque, transparent in ledger:
        if layer != "overlay":
            continue
        overlay_summary.setdefault(part, {"opaque": 0, "transparent": 0, "faces": {}})
        overlay_summary[part]["opaque"] += opaque
        overlay_summary[part]["transparent"] += transparent
        overlay_summary[part]["faces"][face] = (opaque, transparent)
    report = {
        "size": [TEX, TEX],
        "mode": "RGBA classic 4px arms + 1.8 overlay",
        "theme": "苔原旅人 / Tundra Traveler",
        "base_pixels": len(base_cells),
        "overlay_pixels": len(overlay_cells),
        "unused_pixels": len(unused),
        "corner_0_0_alpha": px[0, 0][3],
        "base_all_opaque": True,
        "unused_all_transparent": True,
        "uv_table_matches_qa": True,
        "overlay_summary": overlay_summary,
        "unused_rect_groups": summarize_unused(unused),
        "regions": [
            {"part": part, "layer": layer, "face": face, "x": x, "y": y, "w": w, "h": h,
             "opaque": opaque, "transparent": transparent}
            for part, layer, face, x, y, w, h, opaque, transparent in ledger
        ],
    }
    return report


def summarize_unused(unused):
    """把未使用像素合并成矩形组（用于 notes/校验收据）。"""
    s = set(unused)
    groups = []
    while s:
        x0, y0 = min(s, key=lambda p: (p[1], p[0]))
        # 向右扩展
        x1 = x0
        while (x1 + 1, y0) in s:
            x1 += 1
        # 向下扩展（要求整段都在）
        y1 = y0
        while all((xx, y1 + 1) in s for xx in range(x0, x1 + 1)):
            y1 += 1
        for yy in range(y0, y1 + 1):
            for xx in range(x0, x1 + 1):
                s.discard((xx, yy))
        groups.append((x0, y0, x1 - x0 + 1, y1 - y0 + 1))
    return groups


# ===========================================================================
# 5) 2D 预览
# ===========================================================================
def checker_preview(img, scale=8):
    """最近邻 8× 放大，透明处显示灰白棋盘格（每格 = 1 个纹理像素）。"""
    W = TEX * scale
    out = Image.new("RGB", (W, W))
    px = out.load()
    c0, c1 = (0xCF, 0xCF, 0xCF), (0xB9, 0xB9, 0xB9)
    for y in range(TEX):
        for x in range(TEX):
            color = c0 if ((x + y) % 2 == 0) else c1
            for yy in range(scale):
                for xx in range(scale):
                    px[x * scale + xx, y * scale + yy] = color
    rgba = img.resize((W, W), Image.Resampling.NEAREST)
    out = Image.alpha_composite(out.convert("RGBA"), rgba).convert("RGB")
    return out


def raw_preview(img, scale=8):
    return img.resize((TEX * scale, TEX * scale), Image.Resampling.NEAREST)


# ===========================================================================
# 6) 轻量 3D 检视（正交投影 + z-buffer 软光栅）
#    几何 / UV 朝向严格复制应用 dev/js/00-core.js：faceRects / faceCorners /
#    PART_META（expand: 头 1.0，其余 0.5；overlay 纹理仍用 base 尺寸的 UV 矩形）。
# ===========================================================================
FACE_NORMALS = {
    "front": (0, 0, 1), "back": (0, 0, -1),
    "left": (1, 0, 0), "right": (-1, 0, 0),
    "top": (0, 1, 0), "bottom": (0, -1, 0),
}


def app_face_corners(pos, dims, face):
    cx, cy, cz = pos
    w, h, d = dims
    x0, x1 = cx - w / 2, cx + w / 2
    y0, y1 = cy - h / 2, cy + h / 2
    z0, z1 = cz - d / 2, cz + d / 2
    return {
        "front": [(x0, y1, z1), (x1, y1, z1), (x0, y0, z1), (x1, y0, z1)],
        "back": [(x1, y1, z0), (x0, y1, z0), (x1, y0, z0), (x0, y0, z0)],
        "left": [(x1, y1, z1), (x1, y1, z0), (x1, y0, z1), (x1, y0, z0)],
        "right": [(x0, y1, z0), (x0, y1, z1), (x0, y0, z0), (x0, y0, z1)],
        "top": [(x0, y1, z0), (x1, y1, z0), (x0, y1, z1), (x1, y1, z1)],
        "bottom": [(x0, y0, z0), (x1, y0, z0), (x0, y0, z1), (x1, y0, z1)],
    }[face]


def make_camera(yaw_deg, pitch_deg):
    yaw, pitch = math.radians(yaw_deg), math.radians(pitch_deg)
    d = (math.sin(yaw) * math.cos(pitch), math.sin(pitch), math.cos(yaw) * math.cos(pitch))
    f = (-d[0], -d[1], -d[2])
    up = (0.0, 1.0, 0.0)
    r = (f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0])
    rl = math.hypot(*r) or 1.0
    r = (r[0] / rl, r[1] / rl, r[2] / rl)
    u = (r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0])
    return d, r, u


def render_view_rgba(tex_img, yaw_deg, pitch_deg, panel_w, panel_h, ss=2, margin=26):
    """渲染一个视角，返回 (RGBA 图, 投影函数, 尺寸)。背景透明。"""
    W, H = panel_w * ss, panel_h * ss
    margin *= ss
    d, r, u = make_camera(yaw_deg, pitch_deg)
    tex = tex_img.load()

    # 收集所有部件（base + overlay）的面几何
    boxes = []
    for key, meta in PARTS.items():
        for layer in ("base", "overlay"):
            u0, v0, w, h, dd = meta["base"]
            if layer == "overlay":
                u0, v0 = meta["overlay"]
                dims = [w + meta["expand"], h + meta["expand"], dd + meta["expand"]]
            else:
                dims = [w, h, dd]
            rects = {f: face_rect(u0, v0, w, h, dd, f) for f in FACE_ORDER}
            corners = {f: app_face_corners(meta["pos"], dims, f) for f in FACE_ORDER}
            boxes.append((key, layer, rects, corners))

    # 用全部包围盒角点计算屏幕包围盒，自适应缩放
    xs, ys = [], []
    for _, _, _, corners in boxes:
        for f in FACE_ORDER:
            for p in corners[f]:
                xs.append(p[0] * r[0] + p[1] * r[1] + p[2] * r[2])
                ys.append(-(p[0] * u[0] + p[1] * u[1] + p[2] * u[2]))
    xmin, xmax = min(xs), max(xs)
    ymin, ymax = min(ys), max(ys)
    scale = min((W - 2 * margin) / (xmax - xmin), (H - 2 * margin) / (ymax - ymin))
    cx = W / 2 - scale * (xmin + xmax) / 2
    cy = H / 2 - scale * (ymin + ymax) / 2

    def project(p):
        sx = cx + scale * (p[0] * r[0] + p[1] * r[1] + p[2] * r[2])
        sy = cy - scale * (p[0] * u[0] + p[1] * u[1] + p[2] * u[2])
        dep = p[0] * d[0] + p[1] * d[1] + p[2] * d[2]
        return (sx, sy, dep)

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    opx = out.load()
    zbuf = [-1e18] * (W * H)

    def raster_tri(q0, q1, q2, color):
        x0, y0, z0 = q0
        x1, y1, z1 = q1
        x2, y2, z2 = q2
        minx = max(0, int(math.floor(min(x0, x1, x2))))
        maxx = min(W - 1, int(math.ceil(max(x0, x1, x2))))
        miny = max(0, int(math.floor(min(y0, y1, y2))))
        maxy = min(H - 1, int(math.ceil(max(y0, y1, y2))))
        if minx > maxx or miny > maxy:
            return
        den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(den) < 1e-9:
            return
        inv = 1.0 / den
        for py in range(miny, maxy + 1):
            yc = py + 0.5
            rowbase = py * W
            for px_ in range(minx, maxx + 1):
                xc = px_ + 0.5
                w0 = ((y1 - y2) * (xc - x2) + (x2 - x1) * (yc - y2)) * inv
                w1 = ((y2 - y0) * (xc - x2) + (x0 - x2) * (yc - y2)) * inv
                w2 = 1.0 - w0 - w1
                if w0 >= -1e-6 and w1 >= -1e-6 and w2 >= -1e-6:
                    z = w0 * z0 + w1 * z1 + w2 * z2
                    idx = rowbase + px_
                    if z > zbuf[idx]:
                        zbuf[idx] = z
                        opx[px_, py] = color

    # 逐部件、逐层、逐面、逐像素绘制
    for key, layer, rects, corners in boxes:
        for face in FACE_ORDER:
            n = FACE_NORMALS[face]
            if n[0] * d[0] + n[1] * d[1] + n[2] * d[2] <= 0.0:
                continue  # 背面剔除
            rx, ry, rw, rh = rects[face]
            c = corners[face]
            TL, TR, BL = c[0], c[1], c[2]
            P = [project(p) for p in (TL, TR, BL)]
            e1 = (P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2])
            e2 = (P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2])
            for row in range(rh):
                v0 = row / rh
                v1 = (row + 1) / rh
                for col in range(rw):
                    rr, gg, bb, aa = tex[rx + col, ry + row]
                    if aa == 0:
                        continue
                    u0 = col / rw
                    u1 = (col + 1) / rw

                    def Q(uu, vv):
                        return (P[0][0] + uu * e1[0] + vv * e2[0],
                                P[0][1] + uu * e1[1] + vv * e2[1],
                                P[0][2] + uu * e1[2] + vv * e2[2])

                    # 与光栅化方向无关：直接按 TL+u*e1+v*e2
                    q00, q10, q01, q11 = Q(u0, v0), Q(u1, v0), Q(u0, v1), Q(u1, v1)
                    # 若投影后三角形绕向翻转，也不影响填充（边缘函数取反无碍）
                    color = (rr, gg, bb, 255)
                    raster_tri(q00, q10, q01, color)
                    raster_tri(q10, q11, q01, color)

    return out, project, scale


def make_turnaround(tex_img, out_path):
    views = [
        ("front", "FRONT 3/4 · LEFT", 28, 12),
        ("front", "FRONT", 0, 0),
        ("front", "FRONT 3/4 · RIGHT", -28, 12),
        ("back", "BACK 3/4 · LEFT", 152, 12),
        ("back", "BACK", 180, 0),
        ("back", "BACK 3/4 · RIGHT", 208, 12),
    ]
    PW, PH, SS = 360, 470, 2
    cols, rows = 3, 2
    pad = 18
    label_h = 34
    full_w = cols * PW + (cols + 1) * pad
    full_h = rows * (PH + label_h) + (rows + 1) * pad + 46
    sheet = Image.new("RGB", (full_w, full_h), (236, 232, 222))
    dr = ImageDraw.Draw(sheet)

    # 背景渐变
    top_c, bot_c = (214, 226, 226), (240, 236, 226)
    for y in range(full_h):
        t = y / max(1, full_h - 1)
        col = tuple(int(top_c[i] + (bot_c[i] - top_c[i]) * t) for i in range(3))
        dr.line([(0, y), (full_w, y)], fill=col)

    font_title = load_font(24, bold=True)
    font_label = load_font(15, bold=True)
    font_sub = load_font(12)
    dr.text((pad + 4, 14), "TUNDRA TRAVELER  ·  original demo skin (64×64, classic 4px arms, 1.8 overlay)", font=font_title, fill=(38, 54, 51))
    dr.text((pad + 4, 44), "Orthographic z-buffer preview  ·  geometry & UV orientation mirror dev/js/00-core.js (faceRects / faceCorners)", font=font_sub, fill=(88, 100, 96))

    for i, (side, label, yaw, pitch) in enumerate(views):
        rr, cc = divmod(i, cols)
        x0 = pad + cc * (PW + pad)
        y0 = 66 + pad + rr * (PH + label_h + pad)
        # 面板背景
        panel = Image.new("RGBA", (PW, PH), (0, 0, 0, 0))
        pdr = ImageDraw.Draw(panel)
        # 圆角底板
        pdr.rounded_rectangle([0, 0, PW - 1, PH - 1], radius=16, fill=(250, 248, 242, 232), outline=(196, 188, 170, 255), width=2)
        # 地面椭圆阴影（按当前相机投影）
        _, project, _ = render_view_rgba(tex_img, yaw, pitch, PW, PH, ss=1, margin=26)
        # 注意：render_view_rgba 的像素换算按 ss；这里拿 ss=1 的投影把阴影画到面板
        pts = []
        for k in range(40):
            ang = 2 * math.pi * k / 40
            gx, gz = 7.2 * math.cos(ang), 4.6 * math.sin(ang)
            sx, sy, _ = project((gx, 0.02, gz + 0.2))
            pts.append((sx, sy))
        sh = Image.new("RGBA", (PW, PH), (0, 0, 0, 0))
        ImageDraw.Draw(sh).polygon(pts, fill=(40, 52, 48, 46))
        panel = Image.alpha_composite(panel, sh)

        # 角色（ss 超采样 → LANCZOS 缩回）
        rgba, _, _ = render_view_rgba(tex_img, yaw, pitch, PW, PH, ss=SS, margin=26)
        rgba = rgba.resize((PW, PH), Image.Resampling.LANCZOS)
        panel = Image.alpha_composite(panel, rgba)

        sheet.paste(panel.convert("RGB"), (x0, y0))
        dr.text((x0 + 14, y0 + PH + 9), label, font=font_label, fill=(38, 54, 51))
        dr.text((x0 + PW - 76, y0 + PH + 10), f"yaw {yaw}°", font=font_sub, fill=(120, 128, 122))

    sheet.save(out_path, "PNG")
    return sheet


def load_font(size, bold=False):
    candidates = []
    if bold:
        candidates += [
            r"C:\Windows\Fonts\segoeuib.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
        ]
    else:
        candidates += [r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf"]
    for c in candidates:
        try:
            return ImageFont.truetype(c, size)
        except Exception:
            pass
    return ImageFont.load_default()


# ===========================================================================
# 7) 主流程
# ===========================================================================
def main():
    img, ledger = build_skin()
    report = validate(img, ledger)

    skin_path = HERE / "demo-skin.png"
    img.save(skin_path, "PNG")

    checker_preview(img, 8).save(HERE / "demo-preview.png", "PNG")
    raw_preview(img, 8).save(HERE / "demo-preview-raw.png", "PNG")

    try:
        make_turnaround(img, HERE / "demo-turnaround.png")
        report["turnaround"] = "demo-turnaround.png"
    except Exception as e:  # 3D 预览失败不应阻断主交付
        report["turnaround_error"] = repr(e)
        print("WARN: turnaround render failed:", e)

    b64 = base64.b64encode(skin_path.read_bytes()).decode("ascii")
    (HERE / "demo-skin.b64").write_text(b64, encoding="ascii")  # 单行、无换行
    report["skin_png_bytes"] = skin_path.stat().st_size
    report["skin_sha256"] = __import__("hashlib").sha256(skin_path.read_bytes()).hexdigest()
    report["b64_length"] = len(b64)
    (HERE / "demo-skin-meta.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("OK  demo-skin.png:", report["skin_png_bytes"], "bytes,", report["skin_sha256"][:16])
    print("    base px:", report["base_pixels"], "| overlay px:", report["overlay_pixels"], "| unused px:", report["unused_pixels"])
    print("    base_all_opaque=True  unused_all_transparent=True  (0,0) alpha=0")
    for part, info in report["overlay_summary"].items():
        print(f"    overlay[{part}] opaque={info['opaque']} transparent={info['transparent']}")
    if "turnaround_error" in report:
        print("    turnaround failed:", report["turnaround_error"])


if __name__ == "__main__":
    main()
