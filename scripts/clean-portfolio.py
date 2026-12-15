"""Takes out of a PDF what is stored in it but not shown on a page.

    python3 scripts/clean-portfolio.py export.pdf public/portfolio/name.pdf   # write a clean copy
    python3 scripts/clean-portfolio.py --check file.pdf                       # only list what is hidden
    ... --accept                                                              # the list was read and may stay

Needs: pip install pymupdf pikepdf numpy

Why: InDesign keeps the whole of a placed drawing in its export, also the part
outside the frame. The title blocks of the drawings stay in the file that way,
with names, addresses and tax numbers. Nobody sees them on the page, but every
search, every "select all" and every search engine reads them, and one command
pulls the pictures out of the file as they are stored.

What the script does, in this order:

1. Text. Each character is painted in a colour of its own, twice, with two sets
   of colours. A character whose colours appear nowhere is cut away by a frame,
   covered, outside the page, or on a layer that is switched off, and is
   removed. Text after it on the same line is moved by the same amount, so it
   stays where it was. Form objects that a page draws are treated like the
   page. Then the page is compared with the export, pixel by pixel; whatever it
   needs is put back.
2. Pictures. Each picture is swapped for a flat dark and a flat light one; a
   stored pixel that changes nothing on any page that uses the picture is not
   shown: it is under a box or another picture, outside its frame or outside
   the page. If more of them than one letter needs are not blank, those pixels
   are painted white and the picture is stored again without loss. A margin of
   a point around the part that shows stays, and so does the rim of the picture.
3. Beside the pages: notes, bookmarks, attached files, form fields, the data
   other programs leave in the file, camera data and comments inside JPEG
   pictures, and all properties but four are removed.
4. Every page of the result is compared with the export, pixel by pixel. Only
   then does the file get its name; a file with a changed page is not written.
5. A list of what is still in the file without being shown, and the properties
   that are left. Read it. As long as the list is not empty the script ends
   with an error; `--accept` says that you have read it and it may stay.

The script reads no letters in pictures. It finds a title block that is a
picture only where the page hides it. One that shows on a page is yours to see.

A repainted picture is stored as libjpeg reads the JPEG, pixel by pixel, so no
pixel that shows is touched. That takes more room than the JPEG did. Programs
that read JPEG in their own way (MuPDF, Firefox) now get libjpeg's reading too:
in them such a picture is a few levels off from how they showed the export,
where colours meet. Nothing is lost by that; poppler and PDFium, the reader in
Chrome, show such a picture as they did before. Step 4 names those pages and
says how far off they are.
"""
import io
import math
import os
import re
import sys
import zlib
from decimal import Decimal

import numpy as np
import pikepdf
import pymupdf

PROBE = 3      # pixels per point for the colour test
CHECK = 4      # and for the comparison with the export
INK = 24       # a colour step below this is not ink
FAR = 100000   # the shift, in thousandths of the type size, that measures what one unit of shift is
OVER = 2       # rendered pixels per stored pixel when a picture is tested
RING = 2       # stored pixels kept around the shown part: a viewer blends neighbours when it scales
EDGE = 1.0     # and at least this many points: programs disagree by a pixel of the screen about where things end
MARKS = 24     # unseen pixels that are not blank: one small letter has about as many. With more, a picture is repainted
FAINT = 16     # a stored value this close to blank counts as blank
FINE = 1200    # pixels per inch: a picture drawn finer than this stores far more than the page shows
LOSSLESS = 4_000_000   # bytes a repainted picture may take without loss; above that it becomes a JPEG again
QUALITY = 95   # of that JPEG
DARK, LIGHT = (0, 0, 64), (255, 255, 128)   # they differ in every channel, in lightness, hue and saturation
WIDE = (-20000, -20000, 20000, 20000)       # the page and everything around it, for the search for words
SHOW = {'Tj', 'TJ', "'", '"'}
MOVE = {'Tm', 'Td', 'TD', 'T*', 'BT', 'ET', "'", '"'}
COLOUR = {'g', 'rg', 'k', 'sc', 'scn'}
PROPERTIES = ('/Producer', '/Creator', '/CreationDate', '/ModDate')   # what may stay of the properties
ASIDE = ('/Metadata', '/PieceInfo', '/Thumb', '/AF')                  # what programs hang on objects
SPOKEN = ('/Alt', '/ActualText', '/E')                                # text that stands in for what a page shows
LINK = ('/Type', '/Subtype', '/Rect', '/Border', '/BS', '/C', '/H', '/F', '/A', '/Dest', '/PA', '/QuadPoints',
        '/P', '/AP', '/AS', '/StructParent')                          # what a link needs; anything else on it goes
JPEG_KEPT = {0xE0: b'JFIF\0', 0xE2: b'ICC_PROFILE\0', 0xEE: b'Adobe'}   # the parts of a JPEG that say how to read it
JPEG_NEXT = re.compile(rb'\xff[\x01-\xcf\xd8-\xfe]')                    # the next marker after a run of picture data
UNIT = np.array([[0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]])
HOLDER = pikepdf.new()   # an empty file that owns the streams handed to the parser


def name_of(instruction):
    return str(instruction.operator)


def instruction(operands, operator):
    return pikepdf.ContentStreamInstruction(operands, pikepdf.Operator(operator))


def parsed(data):
    return pikepdf.parse_content_stream(pikepdf.Stream(HOLDER, data))


def as_matrix(values):
    a, b, c, d, e, f = (float(value) for value in values)
    return np.array([[a, b, 0], [c, d, 0], [e, f, 1]])


def joined(source):
    """The file as bytes. Where a program wrote the content of a page in several streams they are
    joined, so that every page can be rewritten in one piece."""
    pdf = pikepdf.open(source)
    split = [page for page in pdf.pages if isinstance(page.obj.get('/Contents'), pikepdf.Array)]
    if not split:
        with open(source, 'rb') as file:
            return file.read()
    for page in split:
        page.contents_coalesce()
    out = io.BytesIO()
    pdf.save(out)
    return out.getvalue()


def pixels(doc, number, zoom, clip=None):
    """A page, or a part of it, as rows of RGB pixels, and where the part starts."""
    pymupdf.TOOLS.store_shrink(100)   # MuPDF keeps pictures it has read; they may have been swapped since
    page = doc.reload_page(doc[number])
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False,
                          colorspace=pymupdf.csRGB, annots=False)
    return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy(), pix.x, pix.y


# ---- what the pages draw ----

def inherited(node, key, default=None):
    """A value of a page, which may be written on the group of pages it belongs to."""
    while key not in node and '/Parent' in node:
        node = node.Parent
    return node.get(key, default)


