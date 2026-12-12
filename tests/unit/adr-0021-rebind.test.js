'use strict';
/**
 * ADR-0021：Gate2 `gate2_rebind=patch_id` 安全边界回归。
 *
 * 覆盖 8 条先红后绿场景：
 *  1. 关闭态回退（默认未配置）拒绝复用旧 head 授权；
 *  2. 非法 `gate2_rebind` 值 fail-closed；
 *  3. base 前进 + merge 同步 + 同 patch-id + 零新非合并提交 → 放行复用；
 *  4. rebase 改写提交图 → 拒复用；
 *  5. force-push / amend 改写提交 → 拒复用；
 *  6. merge commit 顺手改代码致 patch-id 变化 → 拒复用；
 *  7. signedHead..HEAD 含新增非合并提交 → 拒复用；
 *  8. contract_sha 变化 → 拒复用。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { FlowContext } = require('../../lib/workflows/runtime');
const auth = require('../../lib/workflows/auth-gate');

const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };
const SHA_OLD = 'a'.repeat(64);
const SHA_NEW = 'b'.repeat(64);

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

function commitFile(dir, file, content, message) {
  fs.writeFileSync(path.join(dir, file), content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function initRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adr21-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'adr21@example.com']);
  git(dir, ['config', 'user.name', 'adr21']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  commitFile(dir, 'base.txt', 'base\n', 'base');
  git(dir, ['checkout', '-q', '-b', 'feature']);
  const signedHead = commitFile(dir, 'feature.txt', 'feature v1\n', 'feature v1');
  return { dir, signedHead };
}

/** main 前进一个无关提交，再把 main 合回 feature（纯 merge 同步）。 */
function advanceAndMerge(dir) {
  git(dir, ['checkout', '-q', 'main']);
  commitFile(dir, 'main-only.txt', 'main advance\n', 'main advance');
  git(dir, ['checkout', '-q', 'feature']);
  const merged = spawnSync('git', ['merge', '--no-ff', '-m', 'merge main', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(merged.status, 0, merged.stdout + merged.stderr);
  return git(dir, ['rev-parse', 'HEAD']);
}

/** main 修改同一文件，merge 时冲突并顺手改代码（merge commit 内引入代码变化）。 */
function advanceAndMergeWithCodeChange(dir) {
  git(dir, ['checkout', '-q', 'main']);
  commitFile(dir, 'feature.txt', 'main version\n', 'main changes feature');
  git(dir, ['checkout', '-q', 'feature']);
  const merged = spawnSync('git', ['merge', '--no-ff', '-m', 'merge main', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.notStrictEqual(merged.status, 0, 'expected a merge conflict');
  fs.writeFileSync(path.join(dir, 'feature.txt'), 'merged v1 + main\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'merge main (resolve with code change)']);
  return git(dir, ['rev-parse', 'HEAD']);
}

function writeConfig(dir, extra = {}) {
  const body = {
    schema_version: 'loopx_workflow_config_v0',
    authorization_mode: 'single_owner',
    single_owner_risk_acceptance: RISK,
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify(body, null, 2) + '\n');
}

function releaseComment(head, contractSha = SHA_OLD) {
  return {
    id: 100,
    createdAt: '2026-12-01T00:00:00Z',
    author: { login: 'owner' },
    body: `<!-- loopx-flow:release-authorization:1@${head} -->\n`
      + `gate=2;mode=single_owner;head=${head};contract_sha=${contractSha};principal=owner;risk_acceptance=owner@2026-11-12T00:00:00Z`,
  };
}

function makeCtx(dir, comments) {
  return new FlowContext({
    cwd: dir,
    env: {
      ...process.env,
      LOOPX_REGISTRY: path.join(dir, '.loopx', 'registry.json'),
      LOOPX_TMP_DIR: path.join(dir, '.loopx', 'tmp'),
    },
    stdout: () => {},
    stderr: () => {},
    gh: {
      getRepo: () => ({ ok: true, repo: 'owner/repo' }),
      getIssueComments: () => ({ ok: true, comments }),
    },
  });
}

function withRepo(fn) {
  const { dir, signedHead } = initRepo();
  try {
    return fn(dir, signedHead);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('ADR-0021 gate2_rebind 关闭态与非法值', () => {
  test('① 关闭态（未配置）与旧 head 授权：拒绝复用，行为回退到精确 head', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir);
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      assert.strictEqual(auth.gate2RebindMode(ctx), 'off');
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.source, 'none');
      assert.strictEqual(r.mode, 'off');
      assert.strictEqual(auth.releaseAuthorizationOk(ctx, 1, head, SHA_OLD), false);
    });
  });

  test('①b 关闭态下精确 head 授权仍按原路径放行（逐字节回退）', () => {
    withRepo((dir) => {
      writeConfig(dir);
      const head = git(dir, ['rev-parse', 'HEAD']);
      const ctx = makeCtx(dir, [releaseComment(head)]);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.source, 'exact');
    });
  });

  test('② 非法 gate2_rebind 值：fail-closed 拒绝继续', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'always' });
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      assert.throws(() => auth.gate2RebindMode(ctx), /gate2_rebind/);
      assert.throws(() => auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main'), /gate2_rebind/);
      assert.match(auth.validateAuthConfig(auth.readAuthConfig(ctx)), /gate2_rebind/);
    });
  });
});

