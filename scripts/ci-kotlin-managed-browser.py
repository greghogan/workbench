import json
import os
from pathlib import Path

manager = os.environ['WORKBENCH_PROBE_MANAGER']
name = 'examples/languages/kotlin/gradle'
root = Path(name)
file = Path('workbench/profiles.toml')
content = file.read_text()
start = content.index(f'registry = "ghcr.io/greghogan/workbench/development-{manager}"')
end = content.index('\n[[development.profiles]]', start)
files = [str(root / value) for value in json.loads((root / 'managed-check-inputs.json').read_text())['source_hashes']]
files.append(str(root / 'managed-check-inputs.json'))
if manager == 'nix':
    files += ['.devcontainer/nix/image.nix', 'flake.nix', 'flake.lock', 'browser.nix']
    files += [str(root / item) for item in ('flake.nix', 'flake.lock', 'check-inputs.nix')]
else:
    files += [str(root / item) for item in ('manifest.scm', 'check-inputs.scm')]
    files += ['.devcontainer/guix/environments.scm', '.devcontainer/guix/image.json',
              '.devcontainer/guix/image.scm', 'channels.scm', 'browser.scm', '.tool-versions',
              'scripts/native-assets.json']
verify = [
    '/bin/sh', '-ec',
    'set -e; distribution=$1; shift; node "$distribution/bin/workbench.mjs" project add .; exec node "$distribution/bin/workbench.mjs" check "$@"',
    'kotlin-managed-browser', '{workbench}', '--path', name, '--environment', manager, '--no-cache',
    '--check', f'kotlin@{name}: WebAssembly in Chromium',
]
lines = [
    f'registry = "ghcr.io/greghogan/workbench/development-{manager}"',
    'paths = ' + json.dumps([name]),
    'inputs = ' + json.dumps(sorted(set(files))),
    'prepare = ' + json.dumps(['node', '{workbench}/scripts/prepare-managed-development.mjs', manager, '{image}']),
    'verify = ' + json.dumps(verify),
]
file.write_text(content[:start] + '\n'.join(lines) + '\n' + content[end:])