def page_matrix(page):
    """From the points a page is written in to the points MuPDF counts in: from the top left corner
    of the part of the page that is shown, and turned the way it is shown."""
    crop, media = ([float(value) for value in box] for box in (page.cropbox, page.mediabox))
    x0, x1 = max(min(crop[0::2]), min(media[0::2])), min(max(crop[0::2]), max(media[0::2]))
    y0, y1 = max(min(crop[1::2]), min(media[1::2])), min(max(crop[1::2]), max(media[1::2]))
    turn = math.radians(-float(inherited(page.obj, '/Rotate', 0)))
    cos, sin, unit = round(math.cos(turn), 9), round(math.sin(turn), 9), float(page.obj.get('/UserUnit', 1))
    matrix = np.array([[cos, sin, 0], [-sin, cos, 0], [0, 0, 1]]) @ np.diag([unit, -unit, 1])
    matrix[2, :2] = -(np.array([[x0, y0, 1], [x1, y0, 1], [x0, y1, 1], [x1, y1, 1]]) @ matrix)[:, :2].min(axis=0)
    return matrix


def follow(pdf):
    """Runs through what every page draws: its own stream, the form objects in it, and theirs.

    Returns the streams that can hold text, where each picture is drawn, and the text that the
    streams give to a screen reader in place of what they show.
    """
    streams = {}   # number of a stream -> [its resources, the pages that draw it, 'page' or 'form']
    places = {}    # number of a picture -> [(page, matrix from the picture's unit square to MuPDF's page)]
    inline = {}    # (number of a stream, which of its inline pictures) -> [width, height, [(page, matrix)]]
    masks = set()  # pictures that work as a mask: where they are black, nothing shows
    said = []      # text for screen readers that is written into the streams

    def run(holder, xref, kind, resources, matrix, number, masking, depth):
        streams.setdefault(xref, [resources, [], kind])
        if number not in streams[xref][1]:
            streams[xref][1].append(number)
        xobjects, states = resources.get('/XObject', {}), resources.get('/ExtGState', {})
        stack, count = [matrix], 0
        for item in pikepdf.parse_content_stream(holder, 'q Q cm Do gs BI ID EI BDC DP'):
            name = name_of(item)
            if name == 'q':
                stack.append(stack[-1])
            elif name == 'Q' and len(stack) > 1:
                stack.pop()
            elif name == 'cm':
                stack[-1] = as_matrix(item.operands) @ stack[-1]
            elif name in ('BDC', 'DP'):   # marked content: its properties are written here or have a name
                given = item.operands[-1]
                if isinstance(given, pikepdf.Name):
                    given = resources.get('/Properties', {}).get(str(given))
                if isinstance(given, pikepdf.Dictionary):
                    said.extend(strings(given.get(key)) for key in SPOKEN if key in given)
            elif name == 'INLINE IMAGE':
                entry = inline.setdefault((xref, count), [item.iimage.width, item.iimage.height, []])
                entry[2].append((number, stack[-1]))
                count += 1
            elif name == 'Do':
                target = xobjects.get(str(item.operands[0]))
                if target is None:
                    continue
                if target.get('/Subtype') == '/Image':
                    places.setdefault(target.objgen[0], []).append((number, stack[-1]))
                    if masking:
                        masks.add(target.objgen[0])
                    for key in ('/SMask', '/Mask'):   # a mask lies where its picture lies
                        mask = target.get(key)
                        if isinstance(mask, pikepdf.Stream):
                            places.setdefault(mask.objgen[0], []).append((number, stack[-1]))
                            masks.add(mask.objgen[0])
                elif target.get('/Subtype') == '/Form':
                    enter(target, resources, stack[-1], number, masking, depth)
            elif name == 'gs':
                state = states.get(str(item.operands[0]))
                mask = state.get('/SMask') if state is not None else None
                if isinstance(mask, pikepdf.Dictionary) and '/G' in mask:   # a group that works as a soft mask
                    enter(mask.G, resources, stack[-1], number, True, depth)

    def enter(form, resources, matrix, number, masking, depth):
        if depth < 20:
            inner = as_matrix(form.get('/Matrix', [1, 0, 0, 1, 0, 0])) @ matrix
            run(form, form.objgen[0], 'form', form.get('/Resources', resources), inner, number, masking, depth + 1)

    for number, page in enumerate(pdf.pages):
        contents = page.obj.get('/Contents')
        if not isinstance(contents, pikepdf.Stream):
            continue   # an empty page; `joined` has seen to it that there is one stream otherwise
        resources = inherited(page.obj, '/Resources', pikepdf.Dictionary())
        run(page, contents.objgen[0], 'page', resources, page_matrix(page), number, False, 0)
    return streams, places, inline, masks, list(dict.fromkeys(filter(None, said)))


def every_layer_on(data):
    """The file with every layer switched on: MuPDF then reports the text of all of them. The same
    numbering of objects as in `data`, so that a stream can be swapped in both."""
    doc = pymupdf.open('pdf', data)
    if doc.xref_get_key(doc.pdf_catalog(), 'OCProperties')[0] == 'null':
        return doc
    doc.xref_set_key(doc.pdf_catalog(), 'OCProperties', 'null')   # without the list of layers nothing is off
    return pymupdf.open('pdf', doc.tobytes())                     # MuPDF has read the list already: open again


# ---- text ----

def code_length(fonts, name):
    """Bytes per character in a font; 0 when the script cannot tell."""
    font = fonts.get(str(name))
    if font is None:
        return 0
    if font.get('/Subtype') != '/Type0':
        return 1
    return 2 if font.get('/Encoding') in ('/Identity-H', '/Identity-V') else 0


def characters(instructions, fonts):
    """Splits what the text operators show into characters.

    Returns `shows`: for the position of each text operator its parts, a part being a number (a
    shift) or (number of the character, its bytes); `lines`: the text operators in groups between
    which the pen is set anew; and how many characters there are.
    """
    shows, lines, line, total = {}, [], [], 0
    length, stack = 0, []
    for index, item in enumerate(instructions):
        name = name_of(item)
        if name == 'q':
            stack.append(length)
        elif name == 'Q' and stack:
            length = stack.pop()
        elif name == 'Tf':
            length = code_length(fonts, item.operands[0])
        if name in MOVE and line:
            lines.append(line)
            line = []
        if name not in SHOW:
            continue
        text, parts = item.operands[-1], []
        for piece in (text if name == 'TJ' else [text]):
            if not isinstance(piece, pikepdf.String):
                parts.append(piece)
                continue
            raw = bytes(piece)
            step = length or len(raw)   # a font the script cannot split: the string is one character
            for at in range(0, len(raw), step or 1):
                parts.append((total, raw[at:at + step]))
                total += 1
        shows[index] = parts
        line.append(index)
    if line:
        lines.append(line)
    return shows, lines, total


def line_start(item):
    """These two operators also start a new line, which the text after them counts on."""
    if name_of(item) == "'":
        return [instruction([], 'T*')]
    if name_of(item) == '"':
        word, char, _ = item.operands
        return [instruction([word], 'Tw'), instruction([char], 'Tc'), instruction([], 'T*')]
    return []


def first(k):
    return k + 1


def second(k):
    return ((k + 1) * 40503 + 0x654321) & 0xFFFFFF


def components(value):
    # A quarter above the step, so that rounding and cutting off give the same byte.
    parts = [(Decimal((value >> shift) & 255) + Decimal('0.25')) / Decimal(255) for shift in (16, 8, 0)]
    return [round(float(min(Decimal(1), part)), 6) for part in parts]


