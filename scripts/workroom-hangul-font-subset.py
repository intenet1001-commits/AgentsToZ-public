"""Subset D2Coding into the Workroom terminal Hangul faces (src/assets/workroom-hangul/).

D2Coding is SIL OFL 1.1 with the Reserved Font Name "D2Coding", so the subset (a Modified Version) is renamed
"AgentsToZ Terminal Hangul" in every name record. Only Hangul compatibility jamo and syllables are kept: Latin stays with the
terminal's base stack so the cell width never changes (see src/workroomTerminalFontCore.ts).

Source (2026-11-30): https://github.com/naver/d2codingfont/releases/download/VER1.3.2/D2Coding-Ver1.3.2-20180524.zip
  zip sha256 0f1c9192eac7d56329dddc620f9f1666b707e9c8ed38fe1f988d0ae3e30b24e6
  D2Coding/D2Coding-Ver1.3.2-20180524.ttf sha256 8b1b23e5de4dff652fb0b938528150d2f531edfda281d3944618b655711aba84
usage: uvx --from 'fonttools[woff]==4.55.3' python -I scripts/workroom-hangul-font-subset.py <D2Coding.ttf> src/assets/workroom-hangul
"""
import sys, os
from fontTools.ttLib import TTFont
from fontTools import subset

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

SYLLABLES = set(range(0xAC00, 0xD7A4))  # all 11,172: one file, so a rare syllable never waits on a second fetch
# Compatibility jamo only: D2Coding has no conjoining jamo (U+1100-11FF), so the shipped cmap is 11,172 + 94 = 11,266.
JAMO = set(range(0x3131, 0x318F))

FAMILY = 'AgentsToZ Terminal Hangul'

def build(name, codepoints):
    font = TTFont(src)
    opts = subset.Options()
    opts.layout_features = []  # no ligatures, no kerning: a terminal cell is fixed
    opts.name_IDs = []
    opts.hinting = False
    opts.desubroutinize = True
    opts.notdef_outline = False
    opts.glyph_names = False
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=sorted(codepoints))
    sub.subset(font)
    table = font['name']
    table.names = []
    for (nid, text) in ((0, 'Copyright (c) 2015, NAVER Corporation (https://www.navercorp.com). Subset and renamed for AgentsToZ Workroom.'),
                        (1, FAMILY), (2, 'Regular'), (4, FAMILY), (5, 'Version 1.3.2-az1'),
                        (6, 'AgentsToZTerminalHangul-Regular'),
                        (13, 'This Font Software is licensed under the SIL Open Font License, Version 1.1.'),
                        (14, 'https://openfontlicense.org')):
        table.setName(text, nid, 3, 1, 0x409)
    font.flavor = 'woff2'  # Subsetter options do not set it; only the pyftsubset CLI does.
    path = os.path.join(out, name)
    font.save(path)
    return path, os.path.getsize(path)

print(build('workroom-hangul.woff2', SYLLABLES | JAMO))
