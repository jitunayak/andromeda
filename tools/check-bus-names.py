#!/usr/bin/env python3
"""Fail when code takes a bus name outside lib/ownedName.js without being listed here.

Everything on the connection that owns a name can be reached by a Flatpak app that may talk to the name, so a
name must not sit on the connection Shell shares. Use OwnedName, or list the file with the reason.
usage: tools/check-bus-names.py [root]
"""
import re
import sys
from pathlib import Path

ALLOWED = {
    'lib/ownedName.js': 'the helper: a connection per name',
    'addons/stash/tote.js': 'Stash has its own connection (spec 87)',
    'lib/accentPortal.js': 'only xdg-desktop-portal calls it, from outside any sandbox',
    'lib/phoneDrives.js': 'only our Files extension calls it, from outside any sandbox',
    'addons/system-care/appUninstall.js': 'only our Files extension calls it, from outside any sandbox',
}
# Whole folders that never run in Shell.
SKIP = {'tools', 'docs', 'connect', 'node_modules', 'wt', '.git', 'browser'}
OWN = re.compile(r'''\b(?:bus_)?own_name(?:_on_connection|_with_closures|_on_connection_with_closures)?\b|['"]RequestName['"]''')


def main(root):
    found = {}
    for path in sorted(root.rglob('*.js')):
        name = path.relative_to(root).as_posix()
        if name.split('/')[0] in SKIP:
            continue
        for number, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
            if OWN.search(line) and not line.lstrip().startswith(('//', '*')):
                found.setdefault(name, []).append(number)
    errors = [f'{name}:{lines[0]}: takes a bus name; use OwnedName from lib/ownedName.js'
              for name, lines in found.items() if name not in ALLOWED]
    errors += [f'{name}: listed in tools/check-bus-names.py but takes no bus name' for name in ALLOWED if name not in found]
    print('\n'.join(errors), file=sys.stderr, end='\n' if errors else '')
    return bool(errors)


if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent))
