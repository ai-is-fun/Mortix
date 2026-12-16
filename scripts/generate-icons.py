import argparse
import os
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent


def hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def draw_rounded_rect(draw: ImageDraw.ImageDraw, box, radius: int, fill, outline=None, width=0):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def render_mortix_icon(size: int, maskable: bool = False) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    bg_color = (*hex_to_rgb("#18181b"), 255)
    card_light = (*hex_to_rgb("#fafafa"), 255)
    accent_blue = (*hex_to_rgb("#3b82f6"), 255)
    muted_tile = (*hex_to_rgb("#27272a"), 255)
    border_tile = (*hex_to_rgb("#3f3f46"), 255)

    if maskable:
        draw.rectangle([0, 0, s, s], fill=bg_color)
        pad = int(s * 0.22)
    else:
        pad = int(s * 0.06)
        draw_rounded_rect(draw, [pad, pad, s - pad, s - pad], radius=int(s * 0.22), fill=bg_color)
        pad = int(s * 0.20)

    # 2x2 modular app tiles inside Mortix shell
    gap = int(s * 0.055)
    inner = s - 2 * pad
    tile = (inner - gap) // 2
    r = int(tile * 0.28)

    x0, y0 = pad, pad
    x1, y1 = pad + tile + gap, pad + tile + gap

    # Top-left: crisp light module
    draw_rounded_rect(draw, [x0, y0, x0 + tile, y0 + tile], radius=r, fill=card_light)
    # Top-right: accent blue active plugin tile
    draw_rounded_rect(draw, [x1, y0, x1 + tile, y0 + tile], radius=r, fill=accent_blue)
    # Bottom-left: subtle slate tile
    draw_rounded_rect(draw, [x0, y1, x0 + tile, y1 + tile], radius=r, fill=muted_tile, outline=border_tile, width=max(2, s // 96))
    # Bottom-right: subtle slate tile with inner dot (installing/plugging in)
    draw_rounded_rect(draw, [x1, y1, x1 + tile, y1 + tile], radius=r, fill=muted_tile, outline=border_tile, width=max(2, s // 96))
    dot_r = int(tile * 0.16)
    cx = x1 + tile // 2
    cy = y1 + tile // 2
    draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=card_light)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def render_notes_icon(size: int) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = int(s * 0.06)
    draw_rounded_rect(draw, [pad, pad, s - pad, s - pad], radius=int(s * 0.22), fill=(*hex_to_rgb("#d97706"), 255))

    # Crisp paper sheet
    p_left = int(s * 0.24)
    p_top = int(s * 0.20)
    p_right = int(s * 0.76)
    p_bottom = int(s * 0.80)
    draw_rounded_rect(draw, [p_left, p_top, p_right, p_bottom], radius=int(s * 0.08), fill=(255, 253, 248, 255))

    # Text lines on paper
    line_x0 = int(s * 0.33)
    line_h = max(4, int(s * 0.045))
    draw_rounded_rect(draw, [line_x0, int(s * 0.34), int(s * 0.66), int(s * 0.34) + line_h], radius=line_h // 2, fill=(*hex_to_rgb("#b45309"), 255))
    draw_rounded_rect(draw, [line_x0, int(s * 0.47), int(s * 0.67), int(s * 0.47) + line_h], radius=line_h // 2, fill=(*hex_to_rgb("#78716c"), 255))
    draw_rounded_rect(draw, [line_x0, int(s * 0.60), int(s * 0.56), int(s * 0.60) + line_h], radius=line_h // 2, fill=(*hex_to_rgb("#a8a29e"), 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def render_pomodoro_icon(size: int) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = int(s * 0.06)
    draw_rounded_rect(draw, [pad, pad, s - pad, s - pad], radius=int(s * 0.22), fill=(*hex_to_rgb("#dc2626"), 255))

    # Outer soft ring
    ring_pad = int(s * 0.23)
    ring_w = max(8, int(s * 0.07))
    draw.arc([ring_pad, ring_pad, s - ring_pad, s - ring_pad], start=0, end=360, fill=(255, 255, 255, 70), width=ring_w)
    # Active progress arc
    draw.arc([ring_pad, ring_pad, s - ring_pad, s - ring_pad], start=-90, end=180, fill=(255, 255, 255, 245), width=ring_w)

    # Center timer hands
    cx = s // 2
    cy = s // 2
    hand_w = max(6, int(s * 0.045))
    draw.line([cx, cy, cx, int(s * 0.35)], fill=(255, 255, 255, 255), width=hand_w)
    draw.line([cx, cy, int(s * 0.61), cy + int(s * 0.06)], fill=(255, 255, 255, 255), width=hand_w)
    dot_r = int(s * 0.038)
    draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=(255, 255, 255, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def write_shell_icons():
    out = ROOT / "apps/shell/public/icons"
    out.mkdir(parents=True, exist_ok=True)
    render_mortix_icon(192, maskable=False).save(out / "icon-192.png", "PNG")
    render_mortix_icon(512, maskable=False).save(out / "icon-512.png", "PNG")
    render_mortix_icon(512, maskable=True).save(out / "maskable-512.png", "PNG")

    svg = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#18181b"/>
  <rect x="14" y="14" width="16" height="16" rx="4.5" fill="#fafafa"/>
  <rect x="34" y="14" width="16" height="16" rx="4.5" fill="#3b82f6"/>
  <rect x="14" y="34" width="16" height="16" rx="4.5" fill="#27272a" stroke="#3f3f46" stroke-width="1.5"/>
  <rect x="34" y="34" width="16" height="16" rx="4.5" fill="#27272a" stroke="#3f3f46" stroke-width="1.5"/>
  <circle cx="42" cy="42" r="2.6" fill="#fafafa"/>
</svg>
'''
    (ROOT / "apps/shell/public/favicon.svg").write_text(svg, encoding="utf-8")


def write_example_icons():
    notes_out = ROOT / "examples/app-notes/public/icons"
    notes_out.mkdir(parents=True, exist_ok=True)
    render_notes_icon(192).save(notes_out / "icon-192.png", "PNG")
    render_notes_icon(512).save(notes_out / "icon-512.png", "PNG")

    pomo_out = ROOT / "examples/app-pomodoro/public/icons"
    pomo_out.mkdir(parents=True, exist_ok=True)
    render_pomodoro_icon(192).save(pomo_out / "icon-192.png", "PNG")
    render_pomodoro_icon(512).save(pomo_out / "icon-512.png", "PNG")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", choices=["shell", "examples", "all"], default="all")
    args = parser.parse_args()
    if args.target in ("shell", "all"):
        write_shell_icons()
    if args.target in ("examples", "all"):
        write_example_icons()
    print(f"Generated icons for target={args.target}")
