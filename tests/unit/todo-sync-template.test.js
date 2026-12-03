const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const flow = path.resolve(__dirname, '../../bin/loopx-flow');
const repoRoot = path.resolve(__dirname, '../..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-todo-template-'));
const repo = path.join(sandbox, 'repo');
const bin = path.join(sandbox, 'bin');
const registry = path.join(sandbox, 'registry.json');

fs.mkdirSync(repo, { recursive: true });
fs.mkdirSync(bin);
assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']).status, 0);
assert.equal(spawnSync('git', ['-C', repo, 'config', 'user.name', 'test']).status, 0);
fs.writeFileSync(registry, JSON.stringify({ schema_version: '0.1', goals: [] }));

fs.writeFileSync(path.join(bin, 'loopx'), `#!/usr/bin/env bash
args=("$@")
cmd=""; i=0
while (( i < \${#args[@]} )); do
  case "\${args[i]}" in
    --registry|--format|--runtime-root) i=\$((i+2)) ;;
    *) cmd="\${args[i]}"; break ;;
  esac
done
if [[ "$cmd" == "--version" ]]; then printf 'loopx 2.3.0\\n'; exit 0; fi
if [[ "$cmd" == "bootstrap" ]]; then
  for a in "\${args[@]}"; do
    if [[ "$a" == "--help" ]]; then printf 'usage: loopx bootstrap --goal-id --state-file\\n'; exit 0; fi
  done
  prev=""
  for a in "\${args[@]}"; do
    if [[ "$prev" == "--state-file" ]]; then mkdir -p "$(dirname "$a")"; printf '# state\\n' > "$a"; fi
    prev="$a"
  done
  printf '{"ok":true}\\n'
  exit 0
fi
if [[ "$cmd" == "sync-global" ]]; then printf '{"ok":true}\\n'; exit 0; fi
printf 'unexpected fake loopx: %s\\n' "$*" >&2
exit 1
`, { mode: 0o755 });

after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

test('cmd_feature 模板包含 AC 矩阵 / Scope / Verification / 依赖顺序 / 四列 Story 执行表', () => {
  const r = spawnSync(flow, ['--registry', registry, 'feature', 'demo'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOOPX_TMP_DIR: path.join(sandbox, 'tmp') }
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

  const contract = fs.readFileSync(path.join(repo, 'specs/features/demo/04-contract.md'), 'utf8');
  assert.match(contract, /\| Story ID \| Required Write Scope \| Depends On \| Validation Command \|/);
  assert.match(contract, /AC 矩阵/);
  assert.match(contract, /## 3\. Scope/);
  assert.match(contract, /Verification Plan/);
  assert.match(contract, /Dependency Order/);
  assert.match(contract, /REQ-\*|REQ-[A-Z]/);
  assert.match(contract, /Story-1/);
});

test('AGENTS.md 与 cli-surface 技能提及 todo sync', () => {
  const agents = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  assert.match(agents, /todo sync/);
  assert.match(agents, /阶段 5[^\n]*todo sync/);
  const skill = fs.readFileSync(path.join(repoRoot, 'skills/verification-harness/features/cli-surface.md'), 'utf8');
  assert.match(skill, /todo sync/);
});

test('ADR-0028 不再把 0016 描述为 Reserved', () => {
  const adr = fs.readFileSync(path.join(repoRoot, 'docs/adr/0028-async-review-execution.md'), 'utf8');
  assert.doesNotMatch(adr, /0016[^\n]*索引保留 Reserved/);
  assert.match(adr, /0016[^\n]*Accepted/);
});