def tinted(instructions, shows, code, shift=None):
    """The stream with every character in its own colour and nothing see-through.

    With `shift` it is the version for measuring: all text is filled, also text that is set to be
    invisible, and each character stands `shift` to the right of its place (0: in its place).
    """
    out = []
    stack = [(None, None)]  # the fill colour in force: (colour space, colour)
    for index, item in enumerate(instructions):
        name = name_of(item)
        if name == 'gs' or (name == 'Tr' and shift is not None):
            continue  # blending would change the colours we look for
        if name == 'q':
            stack.append(stack[-1])
        elif name == 'Q' and len(stack) > 1:
            stack.pop()
        elif name == 'cs':
            stack[-1] = (item, None)
        elif name in COLOUR:
            stack[-1] = (stack[-1][0] if name in ('sc', 'scn') else None, item)
        if index not in shows:
            out.append(item)
            continue
        out.extend(line_start(item))
        for part in shows[index]:
            if not isinstance(part, tuple):
                out.append(instruction([pikepdf.Array([part])], 'TJ'))
                continue
            out.append(instruction(components(code(part[0])), 'rg'))
            if shift:
                out.append(instruction([pikepdf.Array([-shift])], 'TJ'))
            out.append(instruction([pikepdf.String(part[1])], 'Tj'))
            if shift:
                out.append(instruction([pikepdf.Array([shift])], 'TJ'))
        space, colour = stack[-1]
        out.extend(part for part in (space, colour) if part is not None)
        if space is None and colour is None:
            out.append(instruction([0], 'g'))
    return pikepdf.unparse_content_stream(out)


def painted(doc, numbers, xref, instructions, shows, total):
    """The characters that put at least one pixel on a page."""
    found = {}
    for code in (first, second):
        table = np.zeros(1 << 24, dtype=np.uint32)
        table[[code(k) for k in range(total)]] = np.arange(1, total + 1)
        doc.update_stream(xref, tinted(instructions, shows, code))
        for number in numbers:
            rgb = pixels(doc, number, PROBE)[0].astype(np.uint32)
            hit = table[(rgb[:, :, 0] << 16) | (rgb[:, :, 1] << 8) | rgb[:, :, 2]]
            # a picture can hold one of our colours by chance, but not the same character in both sets
            found[number] = hit if number not in found else np.where(found[number] == hit, hit, 0)
    return {int(k) - 1 for hit in found.values() for k in np.unique(hit) if k}


def measured(doc, number, xref, instructions, shows, total):
    """Where each character starts on the page, its box, what a shift of one unit moves it by, and
    which characters are spaces. MuPDF reports this for every character, shown or not."""
    units = {second(k): k for k in range(total)}

    def traced(shift):
        doc.update_stream(xref, tinted(instructions, shows, second, shift))
        found = {}
        for span in doc.reload_page(doc[number]).get_texttrace():
            colour = span['color']
            if span['colorspace'] != 3 or not span['chars']:
                continue
            value = sum(int(part * 255) << place for part, place in zip(colour, (16, 8, 0)))
            if value in units:
                entry = found.setdefault(units[value], [span['chars'][0][2], '', pymupdf.Rect(span['bbox'])])
                entry[1] += ''.join(chr(char[0]) for char in span['chars'])
                entry[2] |= pymupdf.Rect(span['bbox'])
        return found

    plain, moved = traced(0), traced(FAR)
    start, step, box, blank = {}, {}, {}, set()
    turned = doc[number].rotation_matrix   # MuPDF reports places on the page as it was before it was turned
    for unit, (origin, text, around) in plain.items():
        start[unit], box[unit] = origin, around * turned
        if text.isspace():
            blank.add(unit)
        if unit in moved:
            vector = [(far - near) * 1000 / FAR for far, near in zip(moved[unit][0], origin)]
            if vector[0] ** 2 + vector[1] ** 2 > 1e-12:
                step[unit] = vector
    return start, step, box, blank


def removable(shows, lines, visible, blank, sure):
    """The characters that can go: the ones that are not painted, and the spaces only they need."""
    gone = set()
    for line in lines:
        units = [part[0] for index in line for part in shows[index] if isinstance(part, tuple)]
        # A space paints nothing wherever it is. It stays when the nearest character with ink, on
        # either side, is one that shows.
        near = [False] * len(units)
        for order in (range(len(units)), range(len(units) - 1, -1, -1)):
            last = False
            for at in order:
                if units[at] in blank and units[at] not in visible:
                    near[at] = near[at] or last
                else:
                    last = units[at] in visible
        kept = [unit in visible or near[at] for at, unit in enumerate(units)]
        # What could not be measured stays, and so does what would have to be measured from it.
        block = False
        for at in range(len(units) - 1, -1, -1):
            if not kept[at] and (block or units[at] not in sure):
                kept[at] = True
            if kept[at]:
                block = units[at] not in sure
        gone.update(unit for at, unit in enumerate(units) if not kept[at])
    return gone


def without(instructions, shows, lines, gone, start, step):
    """The stream without the characters in `gone`. What follows them on a line keeps its place:
    a shift as long as what was taken out stands in for it."""
    new = {}
    for line in lines:
        head = None   # the first character taken out since the last one that stays
        for index in line:
            parts, same = [], True
            for part in shows[index]:
                if not isinstance(part, tuple):
                    if head is None:
                        parts.append(part)
                    else:
                        same = False   # the shift that stands in for the run covers this one too
                elif part[0] in gone:
                    same = False
                    if head is None:
                        head = part[0]
                else:
                    if head is not None:
                        (x0, y0), (x1, y1), (ux, uy) = start[head], start[part[0]], step[part[0]]
                        length = -1000 * ((x1 - x0) * ux + (y1 - y0) * uy) / (ux * ux + uy * uy)
                        parts.append(Decimal(f'{length:.4f}'))
                        head, same = None, False
                    parts.append(part[1])
            if not same:
                new[index] = parts
    out = []
    for index, item in enumerate(instructions):
        if index not in new:
            out.append(item)
            continue
        out.extend(line_start(item))
        row = []
        for part in new[index]:
            if isinstance(part, bytes) and row and isinstance(row[-1], bytes):
                row[-1] += part
            else:
                row.append(part)
        if row:
            row = [pikepdf.String(part) if isinstance(part, bytes) else part for part in row]
            out.append(instruction([pikepdf.Array(row)], 'TJ'))
    return pikepdf.unparse_content_stream(out)


def where_changed(before, after, shows, lines, gone, box):
    """The removed characters that sit where the page changed, and the last removed one before a
    kept character that changed (its shift was not exact enough: with that one back, it is)."""
    differs = (before != after).any(axis=2)
    height, width = differs.shape

    def hit(unit):
        if unit not in box:
            return False
        x0, y0, x1, y1 = box[unit]
        edge = 1 + 0.2 * (y1 - y0)
        left, top = max(0, int((x0 - edge) * CHECK)), max(0, int((y0 - edge) * CHECK))
        right, bottom = min(width, int((x1 + edge) * CHECK) + 1), min(height, int((y1 + edge) * CHECK) + 1)
        return right > left and bottom > top and bool(differs[top:bottom, left:right].any())

    back = set()
    for line in lines:
        last = None   # the removed character right before this one
        for unit in (part[0] for index in line for part in shows[index] if isinstance(part, tuple)):
            if unit in gone:
                last = unit
                if hit(unit):
                    back.add(unit)
            else:
                if last is not None and hit(unit):
                    back.add(last)
                last = None
    return back


