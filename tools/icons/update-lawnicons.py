#!/usr/bin/env python3
"""Copy the Lawnicons glyphs named in data/themed-icons.json into icons/themed/lawnicons/.

Usage: tools/icons/update-lawnicons.py <lawnicons checkout>
The map is reviewed by hand: names alone mislead (GNOME Weather is not "1Weather").
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
source = Path(sys.argv[1]).resolve()
target = root / 'icons/themed/lawnicons'
data = json.loads((root / 'data/themed-icons.json').read_text())
wanted = sorted({*data['apps'].values(), *data['web'].values()})
missing = [name for name in wanted if not (source / 'svgs' / f'{name}.svg').is_file()]
if missing:
    sys.exit(f'Not in Lawnicons: {", ".join(missing)}')
low = json.dumps(json.loads((source / 'low-quality-icons.json').read_text())['icons'])
for name in wanted:
    if f'"{name}"' in low or f'"{name}.svg"' in low:
        print(f'Marked low quality upstream: {name}')
target.mkdir(parents=True, exist_ok=True)
for old in target.glob('*.svg'):
    old.unlink()
for name in wanted:
    shutil.copyfile(source / 'svgs' / f'{name}.svg', target / f'{name}.svg')
shutil.copyfile(source / 'LICENSE', target / 'LICENSE')
commit = subprocess.check_output(['git', '-C', source, 'rev-parse', 'HEAD'], text=True).strip()
(target / 'SOURCE').write_text(f'https://github.com/LawnchairLauncher/lawnicons {commit}\n')
print(f'{len(wanted)} glyphs from {commit[:9]}')
