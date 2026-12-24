# -*- coding: utf-8 -*-
"""生成像素 sprite：标题面具 mask.png + 卡背 cardback.png（NEAREST 放大，crisp 像素）。"""
import os
from PIL import Image

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets")
os.makedirs(OUT, exist_ok=True)

AMBER = (244, 215, 132, 255)
DARK = (26, 20, 8, 255)
CYAN = (63, 224, 255, 150)

MASK = [
    "................",
    "....######......",
    "...########.....",
    "...#ee##ee#.....",
    "...########.....",
    "...#mmmmmm#.....",
    "....#m##m#......",
    "....######......",
    ".....####.......",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
]
CMAP = {"#": AMBER, "e": DARK, "m": DARK, ".": None}

CARD = [
    "##..##..",
    "#.##.##.",
    "#..##..#",
    "..####..",
    "..####..",
    "#..##..#",
    "#.##.##.",
    "##..##..",
]

def render(grid, cmap, scale):
    h = len(grid); w = len(grid[0])
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = img.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = cmap[grid[y][x]] or (0, 0, 0, 0)
    return img.resize((w * scale, h * scale), Image.NEAREST)

render(MASK, CMAP, 4).save(os.path.join(OUT, "mask.png"))
render(CARD, {"#": CYAN, ".": None}, 4).save(os.path.join(OUT, "cardback.png"))
print("wrote", os.path.join(OUT, "mask.png"), "and cardback.png")