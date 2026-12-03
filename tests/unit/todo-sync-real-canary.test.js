const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

// 真实 CLI 证据（评审 F1）：确认 `loopx todo list` 确实投影 required_write_scopes。
// 本机无 loopx 或该 Goal 不存在时跳过（CI 不安装 loopx），不伪造通过。
test('真实 loopx 2.3.x todo list 投影 required_write_scopes', (t) => {
  const probe = spawnSync('loopx', ['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('loopx CLI 不可用');
    return;
  }
  const r = spawnSync('loopx', ['--format', 'json', 'todo', 'list', '--goal-id', 'todo-sync-write-scope-goal'], { encoding: 'utf8' });
  if (r.status !== 0) {
    t.skip('todo-sync-write-scope-goal 不在本机 registry');
    return;
  }
  let payload;
  try {
    payload = JSON.parse(r.stdout);
  } catch (err) {
    assert.fail(`todo list 返回非 JSON: ${err.message}`);
  }
  const synced = (payload.todos || []).filter((todo) => /\[wf-sync:/.test(String(todo.text || '')));
  assert.ok(synced.length > 0, '应存在 wf-sync 注入的 Todo');
  const projected = synced.find((todo) => Array.isArray(todo.required_write_scopes) && todo.required_write_scopes.length > 0);
  assert.ok(projected, 'todo list 必须投影非空 required_write_scopes');
});
