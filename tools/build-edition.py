#!/usr/bin/python3 -I
"""Writes one edition of the extension (tools/components.json) to a new folder.

The core edition is the core on its own: the features of other components, their files and the
helpers only they use are left out. Settings, first-run setup and styling aren't trimmed yet.
usage: tools/build-edition.py <edition> <new folder> [--with <component>]...
"""
import argparse, json, pathlib, re, runpy, shutil, sys
sys.dont_write_bytecode = True
parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('edition')
parser.add_argument('output', type=pathlib.Path)
parser.add_argument('--with', dest='extra', action='append', default=[], metavar='component')
options = parser.parse_args()
here = pathlib.Path(__file__).resolve()
root = here.parent.parent
sys.argv = [str(here.with_name('check-components.py')), str(root)]
tree = runpy.run_path(sys.argv[0])  # Exits if the components don't check out.
components, installed, owned, module = (tree[name] for name in ('components', 'installed', 'owned', 'module'))
editions = json.loads((root / 'tools/components.json').read_text())['editions']
if options.edition not in editions:
    sys.exit(f"No such edition: {options.edition}. There are {', '.join(editions)}.")
if unknown := set(options.extra) - components.keys():
    sys.exit(f"No such component: {', '.join(sorted(unknown))}")
if options.edition == 'core' and any(components[name]['kind'] == 'ai' for name in options.extra):
    sys.exit('The core edition has no AI, not even as an addon.')
if options.output.exists():
    sys.exit(f'{options.output} already exists')
included = {name for name, data in components.items() if data['kind'] in editions[options.edition]} | tree['with_needs'](options.extra)

def kept(path):
    return owned.get(path, 'core') in included
starts = [path for path in installed if path.endswith('.js') and not path.startswith('lib/') and kept(path)]
used = tree['reach'](starts, kept)
# Some helpers run as programs of their own, named by path instead of imported.
text = '\n'.join((root / path).read_text() for path in used)
programs = {path for path in installed if path.startswith('lib/') and path.endswith('.js') and path not in used and
            re.search(rf"(?<![\w./]){re.escape(path)}|child\('{re.escape(pathlib.Path(path).name)}'\)|/{re.escape(pathlib.Path(path).name)}`", text)}
everything = tree['reach']([path for path in installed if path.endswith('.js') and not path.startswith('lib/')], lambda path: True)
used |= tree['reach'](programs, kept)
left_out = {path for path in installed if not kept(path) or path in everything - used}
for path in sorted(installed - left_out):
    target = options.output / path
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / path, target)
extension = options.output / 'extension.js'
source = extension.read_text()
for name, component in tree['owner'].items():
    if component not in included:
        source, count = re.subn(rf"^    \['{re.escape(name)}', \['[^\n]*\n", '', source, flags=re.M)
        assert count == 1, name
extension.write_text(source)
broken = sorted(f'{path} needs {target}' for path in used for target in tree['imports'](path) if target in left_out)
if broken:
    sys.exit('Left out but still needed:\n' + '\n'.join(broken))
lines = lambda paths: sum((root / path).read_text().count('\n') for path in paths if path.endswith('.js'))
features = sum(component in included for component in tree['owner'].values())
print(f"{options.edition}: {features} of {len(module)} features, {lines(installed - left_out):,} of {lines(installed):,} "
      f"lines of JavaScript, {len(left_out)} files left out")
