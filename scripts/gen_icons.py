#!/usr/bin/env python3
"""Generate Tauri icons (PNG / ICO / ICNS) without external dependencies.

Icon design: dark rounded square with a cyan "<dx>" code-mark drawn from
simple shapes (chevrons + text blocks). Pure stdlib: PNG via zlib, ICO with
embedded PNGs, ICNS with ic07/ic08/ic09 PNG chunks.
"""
import struct
import zlib
from pathlib import Path

BG = (26, 32, 41, 255)          # #1A2029
ACCENT = (73, 179, 252, 255)    # #49B3FC

def png_bytes(w, h, rows):
    raw = b""
    for row in rows:
        raw += b"\x00" + b"".join(struct.pack("4B", *px) for px in row)

    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )

def seg_dist(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    if dx == dy == 0:
        return ((px - x1) ** 2 + (py - y1) ** 2) ** 0.5
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
    return ((px - x1 - t * dx) ** 2 + (py - y1 - t * dy) ** 2) ** 0.5

def render_rows(size):
    s = size
    radius = s * 0.22
    stroke = max(2.0, s * 0.055)
    rows = []
    lx1, ly1 = 0.42, 0.26
    lx0, ly0 = 0.22, 0.50
    lx2, ly2 = 0.42, 0.74
    rx1, ry1 = 0.58, 0.26
    rx0, ry0 = 0.78, 0.50
    rx2, ry2 = 0.58, 0.74
    bx1, by1, bx2, by2 = 0.44, 0.40, 0.63, 0.47
    bx3, by3, bx4, by4 = 0.44, 0.55, 0.56, 0.62
    for y in range(s):
        row = []
        for x in range(s):
            cx, cy = x + 0.5, y + 0.5
            hx = min(cx, s - cx)
            hy = min(cy, s - cy)
            if hx < radius and hy < radius:
                inside = ((radius - hx) ** 2 + (radius - hy) ** 2) ** 0.5 <= radius
            else:
                inside = hx <= s / 2 and hy <= s / 2
            if not inside:
                row.append((0, 0, 0, 0))
                continue
            u, v = cx / s, cy / s
            color = BG
            d1 = min(
                seg_dist(cx, cy, lx1 * s, ly1 * s, lx0 * s, ly0 * s),
                seg_dist(cx, cy, lx0 * s, ly0 * s, lx2 * s, ly2 * s),
            )
            d2 = min(
                seg_dist(cx, cy, rx1 * s, ry1 * s, rx0 * s, ry0 * s),
                seg_dist(cx, cy, rx0 * s, ry0 * s, rx2 * s, ry2 * s),
            )
            if d1 <= stroke or d2 <= stroke:
                color = ACCENT
            elif bx1 <= u <= bx2 and by1 <= v <= by2:
                color = ACCENT
            elif bx3 <= u <= bx4 and by3 <= v <= by4:
                color = ACCENT
            row.append(color)
        rows.append(row)
    return rows

def downscale(rows, factor):
    out = []
    for y in range(0, len(rows), factor):
        line = []
        for x in range(0, len(rows[0]), factor):
            n = factor * factor
            r = g = b = a = 0
            for dy in range(factor):
                for dx in range(factor):
                    p = rows[y + dy][x + dx]
                    r += p[0]; g += p[1]; b += p[2]; a += p[3]
            line.append((r // n, g // n, b // n, a // n))
        out.append(line)
    return out

def write_ico(path, pngs):
    count = len(pngs)
    header = struct.pack("<HHH", 0, 1, count)
    entries = b""
    offset = 6 + 16 * count
    for size, data in pngs:
        entries += struct.pack(
            "<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset
        )
        offset += len(data)
    path.write_bytes(header + entries + b"".join(d for _, d in pngs))

def write_icns(path, pngs):
    body = b""
    for tag, data in pngs:
        body += tag.encode() + struct.pack(">I", len(data) + 8) + data
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)

def main():
    out_dir = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)

    master = render_rows(512)
    png512 = png_bytes(512, 512, master)
    png256 = png_bytes(256, 256, downscale(master, 2))
    png128 = png_bytes(128, 128, downscale(master, 4))
    png32 = png_bytes(32, 32, downscale(master, 16))

    (out_dir / "icon.png").write_bytes(png512)
    (out_dir / "128x128@2x.png").write_bytes(png256)
    (out_dir / "128x128.png").write_bytes(png128)
    (out_dir / "32x32.png").write_bytes(png32)
    write_ico(out_dir / "icon.ico", [(32, png32), (128, png128), (256, png256)])
    write_icns(
        out_dir / "icon.icns",
        [("ic07", png128), ("ic08", png256), ("ic09", png512)],
    )
    print(f"icons written to {out_dir}")

if __name__ == "__main__":
    main()