def needed(gone, changes):
    """The characters in `gone` that the page does not look the same without."""
    must = set()

    def walk(group):
        if not changes(set(group)):
            return
        if len(group) == 1:
            must.add(group[0])
            return
        half, count = len(group) // 2, len(must)
        walk(group[:half])
        walk(group[half:])
        if len(must) == count:
            must.update(group)   # only together do they change the page: all of them stay

    walk(sorted(gone))
    return must


def clean_text(doc, probe, lit, export, xref, fonts, numbers, label):
    """Removes the characters of one stream that no page shows. Returns how many.

    `probe` is a copy to paint on; `lit` is one with every layer switched on (the same copy when the
    file has no layers): what a layer that is off holds is not painted, but it has to be measured.
    """
    data = doc.xref_stream(xref)
    instructions = parsed(data)
    shows, lines, total = characters(instructions, fonts.get('/Font', {}))
    if not total:
        return 0
    pymupdf.TOOLS.set_aa_level(0)
    visible = painted(probe, numbers, xref, instructions, shows, total)
    pymupdf.TOOLS.set_aa_level(8)
    start, step, box, blank = measured(lit, numbers[0], xref, instructions, shows, total)
    probe.update_stream(xref, data)
    lit.update_stream(xref, data)
    sure = set(start) & set(step)

    def look(stream):
        doc.update_stream(xref, stream)
        return [pixels(doc, number, CHECK)[0] for number in numbers]

    def differs(after):
        return any(not np.array_equal(a, b) for a, b in zip(before, after))

    # The colour test misses text that shows through something laid over it, and a hairline it
    # did not hit. So the pages are compared with the export, and what they need is put back.
    before = [pixels(export, number, CHECK)[0] for number in numbers]
    back = 0
    while True:
        gone = removable(shows, lines, visible, blank, sure)
        if not gone:
            break
        after = look(without(instructions, shows, lines, gone, start, step))
        if not differs(after):
            break
        must = where_changed(before[0], after[0], shows, lines, gone, box)
        if not must:
            must = needed(gone, lambda some: differs(look(without(instructions, shows, lines, some, start, step))))
        if not must:
            sys.exit(f'{label}: the page changes and no piece of text explains it')
        back += len(must)
        visible |= must
    doc.update_stream(xref, without(instructions, shows, lines, gone, start, step) if gone else data)
    print(f'{label}: {total} characters, {len(gone)} removed'
          + (f', {back} put back because the page needs them' if back else ''))
    return len(gone)


# ---- pictures ----

def grown(mask, by):
    """The mask with `by` more pixels around everything in it."""
    for _ in range(by):
        wide = np.pad(mask, ((0, 0), (1, 1)))
        tall = np.pad(wide[:, :-2] | wide[:, 1:-1] | wide[:, 2:], ((1, 1), (0, 0)))
        mask = tall[:-2] | tall[1:-1] | tall[2:]
    return mask


def shown(doc, tone, width, height, places):
    """Which stored pixels of a picture have a say in what some page shows.

    `tone(light)` swaps the picture for a flat dark or light one. Where the two renders of a page
    differ, the picture shows through; each such pixel is traced back to the stored pixel under it.
    What lies next to a pixel that shows counts as shown, and so does the rim of the picture: a box
    that ends exactly where the picture ends lets the rim show in some programs.
    """
    seen = np.zeros((height, width), dtype=bool)
    for number, placed in places:
        side = min(np.hypot(*placed[0, :2]) / width, np.hypot(*placed[1, :2]) / height)
        corners = UNIT @ placed
        area = pymupdf.Rect(*corners[:, :2].min(axis=0), *corners[:, :2].max(axis=0)) & doc[number].rect
        if side <= 0 or area.is_empty:
            continue
        zoom, back = OVER / side, np.linalg.inv(placed)
        rows = max(16, int(12e6 / max(1, area.width * zoom))) / zoom   # at most 12 million pixels at a time
        here, near = np.zeros_like(seen), max(RING, math.ceil(EDGE / side))
        top = area.y0
        while top < area.y1:
            strip = pymupdf.Rect(area.x0, top, area.x1, min(area.y1, top + rows))
            top += rows
            tone(False)
            dark, x, y = pixels(doc, number, zoom, strip)
            tone(True)
            ys, xs = np.nonzero((dark != pixels(doc, number, zoom, strip)[0]).any(axis=2))
            points = np.stack([(xs + x + 0.5) / zoom, (ys + y + 0.5) / zoom, np.ones(len(xs))], axis=1) @ back
            columns = np.floor(points[:, 0] * width).astype(int)
            lines = np.floor((1 - points[:, 1]) * height).astype(int)
            inside = (columns >= 0) & (columns < width) & (lines >= 0) & (lines < height)
            here[lines[inside], columns[inside]] = True
        if not here.any():
            continue   # nothing of the picture shows here: there is no edge to keep a margin or a rim for
        here = grown(here, near)
        here[:near], here[-near:], here[:, :near], here[:, -near:] = True, True, True, True
        seen |= here
    return seen


def density(width, height, places):
    """Pixels per inch of a picture where it is drawn largest; 0 when no page draws it."""
    sides = [min(np.hypot(*placed[0, :2]) / width, np.hypot(*placed[1, :2]) / height) for _, placed in places]
    return 72 / max(sides) if sides and max(sides) > 0 else 0


