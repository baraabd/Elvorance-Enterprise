"""Temporary helper only: reproduce reviewed trees without touching product refs."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path.cwd()
TMP = Path(os.environ['RUNNER_TEMP'])
MAIN = 'e29242988163f8d4efd2a8d3bc426da72c391765'
LATEST = 'eec71e48c7d264de521b98aa845de568518858a1'
PLAN = [
    (25, '5d5a4807ecb7516a4e4b3b8efa77a08177108adb', '8aaed620365103ce521bb301a6eafbcc0ed142cb'),
    (26, '863cce8730fb6330a0db8736f5368092bbdd4f53', 'd53a69c3050e840728b411dd94ae382bc76d1368'),
    (27, '16e73180c9c3d8d5afb599ff273006beb2a16bbe', '28fe6eb2373cfa32ad6caa8ebb1b6918b0a11c44'),
    (28, '5581ea8f1756699c4030b73b33a463f9778d8074', '8f1aa850abc6db239145317b8bfd4dc58bff1ed3'),
    (29, '998f16b40b1f971b264329efdad781d6cada02ff', '8f1135ab09fc1c1d08cab5de44c8d19f05663a72'),
    (31, 'f036802f3b7e5eb645183d18583c04980a3ffb6d', 'bb48b06ea8f9eab85089396df976f73f64e02daf'),
    (32, LATEST, '94cb1e165590e78baa5a833929ff51be01c96719'),
]

def run(root, *args, capture=False, check=True):
    result = subprocess.run(args, cwd=root, text=True, stdout=subprocess.PIPE if capture else None, check=check)
    return result.stdout.strip() if capture else result.returncode

def show(root, ref, path):
    return subprocess.check_output(['git', 'show', ref + ':' + path], cwd=root, text=True)

def read_json(root, ref, path):
    return json.loads(show(root, ref, path))

def save(root, path, value):
    (root / path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')

def semantic_merge(root, special=False):
    path = 'docs/production/semantic-bindings.json'
    a, b = read_json(root, 'HEAD', path), read_json(root, 'MERGE_HEAD', path)
    A = {x['featureId']: x for x in a['bindings']}
    B = {x['featureId']: x for x in b['bindings']}
    base = run(root, 'git', 'merge-base', 'HEAD', 'MERGE_HEAD', capture=True)
    C = {x['featureId']: x for x in read_json(root, base, path)['bindings']}
    if not special:
        for key in list(A):
            if key in C and key not in B:
                assert A[key]['sourceFingerprint'] == C[key]['sourceFingerprint'], key
                del A[key]
    for key, other in B.items():
        if key not in A:
            if special or key not in C:
                A[key] = other
            continue
        row = A[key]
        if special:
            assert row['sourceFingerprint'] == other['sourceFingerprint'], key
            for field in ('backendRouteIds', 'delegateFeatureIds', 'evidencePaths', 'resolves'):
                row[field] = sorted(set(row[field]) | set(other[field]))
            if row['rationale'] != other['rationale']:
                row['rationale'] += ' Reconciled main evidence: ' + other['rationale']
            continue
        baseline = C.get(key, {})
        for field, value in other.items():
            old = baseline.get(field)
            if row.get(field) == old or row.get(field) == value:
                row[field] = value
            elif value == old:
                pass
            elif field in ('backendRouteIds', 'delegateFeatureIds', 'evidencePaths', 'resolves'):
                row[field] = sorted(set(row[field]) | set(value))
            elif field == 'sourceFileSha256':
                pass
            elif field == 'rationale':
                row[field] += ' Reconciled source evidence: ' + value
            else:
                raise ValueError((key, field))
    a['bindings'] = list(A.values())
    a['evidenceFiles'].update(b['evidenceFiles'])
    save(root, path, a)

def rebind(root):
    sources = {}
    for ref in ('HEAD', 'MERGE_HEAD'):
        for feature in read_json(root, ref, 'docs/production/feature-matrix.json')['features']:
            sources[feature['id']] = feature['source']['path']
    path = 'docs/production/semantic-bindings.json'
    doc = json.loads((root / path).read_text())
    for name in doc['evidenceFiles']:
        doc['evidenceFiles'][name] = hashlib.sha256((root / name).read_bytes()).hexdigest()
    for binding in doc['bindings']:
        binding['sourceFileSha256'] = doc['evidenceFiles'][sources[binding['featureId']]]
    # Fingerprints, categories and acceptance decisions are not modified here.
    # The unchanged inventory validator checks every annotation against actual source.
    save(root, path, doc)

def resolve_admin(root):
    p = root / 'apps/admin-web/src/server/operations.ts'
    text = p.read_text()
    pattern = r'^<<<<<<< HEAD\n(.*?)^=======\n(.*?)^>>>>>>> [^\n]*\n'
    blocks = list(re.finditer(pattern, text, re.M | re.S))
    assert len(blocks) == 2, 'Unexpected Admin conflict shape'
    text = text[:blocks[1].start()] + blocks[1].group(2) + text[blocks[1].end():]
    block = list(re.finditer(pattern, text, re.M | re.S))[0]
    text = text[:block.start()] + block.group(1) + text[block.end():]
    text = text.replace("    case 'serviceRequests':\n", "    case 'service-requests':\n    case 'serviceRequests':\n")
    p.write_text(text)
    p = root / 'apps/admin-web/src/server/workspace.ts'
    text = p.read_text()
    start, end = text.index('const displayNames:'), text.index('\n};', text.index('const displayNames:'))
    lines, seen = [], set()
    for line in text[start:end].splitlines():
        match = re.match(r'  (\w+):', line)
        if match and match[1] in seen:
            continue
        if match:
            seen.add(match[1])
        lines.append(line)
    text = text[:start] + '\n'.join(lines) + text[end:]
    text = text.replace('    for (const [screen, title] of Object.entries(screenTitles)) {\n', "    for (const [screen, title] of Object.entries(screenTitles)) {\n      // Keep the published hyphenated route as an alias, not a second menu entry.\n      if (screen === 'service-requests') continue;\n")
    text = text.replace("      if (screen === route.screen) item.setAttribute('aria-current', 'page');", "      if (screen === route.screen || (screen === 'serviceRequests' && route.screen === 'service-requests'))\n        item.setAttribute('aria-current', 'page');")
    p.write_text(text)
    path = 'docs/sprints/sprint-05/acceptance-matrix.json'
    ours, theirs = read_json(root, 'HEAD', path), read_json(root, 'MERGE_HEAD', path)
    base = read_json(root, PLAN[0][1], path)
    old = {x['route']: x for x in base['serverRoutes']}
    incoming = {x['route']: x for x in theirs['serverRoutes']}
    for row in ours['serverRoutes']:
        route = row['route']
        other = incoming.pop(route, None)
        if not other:
            continue
        for key, value in other.items():
            before = old.get(route, {}).get(key)
            if row.get(key) == before or row.get(key) == value:
                row[key] = value
            elif value != before and key in ('implemented', 'api', 'localEvidence'):
                row[key] = str(row[key]) + ' ' + str(value)
        if route == '#/admin/reports':
            row['gaps'] = other['gaps']
    ours['serverRoutes'].extend(incoming.values())
    for key in ('reconciledFrom', 'reconciliationDate'):
        if key in theirs:
            ours[key] = theirs[key]
    save(root, path, ours)
    p = root / 'tests/admin/release-gaps.test.ts'
    p.write_text(p.read_text() + """

