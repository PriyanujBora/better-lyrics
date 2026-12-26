"""Makes held.woff2, the typeface of this product.

It is Onest with one axis added, HOLD: how long a letter is sung, in hundredths of an em. A round letter is
cut where its strokes run level and pulled apart there, so its strokes get longer but never thicker. Letters
that are a single stem have nothing to pull apart, so they put out bars instead. An i is held by its dot,
which becomes a long bar over the stem: the sign for a long vowel.

    pip install fonttools brotli
    python font/hold.py Onest.ttf     from https://github.com/google/fonts/tree/main/ofl/onest
"""
import copy
import sys
import unicodedata
from array import array
from pathlib import Path

from fontTools import subset
from fontTools.otlLib.builder import buildStatTable
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import otTables
from fontTools.ttLib.tables._f_v_a_r import Axis
from fontTools.ttLib.tables._g_l_y_f import GlyphCoordinates, flagOnCurve
from fontTools.ttLib.tables.TupleVariation import TupleVariation
from fontTools.varLib import hvar
from fontTools.varLib.iup import iup_delta

MOST = 1000       # As far as the axis goes...
LONGEST = 10_000  # ...and what that adds: ten ems.

font = TTFont(sys.argv[1])
glyf, gvar, hmtx = font["glyf"], font["gvar"], font["hmtx"]
letters = font.getBestCmap()
SMALL, TALL = font["OS/2"].sxHeight, font["OS/2"].sCapHeight
held = set()  # Glyphs that have been given the axis.


def outline(name):
    """A glyph's points, contour ends and flags, with every variation written out so points can be added."""
    points, ends, flags = glyf[name].getCoordinates(glyf)
    whole = list(points) + [tuple(p) for p in glyf._getPhantomPoints(name, hmtx.metrics)]
    for change in gvar.variations.get(name, []):
        if None in change.coordinates:
            change.coordinates = [(round(x), round(y)) for x, y in iup_delta(change.coordinates, whole, list(ends))]
    return list(points), list(ends), list(flags)


def contours(ends):
    start = 0
    for end in ends:
        yield start, end
        start = end + 1


def level(points, flags, i, start, end):
    """Does the stroke run level at this point?"""
    n = end - start + 1
    before, after = points[start + (i - start - 1) % n], points[start + (i - start + 1) % n]
    x, y = points[i]
    return bool(flags[i] & flagOnCurve) and abs(before[1] - y) <= 2 and abs(after[1] - y) <= 2 and (before[0] - x) * (after[0] - x) < 0


def corner(points, flags, i, start, end):
    """Does this point stick up or down between two straight sides, like the top of an A?"""
    n = end - start + 1
    before, after = start + (i - start - 1) % n, start + (i - start + 1) % n
    return all(flags[k] & flagOnCurve for k in (before, i, after)) and (points[before][1] - points[i][1]) * (points[after][1] - points[i][1]) > 0


def add_axis(name, points, ends, flags, moves):
    """`moves`: how much of the added length each point travels, from 0 to 1."""
    glyph = glyf[name]
    glyph.coordinates, glyph.endPtsOfContours, glyph.numberOfContours = GlyphCoordinates(points), ends, len(ends)
    glyph.flags = array("B", [flag & ~0x40 for flag in flags])  # 0x40 says contours overlap; it's set again on saving.
    glyph.recalcBounds(glyf)
    changes = [(round(LONGEST * m), 0) for m in moves] + [(0, 0), (LONGEST, 0), (0, 0), (0, 0)]
    gvar.variations.setdefault(name, []).append(TupleVariation({"HOLD": (0.0, 1.0, 1.0)}, changes))
    held.add(name)


