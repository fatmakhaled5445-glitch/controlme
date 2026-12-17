"""Builds every app icon from avatar-cutout.png. Re-run after changing the avatar:
   python3 branding/make_icons.py   (from the project root)"""
import os
from PIL import Image, ImageDraw
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
cut = Image.open(os.path.join(HERE, "avatar-cutout.png")).convert("RGBA")
bust = cut.crop((250, 40, 870, 660))          # head + shoulders, square
TOP, BOT = (49, 46, 129), (99, 102, 241)       # indigo-900 -> indigo-500

def gradient(n):
    g = Image.new("RGBA", (n, n)); d = ImageDraw.Draw(g)
    for y in range(n):
        t = y / max(1, n - 1)
        d.line([(0, y), (n, y)], fill=tuple(int(TOP[i] + (BOT[i] - TOP[i]) * t) for i in range(3)) + (255,))
    return g

def tile(n, radius=0.22, figure=0.92, safe=1.0):
    """Gradient tile with the bust bottom-aligned. safe<1 shrinks the figure into the centre (maskable/adaptive)."""
    big = n * 4
    bg = gradient(big)
    fw = int(big * figure * safe)
    fig = bust.resize((fw, fw), Image.LANCZOS)
    x = (big - fw) // 2
    y = big - fw if safe == 1.0 else (big - fw) // 2 + int(big * (1 - safe) * 0.35)
    bg.alpha_composite(fig, (x, y))
    if radius:
        m = Image.new("L", (big, big), 0)
        ImageDraw.Draw(m).rounded_rectangle([0, 0, big - 1, big - 1], int(big * radius), fill=255)
        bg.putalpha(m)
    return bg.resize((n, n), Image.LANCZOS)

def save(img, *path):
    p = os.path.join(ROOT, *path); os.makedirs(os.path.dirname(p), exist_ok=True); img.save(p); return p

# Web / PWA
save(tile(192), "dashboard", "icon-192.png")
save(tile(512), "dashboard", "icon-512.png")
save(tile(512, radius=0, safe=0.8), "dashboard", "icon-maskable-512.png")
save(tile(180, radius=0), "dashboard", "apple-touch-icon.png")
save(tile(64), "dashboard", "favicon.png")
logo = bust.resize((256, 256), Image.LANCZOS); save(logo, "dashboard", "avatar.png")

# Android: legacy square/round + adaptive (foreground 108dp, content in the 66dp safe circle)
dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for name, k in dens.items():
    s = int(48 * k)
    save(tile(s, radius=0.18), "android", "app", "src", "main", "res", f"mipmap-{name}", "ic_launcher.png")
    r = tile(s, radius=0.5)
    save(r, "android", "app", "src", "main", "res", f"mipmap-{name}", "ic_launcher_round.png")
    fs = int(108 * k)
    fg = Image.new("RGBA", (fs, fs), (0, 0, 0, 0))
    fw = int(fs * 0.80)   # bust runs off the bottom edge; face sits in the safe circle
    f = bust.resize((fw, fw), Image.LANCZOS)
    fg.alpha_composite(f, ((fs - fw) // 2, fs - fw))
    save(fg, "android", "app", "src", "main", "res", f"mipmap-{name}", "ic_launcher_foreground.png")

# Windows .ico (multi-size)
ico = tile(256, radius=0.18)
p = os.path.join(ROOT, "windows", "src", "ControlMe.Agent", "Resources", "app.ico")
os.makedirs(os.path.dirname(p), exist_ok=True)
ico.save(p, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
save(tile(512), "branding", "app-icon-512.png")
print("icons written")
