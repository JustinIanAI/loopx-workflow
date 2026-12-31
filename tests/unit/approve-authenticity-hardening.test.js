'use strict';
/**
 * V1.1.2 KR1：防伪造 Approve 分层验证（先红后绿）。
 *
 * 覆盖 5 类真实绕过漏洞 + 1 类 ADR-0021 patch_id 复审继承：
 *   1. Round 1 REQUEST_CHANGES / 无 verdict COMMENTED → fail-closed；
 *   2. 无条件 review-summary 短路 / 伪造未闭环 P0–P2 → fail-closed；
 *   3. --reports-file 离线注入线上不存在的 head / 篡改 verdict → 拒绝发布；
 *   4. 同 head 多评论取最早、正文与 findings JSON 冲突 → fail-closed；
 *   5. gate2_rebind=patch_id 纯零改动继承旧 head APPROVE；暗改内容 → fail-closed。
 *
 * 设计约束（ADR-0034）：这些反事实全部是 L1-Quick 纯离线单测，不触网。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { FlowContext } = require('../../lib/workflows/runtime');
const auth = require('../../lib/workflows/auth-gate');
const review = require('../../lib/workflows/review');
const rg = require('../../lib/review-governance');
const vf = require('../../lib/review/verify-fixes');

const PR = 1;
const HEAD = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const CONTRACT_SHA = 'a'.repeat(64);
const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };

// ---------------------------------------------------------------- fixtures

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

function initRawRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v112-auth-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'v112@example.com']);
  git(dir, ['config', 'user.name', 'v112']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  return dir;
}

function initRepo(extraConfig = {}) {
  const dir = initRawRepo();
  writeConfig(dir, extraConfig);
  return dir;
}

function writeConfig(dir, extra = {}) {
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: RISK,
    ...extra,
  }, null, 2) + '\n');
}

function makeCtx(dir, {
  head = HEAD,
  comments = [],
  reviews = [],
  files = [{ path: 'lib/x.js' }],
  issueComments,
  pullReviews = [],
  login = 'owner',
  author = 'pr-author',
  contractSha = CONTRACT_SHA,
} = {}) {
  const snap = {
    ok: true,
    pr: {
      number: PR,
      state: 'OPEN',
      isDraft: false,
      headRefOid: head,
      headRefName: 'feature/demo',
      baseRefName: 'main',
      reviewDecision: '',
      body: '',
      author: { login: author },
      files,
      comments,
      reviews,
    },
  };
  const gh = {
    getRepo: () => ({ ok: true, repo: 'owner/repo' }),
    getViewer: () => ({ ok: true, login }),
    getPrSnapshot: () => snap,
    getIssueComments: () => ({ ok: true, comments: issueComments === undefined ? comments : issueComments }),
    getPullReviews: () => ({ ok: true, reviews: pullReviews }),
    getCommitCheckRuns: () => ({ ok: true, runs: [] }),
    commentPr: () => ({ ok: true }),
  };
  const ctx = new FlowContext({
    cwd: dir,
    env: { ...process.env },
    stdout: () => {},
    stderr: () => {},
    gh,
  });
  ctx.contractShaOverride = contractSha;
  return ctx;
}

let seq = 0;
function row(login, body, at = '') {
  seq += 1;
  return { id: `c${seq}`, author: { login }, createdAt: at || `2026-12-0${Math.min(9, seq)}T00:00:00Z`, body };
}

function reviewComment({
  pr = PR, head = HEAD, author = 'owner', verdict = 'APPROVE',
  findings = undefined, at = '',
} = {}) {
  let body = `<!-- loopx-flow:review:${pr}@${head} -->\n\n## 审查结论\n\nEnglish verdict: ${verdict}\n`;
  if (findings) {
    body += `\n${rg.buildFindingsMarker({ pr: Number(pr), head, verdict, findings })}`;
  }
  return row(author, body, at);
}

function summaryComment({
  pr = PR, head = HEAD, author = 'owner', gate2 = '可进入 Gate2 人工授权',
  blockers = 0, refs = [], at = '',
} = {}) {
  const referenced = refs.length ? refs : [head];
  const table = referenced.map((h, i) => `| ${i + 1} | \`${h.slice(0, 10)}\` | APPROVE | 0 | 0 | 0 | 0 | 模型通过 |`).join('\n');
  const body = [
    '## 轮次总览', '', '| 轮 | head | 有效 verdict | 本轮新增 | 本轮关闭 | 遗留 P0–P2 | P3 | 本轮结论 |',
    '|---|---|---|---|---|---|---|---|', table, '',
    `- **审查 head**：\`${head}\``,
    `- **遗留 P0–P2**：${blockers}`,
    `- **Gate2 判定**：${gate2}（复审处置后无未闭环 P0–P2）`,
    '', '## 结论', '',
    blockers === 0 && !String(gate2).includes('不可进入')
      ? '可进入 Gate2（复审处置后无未闭环 P0–P2）'
      : `不可进入 Gate2：仍有 ${blockers} 条未闭环 P0–P2`,
    '',
    `<!-- loopx-flow:review-summary:${pr}@${head} -->`, '',
  ].join('\n');
  return row(author, body, at);
}

function verifyComment({
  pr = PR, head = HEAD, author = 'owner', verdict = 'APPROVE', at = '',
  manifestHash = vf.computeFindingsManifestHash([]), items = [], newP0P1 = [],
  cycle = 1, receiptId = 'cqr_test', json = true, rawJson = '',
} = {}) {
  let body = `<!-- loopx-flow:review-verify:${pr}@${head} -->\n`;
  if (json) {
    body += rawJson || vf.buildReviewVerifyMarker({
      pr: Number(pr), head, verify_cycle: cycle, manifest_hash: manifestHash,
      receipt_id: receiptId, verdict, items, new_p0_p1: newP0P1,
    });
    body += '\n';
  }
  body += `\nEnglish verdict: ${verdict}\n`;
  return row(author, body, at);
}

function releaseComment(head = HEAD, contractSha = CONTRACT_SHA, author = 'owner') {  return {
    author: { login: author },
    body: `<!-- loopx-flow:release-authorization:${PR}@${head} -->\n`
      + `gate=2;mode=single_owner;head=${head};contract_sha=${contractSha};principal=${author};risk_acceptance=owner@2026-11-12T00:00:00Z`,
  };
}

function withRepo(extraConfig, fn) {
  const dir = initRepo(extraConfig);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- 漏洞 1

describe('漏洞 1：Round 1 无真实 APPROVE 不得放行', () => {
  test('Round 1 English verdict: REQUEST_CHANGES → resolveReviewGate / reviewGateOk fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [reviewComment({ verdict: 'REQUEST_CHANGES' })] });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.strictEqual(v.code, 'verdict_not_approve');
      assert.strictEqual(auth.reviewGateOk(ctx, PR, HEAD), false);
    });
  });

  test('Round 1 仅普通 COMMENTED review（无 verdict）→ fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [row('owner', `<!-- loopx-flow:review:${PR}@${HEAD} -->\n\n普通评论，没有 verdict`)],
        pullReviews: [{ state: 'COMMENTED', commit_id: HEAD }],
      });
      assert.strictEqual(auth.resolveReviewGate(ctx, PR, HEAD).ok, false);
      assert.strictEqual(auth.reviewGateOk(ctx, PR, HEAD), false);
    });
  });
});

// ---------------------------------------------------------------- 漏洞 2/4

describe('漏洞 2：review-summary 只能作为受控终局凭证', () => {
  test('仅有 summary marker、无 Gate2 可进入/遗留 0 正文 → fail-closed（不再无条件短路）', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          row('owner', `<!-- loopx-flow:review-summary:${PR}@${HEAD} -->\nverdict: APPROVE`),
        ],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.strictEqual(v.summaryCode, 'summary_no_gate2_admission');
    });
  });

  test('summary 正文声明仍有未闭环 P0–P2 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          verifyComment({ verdict: 'APPROVE' }),
          row('owner', [
            `<!-- loopx-flow:review-summary:${PR}@${HEAD} -->`,
            `- **审查 head**：\`${HEAD}\``,
            '- **遗留 P0–P2**：1',
            '- **Gate2 判定**：可进入 Gate2',
            '可进入 Gate2',
          ].join('\n')),
        ],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.strictEqual(v.summaryCode, 'summary_blockers_not_zero');
    });
  });

  test('summary 正文合格但线上不存在对应 review 评论 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [summaryComment({})] });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.ok(/summary_/.test(v.code), v.code);
    });
  });

  test('#133 兼容：正文合格 + 线上 review-verify APPROVE → verified_summary 放行', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          verifyComment({ verdict: 'APPROVE' }),
          summaryComment({}),
        ],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, true, JSON.stringify(v));
      assert.strictEqual(v.source, 'verified_summary');
      assert.strictEqual(v.reviewedHead, HEAD);
    });
  });

  test('summary 引用了线上不存在的 review head → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          verifyComment({ verdict: 'APPROVE' }),
          summaryComment({ refs: [HEAD, 'e'.repeat(40)] }),
        ],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.strictEqual(v.summaryCode, `summary_ref_head_unknown:${'e'.repeat(10)}`);
    });
  });
});

// ---------------------------------------------------------------- 漏洞 3

describe('漏洞 3：--reports-file 不得离线伪造 head 或篡改 verdict', () => {
  function runSummary(ctx, reportsFile) {
    return review.emitSummary(ctx, { pr: String(PR), reportsFile, evidence: '', goalId: '', ledger: true }, HEAD, true);
  }

  test('注入线上不存在的新 head → 拒绝发布', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [reviewComment({ verdict: 'APPROVE' })] });
      const file = path.join(dir, 'reports.json');
      fs.writeFileSync(file, JSON.stringify({ reports: [{ head: 'f'.repeat(40), verdict: 'APPROVE', findings: [], p3: [] }] }));
      assert.throws(() => runSummary(ctx, file), /FAIL-CLOSED|不存在|offline|online/i);
    });
  });

  test('线上 REQUEST_CHANGES 被 --reports-file 篡改为 APPROVE → 拒绝发布', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({ verdict: 'REQUEST_CHANGES' })],
      });
      const file = path.join(dir, 'reports.json');
      fs.writeFileSync(file, JSON.stringify({ reports: [{ head: HEAD, verdict: 'APPROVE', findings: [], p3: [] }] }));
      assert.throws(() => runSummary(ctx, file), /FAIL-CLOSED|篡改|verdict/i);
    });
  });

  test('合法补充：线上已存在 review head 且线上为 APPROVE → 允许发布', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [reviewComment({ verdict: 'APPROVE' })] });
      const file = path.join(dir, 'reports.json');
      fs.writeFileSync(file, JSON.stringify({
        reports: [{ head: HEAD, verdict: 'APPROVE', findings: [], p3: [] }],
      }));
      assert.strictEqual(runSummary(ctx, file), 0);
    });
  });
});

// ---------------------------------------------------------------- 漏洞 5

describe('漏洞 5：同 head 多评论与 findings JSON 冲突一律 fail-closed', () => {
  test('先 APPROVE 后 REQUEST_CHANGES → 取最新，fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          reviewComment({ verdict: 'APPROVE', at: '2026-12-01T00:00:00Z' }),
          reviewComment({ verdict: 'REQUEST_CHANGES', at: '2026-12-02T00:00:00Z' }),
        ],
      });
      assert.strictEqual(auth.prLatestVerdict(ctx, PR, HEAD), 'REQUEST_CHANGES');
      assert.strictEqual(auth.resolveReviewGate(ctx, PR, HEAD).ok, false);
    });
  });

  test('正文 APPROVE 但 findings JSON 仍留 P1 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({
          verdict: 'APPROVE',
          findings: [{ id: 'F1', severity: 'P1', file: 'a.js', line: 1, summary: '未修复', status: 'reproducible' }],
        })],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.match(v.code, /findings/);
    });
  });

  test('正文 APPROVE 但 findings JSON verdict=head 冲突 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({
          verdict: 'APPROVE',
          findings: [],
          at: '2026-12-01T00:00:00Z',
        }), row('owner',
          `<!-- loopx-flow:review:${PR}@${HEAD} -->\n\nEnglish verdict: APPROVE\n\n`
          + rg.buildFindingsMarker({ pr: PR, head: HEAD, verdict: 'REQUEST_CHANGES', findings: [] }),
          '2026-12-02T00:00:00Z')],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.match(v.code, /findings/);
    });
  });

  test('findings JSON head 不匹配当前 head → fail-closed', () => {
    withRepo({}, (dir) => {
      const marker = rg.buildFindingsMarker({ pr: PR, head: OLD, verdict: 'APPROVE', findings: [] });
      const ctx = makeCtx(dir, {
        comments: [row('owner', `<!-- loopx-flow:review:${PR}@${HEAD} -->\n\nEnglish verdict: APPROVE\n\n${marker}`)],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.match(v.code, /findings_head/);
    });
  });

  test('真实 APPROVE 且 findings 全闭环 → exact_review 放行', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({
          verdict: 'APPROVE',
          findings: [{ id: 'F1', severity: 'P1', file: 'a.js', line: 1, summary: '已修', status: 'fixed' }],
        })],
      });
      const v = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(v.ok, true, JSON.stringify(v));
      assert.strictEqual(v.source, 'exact_review');
    });
  });
});

// ---------------------------------------------------------------- patch_id rebind

function commitFile(dir, file, content, message) {
  fs.writeFileSync(path.join(dir, file), content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function initFeatureRepo() {
  const dir = initRawRepo();
  git(dir, ['checkout', '-q', '-b', 'feature']);
  commitFile(dir, 'x.js', 'const s = `\n  hello\n`;\n', 'feature template');
  const signedHead = commitFile(dir, 'feature.txt', 'feature v1\n', 'feature v1');
  // 配置保持未跟踪，branches 来回切换时不会被 git 覆盖或误提交。
  writeConfig(dir, { gate2_rebind: 'patch_id' });
  return { dir, signedHead };
}

function advanceAndMerge(dir) {
  git(dir, ['checkout', '-q', 'main']);
  commitFile(dir, 'main-only.txt', 'main advance\n', 'main advance');
  git(dir, ['checkout', '-q', 'feature']);
  const merged = spawnSync('git', ['merge', '--no-ff', '-m', 'merge main', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(merged.status, 0, merged.stdout + merged.stderr);
  return git(dir, ['rev-parse', 'HEAD']);
}

function advanceAndMergeWithEdit(dir) {
  git(dir, ['checkout', '-q', 'main']);
  commitFile(dir, 'main-only.txt', 'main advance\n', 'main advance');
  git(dir, ['checkout', '-q', 'feature']);
  const merged = spawnSync('git', ['merge', '--no-ff', '-m', 'merge main', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(merged.status, 0, merged.stdout + merged.stderr);
  fs.writeFileSync(path.join(dir, 'feature.txt'), 'feature v1 EVIL\n');
  git(dir, ['add', 'feature.txt']);
  git(dir, ['commit', '--amend', '-qm', 'merge main (evil edit)']);
  return git(dir, ['rev-parse', 'HEAD']);
}

describe('漏洞 5b：gate2_rebind=patch_id 纯 rebase 继承旧 head 真实 APPROVE', () => {
  test('零代码/零空白语义变更 → source=patch_id_rebind 放行', () => {
    const { dir, signedHead } = initFeatureRepo();
    try {
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, {
        head,
        comments: [reviewComment({ head: signedHead, verdict: 'APPROVE', at: '2026-12-01T00:00:00Z' })],
      });
      const v = auth.resolveReviewGate(ctx, PR, head, { baseRef: 'main' });
      assert.strictEqual(v.ok, true, JSON.stringify(v));
      assert.strictEqual(v.source, 'patch_id_rebind');
      assert.strictEqual(v.reviewedHead, signedHead);
      assert.ok(v.patchId);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('rebase/merge 暗改 1 行 → fail-closed 要求新 head 重审', () => {
    const { dir, signedHead } = initFeatureRepo();
    try {
      const head = advanceAndMergeWithEdit(dir);
      const ctx = makeCtx(dir, {
        head,
        comments: [reviewComment({ head: signedHead, verdict: 'APPROVE', at: '2026-12-01T00:00:00Z' })],
      });
      const v = auth.resolveReviewGate(ctx, PR, head, { baseRef: 'main' });
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.match(v.code, /rebind/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('关闭态（gate2_rebind 缺省）不得继承旧 head 的 APPROVE', () => {
    const { dir: baseDir, signedHead } = initFeatureRepo();
    const dir = baseDir;
    try {
      writeConfig(dir, {});
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, {
        head,
        comments: [reviewComment({ head: signedHead, verdict: 'APPROVE' })],
      });
      assert.strictEqual(auth.resolveReviewGate(ctx, PR, head, { baseRef: 'main' }).ok, false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------------------------------------------------------------- inspectApprovalAuthenticity

describe('inspectApprovalAuthenticity：只读结构化判定接口', () => {
  test('VERIFIED_EXACT_APPROVE', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({ verdict: 'APPROVE' }), releaseComment()],
      });
      const out = auth.inspectApprovalAuthenticity(ctx, PR, HEAD, { contractSha: CONTRACT_SHA, baseRef: 'main' });
      assert.strictEqual(out.status, 'VERIFIED_EXACT_APPROVE');
      assert.strictEqual(out.ok, true);
      assert.strictEqual(out.gate2.ok, true);
    });
  });

  test('VERIFIED_SUMMARY', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [verifyComment({ verdict: 'APPROVE' }), summaryComment({}), releaseComment()],
      });
      const out = auth.inspectApprovalAuthenticity(ctx, PR, HEAD, { contractSha: CONTRACT_SHA, baseRef: 'main' });
      assert.strictEqual(out.status, 'VERIFIED_SUMMARY');
    });
  });

  test('INVALID_OR_UNVERIFIED：REQUEST_CHANGES', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [reviewComment({ verdict: 'REQUEST_CHANGES' })],
      });
      const out = auth.inspectApprovalAuthenticity(ctx, PR, HEAD, { contractSha: CONTRACT_SHA });
      assert.strictEqual(out.status, 'INVALID_OR_UNVERIFIED');
      assert.strictEqual(out.ok, false);
    });
  });

  test('VERIFIED_PATCH_ID_REBIND', () => {
    const { dir, signedHead } = initFeatureRepo();
    try {
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, {
        head,
        issueComments: [releaseComment(signedHead)],
        comments: [reviewComment({ head: signedHead, verdict: 'APPROVE', at: '2026-12-01T00:00:00Z' })],
      });
      const out = auth.inspectApprovalAuthenticity(ctx, PR, head, { contractSha: CONTRACT_SHA, baseRef: 'main' });
      assert.strictEqual(out.status, 'VERIFIED_PATCH_ID_REBIND');
      assert.strictEqual(out.review.source, 'patch_id_rebind');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------------------------------------------------------------- Codex P3 (PR #207)
// #133 review-verify 不再只看正文 APPROVE：必须交叉校验内嵌 JSON 与线上
// findings manifest hash。JSON 损坏/缺失/冲突一律 fail-closed。

describe('review-verify JSON 交叉校验（PR #207 Codex P3）', () => {
  function verifyOk(ctx) {
    return auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
  }

  test('合法 JSON + 空 manifest → approved', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({})] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, true, JSON.stringify(v));
    });
  });

  test('缺失内嵌 JSON（仅正文 APPROVE）→ fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({ json: false })] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_json_missing');
    });
  });

  test('JSON 损坏 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({
        rawJson: `<!-- loopx-review-verify: {"schema_version":"${vf.VERIFY_FIXES_SCHEMA}",,,} -->`,
        json: true,
      })] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_json_invalid');
    });
  });

  test('JSON pr/head/verdict 与正文或当前 HEAD 冲突 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({ rawJson: vf.buildReviewVerifyMarker({
        pr: PR, head: OLD, verify_cycle: 1, manifest_hash: vf.computeFindingsManifestHash([]), verdict: 'APPROVE', items: [], new_p0_p1: [],
      }) })] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_head_mismatch');
    });
  });

  test('JSON verdict 非 APPROVE（正文却写 APPROVE）→ fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({
        rawJson: vf.buildReviewVerifyMarker({
          pr: PR, head: HEAD, verify_cycle: 1, manifest_hash: vf.computeFindingsManifestHash([]), verdict: 'REQUEST_CHANGES', items: [], new_p0_p1: [],
        }),
      })] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_verdict_mismatch');
    });
  });

  test('manifest_hash 与线上历史 findings 不一致 → fail-closed', () => {
    withRepo({}, (dir) => {
      // 无历史 findings 时权威 manifest 是空集合哈希；显式写 0 哈希即为不匹配。
      const ctx = makeCtx(dir, { comments: [verifyComment({ manifestHash: '0'.repeat(64) })] });
      const v = verifyOk(ctx);
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_manifest_mismatch');

      const findings = [{ id: 'F1', severity: 'P1', file: 'a.js', line: 1, summary: 'still broken', status: 'reproducible' }];
      const reviewRow = reviewComment({ verdict: 'REQUEST_CHANGES', findings, at: '2026-12-01T00:00:00Z' });
      const manifest = vf.computeFindingsManifestHash(rg.extractReports([reviewRow.body], PR));
      const ctx2 = makeCtx(dir, { comments: [reviewRow, verifyComment({ manifestHash: '0'.repeat(64), at: '2026-12-02T00:00:00Z' })] });
      const mismatch = verifyOk(ctx2);
      assert.strictEqual(mismatch.approved, false);
      assert.strictEqual(mismatch.code, 'review_verify_manifest_mismatch');

      const ctx3 = makeCtx(dir, { comments: [reviewRow, verifyComment({
        manifestHash: manifest,
        at: '2026-12-02T00:00:00Z',
        items: [{ key: vf.normalizeFindingKey(findings[0]), status: 'fixed', evidence: 'node --test tests/unit/a.test.js', code_refs: ['lib/a.js:1'] }],
      })] });
      assert.strictEqual(verifyOk(ctx3).approved, true);
    });
  });

  test('items 仍有 reproducible 或 new_p0_p1 非空 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({
        items: [{ key: 'a.js|1|x', status: 'reproducible', evidence: 'still fails' }],
      })] });
      assert.strictEqual(verifyOk(ctx).code, 'review_verify_reproducible');

      const ctx2 = makeCtx(dir, { comments: [verifyComment({
        newP0P1: [{ severity: 'P1', file: 'new.js', line: 1, summary: 'new regression' }],
      })] });
      assert.strictEqual(verifyOk(ctx2).code, 'review_verify_new_p0_p1');
    });
  });
});

// ---------------------------------------------------------------------------
// PR #210 Round 1（F2）：review-verify 逐条覆盖、作者过滤与 summary 死锁修复
// ---------------------------------------------------------------------------

describe('review-verify F2：覆盖完整性 / accepted_by 过滤 / summary 不再死锁', () => {
  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const H3 = '3'.repeat(40);
  const H4 = HEAD;

  test('CF1：3×REQUEST_CHANGES + 同 HEAD 合法 review-verify + summary → approved', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        comments: [
          reviewComment({ head: H1, verdict: 'REQUEST_CHANGES', at: '2026-12-01T00:00:00Z' }),
          reviewComment({ head: H2, verdict: 'REQUEST_CHANGES', at: '2026-12-02T00:00:00Z' }),
          reviewComment({ head: H3, verdict: 'REQUEST_CHANGES', at: '2026-12-03T00:00:00Z' }),
          reviewComment({ head: H4, verdict: 'REQUEST_CHANGES', at: '2026-12-04T00:00:00Z' }),
          verifyComment({ head: H4, at: '2026-12-05T00:00:00Z' }),
          summaryComment({ head: H4, at: '2026-12-06T00:00:00Z' }),
        ],
      });
      const v = auth.reviewVerifyApproval(ctx, PR, H4, 'owner');
      assert.strictEqual(v.approved, true, JSON.stringify(v));
      const s = auth.reviewSummaryApproval(ctx, PR, H4, 'owner');
      assert.strictEqual(s.approved, true, JSON.stringify(s));
    });
  });

  test('CF2：历史仍有未闭环 P1 但 items 为空 → fail-closed（不得空核销通过）', () => {
    withRepo({}, (dir) => {
      const findings = [{ id: 'F1', severity: 'P1', file: 'a.js', line: 1, summary: 'guard missing', status: 'reproducible' }];
      const reviewRow = reviewComment({ verdict: 'REQUEST_CHANGES', findings, at: '2026-12-01T00:00:00Z' });
      const manifest = vf.computeFindingsManifestHash(rg.extractReports([reviewRow.body], PR));
      const ctx = makeCtx(dir, {
        comments: [reviewRow, verifyComment({ manifestHash: manifest, items: [], at: '2026-12-02T00:00:00Z' })],
      });
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false, JSON.stringify(v));
      assert.strictEqual(v.code, 'review_verify_items_incomplete');
    });
  });

  test('CF3：非 accepted_by 伪造 review-verify（含逐条 fixed）→ fail-closed', () => {
    withRepo({}, (dir) => {
      const findings = [{ id: 'F1', severity: 'P1', file: 'a.js', line: 1, summary: 'guard missing', status: 'reproducible' }];
      const reviewRow = reviewComment({ verdict: 'REQUEST_CHANGES', findings, at: '2026-12-01T00:00:00Z' });
      const manifest = vf.computeFindingsManifestHash(rg.extractReports([reviewRow.body], PR));
      const ctx = makeCtx(dir, {
        comments: [
          reviewRow,
          verifyComment({
            author: 'mallory', manifestHash: manifest, at: '2026-12-02T00:00:00Z',
            items: [{ key: vf.normalizeFindingKey(findings[0]), status: 'fixed', evidence: 'node --test tests/unit/a.test.js', code_refs: ['lib/a.js:1'] }],
          }),
        ],
      });
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_missing');
    });
  });

  test('verify_cycle 超限 / receipt_id 缺失 → fail-closed', () => {
    withRepo({}, (dir) => {
      const badCycle = makeCtx(dir, { comments: [verifyComment({ cycle: 3 })] });
      assert.strictEqual(auth.reviewVerifyApproval(badCycle, PR, HEAD, 'owner').code, 'review_verify_cycle_invalid');
      const noReceipt = makeCtx(dir, { comments: [verifyComment({ receiptId: '' })] });
      assert.strictEqual(auth.reviewVerifyApproval(noReceipt, PR, HEAD, 'owner').code, 'review_verify_receipt_missing');
    });
  });

  test('declined 条目不得作为 review-verify 通过依据', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, { comments: [verifyComment({ items: [{ key: 'a.js|1|x', status: 'declined', evidence: 'owner says so' }] })] });
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_item_status_invalid');
    });
  });
});

// ---------------------------------------------------------------------------
// PR #210 Round 2（F3）：review-verify 条目证据与分级证据信任根
// ---------------------------------------------------------------------------

describe('review-verify R2-F3：items evidence / 分级证据必须 fail-closed', () => {
  const open = [{ id: 'F1', severity: 'P1', file: 'lib/a.js', line: 10, summary: 'missing guard', status: 'reproducible' }];

  function ctxWithVerify(items) {
    return (dir) => {
      const reviewRow = reviewComment({ verdict: 'REQUEST_CHANGES', findings: open, at: '2026-12-01T00:00:00Z' });
      const manifest = vf.computeFindingsManifestHash(rg.extractReports([reviewRow.body], PR));
      return makeCtx(dir, {
        comments: [reviewRow, verifyComment({ manifestHash: manifest, items, at: '2026-12-02T00:00:00Z' })],
      });
    };
  }

  test('fixed 空 evidence → review_verify_evidence_invalid', () => {
    withRepo({}, (dir) => {
      const ctx = ctxWithVerify([{ key: vf.normalizeFindingKey(open[0]), status: 'fixed', evidence: '' }])(dir);
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false, JSON.stringify(v));
      assert.strictEqual(v.code, 'review_verify_evidence_invalid');
    });
  });

  test('obsolete 缺 evidence → review_verify_evidence_invalid', () => {
    withRepo({}, (dir) => {
      const ctx = ctxWithVerify([{ key: vf.normalizeFindingKey(open[0]), status: 'obsolete' }])(dir);
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_evidence_invalid');
    });
  });

  test('P1 fixed 缺代码引用/可复跑命令 → review_verify_evidence_invalid', () => {
    withRepo({}, (dir) => {
      const ctx = ctxWithVerify([{ key: vf.normalizeFindingKey(open[0]), status: 'fixed', evidence: 'looks fine now' }])(dir);
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, false);
      assert.strictEqual(v.code, 'review_verify_evidence_invalid');
    });
  });

  test('evidence 齐全的 P1 fixed 仍可通过', () => {
    withRepo({}, (dir) => {
      const ctx = ctxWithVerify([{
        key: vf.normalizeFindingKey(open[0]), status: 'fixed',
        evidence: 'node --test tests/unit/a.test.js', code_refs: ['lib/a.js:10'],
      }])(dir);
      const v = auth.reviewVerifyApproval(ctx, PR, HEAD, 'owner');
      assert.strictEqual(v.approved, true, JSON.stringify(v));
    });
  });

  test('emitSummary 不消费证据不足的载荷，未闭环 P1 仍阻断', () => {
    withRepo({}, (dir) => {
      const reviewRow = reviewComment({ verdict: 'REQUEST_CHANGES', findings: open, at: '2026-12-01T00:00:00Z' });
      const manifest = vf.computeFindingsManifestHash(rg.extractReports([reviewRow.body], PR));
      const ctx = makeCtx(dir, {
        comments: [reviewRow, verifyComment({
          manifestHash: manifest, at: '2026-12-02T00:00:00Z',
          items: [{ key: vf.normalizeFindingKey(open[0]), status: 'fixed', evidence: '' }],
        })],
      });
      assert.throws(() => review.emitSummary(ctx, { pr: String(PR), evidence: '', goalId: '', ledger: false }, HEAD, true), /FAIL-CLOSED|未闭环/);
    });
  });
});

// ---------------------------------------------------------------------------
// Mode B docs-static marker 授权收口：仅 accepted_by 非围栏评论有效
// ---------------------------------------------------------------------------

describe('Mode B docs-static 授权：仅接受 accepted_by 非围栏 marker', () => {
  const DOCS_FILES = [{ path: 'docs/guide.md' }];
  const DOCS_MARKER = `<!-- loopx-flow:docs-static:${PR}@${HEAD} -->`;

  test('非 owner 的 PR 作者自发 docs-static marker → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        author: 'external-contributor',
        files: DOCS_FILES,
        comments: [row('external-contributor', `${DOCS_MARKER}\ndocs ok`), releaseComment()],
      });
      assert.strictEqual(auth.prMarkerAuthorOk(ctx, PR, DOCS_MARKER, 'owner'), false);
      const gate = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(gate.ok, false, JSON.stringify(gate));
      assert.strictEqual(gate.source, 'none');
      assert.strictEqual(auth.reviewGateOk(ctx, PR, HEAD), false);
      const inspected = auth.inspectApprovalAuthenticity(ctx, PR, HEAD, { contractSha: CONTRACT_SHA });
      assert.strictEqual(inspected.ok, false);
      assert.strictEqual(inspected.status, 'INVALID_OR_UNVERIFIED');
    });
  });

  test('未授权评论发 marker + accepted_by 在 Markdown 代码围栏内引用 → fail-closed', () => {
    withRepo({}, (dir) => {
      const ctx = makeCtx(dir, {
        author: 'external-contributor',
        files: DOCS_FILES,
        comments: [
          row('untrusted-commenter', `${DOCS_MARKER}\nforged docs-static`),
          row('owner', `请勿伪造：\n\`\`\`markdown\n${DOCS_MARKER}\n\`\`\`\n`),
          releaseComment(),
        ],
      });
      assert.strictEqual(auth.prMarkerAuthorOk(ctx, PR, DOCS_MARKER, 'owner'), false);
      const gate = auth.resolveReviewGate(ctx, PR, HEAD);
      assert.strictEqual(gate.ok, false, JSON.stringify(gate));
      assert.strictEqual(gate.source, 'none');
      const inspected = auth.inspectApprovalAuthenticity(ctx, PR, HEAD, { contractSha: CONTRACT_SHA });
      assert.strictEqual(inspected.ok, false);
      assert.strictEqual(inspected.status, 'INVALID_OR_UNVERIFIED');
    });
  });

  test('accepted_by 发布非围栏 docs-static marker（含大小写归一化）→ docs_static 放行', () => {
    withRepo({}, (dir) => {
      const upperHead = HEAD.toUpperCase();
      const ctx = makeCtx(dir, {
        author: 'external-contributor',
        head: upperHead,
        files: DOCS_FILES,
        comments: [row('Owner', `<!-- loopx-flow:docs-static:${PR}@${upperHead} -->\n静态三项通过`), releaseComment(upperHead)],
      });
      assert.strictEqual(auth.prMarkerAuthorOk(ctx, PR, DOCS_MARKER, 'owner'), true);
      const gate = auth.resolveReviewGate(ctx, PR, upperHead);
      assert.strictEqual(gate.ok, true, JSON.stringify(gate));
      assert.strictEqual(gate.source, 'docs_static');
      assert.strictEqual(gate.reviewedHead, HEAD);
      const inspected = auth.inspectApprovalAuthenticity(ctx, PR, upperHead, { contractSha: CONTRACT_SHA });
      assert.strictEqual(inspected.ok, true);
      assert.strictEqual(inspected.status, 'VERIFIED_EXACT_APPROVE');
      assert.strictEqual(inspected.review.source, 'docs_static');
    });
  });
});