def pull_apart(name, cuts=None, corners=False, accents=True):
    """Cut a letter open at `cuts`, each [x, its share of the length], and move everything right of it along."""
    points, ends, flags = outline(name)
    if cuts is None:
        xs = [x for x, _ in points]
        left, wide = min(xs), max(xs) - min(xs)
        middles = sorted(points[i][0] for s, e in contours(ends) for i in range(s, e + 1)
                         if level(points, flags, i, s, e) and points[i][1] <= SMALL + 60 and 0.22 < (points[i][0] - left) / wide < 0.78)
        cuts = [(middles[len(middles) // 2] if middles else left + wide / 2, 1)]
    moves = [0.0] * len(points)
    top = TALL if name[0].isupper() else SMALL
    for cut, share in cuts:
        kept, new_ends, new_moves = [], [], []  # `kept`: which old point each new one is.
        for start, end in contours(ends):
            loop = list(range(start, end + 1))
            n = len(loop)
            heights = [points[i][1] for i in loop]
            if accents and (min(heights) > top + 15 or max(heights) < -45):  # An accent stays over the middle.
                kept += loop
                new_moves += [moves[i] + share / 2 for i in loop]
                new_ends.append(len(kept) - 1)
                continue
            on = [i for i in loop if flags[i] & flagOnCurve]
            right = {i: points[i][0] >= cut for i in on}
            # Where the outline crosses the cut, the nearest level point becomes two, with a straight line between.
            twins = {}
            for k, i in enumerate(on):
                j = on[(k + 1) % len(on)]
                curved = (loop.index(j) - loop.index(i)) % n > 1
                if right[i] == right[j] or not (curved or corners):
                    continue
                near = [p for p in (i, j) if level(points, flags, p, start, end) or (corners and corner(points, flags, p, start, end))]
                if near:
                    twins[min(near, key=lambda p: abs(points[p][0] - cut))] = (right[i], right[j])
            for at, i in enumerate(loop):
                if i in twins:
                    sides = twins[i]
                elif i in right:
                    sides = (right[i],)
                else:  # A curve's handle goes with the ends of its curve.
                    a = next(loop[(at - k) % n] for k in range(1, n) if loop[(at - k) % n] in right)
                    b = next(loop[(at + k) % n] for k in range(1, n) if loop[(at + k) % n] in right)
                    from_a, to_b = twins[a][1] if a in twins else right[a], twins[b][0] if b in twins else right[b]
                    along = min(1, max(0, (points[i][0] - points[a][0]) / ((points[b][0] - points[a][0]) or 1)))
                    sides = (from_a + (to_b - from_a) * along,)
                for side in sides:
                    kept.append(i)
                    new_moves.append(moves[i] + share * side)
            new_ends.append(len(kept) - 1)
        for change in gvar.variations.get(name, []):
            change.coordinates = [change.coordinates[i] for i in kept] + change.coordinates[len(points):]
        points, flags, ends, moves = [points[i] for i in kept], [flags[i] for i in kept], new_ends, new_moves
    add_axis(name, points, ends, flags, moves)


def level_stroke():
    """How thick the o is at its foot: as drawn, and how that changes in the lightest and the boldest weight."""
    points, ends, flags = outline("o")
    foot = [i for s, e in contours(ends) for i in range(s, e + 1) if level(points, flags, i, s, e) and points[i][1] < 200]
    thick = lambda moved: abs(points[foot[0]][1] + moved[foot[0]][1] - points[foot[1]][1] - moved[foot[1]][1])
    drawn = thick([(0, 0)] * len(points)) - 3
    return drawn, {change.axes["wght"][1]: round(thick(change.coordinates) * 0.96 - drawn) for change in gvar.variations["o"]}


def put_out_bars(name, feet, thick):
    """Give a stem a bar at its foot, and one at its head too when `feet` has the letter's height."""
    points, ends, flags = outline(name)
    size, moves = len(points), [0.5] * len(points)
    left, right = min(range(size), key=lambda i: points[i][0]), max(range(size), key=lambda i: points[i][0])
    drawn, by_weight = thick
    for foot in feet:
        low, high = (0, drawn) if foot == 0 else (foot - drawn, foot)
        for i, y, move in (left, low, 0), (left, high, 0), (right, high, 1), (right, low, 1):  # Hidden in the stem until it's held.
            points.append((points[i][0], y))
            flags.append(flagOnCurve)
            moves.append(move)
        ends.append(len(points) - 1)
    for change in gvar.variations.get(name, []):
        grow = by_weight[change.axes["wght"][1]]
        own, rest = change.coordinates[:size], change.coordinates[size:]
        for foot in feet:
            low, high = (0, grow) if foot == 0 else (-grow, 0)
            own = own + [(own[left][0], low), (own[left][0], high), (own[right][0], high), (own[right][0], low)]
        change.coordinates = own + rest
    add_axis(name, points, ends, flags, moves)


def copy_glyph(name, new):
    """A glyph of its own with the same drawing, for a letter that's held differently from the ones it's made of."""
    glyf.glyphs[new] = copy.deepcopy(glyf[name])
    hmtx.metrics[new] = hmtx.metrics[name]
    if name in gvar.variations:
        gvar.variations[new] = copy.deepcopy(gvar.variations[name])
    font.setGlyphOrder(font.getGlyphOrder() + [new])
    glyf.glyphOrder = font.getGlyphOrder()
    return new


LIFT, LIFTED = 70, 0.04  # Held, an i's bar rises this far by this much of the axis, so a short one doesn't look like a T.


def hold_by_dot(name):
    """The dot of an i becomes a long bar over its stem, which stays in the middle."""
    stem, dot = (part.glyphName for part in glyf[name].components)
    long_dot = copy_glyph(dot, f"{dot}.long")
    pull_apart(long_dot, accents=False)
    glyf[name].components[0].glyphName = copy_glyph(stem, f"{stem}.plain")
    glyf[name].components[1].glyphName = long_dot
    for change in gvar.variations.get(name, []):
        change.coordinates = [c or (0, 0) for c in change.coordinates]
    changes = [(LONGEST // 2, 0), (0, 0), (0, 0), (LONGEST, 0), (0, 0), (0, 0)]
    lifted = [(0, 0), (0, LIFT), (0, 0), (0, 0), (0, 0), (0, 0)]
    gvar.variations.setdefault(name, []).extend([
        TupleVariation({"HOLD": (0.0, 1.0, 1.0)}, changes),
        TupleVariation({"HOLD": (0.0, LIFTED, 1.0)}, lifted),  # Rises, and as it falls away...
        TupleVariation({"HOLD": (LIFTED, 1.0, 1.0)}, lifted),  # ...this takes over: it stays up.
    ])
    held.add(name)


def drawn(chars):
    """The glyphs of these letters that have a drawing of their own, and no axis yet."""
    return [name for name in dict.fromkeys(letters[ord(char)] for char in chars) if name not in held and not glyf[name].isComposite()]


thick = level_stroke()
hold_by_dot(letters[ord("i")])  # Before the stem it's made of puts out bars.
for name in drawn("oaeuyOUEæøœØŒ" "cshnrCDGPQR" "оеаэюяыОЕЭЮЯЫн"):
    pull_apart(name)
for name in drawn("AА"):
    pull_apart(name, corners=True)
for name in drawn("mм"):  # An m has two arches, and each takes half.
    points, ends, flags = outline(name)
    arches = sorted(x for i, (x, y) in enumerate(points) if y > SMALL - 20 and level(points, flags, i, 0, ends[0]))
    if len(arches) > 1:
        pull_apart(name, cuts=[(arches[0], 0.5), (arches[-1], 0.5)])
for name in drawn("IІ"):
    put_out_bars(name, (0, TALL), thick)
for name in drawn("ı"):
    put_out_bars(name, (0,), thick)

# The same letters with accents. Most are put together from a letter and an accent; some are drawn whole.
for code, name in letters.items():
    if name in held:
        continue
    glyph = glyf[name]
    if glyph.isComposite():
        parts = [part.glyphName for part in glyph.components]
        if parts[0] not in held:
            continue
        for change in gvar.variations.get(name, []):
            change.coordinates = [c or (0, 0) for c in change.coordinates]
        ends = [0] + [LONGEST if "horn" in part or "ogonek" in part else LONGEST // 2 for part in parts[1:]]
        changes = [(x, 0) for x in ends] + [(0, 0), (LONGEST, 0), (0, 0), (0, 0)]
        gvar.variations.setdefault(name, []).append(TupleVariation({"HOLD": (0.0, 1.0, 1.0)}, changes))
        held.add(name)
    elif unicodedata.normalize("NFD", chr(code))[0] in "oaeuyOUEA":
        pull_apart(name, corners=name[0] == "A")

axis = Axis()
axis.axisTag, axis.minValue, axis.defaultValue, axis.maxValue, axis.flags = "HOLD", 0, 0, MOST, 0
axis.axisNameID = font["name"].addName("Hold")
font["fvar"].axes.append(axis)
for instance in font["fvar"].instances:
    instance.coordinates["HOLD"] = 0
for table in font["MVAR"].table, font["GDEF"].table:  # Everything else that varies has to know there are two axes now.
    if getattr(table, "VarStore", None):
        regions = table.VarStore.VarRegionList
        regions.RegionAxisCount = 2
        for region in regions.Region:
            still = otTables.VarRegionAxis()
            still.StartCoord = still.PeakCoord = still.EndCoord = 0.0
            region.VarRegionAxis.append(still)
del font["HVAR"]
hvar.add_HVAR(font)
font["head"].xMax += LONGEST
font["hhea"].xMaxExtent += LONGEST
font["hhea"].advanceWidthMax += LONGEST

# The licence asks for another name once a font has been changed.
for record in font["name"].names:
    if record.nameID in (1, 3, 4, 6, 16, 25):
        record.string = record.toUnicode().replace("Onest", "Held")
    if record.nameID == 5:
        record.string = record.toUnicode() + "; HOLD axis added by Better Lyrics"
del font["STAT"]
buildStatTable(font, [
    {"tag": "wght", "name": "Weight", "values": [{"value": 400, "name": "Regular", "flags": 2}, {"value": 700, "name": "Bold"}]},
    {"tag": "HOLD", "name": "Hold", "values": [{"value": 0, "name": "None", "flags": 2}]},
])

options = subset.Options()
options.layout_features = ["kern", "mark", "mkmk", "ccmp", "locl", "tnum", "case"]
options.name_IDs = ["*"]  # The copyright and the licence travel inside the font.
options.notdef_outline = True
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=[code for code in letters if code < 0x2190])
subsetter.subset(font)
font.flavor = "woff2"
out = Path(__file__).parent.parent / "held.woff2"
font.save(out)
print(f"{out.name}: {out.stat().st_size / 1000:.0f} KB, {len(held)} letters can be held")
