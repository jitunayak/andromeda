#!/usr/bin/python3 -I
"""Keeps the core separate from the addons (tools/components.json).

- Every feature in extension.js belongs to exactly one component.
- The Andromeda edition has every component, and each one's files are in the installed tree.
- An addon only uses other addons it lists under "needs", and never needs AI.
- Core code (features/, and lib/ files the core uses) doesn't gain links to addons, AI or services.
  Links from before the split are listed in tools/component-links.json and may only go away.
usage: tools/check-components.py [--update] [checkout]
"""
import collections, fnmatch, json, pathlib, re, sys
sys.dont_write_bytecode = True
args = [arg for arg in sys.argv[1:] if arg != '--update']
update = '--update' in sys.argv
root = pathlib.Path(args[0]).resolve() if args else pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / 'helper'))
from treehash import tree_files

manifest = json.loads((root / 'tools/components.json').read_text())
components = manifest['components']
errors = []
extension = (root / 'extension.js').read_text()
registry = extension.partition('const FEATURES = [')[2].partition('\n];')[0]
entries = dict(re.findall(r"^    \['([^']+)', \['([^']+)'", registry, re.M))
module = {name: path if path.startswith('addons/') else f'features/{path}' for name, path in entries.items()}

owner = {}
for component, data in components.items():
    for feature in data['features']:
        if feature in owner:
            errors.append(f'{feature} is in both {owner[feature]} and {component}')
        if feature not in entries:
            errors.append(f'{component}: {feature} is not in extension.js')
        owner[feature] = component
errors += [f'{name} has no component' for name in entries if name not in owner]

installed = {path.as_posix() for path in tree_files(root)}
owned = {module[name]: component for name, component in owner.items() if name in module and component != 'core'}
for component, data in components.items():
    for pattern in data.get('files', []):
        matches = fnmatch.filter(installed, pattern)
        if not matches:
            errors.append(f'{component}: nothing installed matches {pattern}')
        owned.update(dict.fromkeys(matches, component))
errors += [f'{path} is outside every component' for path in sorted(installed)
           if path.startswith('addons/') and path not in owned]

kinds = set(manifest['editions']['andromeda'])
for component, data in components.items():
    if data['kind'] not in kinds:
        errors.append(f'Andromeda must include every component, but leaves out {component}')
    errors += [f'{component}: {module[name]} would not be installed' for name in data['features']
               if name in module and module[name] not in installed]
if 'ai' in manifest['editions']['core']:
    errors.append('The core edition must not include AI')

IMPORT = re.compile(r'''(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)['"](\.[^'"\n]+)['"]''', re.M)
LOOKUP = re.compile(r'''(?:_?features\??\.(?:get|has)|featureReady)\(\s*['"]([a-z-]+)['"]''')
def imports(path):
    for spec in IMPORT.findall((root / path).read_text()):
        target = (root / path).parent.joinpath(spec).resolve()
        if target.is_relative_to(root) and target.relative_to(root).as_posix() in installed:
            yield target.relative_to(root).as_posix()
def reach(starts, through):
    seen, queue = set(), list(starts)
    while queue:
        path = queue.pop()
        if path not in seen and path in installed and path.endswith('.js'):
            seen.add(path)
            queue += [target for target in imports(path) if through(target)]
    return seen
# A helper in lib/ that only addons use belongs with them.
core = reach([path for path in installed if path.endswith('.js') and path not in owned and not path.startswith('lib/')],
             lambda path: path not in owned)
# Code that waits for an addon module at startup hangs if that module imports it back.
modules = dict(re.findall(r"^    '([^']+)': '([^']+\.js)'", (root / 'lib/slots.js').read_text(), re.M))
errors += [f'lib/slots.js: {path} would not be installed' for path in modules.values() if path not in installed]
waits = {path: [modules[name] for name in re.findall(r"^(?:const .*?=\s*)?.*await addonModule\('([^']+)'", (root / path).read_text(), re.M)
                if name in modules] for path in installed if path.endswith('.js')}
def needs(start):
    seen, queue = set(), [start]
    while queue:
        path = queue.pop()
        if path not in seen and path in installed:
            seen.add(path)
            queue += [*imports(path), *waits.get(path, [])]
    return seen
errors += [f'{path} waits for {module}, which needs it back: startup would hang'
           for path, names in sorted(waits.items()) for module in names if path in needs(module)]
def with_needs(names):
    seen, queue = set(), list(names)
    while queue:
        name = queue.pop()
        if name not in seen:
            seen.add(name)
            queue += components[name].get('needs', [])
    return seen
for component, data in components.items():
    if component == 'core':
        continue
    allowed = with_needs([component])
    if data['kind'] == 'addon' and any(components[name]['kind'] == 'ai' for name in allowed):
        errors.append(f'{component} must work without AI, so it can\'t need an AI component')
    found = {owned[path] for path in reach([path for path in owned if owned[path] == component], lambda path: True) if path in owned}
    errors += [f'{component} uses {name}: add it to "needs" in tools/components.json, or make it optional (lib/slots.js)'
               for name in sorted(found - allowed)]
links = collections.Counter()
for path in sorted(installed):
    if not path.endswith('.js') or path not in core or not path.startswith(('features/', 'lib/')):
        continue
    text = (root / path).read_text()
    for spec in IMPORT.findall(text):
        target = (root / path).parent.joinpath(spec).resolve()
        if target.is_relative_to(root) and target.relative_to(root).as_posix() in owned:
            links[f'{path} -> {owned[target.relative_to(root).as_posix()]}'] += 1
    for name in LOOKUP.findall(text):
        if owner.get(name, 'core') != 'core':
            links[f'{path} -> {owner[name]}'] += 1

known_file = root / 'tools/component-links.json'
if update and not errors:
    known_file.write_text(json.dumps(dict(sorted(links.items())), indent=2) + '\n')
known = json.loads(known_file.read_text()) if known_file.exists() else {}
for link in sorted(links.keys() | known.keys()):
    if links[link] > known.get(link, 0):
        errors.append(f'new link from the core: {link} ({known.get(link, 0)} known, {links[link]} now). '
                      'Let the addon plug into the core instead.')
    elif links[link] < known[link]:
        errors.append(f'{link} went from {known[link]} to {links[link]}: run tools/check-components.py --update to keep it that way')
if errors:
    print('\n'.join(errors), file=sys.stderr)
    sys.exit(1)
count = collections.Counter(components[component]['kind'] for component in owner.values())
print(f"Components: {len(entries)} features ({count['core']} core, {count['addon']} addon, {count['ai']} AI, "
      f"{count['service']} service); Andromeda has all of them; {sum(links.values())} links left to untangle")
