#!/usr/bin/env python3
"""Render docs/system-design.md into docs/system-design.docx.

The Markdown is the source of truth; the Word file is the submission artifact the
assessment asks for. This is an authoring tool, not part of the app: it needs Python
3.10+ and python-docx (`pip install python-docx`), and it is deliberately not wired
into npm or CI.

It understands the subset of Markdown this document uses: ATX headings, paragraphs
wrapped across lines, bullet and numbered lists, pipe tables (with alignment rows),
images, horizontal rules, block quotes, and inline bold / italic / code / links.

Usage:
    python docs/tools/build-docx.py [--md docs/system-design.md] [--out docs/system-design.docx]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

INK = RGBColor(0x10, 0x18, 0x28)
MUTED = RGBColor(0x47, 0x54, 0x67)
ACCENT = RGBColor(0x1D, 0x4E, 0xD8)
BODY_FONT = "Segoe UI"
MONO_FONT = "Consolas"
CONTENT_WIDTH_CM = 17.0

INLINE = re.compile(
    r"(?P<bold>\*\*(?P<boldtext>[^*]+)\*\*)"
    r"|(?P<link>\[(?P<linklabel>[^\]]+)\]\((?P<linktarget>[^)]+)\))"
    r"|(?P<code>`(?P<codetext>[^`]+)`)"
    r"|(?P<italic>(?<![*\w])\*(?P<italictext>[^*\n]+)\*(?!\*))"
)

HEADING = re.compile(r"^(#{2,4})\s+(.*)$")
IMAGE = re.compile(r"^!\[(?P<alt>[^\]]*)\]\((?P<target>[^)]+)\)$")
BULLET = re.compile(r"^[-*]\s+(.*)$")
NUMBERED = re.compile(r"^(\d+)\.\s+(.*)$")


# ---------------------------------------------------------------- document setup


def new_document() -> Document:
    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.0)
    section.right_margin = Cm(2.0)

    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = INK
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.15
    normal.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    return doc


# ---------------------------------------------------------------- inline formatting


def style_run(run, size, color, bold=False, italic=False):
    run.font.name = BODY_FONT
    run.font.size = Pt(size)
    run.font.color.rgb = color
    if bold:
        run.bold = True
    if italic:
        run.italic = True


def add_runs(paragraph, text: str, *, size: float = 10.5, color: RGBColor = INK, depth: int = 0) -> None:
    pos = 0
    for match in INLINE.finditer(text):
        if match.start() > pos:
            style_run(paragraph.add_run(text[pos : match.start()]), size, color)
        if match.group("bold"):
            inner = match.group("boldtext")
            if depth < 2 and INLINE.search(inner):
                add_runs(paragraph, inner, size=size, color=color, depth=depth + 1)
            else:
                style_run(paragraph.add_run(inner), size, color, bold=True)
        elif match.group("code"):
            run = paragraph.add_run(match.group("codetext"))
            style_run(run, size - 0.5, color)
            run.font.name = MONO_FONT
        elif match.group("link"):
            label = match.group("linklabel")
            target = match.group("linktarget")
            mono = label.startswith("`") and label.endswith("`")
            run = paragraph.add_run(label.strip("`"))
            style_run(run, size - (0.5 if mono else 0), color if mono else ACCENT)
            run.font.underline = True if not mono else None
            if mono:
                run.font.name = MONO_FONT
            if not target.startswith("http") and label.strip("`") != target:
                style_run(paragraph.add_run(f" ({target})"), size, MUTED)
        elif match.group("italic"):
            inner = match.group("italictext")
            if depth < 2 and INLINE.search(inner):
                add_runs(paragraph, inner, size=size, color=color, depth=depth + 1)
            else:
                style_run(paragraph.add_run(inner), size, color, italic=True)
        pos = match.end()
    if pos < len(text):
        style_run(paragraph.add_run(text[pos:]), size, color)


# ---------------------------------------------------------------- block helpers


def shade(cell, hex_fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tc_pr.append(shd)


def add_rule(doc: Document) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_after = Pt(2)
    border = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "D8DDE5")
    border.append(bottom)
    paragraph._p.get_or_add_pPr().append(border)


def add_table(doc: Document, rows: list[list[str]]) -> None:
    if not rows:
        return
    columns = max(len(row) for row in rows)
    table = doc.add_table(rows=0, cols=columns)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    has_header = any(cell.strip() for cell in rows[0])

    for index, row in enumerate(rows):
        cells = table.add_row().cells
        is_header = has_header and index == 0
        for column in range(columns):
            text = row[column] if column < len(row) else ""
            cell = cells[column]
            cell.text = ""
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(2)
            paragraph.paragraph_format.line_spacing = 1.0
            add_runs(paragraph, text, size=9)
            if is_header or (not has_header and column == 0):
                for run in paragraph.runs:
                    run.bold = True
            if is_header:
                shade(cell, "EEF0F4")

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(4)


def read_paragraph(lines: list[str], start: int) -> tuple[str, int]:
    """Join a wrapped paragraph (or list item continuation) into one string."""
    parts = [lines[start].strip()]
    index = start + 1
    while index < len(lines):
        candidate = lines[index]
        stripped = candidate.strip()
        if not stripped:
            break
        if stripped.startswith(("#", "|", ">", "---")) or IMAGE.match(stripped):
            break
        if BULLET.match(stripped) or NUMBERED.match(stripped):
            break
        parts.append(stripped)
        index += 1
    return " ".join(parts), index


# ---------------------------------------------------------------- build


def build(md_path: Path, out_path: Path) -> None:
    lines = md_path.read_text(encoding="utf-8").splitlines()
    doc = new_document()

    index = 0
    number_in_list = 0

    while index < len(lines):
        stripped = lines[index].strip()

        if not stripped:
            number_in_list = 0
            index += 1
            continue

        if index == 0 and stripped.startswith("# "):
            title = doc.add_paragraph()
            title.paragraph_format.space_before = Pt(0)
            title.paragraph_format.space_after = Pt(2)
            style_run(title.add_run(stripped[2:]), 24, INK, bold=True)
            index += 1
            continue

        if stripped.startswith("**Appfuxion take-home"):
            intro = doc.add_paragraph()
            intro.paragraph_format.space_after = Pt(8)
            add_runs(intro, stripped, size=10.5, color=MUTED)
            index += 1
            continue

        if stripped == "---":
            add_rule(doc)
            index += 1
            continue

        heading = HEADING.match(stripped)
        if heading:
            level = min(len(heading.group(1)) - 1, 3)
            paragraph = doc.add_heading(level=level)
            paragraph.paragraph_format.space_before = Pt(14 if level == 1 else 10)
            paragraph.paragraph_format.space_after = Pt(4)
            paragraph.paragraph_format.keep_with_next = True
            style_run(
                paragraph.add_run(heading.group(2)),
                {1: 16, 2: 12.5, 3: 11}[level],
                ACCENT if level == 1 else INK,
                bold=True,
            )
            index += 1
            continue

        image = IMAGE.match(stripped)
        if image:
            target = image.group("target")
            image_path = (md_path.parent / target).resolve()
            if image_path.exists():
                doc.add_picture(str(image_path), width=Cm(CONTENT_WIDTH_CM))
                doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
                caption = doc.add_paragraph()
                caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
                caption.paragraph_format.space_after = Pt(10)
                add_runs(caption, image.group("alt") or target, size=8.5, color=MUTED)
            else:
                missing = doc.add_paragraph()
                add_runs(missing, f"[missing image: {target}]", size=9, color=MUTED)
            index += 1
            continue

        if stripped.startswith("|"):
            rows: list[list[str]] = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                cells = [cell.strip() for cell in lines[index].strip().strip("|").split("|")]
                index += 1
                if all(re.fullmatch(r":?-{2,}:?", cell) for cell in cells if cell):
                    continue
                rows.append(cells)
            add_table(doc, rows)
            continue

        bullet = BULLET.match(stripped)
        if bullet:
            body, index = read_paragraph(lines, index)
            body = body[len(bullet.group(0)) - len(bullet.group(1)) :]
            paragraph = doc.add_paragraph(style="List Bullet")
            paragraph.paragraph_format.space_after = Pt(3)
            add_runs(paragraph, body.strip())
            continue

        numbered = NUMBERED.match(stripped)
        if numbered:
            body, index = read_paragraph(lines, index)
            body = body[len(numbered.group(0)) - len(numbered.group(2)) :].strip()
            number_in_list += 1
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.space_after = Pt(3)
            paragraph.paragraph_format.left_indent = Cm(0.75)
            paragraph.paragraph_format.first_line_indent = Cm(-0.75)
            style_run(paragraph.add_run(f"{number_in_list}. "), 10.5, INK, bold=True)
            add_runs(paragraph, body)
            continue

        if stripped.startswith(">"):
            body, index = read_paragraph(lines, index)
            paragraph = doc.add_paragraph()
            paragraph.paragraph_format.left_indent = Cm(0.5)
            add_runs(paragraph, body.lstrip("> ").strip(), color=MUTED)
            continue

        body, index = read_paragraph(lines, index)
        paragraph = doc.add_paragraph()
        add_runs(paragraph, body)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    doc.core_properties.title = "System design — Appfuxion Notify (Part 5)"
    doc.core_properties.author = "Meor Idlan Shafiq"
    doc.core_properties.subject = (
        "Multi-tenant notification platform: scaling, reliability, data strategy, observability, security"
    )
    doc.save(out_path)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--md", default="docs/system-design.md")
    parser.add_argument("--out", default="docs/system-design.docx")
    args = parser.parse_args()

    md_path = Path(args.md)
    if not md_path.exists():
        print(f"missing source: {md_path}", file=sys.stderr)
        return 1

    out_path = Path(args.out)
    build(md_path, out_path)
    print(f"wrote {out_path} from {md_path} ({out_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
