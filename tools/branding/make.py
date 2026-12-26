#!/usr/bin/env python3
"""Builds the README and GitHub artwork in docs/branding from the Spiral logo.

Run from the repository root: python3 -I tools/branding/make.py
Text is converted to outlines (Adwaita Sans), so the SVGs look the same without the font.
"""
from shutil import copyfile
from xml.etree import ElementTree
from pathlib import Path

import cairo
import gi

gi.require_version('Pango', '1.0')
gi.require_version('PangoCairo', '1.0')
gi.require_version('Rsvg', '2.0')
from gi.repository import Pango, PangoCairo, Rsvg  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'docs' / 'branding'
SPACE = '#06070d'
TITLE = '#f3f5fb'
TAGLINE = '#a3aecb'
FAINT = '#6f7a99'


def tile(mark, cx, cy, size, corner):
    x = cx - size // 2
    y = cy - size // 2
    inset = size * 0.11
    scale = size * 0.78 / 512
    return (f'<rect x="{x}" y="{y}" width="{size}" height="{size}" rx="{corner}" fill="#3186ff"/>'
            f'<path fill="#ffffff" transform="translate({x + inset:g} {y + inset:g}) scale({scale})" '
            f'd="{mark}"/>')


def text_path(text, weight, px, x, baseline, color, spacing=0.0):
    """Outlines text with Pango; x is the left edge, baseline the text baseline."""
    surface = cairo.RecordingSurface(cairo.CONTENT_COLOR_ALPHA, None)
    cr = cairo.Context(surface)
    options = cairo.FontOptions()
    options.set_hint_style(cairo.HINT_STYLE_NONE)
    options.set_hint_metrics(cairo.HINT_METRICS_OFF)
    context = PangoCairo.create_context(cr)
    PangoCairo.context_set_font_options(context, options)
    layout = Pango.Layout.new(context)
    description = Pango.FontDescription.from_string(f'Adwaita Sans {weight}')
    description.set_absolute_size(px * Pango.SCALE)
    layout.set_font_description(description)
    if spacing:
        attributes = Pango.AttrList()
        attributes.insert(Pango.attr_letter_spacing_new(round(spacing * px * Pango.SCALE)))
        layout.set_attributes(attributes)
    layout.set_text(text, -1)
    cr.move_to(x, baseline - layout.get_baseline() / Pango.SCALE)
    PangoCairo.layout_path(cr, layout)
    commands = []
    for kind, points in cr.copy_path():
        values = ' '.join(f'{value:.2f}' for value in points)
        commands.append({cairo.PATH_MOVE_TO: 'M', cairo.PATH_LINE_TO: 'L',
                         cairo.PATH_CURVE_TO: 'C', cairo.PATH_CLOSE_PATH: 'Z'}[kind] + values)
    return f'<path fill="{color}" d="{"".join(commands)}"/>'


def svg(width, height, body, label):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}" role="img" aria-label="{label}">'
            f'<title>{label}</title>{body}</svg>\n')


def card(width, height, corner):
    return f'<rect width="{width}" height="{height}" rx="{corner}" fill="{SPACE}"/>'


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    copyfile(ROOT / 'icons' / 'andromeda-logo.svg', OUT / 'logo.svg')
    mark = ElementTree.parse(ROOT / 'tools' / 'branding' / 'mark.svg').find('{*}path').attrib['d']

    tagline = 'An Android-style desktop for GNOME'
    detail = 'with colors taken from your wallpaper'

    banner = (card(1280, 400, 28) + tile(mark, 250, 200, 240, 55) +
              text_path('Andromeda', 'Semi-Bold', 104, 470, 205, TITLE, -0.01) +
              text_path(tagline, 'Regular', 34, 474, 265, TAGLINE) +
              text_path(detail, 'Regular', 34, 474, 310, TAGLINE))
    (OUT / 'banner.svg').write_text(svg(1280, 400, banner, f'Andromeda: {tagline}, {detail}'))

    social = (card(1280, 640, 0) + tile(mark, 320, 320, 300, 69) +
              text_path('Andromeda', 'Semi-Bold', 112, 560, 300, TITLE, -0.01) +
              text_path(tagline, 'Regular', 36, 564, 368, TAGLINE) +
              text_path(detail, 'Regular', 36, 564, 416, TAGLINE) +
              text_path('GNOME Shell extension', 'Medium', 26, 564, 500, FAINT))
    social_svg = svg(1280, 640, social, f'Andromeda: {tagline}')
    (OUT / 'social-preview.svg').write_text(social_svg)

    handle = Rsvg.Handle.new_from_data(social_svg.encode())
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1280, 640)
    viewport = Rsvg.Rectangle()
    viewport.x, viewport.y, viewport.width, viewport.height = 0, 0, 1280, 640
    handle.render_document(cairo.Context(surface), viewport)
    surface.write_to_png(str(OUT / 'social-preview.png'))


if __name__ == '__main__':
    main()
