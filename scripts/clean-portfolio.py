"""Takes the text that is not painted on the page out of a PDF.

    python3 scripts/clean-portfolio.py export.pdf public/portfolio/name.pdf   # write a clean copy
    python3 scripts/clean-portfolio.py --check file.pdf                       # only list what is hidden

Needs: pip install pymupdf pikepdf numpy

Why: InDesign keeps the whole of a placed drawing in its export, also the part
outside the frame. The title blocks of the drawings stay in the file that way,
with names, addresses and tax numbers. Nobody sees them on the page, but every
search, every "select all" and every search engine reads them.

How: each piece of text on a page is painted in a colour of its own, twice, with
two different sets of colours. A piece whose colours appear nowhere is cut away
by a frame or covered by a picture, and is removed. Then the page is compared
with the original, pixel by pixel; whatever it needs is put back. So the pages
of the copy look exactly like the pages of the export.

At the end the script lists the words that are still in the file without being
painted (text under a see-through layer, for example). Read that list.
"""
import sys
from decimal import Decimal

import numpy as np
import pikepdf
import pymupdf

PROBE = 3   # pixels per point for the colour test
CHECK = 4   # and for the comparison with the original
INK = 24    # a colour step below this is not ink
SHOW = {'Tj', 'TJ', "'", '"'}
MOVE = {'Tm', 'Td', 'TD', 'T*', 'BT', 'ET'}
COLOUR = {'g', 'rg', 'k', 'sc', 'scn'}


def name_of(instruction):
    return str(instruction.operator)


def instruction(operands, operator):
    return pikepdf.ContentStreamInstruction(operands, pikepdf.Operator(operator))


def first(k):
    return k + 1


def second(k):
    return ((k + 1) * 40503 + 0x654321) & 0xFFFFFF


def components(value):
    # A quarter above the step, so that rounding and cutting off give the same byte.
    parts = [(Decimal((value >> shift) & 255) + Decimal('0.25')) / Decimal(255) for shift in (16, 8, 0)]
    return [round(float(min(Decimal(1), part)), 6) for part in parts]


def tinted(instructions, shows, code):
    """The page with every piece of text in its own colour and nothing see-through."""
    out = []
    stack = [(None, None)]  # the fill colour in force: (colour space, colour)
    number = {index: k for k, index in enumerate(shows)}
    for index, item in enumerate(instructions):
        name = name_of(item)
        if name == 'gs':
            continue  # blending would change the colours we look for
        if name == 'q':
            stack.append(stack[-1])
        elif name == 'Q' and len(stack) > 1:
            stack.pop()
        elif name == 'cs':
            stack[-1] = (item, None)
        elif name in COLOUR:
            stack[-1] = (stack[-1][0] if name in ('sc', 'scn') else None, item)
        if index not in number:
            out.append(item)
            continue
        out.append(instruction(components(code(number[index])), 'rg'))
        out.append(item)
        space, colour = stack[-1]
        out.extend(part for part in (space, colour) if part is not None)
        if space is None and colour is None:
            out.append(instruction([0], 'g'))
    return pikepdf.unparse_content_stream(out)


def render(doc, number, zoom):
    page = doc.reload_page(doc[number])
    return page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False, colorspace=pymupdf.csRGB)


def painted(doc, number, xref, instructions, shows):
    """The pieces of text that put at least one pixel on the page."""
    seen = None
    for code in (first, second):
        table = np.zeros(1 << 24, dtype=np.uint32)
        for k in range(len(shows)):
            table[code(k)] = k + 1
        doc.update_stream(xref, tinted(instructions, shows, code))
        pix = render(doc, number, PROBE)
        rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).astype(np.uint32)
        found = table[(rgb[:, :, 0] << 16) | (rgb[:, :, 1] << 8) | rgb[:, :, 2]]
        # a picture can hold one of our colours by chance, but not the same piece in both sets
        seen = found if seen is None else np.where(seen == found, seen, 0)
    return {int(k) - 1 for k in np.unique(seen) if k}


def removable(instructions, shows, visible):
    """Hidden pieces that no painted piece after them takes its place from."""
    gone = set()
    order = {index: k for k, index in enumerate(shows)}
    kept_after = False
    for index in range(len(instructions) - 1, -1, -1):
        name = name_of(instructions[index])
        if name in MOVE:
            kept_after = False
        elif index in order:
            if order[index] in visible or kept_after:
                kept_after = True
            else:
                gone.add(index)
    return gone


