'use strict';
/**
 * Feature: v11-acceptance-tree-doctor — Issue #148 AC-3
 * `doctor` 对「已合入但状态仍非 Accepted / Superseded」的 ADR 输出可见 WARN，
 * 但绝不阻断 doctor 退出码 0。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseAdrStatus, scanAdrStatusDrift } = require('../../lib/workflows/doctor');
const h = require('./helpers/m0-sandbox');
const { createFakeBin } = require('./helpers/fake-adapters');

const PROJECT_ROOT = path.resolve(__dirname, '../..');

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adr-status-drift-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# ADR Index\n');
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

describe('parseAdrStatus：中英文标准与加粗状态字段', () => {
  test('解析加粗中文状态', () => {
    assert.strictEqual(parseAdrStatus('# ADR-0001\n\n- **状态**：Accepted\n- **日期**：2026-01-01\n'), 'Accepted');
    assert.strictEqual(parseAdrStatus('- **状态**：Proposed（机制已落地，待 Gate2 签批）\n'), 'Proposed');
  });

  test('解析英文 Status 与反引号值', () => {
    assert.strictEqual(parseAdrStatus('Status: Superseded by ADR-0019\n'), 'Superseded');
    assert.strictEqual(parseAdrStatus('- **Status**: `Draft`\n'), 'Draft');
  });

  test('缺失状态字段返回 null', () => {
    assert.strictEqual(parseAdrStatus('# ADR-0002\n\n正文没有状态。\n'), null);
  });
});

describe('scanAdrStatusDrift：只扫描 NNNN-*.md 并告警非 Accepted/Superseded', () => {
  test('全部 Accepted / Superseded 时无漂移', () => {
    const dir = fixture({
      '0001-ok.md': '- **状态**：Accepted\n',
      '0002-old.md': '- **状态**：Superseded by [ADR-0003](0003-new.md)\n',
      '0003-en.md': 'Status: Accepted\n',
    });
    try {
      assert.deepStrictEqual(scanAdrStatusDrift(dir), []);
    } finally { cleanup(dir); }
  });

  test('Proposed / Draft / 缺失状态均记为漂移，README.md 被忽略', () => {
    const dir = fixture({
      '0001-ok.md': '- **状态**：Accepted\n',
      '0002-proposed.md': '- **状态**：Proposed\n',
      '0003-draft.md': '- **状态**：Draft（草稿）\n',
      '0004-missing.md': '# ADR-0004\n\n无状态字段。\n',
      'notes.md': '- **状态**：Proposed\n',
    });
    try {
      assert.deepStrictEqual(scanAdrStatusDrift(dir), [
        { file: '0002-proposed.md', status: 'Proposed' },
        { file: '0003-draft.md', status: 'Draft' },
        { file: '0004-missing.md', status: 'missing' },
      ]);
    } finally { cleanup(dir); }
  });

  test('目录不存在时安全返回空集', () => {
    assert.deepStrictEqual(scanAdrStatusDrift(path.join(os.tmpdir(), 'no-such-adr-dir-xyz')), []);
  });
});

describe('真实仓库：ADR 状态零漂移闭环', () => {
  test('scanAdrStatusDrift(docs/adr) 报告 0 条漂移', () => {
    const drift = scanAdrStatusDrift(path.join(PROJECT_ROOT, 'docs', 'adr'));
    assert.deepStrictEqual(
      drift,
      [],
      `真实仓库仍存在 ADR 状态漂移：${drift.map((d) => `${d.file}:${d.status}`).join(', ')}`,
    );
  });
});

describe('doctor 集成：ADR 漂移只 WARN，不阻断退出码', () => {
  test('存在 Proposed ADR 时打印 WARN 且 exit 0', () => {
    const dir = h.makeSandbox('adr-drift-doctor-');
    const adrDir = path.join(dir, 'docs', 'adr');
    try {
      h.mockLoopx(dir, 'if [[ "$*" == *"doctor --format json"* ]]; then echo \'{"checks":[{"id":"installed_required_skills","ok":true,"applicable":false},{"id":"installed_required_skill_routes","ok":true,"applicable":false}]}\'; fi; exit 0');
      fs.mkdirSync(adrDir, { recursive: true });
      fs.writeFileSync(path.join(adrDir, '0001-accepted.md'), '- **状态**：Accepted\n');
      fs.writeFileSync(path.join(adrDir, '0002-drift.md'), '- **状态**：Proposed（待 Gate2 签批）\n');
      fs.writeFileSync(path.join(adrDir, 'README.md'), '# ADR Index\n');

      const r = h.run(dir, ['doctor'], { LOOPX_REGISTRY: '' });
      const out = r.stdout + r.stderr;
      assert.strictEqual(r.status, 0, `ADR 漂移不得阻断 doctor:\n${out}`);
      assert.match(out, /ADR 状态漂移/);
      assert.match(out, /0002-drift\.md: Proposed/);
      assert.doesNotMatch(out, /0001-accepted\.md: Accepted/);
    } finally {
      h.cleanup(dir);
    }
  });
});
