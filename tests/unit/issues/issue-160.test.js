'use strict';
/**
 * Issue #160 回归：`bin/loopx-flow` 的诊断路径在 bash >= 5.2 下不得因
 * 「变量引用紧跟多字节字符」把后续字符吞进变量名。
 *
 * bash 5.2 起允许标识符包含多字节字符，`$gid）`（U+FF09 全角右括号）会被解析成
 * 变量 `gid）`；在 `set -u` 下未定义即终止整个脚本，把本应输出的
 * `[FAIL-CLOSED]` 诊断变成崩溃并丢失真实退出码语义。修复方式是写 `${gid}`。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../..');
const FLOW = path.join(ROOT, 'bin/loopx-flow');
const SRC = fs.readFileSync(FLOW, 'utf8');

// 变量引用后紧跟非 ASCII 字符：bash >= 5.2 会把它当作变量名的一部分。
const UNSAFE_REF = /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/g;

function usageText() {
  const start = SRC.indexOf("cat << 'USAGETXT'");
  assert.notEqual(start, -1, 'usage heredoc not found');
  const bodyStart = SRC.indexOf('\n', start) + 1;
  const end = SRC.indexOf('\nUSAGETXT', bodyStart);
  assert.notEqual(end, -1, 'usage heredoc terminator not found');
  return SRC.slice(bodyStart, end);
}

function functionBody(name) {
  const start = SRC.indexOf(`${name}() {`);
  assert.notEqual(start, -1, `${name} not found`);
  const end = SRC.indexOf('\n}\n', start);
  assert.notEqual(end, -1, `${name} body end not found`);
  return SRC.slice(start, end);
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// 从真实脚本行里取出 `echo -e "<literal>"` 的字符串字面量，并在 bash -uc（set -u）
// 下执行它本身：证明诊断语句不会再触发 unbound variable 崩溃。
function diagnosticLiteral(anchor) {
  const line = SRC.split('\n').find((l) => l.includes(anchor));
  assert.ok(line, `diagnostic line not found: ${anchor}`);
  const match = line.match(/echo -e "([^"]*)"/);
  assert.ok(match, `echo -e literal not found in: ${line.trim()}`);
  return match[1];
}

function runDiagnostic(anchor, vars) {
  const literal = diagnosticLiteral(anchor);
  const assignments = Object.entries(vars)
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join('; ');
  return spawnSync('bash', ['-uc', `${assignments}\necho -e "${literal}" >&2`], { encoding: 'utf8' });
}

test('#160: bin/loopx-flow 不得出现「变量引用紧跟多字节字符」', () => {
  const hits = [...SRC.matchAll(UNSAFE_REF)].map((m) => m[0]);
  assert.deepEqual(
    hits,
    [],
    `必须写成 \${var} 再跟多字节文本（bash >= 5.2 会吞进变量名）；命中: ${hits.join(', ')}`,
  );
});

test('#160: change-quality verify 失败诊断在 bash set -u 下可读且不崩溃', () => {
  const r = runDiagnostic('change-quality verify 失败（goal=', {
    gid: 'cn-goal',
    verify_out: 'verify boom',
    RED: '',
    NC: '',
  });
  assert.equal(r.status, 0, `诊断语句崩溃: exit=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /goal=cn-goal）/);
  assert.match(r.stderr, /\[FAIL-CLOSED\]/);
});

test('#160: 严格收据未通过诊断在 bash set -u 下可读且不崩溃', () => {
  const r = runDiagnostic('严格收据未通过（ok=', {
    verify_ok: 'false',
    gid: 'cn-goal',
    RED: '',
    NC: '',
  });
  assert.equal(r.status, 0, `诊断语句崩溃: exit=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /goal=cn-goal）。/);
  assert.match(r.stderr, /\[FAIL-CLOSED\]/);
});

test('#160: 旧 PR 未关闭诊断在 bash set -u 下可读且不崩溃', () => {
  const r = runDiagnostic('未关闭 PR #', {
    old_pr: '42',
    RED: '',
    NC: '',
  });
  assert.equal(r.status, 0, `诊断语句崩溃: exit=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /未关闭 PR #42。/);
  assert.match(r.stderr, /\[FAIL-CLOSED\]/);
});

test('#160: merge 帮助入口披露 goal-acceptance 开关与配置项', () => {
  const usage = usageText();
  assert.match(usage, /merge <pr_id> \[feature\][^\n]*--goal-acceptance/, 'merge 用法必须列出 --goal-acceptance');
  assert.match(usage, /--no-goal-acceptance/, 'merge 用法必须列出 --no-goal-acceptance');
  assert.match(usage, /merge_goal_acceptance\.enabled/, 'merge 用法必须说明配置项 merge_goal_acceptance.enabled');
});

test('#160: read_loopx_json 结构契约失配提示不再冒充 schema_version 白名单', () => {
  const body = functionBody('read_loopx_json');
  assert.doesNotMatch(body, /载荷 schema_version 不在白名单/, '提示必须改为结构契约口径');
  assert.match(body, /载荷结构契约失配（consumer=\$\{consumer\}）/, '提示必须带上 consumer 名称');
});