test('integration: both published service-request routes preserve the same versioned review contract', () => {
  const row = entity('request-1', { status: 'submitted' });
  assert.equal(Reflect.get(paths, 'service-requests'), Reflect.get(paths, 'serviceRequests'));
  assert.equal(parseRoute('#/admin/serviceRequests/request-1').screen, 'serviceRequests');
  assert.equal(parseRoute('#/admin/service-requests/request-1').screen, 'service-requests');
  assert.deepEqual(recordOperations('service-requests', row), recordOperations('serviceRequests', row));
});
""")

def dependency_pins(root):
    package = json.loads((root / 'package.json').read_text())
    package['overrides'] = read_json(root, LATEST, 'package.json')['overrides']
    save(root, 'package.json', package)
    lock = json.loads((root / 'package-lock.json').read_text())
    latest = read_json(root, LATEST, 'package-lock.json')
    for name in ('node_modules/cross-spawn', 'node_modules/tar'):
        lock['packages'][name] = latest['packages'][name]
    for name in ('@isaacs/fs-minipass', 'chownr', 'minizlib', 'yallist'):
        key = 'node_modules/' + name
        assert not [p for p, item in lock['packages'].items() if p != key and name in item.get('dependencies', {})]
        del lock['packages'][key]
    save(root, 'package-lock.json', lock)

def package_merge(root, latest=False):
    a, b = read_json(root, 'HEAD', 'package.json'), read_json(root, 'MERGE_HEAD', 'package.json')
    for key, value in b.items():
        if key not in a:
            a[key] = value
        elif isinstance(value, dict):
            for name, item in value.items():
                assert name not in a[key] or a[key][name] == item, (key, name)
                a[key][name] = item
        else:
            assert a[key] == value, key
    if latest:
        a['dependencies']['@aws-sdk/client-s3'] = '3.1183.0'
        lock = read_json(root, 'HEAD', 'package-lock.json')
        lock['packages']['']['dependencies'] = a['dependencies']
        save(root, 'package-lock.json', lock)
    save(root, 'package.json', a)

assert os.environ.get('GITHUB_REF') == 'refs/heads/repair/pr-stack-20261202'
assert run(ROOT, 'git', 'rev-parse', 'origin/main', capture=True) == MAIN
run(ROOT, 'git', 'config', 'user.name', 'Elvorance Integration')
run(ROOT, 'git', 'config', 'user.email', 'integration@localhost.invalid')
manifest = []
parent = MAIN
for number, original, expected_tree in PLAN:
    root = TMP / ('verified-pr-' + str(number))
    run(ROOT, 'git', 'worktree', 'add', '--detach', str(root), original)
    status = run(root, 'git', 'merge', '--no-ff', '--no-commit', parent, check=False)
    assert status in (0, 1), ('merge', number, status)
    if number == 25:
        dependency_pins(root)
    else:
        if number == 26:
            resolve_admin(root)
        if number in (31, 32):
            package_merge(root, latest=number == 32)
        semantic_merge(root, special=number == 26)
    run(root, 'npm', 'ci', '--no-audit', '--fund=false')
    formatting = ['docs/production/semantic-bindings.json', 'package.json', 'package-lock.json']
    if number == 26:
        formatting += ['apps/admin-web/src/server/operations.ts', 'apps/admin-web/src/server/workspace.ts', 'tests/admin/release-gaps.test.ts', 'docs/sprints/sprint-05/acceptance-matrix.json']
    run(root, str(root / 'node_modules/.bin/prettier'), '--write', *formatting)
    if number != 25:
        rebind(root)
        run(root, str(root / 'node_modules/.bin/prettier'), '--write', 'docs/production/semantic-bindings.json')
    run(root, 'node', 'tooling/production/inventory.mts', '--write')
    run(root, 'node', 'tooling/qa/sprint09-matrix.mts', '--write')
    run(root, 'npm', 'run', 'check:types')
    run(root, 'npm', 'run', 'check:boundaries')
    run(root, 'npm', 'run', 'check:format')
    run(root, 'git', 'add', '-A')
    run(root, 'git', 'diff', '--cached', '--check')
    actual_tree = run(root, 'git', 'write-tree', capture=True)
    assert actual_tree == expected_tree, ('SOURCE_TREE_MISMATCH', number, actual_tree, expected_tree)
    assert not run(root, 'git', 'diff', '--cached', '--name-only', original, '--', '.github/workflows', 'docs/production/quality-baseline.json', 'docs/production/debt-baseline.json', capture=True)
    run(root, 'git', 'commit', '-m', 'fix(integration): reconcile PR #' + str(number) + ' with reviewed main and preceding stack')
    parent = run(root, 'git', 'rev-parse', 'HEAD', capture=True)
    manifest.append({'pr': number, 'original': original, 'sha': parent, 'tree': actual_tree})
    (TMP / 'repair-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
# Full local verification of the final integrated tree; unchanged remote mandatory lanes follow on the PRs.
run(root, 'npm', 'run', 'verify')
run(root, 'git', 'restore', 'tests/design-parity/artifacts/latest-results.json')
run(root, 'npm', 'audit', '--audit-level=high')
assert not run(root, 'git', 'status', '--porcelain', capture=True)
(TMP / 'repair-verified').write_text('Exact trees reproduced; local verification and live dependency audit passed.\n')
