#!/usr/bin/env python3
"""Build the single-file MC Skin Studio HTML.

Sources:
  dev/index.template.html
  dev/app.css
  dev/js/*.js (sorted)
  design/demo-skin.png (raw RGBA embedded; a placeholder is used if absent)

Output:
  MC皮肤工坊/MC皮肤工坊.html
"""
from __future__ import annotations

import base64
import io
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEV = ROOT / "dev"
OUT = ROOT / "MC皮肤工坊" / "MC皮肤工坊.html"
DEMO_SRC = ROOT / "design" / "demo-skin.png"


def face_rects(u: int, v: int, w: int, h: int, d: int) -> dict[str, tuple[int, int, int, int]]:
    return {
        "front": (u + d, v + d, w, h),
        "back": (u + w + 2 * d, v + d, w, h),
        "left": (u + w + d, v + d, d, h),
        "right": (u, v + d, d, h),
        "top": (u + d, v, w, d),
        "bottom": (u + w + d, v, w, d),
    }


def make_placeholder_demo():
    """A simple, original placeholder skin used only when the artist asset is absent."""
    from PIL import Image

    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    px = img.load()

    parts = [
        # key, u, v, w, h, d, fill
        ("head", 0, 0, 8, 8, 8, (232, 184, 143, 255)),
        ("body", 16, 16, 8, 12, 4, (47, 107, 94, 255)),
        ("rightArm", 40, 16, 4, 12, 4, (47, 107, 94, 255)),
        ("leftArm", 32, 48, 4, 12, 4, (47, 107, 94, 255)),
        ("rightLeg", 0, 16, 4, 12, 4, (58, 63, 75, 255)),
        ("leftLeg", 16, 48, 4, 12, 4, (58, 63, 75, 255)),
    ]
    for key, u, v, w, h, d, fill in parts:
        for _face, (x, y, fw, fh) in face_rects(u, v, w, h, d).items():
            for yy in range(y, y + fh):
                for xx in range(x, x + fw):
                    px[xx, yy] = fill

    # Hair cap (head top/back/sides), face details, simple shirt/boots accents.
    for _face, (x, y, fw, fh) in face_rects(0, 0, 8, 8, 8).items():
        if _face in ("top", "back"):
            for yy in range(y, y + fh):
                for xx in range(x, x + fw):
                    px[xx, yy] = (61, 42, 32, 255)
    hx, hy, _, _ = face_rects(0, 0, 8, 8, 8)["front"]
    for xx in range(hx, hx + 8):
        px[xx, hy] = (61, 42, 32, 255)
    for xx in range(hx, hx + 8):
        px[xx, hy + 1] = (61, 42, 32, 255) if xx in (hx, hx + 7) else px[xx, hy + 1]
    for ex in (hx + 2, hx + 5):
        px[ex, hy + 4] = (20, 24, 28, 255)
        px[ex, hy + 5] = (20, 24, 28, 255)
    px[hx + 3, hy + 6] = (184, 106, 86, 255)
    px[hx + 4, hy + 6] = (184, 106, 86, 255)

    # Boots + hands
    for u, v in ((0, 16), (16, 48)):
        for _face, (x, y, fw, fh) in face_rects(u, v, 4, 12, 4).items():
            for yy in range(y + 9, y + fh):
                for xx in range(x, x + fw):
                    px[xx, yy] = (90, 63, 46, 255)
    for u, v in ((40, 16), (32, 48)):
        for _face, (x, y, fw, fh) in face_rects(u, v, 4, 12, 4).items():
            for yy in range(y + 10, y + fh):
                for xx in range(x, x + fw):
                    px[xx, yy] = (232, 184, 143, 255)

    # Simple overlay: mustard beanie band + scarf + boot cuffs
    beanie = (224, 168, 74, 255)
    for u, v in ((32, 0),):
        for _face, (x, y, fw, fh) in face_rects(u, v, 8, 8, 8).items():
            rows = 8 if _face in ("top",) else 4
            if _face == "bottom":
                rows = 0
            for yy in range(y, y + rows):
                for xx in range(x, x + fw):
                    px[xx, yy] = beanie

    return img


def load_demo() -> tuple[bytes, str]:
    try:
        from PIL import Image
    except Exception:
        Image = None
    if DEMO_SRC.exists():
        if Image is not None:
            img = Image.open(DEMO_SRC).convert("RGBA")
            if img.size == (64, 64):
                return img.tobytes(), str(DEMO_SRC.relative_to(ROOT))
        # fallback: let browser decode? We only support raw RGBA; fail over to placeholder.
    img = make_placeholder_demo()
    return img.tobytes(), "placeholder"


def main() -> int:
    template = (DEV / "index.template.html").read_text(encoding="utf-8")
    css = (DEV / "app.css").read_text(encoding="utf-8")
    js_files = sorted((DEV / "js").glob("*.js"))
    js_parts = []
    for f in js_files:
        js_parts.append(f"\n/* ===== {f.name} ===== */\n" + f.read_text(encoding="utf-8"))
    js = "\n".join(js_parts)

    demo_bytes, demo_src = load_demo()
    demo_b64 = base64.b64encode(demo_bytes).decode("ascii")
    js = js.replace("__DEMO_RGBA_B64__", demo_b64)
    # Guard against accidental closing script tags inside inline code.
    js = js.replace("</script", "<\\/script")

    banner = "/* MC Skin Studio — generated single-file build; edit dev/ sources and run dev/build.py */\n"
    bundle = (
        "(function () {\n'use strict';\n"
        + banner
        + "const DEMO_RGBA_B64 = " + repr(demo_b64) + ";\n"
        + js
        + "\n})();\n"
    )

    html = template.replace("/*__CSS__*/", css).replace("/*__APP_JS__*/", bundle)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")

    # Syntax check the generated JS with node, if available.
    tmp_js = DEV / "_bundle_check.js"
    tmp_js.write_text(bundle, encoding="utf-8")
    syntax_ok = None
    try:
        proc = subprocess.run(["node", "--check", str(tmp_js)], capture_output=True, text=True, timeout=30)
        syntax_ok = proc.returncode == 0
        if not syntax_ok:
            print(proc.stderr, file=sys.stderr)
    except Exception as exc:
        print(f"node syntax check skipped: {exc}", file=sys.stderr)
    finally:
        try:
            tmp_js.unlink()
        except Exception:
            pass

    print(f"built: {OUT} ({OUT.stat().st_size:,} bytes)")
    print(f"css: {len(css):,} chars; js: {len(js):,} chars; demo: {demo_src}")
    if syntax_ok is not None:
        print("js syntax: " + ("OK" if syntax_ok else "FAILED"))
        if not syntax_ok:
            return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