describe('ADR-0021 gate2_rebind 放行路径', () => {
  test('③ base 前进 + merge 同步 + 同 patch-id + 零新非合并提交 → 放行复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      const v = auth.verifyGate2Rebind(ctx, head, signedHead, 'main');
      assert.strictEqual(v.ok, true, JSON.stringify(v));
      assert.ok(v.patchId);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.source, 'rebind');
      assert.strictEqual(r.signedHead, signedHead);
      assert.strictEqual(auth.releaseAuthorizationOk(ctx, 1, head, SHA_OLD), false, '精确 head 评论仍应缺失');
    });
  });

  test('③b 当前 head 已有精确授权时走 exact，不做 rebind', () => {
    withRepo((dir) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = git(dir, ['rev-parse', 'HEAD']);
      const ctx = makeCtx(dir, [releaseComment(head)]);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.source, 'exact');
    });
  });
});

describe('ADR-0021 gate2_rebind 拒绝路径', () => {
  test('④ rebase 改写提交图 → 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      git(dir, ['checkout', '-q', 'main']);
      commitFile(dir, 'main-only.txt', 'main advance\n', 'main advance');
      git(dir, ['checkout', '-q', 'feature']);
      const rebase = spawnSync('git', ['rebase', 'main'], { cwd: dir, encoding: 'utf8' });
      assert.strictEqual(rebase.status, 0, rebase.stdout + rebase.stderr);
      const head = git(dir, ['rev-parse', 'HEAD']);
      assert.notStrictEqual(head, signedHead);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      const v = auth.verifyGate2Rebind(ctx, head, signedHead, 'main');
      assert.strictEqual(v.ok, false);
      assert.strictEqual(v.code, 'not_ancestor');
      assert.strictEqual(auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main').ok, false);
    });
  });

  test('⑤ force-push（amend 改写提交）→ 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      git(dir, ['commit', '--amend', '-qm', 'feature v1 amended']);
      const head = git(dir, ['rev-parse', 'HEAD']);
      assert.notStrictEqual(head, signedHead);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      const v = auth.verifyGate2Rebind(ctx, head, signedHead, 'main');
      assert.strictEqual(v.ok, false);
      assert.strictEqual(v.code, 'not_ancestor');
    });
  });

  test('⑥ merge commit 顺手改代码致 patch-id 变化 → 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = advanceAndMergeWithCodeChange(dir);
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      const v = auth.verifyGate2Rebind(ctx, head, signedHead, 'main');
      assert.strictEqual(v.ok, false, JSON.stringify(v));
      assert.strictEqual(v.code, 'patch_id_mismatch');
      assert.strictEqual(auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main').ok, false);
    });
  });

  test('⑦ signedHead..HEAD 含新增非合并提交 → 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = commitFile(dir, 'extra.txt', 'extra work\n', 'extra non-merge commit');
      const ctx = makeCtx(dir, [releaseComment(signedHead)]);
      const v = auth.verifyGate2Rebind(ctx, head, signedHead, 'main');
      assert.strictEqual(v.ok, false);
      assert.strictEqual(v.code, 'non_merge_commits');
    });
  });

  test('⑧ contract_sha 变化 → 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, [releaseComment(signedHead, SHA_OLD)]);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_NEW, 'main');
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.source, 'none');
      assert.strictEqual(r.code, 'no_candidate');
    });
  });

  test('⑧b 授权模式漂移（评论 mode 非 single_owner）→ 拒复用', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = advanceAndMerge(dir);
      const comment = releaseComment(signedHead);
      comment.body = comment.body.replace('mode=single_owner', 'mode=independent');
      const ctx = makeCtx(dir, [comment]);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.code, 'no_candidate');
    });
  });

  test('⑧c patch-id 无法计算（signedHead 对象缺失）→ fail-closed', () => {
    withRepo((dir, signedHead) => {
      writeConfig(dir, { gate2_rebind: 'patch_id' });
      const head = advanceAndMerge(dir);
      const ctx = makeCtx(dir, [releaseComment('f'.repeat(40))]);
      const r = auth.resolveGate2Authorization(ctx, 1, head, SHA_OLD, 'main');
      assert.strictEqual(r.ok, false);
      assert.notStrictEqual(r.source, 'rebind');
    });
  });
});
