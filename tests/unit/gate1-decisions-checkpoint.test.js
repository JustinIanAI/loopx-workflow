'use strict';
/**
 * Gate1 决策落款不再是「自己的输出」前置条件。
 *
 * 事故形态（可直接从旧实现读出）：`grep` 全仓只有一个写入者——`cmd_approve` 在人工授权
 * 通过后写 `- **Status**: APPROVED BY HUMAN (...)`；而同一命令开头又要求该标记**已存在**。
 * 新胶囊默认 `status: PROPOSED`，于是：
 *   ① approve 永远进不去（要求自己的输出）；
 *   ② 连 `--prepare`（零写入、只打印签名模板）也被这道前置挡住，
 *      异步场景下人类拿不到模板。
 * 注：Issue #75/#85 与本缺陷的因果关系未经核实，本注释不作因果断言。
 *
 * 修复后：Gate1 只要求决策文件存在；APPROVED 落款仍由**人工授权通过后**写入，
 * 授权渠道（gate=1 评论 / TTY）与 `--yes` 拒绝规则一字未改。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers/m0-sandbox');

const FEATURE = 'gate1-decisions';
const PROPOSED = '# Decisions\n\n- **Status**: PROPOSED\n\n- D1: 沿用现有命令形状\n';

function approveLoopxMock(dir) {
  h.mockLoopx(dir, `args="$*"
if [[ "$args" == *"configure-goal"* ]]; then exit 0; fi
if [[ "$args" == *"register-agent"* ]]; then exit 0; fi
if [[ "$args" == *"todo add"* ]]; then echo '{"todo_id":"todo_dec","schema_version":"loopx_coordination_todo_create_result_v0"}'; exit 0; fi
if [[ "$args" == *"todo complete"* ]]; then echo '{"schema_version":"loopx_coordination_todo_terminal_lifecycle_result_v0"}'; exit 0; fi
if [[ "$args" == *"sync-global"* ]]; then exit 0; fi
exit 0
`);
}

function decisionsPath(dir) {
  return path.join(dir, 'specs', 'features', FEATURE, '01-decisions.md');
}

function proposedCapsule(prefix) {
  const dir = h.makeSandbox(prefix);
  h.writeConfig(dir, 'independent');
  const capsule = h.writeCapsule(dir, FEATURE, { decisions: PROPOSED });
  const published = h.publishSpecPackage(dir, FEATURE);
  return { dir, capsule, published };
}

test('01-decisions 为 PROPOSED → approve 仍可通过，并在授权后落款 APPROVED BY HUMAN', () => {
  const dir = h.makeSandbox('gate1-decisions-proposed-');
  try {
    const capsule = h.writeCapsule(dir, FEATURE, { decisions: PROPOSED });
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, FEATURE);
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /Gate1 发布前置通过/);

    const decisions = fs.readFileSync(decisionsPath(dir), 'utf8');
    assert.match(decisions, /- \*\*Status\*\*: APPROVED BY HUMAN \(/, '必须由授权通过后的命令写入落款');
    assert.doesNotMatch(decisions, /PROPOSED/, '原 PROPOSED 行应被落款替换');
  } finally { h.cleanup(dir); }
});

// 「待批准」不是「否决」（#109 复审第 12 轮 P1）：脚手架与仓内真实胶囊都写
// `DRAFT (Pending Human Approval)` / `PROPOSED (Pending Contract Approval)`，
// 把 pending 当否决会让每个新胶囊在 approve 第一步就被拒，死锁换个文本继续存在。
for (const [label, status] of [
  ['脚手架默认 DRAFT (Pending Human Approval)', 'DRAFT (Pending Human Approval)'],
  ['真实胶囊 PROPOSED (Pending Contract Approval)', 'PROPOSED (Pending Contract Approval)'],
]) {
  test(`01-decisions ${label} → 不算否决，approve 可推进并落款`, () => {
    const dir = h.makeSandbox(`gate1-decisions-pending-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-`);
    try {
      const decisions = `# Decisions\n\n- **Status**: ${status}\n\n- D1: 沿用现有命令形状\n`;
      const capsule = h.writeCapsule(dir, FEATURE, { decisions });
      h.writeConfig(dir, 'independent');
      h.publishSpecPackage(dir, FEATURE);
      approveLoopxMock(dir);
      h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

      const r = h.run(dir, ['approve', 'contract', FEATURE]);
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);
      assert.doesNotMatch(r.stderr + r.stdout, /否决\/挂起/, '「待批准」不得被描述为否决');
      const written = fs.readFileSync(decisionsPath(dir), 'utf8');
      assert.match(written, /- \*\*Status\*\*: APPROVED BY HUMAN \(/, '授权通过后必须写入落款');
      assert.doesNotMatch(written, /Pending/, '原待批准状态应被落款替换');
    } finally { h.cleanup(dir); }
  });
}

// #109 复审 P2：前置放宽后，frontmatter 胶囊第一次能走到落款写入；
// 把 `- **Status**:` 贴在 `---` 之前会写坏 YAML，落款必须在块内替换/新增 `status:`。
for (const [label, decisions, expect] of [
  [
    '已有 status 键',
    '---\nstatus: PROPOSED\ntitle: Decisions\n---\n\n# Decisions\n\n- D1: 沿用现有命令形状\n',
    /^---\nstatus: APPROVED BY HUMAN \([^\n]*\)\ntitle: Decisions\n---\n/,
  ],
  [
    '无 status 键',
    '---\ntitle: Decisions\n---\n\n# Decisions\n\n- D1: 沿用现有命令形状\n',
    /^---\nstatus: APPROVED BY HUMAN \([^\n]*\)\ntitle: Decisions\n---\n/,
  ],
  [
    '空 frontmatter',
    '---\n---\n\n# Decisions\n\n- D1: 沿用现有命令形状\n',
    /^---\nstatus: APPROVED BY HUMAN \([^\n]*\)\n---\n/,
  ],
]) {
  test(`frontmatter 胶囊落款（${label}）→ 写入块内且 YAML 结构完整`, () => {
    const dir = h.makeSandbox(`gate1-fm-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-`);
    try {
      const capsule = h.writeCapsule(dir, FEATURE, { decisions });
      h.writeConfig(dir, 'independent');
      h.publishSpecPackage(dir, FEATURE);
      approveLoopxMock(dir);
      h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

      const r = h.run(dir, ['approve', 'contract', FEATURE]);
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);

      const written = fs.readFileSync(decisionsPath(dir), 'utf8');
      assert.match(written, expect, '落款必须写在 frontmatter 块内，且不得破坏闭合 ---');
      assert.doesNotMatch(written, /^- \*\*Status\*\*:/m, 'frontmatter 胶囊不得用项目符号前置落款');
      assert.doesNotMatch(written, /status: PROPOSED/, '原 status 值应被落款替换');
    } finally { h.cleanup(dir); }
  });
}

// #109 复审 P3：frontmatter status 与项目符号状态共存时，两处都必须换成新落款，
// 否则同一文件会留下一个陈旧状态值，gate 可能读到旧值。
test('frontmatter 与项目符号双载体 → 两处落款一致', () => {
  const dir = h.makeSandbox('gate1-dual-carrier-');
  try {
    const decisions = '---\nstatus: PROPOSED\n---\n\n# Decisions\n\n- **Status**: PROPOSED\n\n- D1: 双载体\n';
    const capsule = h.writeCapsule(dir, FEATURE, { decisions });
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, FEATURE);
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);

    const written = fs.readFileSync(decisionsPath(dir), 'utf8');
    assert.match(written, /^---\nstatus: APPROVED BY HUMAN \(/);
    assert.match(written, /^- \*\*Status\*\*: APPROVED BY HUMAN \(/m);
    assert.doesNotMatch(written, /PROPOSED/, '双载体都不得保留旧状态');
  } finally { h.cleanup(dir); }
});

// #109 复审 P0：落款器只替换字面 `- **Status**:` 时，其他载体各自留下旧 PROPOSED，
// 与新落款并存（同一文件两种状态）。落款必须覆盖解析器认识的整个载体集合。
for (const [label, decisions, stale] of [
  ['无项目符号 **Status**', '# Decisions\n\n**Status**: PROPOSED\n\n- D1: 无项目符号载体\n', /\*\*Status\*\*: PROPOSED/],
  ['星号项目符号', '# Decisions\n\n* **Status**: PROPOSED\n\n- D1: 星号载体\n', /\*\*Status\*\*: PROPOSED/],
  ['方案状态全角冒号', '# Decisions\n\n- **方案状态**：PROPOSED\n\n- D1: 中文载体\n', /方案状态.*PROPOSED/],
  ['引用块状态载体', '# Decisions\n\n> **状态**：PROPOSED\n\n- D1: 引用块载体\n', /\*\*状态\*\*：PROPOSED/],
]) {
  test(`落款覆盖全部载体（${label}）→ 不残留旧状态`, () => {
    const dir = h.makeSandbox(`gate1-carrier-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-`);
    try {
      const capsule = h.writeCapsule(dir, FEATURE, { decisions });
      h.writeConfig(dir, 'independent');
      h.publishSpecPackage(dir, FEATURE);
      approveLoopxMock(dir);
      h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

      const r = h.run(dir, ['approve', 'contract', FEATURE]);
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);
      const written = fs.readFileSync(decisionsPath(dir), 'utf8');
      assert.doesNotMatch(written, stale, '旧载体的 PROPOSED 必须被新落款覆盖');
      assert.match(written, /- \*\*Status\*\*: APPROVED BY HUMAN \(/);
    } finally { h.cleanup(dir); }
  });
}

// #109 复审 P2：frontmatter 判定必须锚定首行；正文里的成对 `---` 分隔线不是 YAML 块，
// 否则落款会被塞进正文中间、甚至吞掉一段内容。
test('正文中的 --- 分隔线不被当成 frontmatter → 落款仍写在文件首行', () => {
  const dir = h.makeSandbox('gate1-body-rule-');
  try {
    const decisions = '# Decisions\n\n---\n\n- D1: 正文分隔线上方\n\n---\n\n- D2: 正文分隔线下方\n';
    const capsule = h.writeCapsule(dir, FEATURE, { decisions });
    h.writeConfig(dir, 'independent');
    h.publishSpecPackage(dir, FEATURE);
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const written = fs.readFileSync(decisionsPath(dir), 'utf8');
    assert.match(written, /^- \*\*Status\*\*: APPROVED BY HUMAN \(/, '落款必须在首行');
    assert.match(written, /- D1: 正文分隔线上方/, '正文内容不得被 frontmatter 解析吞掉');
    assert.match(written, /- D2: 正文分隔线下方/);
  } finally { h.cleanup(dir); }
});

test('PROPOSED 决策下 --prepare 能打印签名模板，且零写入', () => {
  const { dir, capsule } = proposedCapsule('gate1-decisions-prepare-');
  try {
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

    const r = h.run(dir, ['approve', 'contract', FEATURE, '--prepare']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`<!-- loopx-flow:gate1-authorization:${FEATURE}@`));
    assert.match(r.stdout, /gate=1;mode=independent/);

    const decisions = fs.readFileSync(decisionsPath(dir), 'utf8');
    assert.strictEqual(decisions, PROPOSED, '--prepare 必须零写入，不得改动决策文件');
  } finally { h.cleanup(dir); }
});

// 收紧谓词（#109 评审 P1）：放行「文件存在」会把人类显式否决的 REJECTED 一起盖成 APPROVED。
// 三种既有写法都必须被识别：frontmatter `status:`、`- **Status**:`、`- **方案状态**：`。
// 白名单口径（#109 复审 P1）：中文否决值与未知状态同样阻断，黑名单会漏掉它们。
const NEGATIVE_DECISIONS = [
  ['项目符号 REJECTED', '# Decisions\n\n- **Status**: REJECTED\n\n- D1: 否决\n'],
  ['frontmatter REJECTED', '---\nstatus: REJECTED\n---\n\n# Decisions\n\n- D1: 否决\n'],
  ['方案状态 DEFERRED', '# Decisions\n\n- **方案状态**：DEFERRED\n\n- D1: 挂起\n'],
  ['方案状态 中文否决', '# Decisions\n\n- **方案状态**：已否决（D3 被人类驳回）\n\n- D1: 否决\n'],
  ['frontmatter 未知状态', '---\nstatus: FROZEN\n---\n\n# Decisions\n\n- D1: 未知状态不得放行\n'],
  ['Status 值内含全角冒号的否决', '# Decisions\n\n- **Status**: 已否决（人类驳回：D3 超范围）\n\n- D1: 否决\n'],
  // ADR 通用载体 `- **状态**：` / `- **决策状态**：` 必须同样被识别，否则中文否决会 fail-open（#109 复审）。
  ['状态 中文否决', '# Decisions\n\n- **状态**：已否决\n\n- D1: 否决\n'],
  ['决策状态 未知', '# Decisions\n\n- **决策状态**：FROZEN\n\n- D1: 未知状态\n'],
  // 无项目符号的加粗状态行也是合法载体；漏识别会让 approve 直接落款覆盖否决（#109 复审 P3）。
  ['无项目符号 REJECTED', '# Decisions\n\n**Status**: REJECTED\n\n- D1: 否决\n'],
  // 中文白名单必须有结尾锚点：`草案（已否决）` 不能靠前缀放行（#109 复审 P3）。
  ['中文草案带否决注释', '# Decisions\n\n- **Status**: 草案（已否决）\n\n- D1: 否决\n'],
  // 引用块是常见载体：`> **方案状态**：已否决` 必须被识别为否决（#109 复审 P2）。
  ['引用块载体否决', '# Decisions\n\n> **方案状态**：已否决（人类驳回）\n\n- D1: 否决\n'],
  // 未列举载体（表格）不能静默放行：零个可识别状态行必须 fail-closed，禁止落款覆盖否决。
  ['表格载体无状态行', '# Decisions\n\n| 状态 | REJECTED |\n| --- | --- |\n\n- D1: 否决\n'],
  // 混合载体（#109 复审 P1）：一行可识别 PROPOSED 不能掩护另一行未识别的 REJECTED。
  ['表格 REJECTED 与 PROPOSED 并存', '# Decisions\n\n- **Status**: PROPOSED\n\n| 状态 | REJECTED |\n| --- | --- |\n\n- D1: 混合载体\n'],
  ['标题载体否决与 PROPOSED 并存', '# Decisions\n\n- **Status**: PROPOSED\n\n### 状态：已否决\n\n- D1: 混合载体\n'],
  ['加号载体 REJECTED 与 PROPOSED 并存', '# Decisions\n\n- **Status**: PROPOSED\n\n+ **Status**: REJECTED\n\n- D1: 混合载体\n'],
  // 白名单分支的括注同样可能是否决：只看前缀会把 `PROPOSED (rejected)` 判成未否决，
  // approve 随即覆盖人类否决（#109 复审第 11 轮）。
  ['proposed 括注否决', '# Decisions\n\n- **Status**: PROPOSED (rejected)\n\n- D1: 否决\n'],
  ['draft 括注中文否决', '# Decisions\n\n- **Status**: DRAFT (已否决)\n\n- D1: 否决\n'],
];

for (const [label, decisions] of NEGATIVE_DECISIONS) {
  test(`01-decisions ${label} → fail-closed，不覆盖人类否决`, () => {
    const dir = h.makeSandbox(`gate1-decisions-${label.replace(/[^a-z]+/gi, '-').toLowerCase()}-`);
    try {
      const capsule = h.writeCapsule(dir, FEATURE, { decisions });
      h.writeConfig(dir, 'independent');
      h.publishSpecPackage(dir, FEATURE);
      approveLoopxMock(dir);
      h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

      const r = h.run(dir, ['approve', 'contract', FEATURE]);
      assert.strictEqual(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr + r.stdout, /不得进入 Gate1 批准/);
      assert.strictEqual(
        fs.readFileSync(decisionsPath(dir), 'utf8'), decisions,
        '否决/挂起状态不得被改写',
      );
      assert.doesNotMatch(
        fs.readFileSync(capsule.contractPath, 'utf8'), /FROZEN & APPROVED/,
        '否决状态下不得冻结契约',
      );
    } finally { h.cleanup(dir); }
  });
}

// #109 评审：`approve` 与 `gate verify decisions` 必须共用同一份状态解析，否则同一文件两套口径。
const GATE_CASES = [
  ['frontmatter APPROVED', '---\nstatus: APPROVED\n---\n\n# Decisions\n', true],
  ['frontmatter APPROVED BY HUMAN', '---\nstatus: APPROVED BY HUMAN (tester@2026-11-28)\n---\n\n# Decisions\n', true],
  // 存量胶囊 hard-guard 的真实写法：反引号包裹且内嵌 `Status:` 标签，白名单必须先剥装饰再判定。
  ['方案状态 反引号内嵌标签', '# Decisions\n\n- **方案状态**：`Status: APPROVED BY HUMAN`\n', true],
  ['项目符号 DISAPPROVED', '# Decisions\n\n- **Status**: DISAPPROVED\n', false],
  ['方案状态 中文否决', '# Decisions\n\n- **Status**: APPROVED BY HUMAN (tester@2026-11-28)\n- **方案状态**：已否决\n', false],
  ['frontmatter 未知状态', '---\nstatus: FROZEN\n---\n\n# Decisions\n', false],
  // 半角标签 + 值内含全角冒号：必须按最先出现的冒号切分，否则残值 `通过）` 落不到白名单、
  // 合法批准会被误判为否决（#109 复审 minor）。
  ['Status 值内含全角冒号', '# Decisions\n\n- **Status**: APPROVED（人工复核：通过）\n', true],
  ['状态 APPROVED', '# Decisions\n\n- **状态**：APPROVED\n', true],
  // 有保留的批准不得被前缀放行（否则落款会把「待复核」升级成 APPROVED BY HUMAN）。
  ['approved 保留语', '---\nstatus: APPROVED FOR REVIEW\n---\n\n# Decisions\n', false],
  // 值级判定（#109 复审 P0）：整行 grep APPROVED 子串会把下列非批准值判成批准。
  ['proposed 含 APPROVED 括注', '---\nstatus: PROPOSED (previously APPROVED)\n---\n\n# Decisions\n', false],
  ['approved 括注待法律复核', '---\nstatus: APPROVED (pending legal)\n---\n\n# Decisions\n', false],
  ['approved 已被取代', '- **Status**: APPROVED (superseded)\n', false],
  // 带修订要求的括注不得被当作批准（#109 复审 P1）。
  ['approved 待修订', '- **Status**: APPROVED (needs revision)\n', false],
  // 保留语检查只作用于非落款形态的括注：`(operator@timestamp)` 是命令自己的落款，
  // 操作者账号里含 pending 之类的词不得被误杀（#109 复审）。
  ['落款形态操作者含保留词（真实时间戳）', '- **Status**: APPROVED BY HUMAN (pending@2026-11-28 10:00:00)\n', true],
  ['落款形态操作者含 legal（真实时间戳）', '- **Status**: APPROVED BY HUMAN (legal@2026-11-29 14:04:51)\n', true],
  ['无时间戳的伪落款不算 stamp', '- **Status**: APPROVED BY HUMAN (pending@2026-11-28)\n', false],
  // 一致性（#109 复审第 11 轮）：同一文件多个状态值必须**全部**是批准，
  // 否则一个 approved 就能掩护另一个 proposed/保留值。
  ['APPROVED 与 PROPOSED 并存', '# Decisions\n\n- **Status**: APPROVED\n- **方案状态**: PROPOSED\n', false],
  ['保留括注与 approved 并存', '# Decisions\n\n- **Status**: APPROVED (pending legal)\n- **状态**：APPROVED\n', false],
  // 相反方向：多载体都为批准时仍须放行，不能把一致性检查做成全面拒绝。
  ['双载体均 APPROVED', '- **Status**: APPROVED BY HUMAN (tester@2026-11-28)\n- **方案状态**: APPROVED\n', true],
];

for (const [label, decisions, expectPass] of GATE_CASES) {
  test(`gate verify decisions 与 approve 共用解析: ${label}`, () => {
    const dir = h.makeSandbox(`gate1-gate-${label.replace(/[^a-z]+/gi, '-').toLowerCase()}-`);
    try {
      h.writeCapsule(dir, FEATURE, { decisions });
      const r = h.run(dir, ['gate', 'verify', 'decisions', FEATURE]);
      assert.strictEqual(r.status, expectPass ? 0 : 1, r.stdout + r.stderr);
      assert.match(r.stdout + r.stderr, expectPass ? /GATE PASS/ : /GATE FAIL/);
    } finally { h.cleanup(dir); }
  });
}

test('决策文件缺失 → 仍然 fail-closed，不写批准标记', () => {
  const dir = h.makeSandbox('gate1-decisions-missing-');
  try {
    h.writeConfig(dir, 'independent');
    const capsule = h.writeCapsule(dir, FEATURE, { decisions: PROPOSED });
    fs.rmSync(decisionsPath(dir), { force: true });
    h.publishSpecPackage(dir, FEATURE);
    approveLoopxMock(dir);
    h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

    const r = h.run(dir, ['approve', 'contract', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /未找到 01-decisions\.md/);
    assert.doesNotMatch(
      fs.readFileSync(capsule.contractPath, 'utf8'),
      /FROZEN & APPROVED/,
    );
  } finally { h.cleanup(dir); }
});

// #109 复审 P2：gate verify decisions 必须与 approve 同口径（否决优先），
// 且 APPROVED 判定大小写无关（历史胶囊可能写 status: approved）。
test('gate verify decisions: 同时含 APPROVED 与 REJECTED → GATE FAIL', () => {
  const dir = h.makeSandbox('gate1-gate-mixed-');
  try {
    const decisions = '# Decisions\n\n- **Status**: APPROVED BY HUMAN (tester@2026-11-28)\n- **方案状态**：REJECTED\n';
    h.writeCapsule(dir, FEATURE, { decisions });
    const r = h.run(dir, ['gate', 'verify', 'decisions', FEATURE]);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /GATE FAIL[\s\S]*否决\/挂起/);
  } finally { h.cleanup(dir); }
});

test('gate verify decisions: 小写 status: approved 仍判通过（大小写无关）', () => {
  const dir = h.makeSandbox('gate1-gate-lower-');
  try {
    h.writeCapsule(dir, FEATURE, { decisions: '---\nstatus: approved\n---\n\n# Decisions\n' });
    const r = h.run(dir, ['gate', 'verify', 'decisions', FEATURE]);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /GATE PASS/);
  } finally { h.cleanup(dir); }
});

// #109 复审 P2：「可审阅」必须是机器义务，而不是文档措辞。
for (const [label, decisions] of [
  ['0 字节', ''],
  ['只有标题', '# Decisions\n\n## 1. 背景\n'],
  // frontmatter 是元数据，不是正文：只有 status/title 的文件同样不可审阅（#109 复审）。
  ['只有 frontmatter', '---\nstatus: PROPOSED\ntitle: Decisions\n---\n'],
]) {
  test(`01-decisions ${label} → approve fail-closed，不冻结契约`, () => {
    const dir = h.makeSandbox(`gate1-empty-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-`);
    try {
      const capsule = h.writeCapsule(dir, FEATURE, { decisions: decisions || PROPOSED });
      // writeCapsule 对空串会回落到默认决策，这里显式写回目标形态。
      fs.writeFileSync(decisionsPath(dir), decisions, 'utf8');
      h.writeConfig(dir, 'independent');
      h.publishSpecPackage(dir, FEATURE);
      approveLoopxMock(dir);
      h.ghGate1Mock(dir, { feature: FEATURE, sha: h.lockedShaFile(capsule.contractPath) });

      const r = h.run(dir, ['approve', 'contract', FEATURE]);
      assert.strictEqual(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr + r.stdout, /没有可审阅正文/);
      assert.doesNotMatch(fs.readFileSync(capsule.contractPath, 'utf8'), /FROZEN & APPROVED/);
    } finally { h.cleanup(dir); }
  });
}
