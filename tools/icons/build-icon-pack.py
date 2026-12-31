#!/usr/bin/env python3
"""Build the themed icon pack that Andromeda downloads when Themed icons is turned on (spec 19 Rev 19).

Usage: tools/icons/build-icon-pack.py <revision> <out dir> <lawnicons> <morewaita> <simple-icons.json> [appstream.xml]
Writes index.json and pack-<revision>.json. Review them with tools/icon-pack-sheet.js, then upload both to the
themed-icons-1 GitHub release, the pack first. Input files are read as data only.
"""
import hashlib
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SVG = '{http://www.w3.org/2000/svg}'
SHAPES = {'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'}
DROPPED = {'defs', 'title', 'desc', 'metadata', 'style', 'namedview'}
GEOMETRY = {'viewBox', 'width', 'height', 'd', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2', 'points', 'transform'}
PAINT = {'fill', 'stroke', 'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'stroke-width', 'stroke-linecap',
         'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'display', 'visibility'}
EFFECTS = {'clip-path', 'mask', 'filter'}
VALUE = re.compile(r'^[A-Za-z0-9 #.,()%+\-\n\r\t]*$')
MAX_ICON = 32 * 1024


class Unsupported(Exception):
    pass


def clean(path):
    """Return the icon as plain shapes, or raise when that would change how it looks."""
    try:
        source = ET.parse(path).getroot()
    except ET.ParseError as error:
        raise Unsupported('XML') from error
    classes = any(node.tag == f'{SVG}style' and '.' in (node.text or '') for node in source.iter())

    def convert(node):
        name = node.tag.removeprefix(SVG) if isinstance(node.tag, str) else ''
        if name.rpartition('}')[2] in DROPPED or not node.tag.startswith(SVG):
            return None
        if name not in SHAPES:
            raise Unsupported(name)
        if classes and node.get('class'):
            raise Unsupported('style classes')
        style = dict(part.split(':', 1) for part in node.get('style', '').split(';') if ':' in part)
        values = {**{key: value for key, value in node.attrib.items() if key in GEOMETRY | PAINT | EFFECTS},
                  **{key.strip(): value.replace('!important', '').strip() for key, value in style.items()
                     if key.strip() in PAINT | EFFECTS}}
        result = ET.Element(name)
        for key, value in values.items():
            if key in EFFECTS:
                if value != 'none':
                    raise Unsupported(key)
                continue
            if key in ('fill', 'stroke') and value != 'none':
                if 'url' in value:
                    raise Unsupported('gradient')
                # Only the alpha channel is used, so every paint is black.
                value = '#000'
            if not VALUE.match(value):
                raise Unsupported(f'{key} value')
            result.set(key, re.sub(r'\s+', ' ', value))
        for child in node:
            converted = convert(child) if isinstance(child.tag, str) else None
            if converted is not None and (converted.tag != 'g' or len(converted)):
                result.append(converted)
        return result

    svg = convert(source)
    if svg is None or not len(svg):
        raise Unsupported('empty')
    # First, because the Shell's check (safeGlyph in lib/themedIconPack.js) expects this exact form.
    svg.attrib = {'xmlns': 'http://www.w3.org/2000/svg', **svg.attrib}
    text = ET.tostring(svg, encoding='unicode')
    if len(text) > MAX_ICON:
        raise Unsupported('size')
    return text


def slug(name):
    return re.sub(r'^-+|-+$', '', re.sub(r'[^a-z0-9]+', '-', name.lower()))


def commit(checkout):
    return subprocess.check_output(['git', '-C', checkout, 'rev-parse', 'HEAD'], text=True).strip()


def main():
    revision, out, lawnicons, morewaita, simple = int(sys.argv[1]), *map(Path, sys.argv[2:6])
    appstream = Path(sys.argv[6]) if len(sys.argv) > 6 else None
    reviewed = json.loads((ROOT / 'data/themed-icons.json').read_text())
    if revision < reviewed['revision']:
        sys.exit(f'The revision must be at least {reviewed["revision"]}')
    review = json.loads((ROOT / 'tools/icons/icon-pack-review.json').read_text())
    icons, skipped, cache = {}, {}, {}

    def add(name, path, solid):
        if name not in cache:
            try:
                icons[name] = {'svg': clean(path), 'solid': solid}
                cache[name] = True
            except Unsupported as error:
                skipped[name] = str(error)
                cache[name] = False
        return cache[name]

    # Icons the user already chose win: our drawings and traces stay in the extension and are not replaced.
    bundled = ROOT / 'icons/themed'
    ours = {path.name.removesuffix('-symbolic.svg').lower() for path in bundled.glob('*-symbolic.svg')}
    kept = ours | set(reviewed['traced']) | set(reviewed['solid']) | set(review['skip_apps'])
    apps = {}
    for key, glyph in reviewed['apps'].items():
        if key not in kept and add(f'lawnicons-{glyph}', lawnicons / 'svgs' / f'{glyph}.svg', False):
            apps[key] = f'lawnicons-{glyph}'
    for link in sorted((morewaita / 'symbolic/apps').glob('*-symbolic.svg')):
        key, target = link.name.removesuffix('-symbolic.svg').lower(), link.resolve()
        if key in kept or key in apps or not target.is_file() or not re.fullmatch(r'[a-z0-9][a-z0-9._+-]*', key):
            continue
        name = 'morewaita-' + slug(target.name.removesuffix('-symbolic.svg'))
        if add(name, target, True):
            apps[key] = name

    # Lawnicons lists thousands of phone apps. A name counts only when Simple Icons also knows it as a brand.
    low = json.dumps(json.loads((lawnicons / 'low-quality-icons.json').read_text())['icons'])
    brands = json.loads(simple.read_text())
    brands = {slug(entry['title']) for entry in (brands if isinstance(brands, list) else brands['icons'])}
    names = {}
    pattern = re.compile(r'component="[^"]*" drawable="([^"]+)" name="([^"]*)"')
    for drawable, title in pattern.findall((lawnicons / 'app/assets/appfilter.xml').read_text()):
        key = slug(title)
        if key in brands and key not in review['skip_names'] and f'"{drawable}"' not in low and f'"{drawable}.svg"' not in low:
            names.setdefault(key, drawable)
    ours_web = {re.sub('^google-', '', key) for key in ours} | ours
    web = {}
    for key, glyph in {**names, **reviewed['web']}.items():
        if key not in ours_web and add(f'lawnicons-{glyph}', lawnicons / 'svgs' / f'{glyph}.svg', False):
            web[key] = f'lawnicons-{glyph}'
    if appstream:
        for _, node in ET.iterparse(appstream):
            if node.tag != 'component':
                continue
            key = (node.findtext('id') or '').removesuffix('.desktop').lower()
            title = next((item.text for item in node.findall('name') if len(item.attrib) == 0), '') or ''
            glyph = names.get(slug(title))
            if node.get('type') in ('desktop', 'desktop-application') and glyph and key not in kept and key not in apps \
                    and re.fullmatch(r'[a-z0-9][a-z0-9._+-]*', key) and add(f'lawnicons-{glyph}', lawnicons / 'svgs' / f'{glyph}.svg', False):
                apps[key] = f'lawnicons-{glyph}'
            node.clear()

    # Apps no source lists, reviewed by hand: each uses the icon of an app that is already in the pack.
    for key, other in review['apps'].items():
        if key in kept or key in apps:
            sys.exit(f'{key} already has an icon; remove it from icon-pack-review.json')
        apps[key] = apps[other]

    used = {*apps.values(), *web.values()}
    notice = (
        'Themed app icons for Andromeda.\n\n'
        f'Names starting with lawnicons-: https://github.com/LawnchairLauncher/lawnicons {commit(lawnicons)}\n'
        'Copyright the Lawnchair team and Lawnicons contributors. Apache-2.0, text below.\n\n'
        f'Names starting with morewaita-: https://github.com/somepaulo/MoreWaita {commit(morewaita)}\n'
        'Copyright the MoreWaita contributors. GPL-3.0, text below.\n\n'
        'Changes: colors, metadata and editor data were removed. The shapes are unchanged.\n'
        'The logos these icons depict are trademarks of their owners.\n\n'
        + (lawnicons / 'LICENSE').read_text() + '\n\n' + (ROOT / 'LICENSE').read_text())
    pack = json.dumps({'format': 1, 'revision': revision, 'apps': dict(sorted(apps.items())), 'web': dict(sorted(web.items())),
                       'icons': {name: icons[name] for name in sorted(used)}, 'notice': notice},
                      ensure_ascii=True, separators=(',', ':')).encode()
    out.mkdir(parents=True, exist_ok=True)
    (out / f'pack-{revision}.json').write_bytes(pack)
    (out / 'index.json').write_text(json.dumps({'format': 1, 'revision': revision, 'size': len(pack),
                                                'sha256': hashlib.sha256(pack).hexdigest()}) + '\n')
    reasons = {}
    for reason in skipped.values():
        reasons[reason] = reasons.get(reason, 0) + 1
    print(f'{len(used)} icons, {len(apps)} app ids, {len(web)} web apps, {len(pack)} bytes; skipped {len(skipped)}: {reasons}')


main()