def flat_picture(doc, xref, kind, width, height):
    """For a picture object: the function that swaps it for a flat one, and the one that undoes that."""
    source, raw = doc.xref_object(xref), doc.xref_stream_raw(xref)

    def tone(light):
        if kind == 'stencil':   # one bit per pixel: paint everywhere or nowhere
            data, space, bits = bytes([0 if light else 255]) * (-(-width // 8) * height), None, 1
        elif kind == 'mask':
            data, space, bits = bytes([255 if light else 0]) * (width * height), '/DeviceGray', 8
        else:
            data, space, bits = bytes(LIGHT if light else DARK) * (width * height), '/DeviceRGB', 8
        doc.update_stream(xref, data)
        for key, value in (('ColorSpace', space), ('BitsPerComponent', str(bits)), ('Decode', 'null'),
                           ('DecodeParms', 'null')):
            if value is not None:
                doc.xref_set_key(xref, key, value)
        if doc.xref_get_key(xref, 'Mask')[0] == 'array':   # a colour that counts as see-through
            doc.xref_set_key(xref, 'Mask', 'null')

    def undo():
        doc.update_stream(xref, raw, compress=False)
        doc.update_object(xref, source)

    return tone, undo


def flat_inline(doc, xref):
    """The same for the pictures written into a stream: `tone(which, light)` puts a flat square in
    the place of one of them."""
    data = doc.xref_stream(xref)
    instructions = parsed(data)
    cuts = [index for index, item in enumerate(instructions) if name_of(item) == 'INLINE IMAGE']
    between = [pikepdf.unparse_content_stream(instructions[a:b])
               for a, b in zip([0] + [cut + 1 for cut in cuts], cuts + [len(instructions)])]
    stored = [pikepdf.unparse_content_stream([instructions[cut]]) for cut in cuts]

    def tone(which, light):
        red, green, blue = (value / 255 for value in (LIGHT if light else DARK))
        square = f'q {red:.4f} {green:.4f} {blue:.4f} rg 0 0 1 1 re f Q'.encode()
        swapped = stored[:which] + [square] + stored[which + 1:]
        doc.update_stream(xref, b'\n'.join(part for pair in zip(between, swapped + [b'']) for part in pair))

    return tone, lambda: doc.update_stream(xref, data)


def samples_of(image):
    """The stored values of a picture as rows of pixels, or None when it is not of a kind this
    script repaints (8 bits per value in grey, RGB or CMYK, packed in a way qpdf can read)."""
    space = image.get('/ColorSpace')
    kind = str(space[0] if isinstance(space, pikepdf.Array) else space)
    count = {'/DeviceGray': 1, '/CalGray': 1, '/DeviceRGB': 3, '/CalRGB': 3, '/DeviceCMYK': 4}.get(kind)
    if kind == '/ICCBased':
        count = int(space[1].N)
    if count is None or image.get('/ImageMask') or image.get('/BitsPerComponent') != 8:
        return None
    try:
        # JPEG is read here by libjpeg, as in most viewers. The values are stored again as they come.
        data = image.read_bytes(decode_level=pikepdf.StreamDecodeLevel.all)
    except pikepdf.PdfError:
        return None
    if len(data) != int(image.Width) * int(image.Height) * count:
        return None
    return np.frombuffer(data, dtype=np.uint8).reshape(int(image.Height), int(image.Width), count)


def blank_of(image, samples, is_mask):
    """The stored value that shows nothing: white, no ink in CMYK, or black in a mask."""
    value = 0 if is_mask or samples.shape[2] == 4 else 255
    decode = image.get('/Decode')
    if decode is not None and float(decode[0]) > float(decode[1]):   # stored upside down
        value = 255 - value
    return value


def packed(samples):
    """A picture's values ready to store: without loss if that fits, else as a JPEG again."""
    data = zlib.compress(samples.tobytes(), 9)
    if len(data) <= LOSSLESS or samples.shape[2] == 4:
        return data, '/FlateDecode'
    from PIL import Image   # comes with pikepdf
    out = io.BytesIO()
    Image.fromarray(samples[:, :, 0] if samples.shape[2] == 1 else samples).save(
        out, 'JPEG', quality=QUALITY, subsampling=0)
    return out.getvalue(), '/DCTDecode'


def store_picture(doc, xref, data, how):
    doc.update_stream(xref, data, compress=False)   # takes the bytes as they are and forgets the old packing
    doc.xref_set_key(xref, 'Filter', how)
    doc.xref_set_key(xref, 'DecodeParms', 'null')


def pages_of(numbers):
    numbers = sorted({number + 1 for number in numbers})
    return ('page ' + ', '.join(str(number) for number in numbers)) if numbers else 'no page'


def pictures(doc, pdf, places, inline, masks, aside, repaint):
    """Looks at every picture of the file. With `repaint`, paints white what no page shows.

    One picture at a time, each on top of what was done to the ones before: two pictures can hide
    each other's pixels, and then only one of them may lose them. The pictures in `aside` are left
    alone. Returns the lines for the list at the end, the repainted pictures as they were (number ->
    values), and the ones stored as JPEG.
    """
    left, restored, lossy, few = [], {}, set(), 0
    for image in pdf.objects:
        if not isinstance(image, pikepdf.Stream) or image.get('/Subtype') != '/Image':
            continue
        xref, width, height = image.objgen[0], int(image.Width), int(image.Height)
        if xref in aside:
            continue
        kind = 'stencil' if image.get('/ImageMask') else 'mask' if xref in masks else 'picture'
        used = places.get(xref, [])
        what = f'{pages_of(number for number, _ in used)}: picture {width}×{height} (object {xref})'
        tone, undo = flat_picture(doc, xref, kind, width, height)
        unseen = ~shown(doc, tone, width, height, used)
        undo()
        if density(width, height, used) > FINE and not unseen.all():
            # Nothing hides it, but nobody can read it on the page either, and one command pulls it out.
            left.append(f'{what}: it is drawn at {density(width, height, used):,.0f} pixels per inch, '
                        f'so it stores far more than the page shows')
        if not unseen.any():
            continue
        share = f'{100 * unseen.mean():.1f} % of it is not shown'
        samples = samples_of(image)
        if samples is None:
            # The script cannot read its values, so every unseen pixel may be a mark.
            if unseen.sum() > MARKS:
                left.append(f'{what}: {share}; this script cannot repaint a picture of this kind')
            continue
        blank = blank_of(image, samples, kind == 'mask')
        marks = int((unseen & (np.abs(samples.astype(np.int16) - blank) > FAINT).any(axis=2)).sum())
        # A count, not a share of the picture: a title block is as easy to read in a large drawing.
        if marks <= MARKS:
            few += bool(marks)
            continue
        if not repaint:
            left.append(f'{what}: {share}, {marks:,} of those pixels are not blank')
            continue
        new = samples.copy()
        new[unseen] = blank
        data, how = packed(new)
        store_picture(doc, xref, data, how)
        restored[xref] = samples
        note = ''
        if how == '/DCTDecode':
            lossy.add(xref)
            from PIL import Image
            again = np.asarray(Image.open(io.BytesIO(data))).reshape(new.shape).astype(np.int16)
            off = np.abs(again - samples)[~unseen]
            note = (f'; too big to store without loss, so it is a JPEG again (quality {QUALITY}):'
                    f' the part that shows differs by up to {off.max()} levels, {off.mean():.2f} on average')
        print(f'{what}: {share}, {marks:,} of those pixels were not blank: painted '
              f'{"black (it is a mask)" if kind == "mask" else "white"}, '
              f'{len(image.read_raw_bytes()):,} -> {len(data):,} bytes{note}')
    for (xref, which), (width, height, used) in sorted(inline.items()):
        if which == 0:
            tone, undo = flat_inline(doc, xref)
        unseen = ~shown(doc, lambda light: tone(which, light), width, height, used)
        if which == max(other for stream, other in inline if stream == xref):
            undo()
        what = f'{pages_of(number for number, _ in used)}: picture {width}×{height} written into the page itself'
        if density(width, height, used) > FINE and not unseen.all():
            left.append(f'{what}: it is drawn at {density(width, height, used):,.0f} pixels per inch, '
                        f'so it stores far more than the page shows')
        if unseen.sum() > MARKS:
            left.append(f'{what}: {100 * unseen.mean():.1f} % of it is not shown; this script cannot repaint it')
    if few and not repaint:   # said once, with the list at the end
        print(f'{few} pictures hold up to {MARKS} pixels each that no page shows and that are not blank: '
              f'too few for a letter, left as they are')
    return left, restored, lossy


# ---- beside the pages ----

def strings(value):
    return str(value) if isinstance(value, (pikepdf.String, str)) else ''


def spoken_in(holder):
    """The text for screen readers in a dictionary and in the dictionaries and lists written into it."""
    texts, todo = [], [holder]
    while todo:
        value = todo.pop()
        if isinstance(value, pikepdf.Dictionary):
            texts += [strings(value.get(key)) for key in SPOKEN if key in value]
            value = value.values()
        # objects with a number of their own get their own turn
        todo += [child for child in value if isinstance(child, (pikepdf.Dictionary, pikepdf.Array)) and not child.is_indirect]
    return texts


def bare_jpeg(data):
    """A JPEG without what is not the picture: camera data (which can hold a place, a name and a small
    copy of the uncropped photograph), comments, and whatever follows its end. No pixel changes.
    Returns the new bytes and what went; the same bytes when the script cannot follow the file."""
    out, gone, at = [data[:2]], [], 2
    while data[:2] == b'\xff\xd8' and at + 2 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if marker == 0xD9:   # the end of the picture; some programs write the end twice or pad it
            if data[at + 2:].replace(b'\xff\xd9', b'').strip(b'\0\r\n '):
                gone.append('data after its end')
            return (b''.join(out) + b'\xff\xd9', gone) if gone else (data, [])
        if marker in (0xFF, 0x01) or 0xD0 <= marker <= 0xD7:   # these stand alone, without a length
            step = 1 if marker == 0xFF else 2
            out.append(data[at:at + step])
            at += step
            continue
        size = int.from_bytes(data[at + 2:at + 4], 'big')
        body, piece = data[at + 4:at + 2 + size], data[at:at + 2 + size]
        at += 2 + size
        if marker == 0xDA:   # picture data follows, up to the next marker
            after = JPEG_NEXT.search(data, at)
            if after is None:
                break
            piece, at = piece + data[at:after.start()], after.start()
        elif marker == 0xFE:
            gone.append('a comment')
            continue
        elif 0xE0 <= marker <= 0xEF and not (marker in JPEG_KEPT and body.startswith(JPEG_KEPT[marker])):
            gone.append('camera data (EXIF)' if body.startswith(b'Exif') else f'data of a program (APP{marker - 0xE0})')
            continue
        elif marker == 0xE0 and len(body) > 14:   # the first part may carry a small copy of the picture
            piece = piece[:2] + (16).to_bytes(2, 'big') + body[:12] + b'\0\0'
            gone.append('a thumbnail')
        out.append(piece)
    return data, []   # no end found: not a JPEG this script can follow


def link_target(note):
    """Where a link leads when that is outside the file, as text; '' for a place in the file."""
    action = note.get('/A')
    if not isinstance(action, pikepdf.Dictionary) or action.get('/S') == '/GoTo':
        return ''
    file = action.get('/F')
    file = strings(file.get('/F') if isinstance(file, pikepdf.Dictionary) else file)
    return strings(action.get('/URI')) or f'{file or "something"} (an action of the kind {str(action.get("/S"))[1:]})'


def beside(pdf, remove, said=()):
    """Lists what is stored beside the pages: what goes, and what stays. With `remove` the first
    list is also taken out. `said` is the text for screen readers found in the page streams."""
    found, kept = [], []
    root = pdf.Root

    def take(holder, key, what):
        found.append(what)
        if remove:
            del holder[key]

    for number, page in enumerate(pdf.pages):
        notes = page.obj.get('/Annots')
        if notes is None:
            continue
        links = [note for note in notes if note.get('/Subtype') == '/Link']
        for note in notes:
            if note.get('/Subtype') != '/Link':
                words = ' '.join(filter(None, (strings(note.get(key)) for key in ('/T', '/Contents', '/V', '/TU'))))
                found.append(f'page {number + 1}: a note or form field ({str(note.get("/Subtype"))[1:]}): {words}')
                continue
            # A link stays, but only with what it needs to work: programs also write a name and a text on it.
            extra = [key for key in note.keys() if key not in LINK]
            if extra:
                words = ' '.join(filter(None, (strings(note.get(key)) for key in extra)))
                found.append(f'page {number + 1}: a link with more on it than it needs '
                             f'({", ".join(key[1:] for key in extra)}): {words}')
                for key in extra if remove else []:
                    del note[key]
            target = link_target(note)
            if target and not re.match(r'https?://', target):   # a web address is printed with the properties
                kept.append(f'page {number + 1}: a link to {target}, kept')
        if remove and len(links) != len(notes):
            if links:
                page.obj.Annots = pikepdf.Array(links)
            else:
                del page.obj['/Annots']
    if '/Outlines' in root:
        with pdf.open_outline() as outline:
            titles, todo = [], list(outline.root)
            while todo:
                item = todo.pop(0)
                titles.append(item.title)
                todo.extend(item.children)
        take(root, '/Outlines', f'{len(titles)} bookmarks: {" | ".join(titles)}')
    names = root.get('/Names', {})
    if '/EmbeddedFiles' in names:
        take(names, '/EmbeddedFiles', 'attached files: ' + ', '.join(pdf.attachments.keys()))
    if '/JavaScript' in names:
        take(names, '/JavaScript', 'scripts')
    for key, what in (('/AcroForm', 'a form'), ('/OpenAction', 'something that runs when the file opens'),
                      ('/AA', 'something that runs on its own'), ('/Threads', 'article threads')):
        if key in root:
            take(root, key, what)
    if '/Metadata' in root:
        values = re.findall(r'>\s*([^<>\s][^<>]*)<', root.Metadata.read_bytes().decode('utf-8', 'replace'))
        take(root, '/Metadata', 'properties in XMP: ' + ' | '.join(dict.fromkeys(values)))
    hung = {}
    for obj in pdf.objects:
        if isinstance(obj, (pikepdf.Dictionary, pikepdf.Stream)):
            for key in ASIDE:
                if key in obj and not (key == '/Metadata' and obj.objgen == root.objgen):   # that one is listed above
                    hung[key] = hung.get(key, 0) + 1
                    if remove:
                        del obj[key]
    found.extend(f'{count} objects with {key[1:]} (data that programs hang on them)' for key, count in hung.items())
    for obj in pdf.objects:
        packing = obj.get('/Filter') if isinstance(obj, pikepdf.Stream) and obj.get('/Subtype') == '/Image' else None
        if packing == '/DCTDecode' or (isinstance(packing, pikepdf.Array) and list(packing) == ['/DCTDecode']):
            data, gone = bare_jpeg(obj.read_raw_bytes())
            if gone:
                found.append(f'picture (object {obj.objgen[0]}): inside the JPEG, {", ".join(dict.fromkeys(gone))}')
                if remove:
                    obj.write(data, filter=packing, decode_parms=obj.get('/DecodeParms'))
        elif isinstance(packing, pikepdf.Array) and '/DCTDecode' in list(packing):
            kept.append(f'picture (object {obj.objgen[0]}): a JPEG that is packed once more; this script does not look inside it')
    # The rest stays, because a reader or a link may need it, and is listed so that it is read.
    layers, default = root.get('/OCProperties', {}).get('/OCGs', []), root.get('/OCProperties', {}).get('/D', {})
    on, off = ([layer.objgen for layer in default.get(key, [])] for key in ('/ON', '/OFF'))
    dark = [layer.objgen in off or (default.get('/BaseState') == '/OFF' and layer.objgen not in on) for layer in layers]
    if len(layers):
        kept.append('layers, kept with their names: '
                    + ' | '.join(strings(layer.get('/Name')) + ' (switched off)' * is_off for layer, is_off in zip(layers, dark))
                    + ('; what is on a layer that is switched off counts as not shown' if any(dark) else ''))
    spoken = list(said) + [text for obj in pdf.objects if isinstance(obj, pikepdf.Dictionary) for text in spoken_in(obj)]
    if any(spoken):
        kept.append('text for screen readers, kept: ' + ' | '.join(dict.fromkeys(filter(None, spoken))))
    named = [key[1:] for key in root.get('/Dests', {}).keys()]
    if '/Dests' in names:
        named += [str(key) for key in pikepdf.NameTree(names.Dests).keys()]
    if named:
        kept.append('names of places that links lead to, kept: ' + ' | '.join(named))
    if '/PageLabels' in root:
        prefixes = [strings(label.get('/P')) for label in pikepdf.NumberTree(root.PageLabels).values()]
        if any(prefixes):
            kept.append('page numbers with words in them, kept: ' + ' | '.join(filter(None, prefixes)))
    if '/Info' in pdf.trailer:
        for key in list(pdf.docinfo.keys()):
            if key not in PROPERTIES:
                take(pdf.docinfo, key, f'property {key[1:]}: {strings(pdf.docinfo[key])}')
    return found, kept


def unread(pdf, streams):
    """Places the script does not look into: patterns, characters that are drawn, and form objects
    that no page draws directly. Returns a line for the list if they hold text or pictures, and
    the pictures they can draw: the script cannot tell which of their pixels show, so `pictures`
    leaves them as they are."""
    count, drawn, been = 0, set(), set()

    def reach(resources):
        targets = resources.get('/XObject', {}).values() if isinstance(resources, pikepdf.Dictionary) else []
        for target in targets:
            if not isinstance(target, pikepdf.Stream) or target.objgen in been:
                continue
            been.add(target.objgen)
            if target.get('/Subtype') == '/Image':
                masks = [target.get(key) for key in ('/SMask', '/Mask')]
                drawn.update(each.objgen[0] for each in [target] + masks if isinstance(each, pikepdf.Stream))
            else:
                reach(target.get('/Resources'))

    for obj in pdf.objects:
        procs = []
        if isinstance(obj, pikepdf.Stream):
            form = obj.get('/Subtype') == '/Form' and obj.objgen[0] not in streams
            if form or obj.get('/PatternType') == 1:
                procs = [obj]
        elif isinstance(obj, pikepdf.Dictionary) and obj.get('/Subtype') == '/Type3':
            procs = [proc for proc in obj.get('/CharProcs', {}).values()]
        if procs:
            reach(obj.get('/Resources'))
        for proc in procs:
            try:
                count += bool(pikepdf.parse_content_stream(proc, "Tj TJ ' \" Do BI ID EI"))
            except pikepdf.PdfError:
                count += 1
    if count:
        return [f'{count} patterns, drawn characters or form objects that no page draws directly hold text or '
                f'pictures; this script does not look into them and leaves them as they are'], drawn
    return [], drawn


def saved_before(raw, pdf):
    """Lines for what a program that changed the file left behind in it. A PDF can be saved by adding
    the changes at its end: what was there before stays in the bytes, though no viewer shows it."""
    lines = []
    # A file made for reading over the web ends twice by design.
    saves = len(re.findall(rb'startxref\s+\d+\s+%%EOF', raw)) - bool(pdf.is_linearized)
    if saves > 1:
        lines.append(f'the file was saved {saves} times, each time on top of the last: what an earlier save held '
                     f'is still in its bytes. A cleaning run of this script writes it in one piece')
    reached, todo = set(), [pdf.trailer]
    while todo:
        value = todo.pop()
        if value.is_indirect:
            if value.objgen in reached:
                continue
            reached.add(value.objgen)
        if isinstance(value, pikepdf.Stream):
            value = value.stream_dict
        children = value.values() if isinstance(value, pikepdf.Dictionary) else value
        todo += [child for child in children if isinstance(child, (pikepdf.Dictionary, pikepdf.Stream, pikepdf.Array))]
    spare = sum(isinstance(obj, (pikepdf.Dictionary, pikepdf.Stream)) and obj.objgen not in reached
                and obj.get('/Type') not in ('/XRef', '/ObjStm') for obj in pdf.objects)
    spare -= 2 * bool(pdf.is_linearized)   # such a file has two objects for the viewer that nothing refers to
    if spare > 0:
        lines.append(f'{spare} objects that nothing in the file refers to: a program left them behind. '
                     f'A cleaning run of this script writes the file without them')
    return lines


# ---- the list at the end ----

def hidden_words(data):
    """The words under which taking all the text away changes no pixel, page by page.

    The words are asked for without MuPDF's own clipping, for a wide area around the page and with
    every layer switched on: text that a frame cuts off, that lies outside the page or that is on
    a layer nobody sees is what this list is for.
    """
    lines, total = [], 0
    flags = pymupdf.TEXTFLAGS_WORDS & ~pymupdf.TEXT_CLIP
    doc, bare, lit = pymupdf.open('pdf', data), pymupdf.open('pdf', data), every_layer_on(data)
    for number in range(doc.page_count):
        # The wide area and not the page's own: that one is turned when the page is, the text is not.
        bare[number].add_redact_annot(pymupdf.Rect(WIDE))
        bare[number].apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
        with_text, without_text = (pixels(each, number, CHECK)[0].astype(np.int16) for each in (doc, bare))
        ink = np.abs(with_text - without_text).max(axis=2) > INK
        height, width = ink.shape
        words = []
        turned = doc[number].rotation_matrix   # MuPDF places words on the page as it was before it was turned
        for *box, text, _, _, _ in lit[number].get_text('words', clip=WIDE, flags=flags):
            x0, y0, x1, y1 = pymupdf.Rect(box) * turned
            left, top = max(0, int(x0 * CHECK)), max(0, int(y0 * CHECK))
            right, bottom = min(width, int(np.ceil(x1 * CHECK))), min(height, int(np.ceil(y1 * CHECK)))
            if not (right > left and bottom > top and ink[top:bottom, left:right].any()):
                words.append(text)
        if words:
            total += len(words)
            lines.append(f'page {number + 1}: {len(words)} words not painted: {" ".join(words)}')
    return lines, total


def report(path, accept):
    """Prints what is still in a file without being shown. Returns the status to end with."""
    with open(path, 'rb') as file:
        raw = file.read()
    data = joined(path)
    pdf, doc = pikepdf.open(io.BytesIO(data)), pymupdf.open('pdf', data)
    streams, places, inline, masks, said = follow(pdf)
    words, count = hidden_words(data)
    skipped, aside = unread(pdf, streams)
    left = (words + pictures(doc, pdf, places, inline, masks, aside, repaint=False)[0]
            + sum(beside(pdf, False, said), []) + skipped + saved_before(raw, pikepdf.open(path)))
    print(f'\nStill in {path} without being shown:')
    for line in left:
        print('  ' + line)
    print(f'  {count} words that are not painted on a page, {len(left) - len(words)} other entries')
    print('Properties of the file, which every viewer shows:')
    for key in PROPERTIES:
        if '/Info' in pdf.trailer and key in pdf.docinfo:
            print(f'  {key[1:]}: {strings(pdf.docinfo[key])}')
    links = [note.A.URI for page in pdf.pages for note in page.obj.get('/Annots', [])
             if note.get('/Subtype') == '/Link' and '/URI' in note.get('/A', {})]
    if links:
        print('Links: ' + ', '.join(sorted({str(link) for link in links})))
    if not left:
        return 0
    print('\nRead the list. The script takes out only what it can take out without changing a page, so\n'
          'this stays: white text on white, text that is too small or too faint to leave a mark, text\n'
          'under a see-through layer. The 2026 portfolio has 8 such words, all harmless: a version mark\n'
          'of the drawing program in white on pages 4 and 26, and one number of a drawing on page 6.\n'
          'The flag --accept is for that. A name, an address or a number of a person or a company in\n'
          'the list is not harmless: take it out of the document and export again.')
    if accept:
        print('--accept: the list was read and may stay.')
        return 0
    print('The list is not empty, so the script ends with an error. Run it with --accept once you have read it.')
    return 1


# ---- the whole run ----

def same_pages(source, data, written, restored, lossy, places):
    """Compares every page of the clean copy (`written`, its bytes) with the export. Returns False
    when one changed.

    A repainted picture is stored as libjpeg reads it, and MuPDF, which draws the pages here, reads
    JPEG a little differently. So a page with such a picture is compared twice. With the export in
    which the same pictures are stored again the same way, but not repainted: no pixel may differ.
    And with the export itself: only pixels under those pictures may differ.
    """
    before, after, proof = pymupdf.open(source), pymupdf.open('pdf', written), None
    same, fine = 0, True
    for number in range(before.page_count):
        old, new = pixels(before, number, CHECK)[0], pixels(after, number, CHECK)[0]
        if np.array_equal(old, new):
            same += 1
            continue
        if proof is None:
            proof = pymupdf.open('pdf', data)
            for xref, samples in restored.items():
                store_picture(proof, xref, zlib.compress(samples.tobytes(), 1), '/FlateDecode')
        under = np.zeros(new.shape[:2], dtype=bool)   # the pixels under a repainted picture
        again = under.copy()                          # and under one that is a JPEG again: they may move a little
        for xref in restored:
            for at, matrix in places.get(xref, []):
                if at == number:
                    corners = UNIT @ matrix * CHECK
                    left, top = (max(0, int(value) - 2) for value in corners[:, :2].min(axis=0))
                    right, bottom = (max(0, int(value) + 3) for value in corners[:, :2].max(axis=0))
                    under[top:bottom, left:right] = True
                    again[top:bottom, left:right] |= xref in lossy
        off = np.abs(old.astype(np.int16) - new).max(axis=2)
        wrong = ((pixels(proof, number, CHECK)[0] != new).any(axis=2) & ~again) | ((off > 0) & ~under)
        if wrong.any():
            fine = False
            print(f'page {number + 1}: CHANGED, {int(wrong.sum()):,} pixels are not as in the export')
        else:
            print(f'page {number + 1}: the same, but for how the repainted pictures are read: {int((off > 0).sum()):,} '
                  f'pixels under them differ from the export, by up to {off.max()} levels of 255 '
                  f'({off[off > 0].mean():.1f} on average), and none anywhere else'
                  + ('; this counts a picture that is a JPEG again' if again.any() else ''))
    print(f'{same} of {before.page_count} pages are the same as in the export, pixel for pixel at {CHECK * 72} dpi')
    return fine


def clean(source, target):
    """Writes the clean copy. Returns False, and writes nothing, when a page of it would not look
    like the export."""
    data = joined(source)
    doc = pymupdf.open('pdf', data)     # the copy that is cleaned
    probe = pymupdf.open('pdf', data)   # a copy to paint on
    lit = every_layer_on(data)          # a copy to measure text on, also the text of layers that are off
    export = pymupdf.open(source)       # the export as it is, to compare with
    pdf = pikepdf.open(io.BytesIO(data))
    streams, places, inline, masks, _ = follow(pdf)

    # Blending in CMYK would change the colours the test looks for.
    for holder in [page.xref for page in probe] + [xref for xref, entry in streams.items() if entry[2] == 'form']:
        probe.xref_set_key(holder, 'Group', 'null')
    total = 0
    for xref, (resources, numbers, kind) in streams.items():
        label = pages_of(numbers) if kind == 'page' else f'form object {xref} on {pages_of(numbers)}'
        total += clean_text(doc, probe, lit, export, xref, resources, numbers, label)
    print(f'{total} characters removed')

    left, restored, lossy = pictures(doc, pdf, places, inline, masks, unread(pdf, streams)[1], repaint=True)
    print(f'{len(restored)} pictures repainted')

    tidy = pikepdf.open(io.BytesIO(doc.tobytes(garbage=3, deflate=True)))
    taken = beside(tidy, True)[0]
    print(f'{len(taken)} things beside the pages removed' + (': ' + '; '.join(line.split(':')[0] for line in taken) if taken else ''))
    clean_copy = io.BytesIO()
    tidy.save(clean_copy, deterministic_id=True)   # the same export gives the same file, byte for byte
    # Compared before it is written: a file with a changed page must not lie where the site takes
    # it from, and the file that was there before stays.
    if not same_pages(source, data, clean_copy.getvalue(), restored, lossy, places):
        return False
    with open(f'{target}.part', 'wb') as file:
        file.write(clean_copy.getvalue())
    os.replace(f'{target}.part', target)   # in one step, so that there is never half a file under its name
    print(f'written to {target}')
    return True


if __name__ == '__main__':
    sys.stdout.reconfigure(line_buffering=True)   # a run takes minutes; show each line when it is ready
    arguments = [argument for argument in sys.argv[1:] if argument != '--accept']
    accept = '--accept' in sys.argv[1:]
    if len(arguments) == 2 and arguments[0] == '--check':
        sys.exit(report(arguments[1], accept))
    elif len(arguments) == 2 and not arguments[0].startswith('--'):
        if not clean(*arguments):
            sys.exit(f'A page of the clean copy would not look like the export. Nothing was written to {arguments[1]}.')
        sys.exit(report(arguments[1], accept))
    else:
        sys.exit(__doc__)