def without(instructions, gone):
    out = []
    for index, item in enumerate(instructions):
        if index not in gone:
            out.append(item)
            continue
        # these two also start a new line, which the text after them counts on
        name = name_of(item)
        if name == "'":
            out.append(instruction([], 'T*'))
        elif name == '"':
            word, char, _ = item.operands
            out.extend([instruction([word], 'Tw'), instruction([char], 'Tc'), instruction([], 'T*')])
    return pikepdf.unparse_content_stream(out)


def needed(gone, changes):
    """The pieces in `gone` that the page does not look the same without."""
    must = set()

    def walk(group):
        if not changes(set(group)):
            return
        if len(group) == 1:
            must.add(group[0])
            return
        half = len(group) // 2
        walk(group[:half])
        walk(group[half:])

    walk(sorted(gone))
    return must


def clean(source, target):
    doc = pymupdf.open(source)     # the copy that is cleaned
    probe = pymupdf.open(source)   # a copy to paint on
    proof = pymupdf.open(source)   # a copy to compare with
    holder = pikepdf.new()
    total = 0
    for number in range(doc.page_count):
        xrefs = doc[number].get_contents()
        if len(xrefs) != 1:
            sys.exit(f'page {number + 1} has {len(xrefs)} content streams; this script expects one')
        xref = xrefs[0]
        data = doc.xref_stream(xref)
        instructions = pikepdf.parse_content_stream(pikepdf.Stream(holder, data))
        shows = [index for index, item in enumerate(instructions) if name_of(item) in SHOW]
        if not shows:
            continue
        order = {index: k for k, index in enumerate(shows)}

        # A page that blends in CMYK would change the colours we look for.
        probe.xref_set_key(probe[number].xref, 'Group', 'null')
        pymupdf.TOOLS.set_aa_level(0)
        visible = painted(probe, number, xref, instructions, shows)
        pymupdf.TOOLS.set_aa_level(8)

        def look(stream):
            proof.update_stream(xref, stream)
            return bytes(render(proof, number, CHECK).samples)

        # The colour test misses text that shows through something laid over it.
        # So the page is compared with the original, and what it needs is put back.
        before = look(data)
        back = 0
        while True:
            gone = removable(instructions, shows, visible)
            if not gone or look(without(instructions, gone)) == before:
                break
            must = needed(gone, lambda some: look(without(instructions, some)) != before)
            if not must:
                sys.exit(f'page {number + 1}: the page changes and no single piece of text explains it')
            back += len(must)
            visible |= {order[index] for index in must}
        print(f'page {number + 1}: {len(shows)} pieces of text, {len(gone)} removed'
              + (f', {back} put back because the page needs them' if back else ''))
        total += len(gone)
        if gone:
            doc.update_stream(xref, without(instructions, gone))
    doc.save(target, garbage=3, deflate=True)
    print(f'{total} pieces of text removed, written to {target}')


def hidden(source):
    """Lists the words under which taking all the text away changes no pixel."""
    doc = pymupdf.open(source)
    total = 0
    for number in range(doc.page_count):
        page = doc[number]
        bare_doc = pymupdf.open()
        bare_doc.insert_pdf(doc, from_page=number, to_page=number)
        bare = bare_doc[0]
        bare.add_redact_annot(bare.rect)
        bare.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
        pictures = []
        for each in (page, bare):
            pix = each.get_pixmap(matrix=pymupdf.Matrix(CHECK, CHECK), alpha=False, colorspace=pymupdf.csRGB)
            pictures.append(np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).astype(np.int16))
        ink = np.abs(pictures[0] - pictures[1]).max(axis=2) > INK
        height, width = ink.shape
        words = []
        for x0, y0, x1, y1, text, *_ in page.get_text('words'):
            left, top = max(0, int(x0 * CHECK)), max(0, int(y0 * CHECK))
            right, bottom = min(width, int(np.ceil(x1 * CHECK))), min(height, int(np.ceil(y1 * CHECK)))
            if not (right > left and bottom > top and ink[top:bottom, left:right].any()):
                words.append(text)
        if words:
            total += len(words)
            print(f'page {number + 1}: {len(words)} words not painted: {" ".join(words)}')
    print(f'{total} words in the file that are not painted on a page')


if __name__ == '__main__':
    arguments = sys.argv[1:]
    if len(arguments) == 2 and arguments[0] == '--check':
        hidden(arguments[1])
    elif len(arguments) == 2:
        clean(*arguments)
        hidden(arguments[1])
    else:
        sys.exit(__doc__)
