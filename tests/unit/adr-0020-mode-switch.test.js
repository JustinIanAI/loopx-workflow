'use strict';
/**
 * ADR-0020：`loopx-flow config set authorization-mode <mode>` 回归。
 *
 * 覆盖：
 *  1. single_owner ↔ independent 两向切换成功且保留其他配置键；
 *  2. 非法参数 exit 2；非 TTY 缺确认 fail-closed 拒写；
 *  3. 切换后旧 Gate1 `gate verify contract` 必 exit != 0；
 *  4. 切换后旧 Gate2 授权失效，且不能被 gate2_rebind 复活；
 *  5. 切回原模式后旧授权仍保持失效（授权纪元只前进、不复活）。
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const h = require('./helpers/m0-sandbox');
const { setup, releaseComment, FEATURE, HEAD, setImpact } = require('./helpers/adr-0012-gate2-helper');
const { FlowContext } = require('../../lib/workflows/runtime');
const auth = require('../../lib/workflows/auth-gate');

const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };
const SHA = 'a'.repeat(64);

function configPath(dir) { return path.join(dir, 'loopx-workflow.config.json'); }
function readConfig(dir) { return JSON.parse(fs.readFileSync(configPath(dir), 'utf8')); }

function addConfig(dir, extra) {
  const cfg = readConfig(dir);
  fs.writeFileSync(configPath(dir), JSON.stringify({ ...cfg, ...extra }, null, 2) + '\n');
}

function switchMode(dir, mode) {
  return h.run(dir, ['config', 'set', 'authorization-mode', mode, '--confirm', mode]);
}

function git(dir, args) { return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim(); }

function commitFile(dir, file, content, message) {
  fs.writeFileSync(path.join(dir, file), content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

describe('ADR-0020 config set authorization-mode：两向切换与配置保留', () => {
  test('① single_owner → independent → single_owner，保留其他键并轮换授权纪元', () => {
    const dir = h.makeSandbox('adr20-switch-');
    try {
      h.writeConfig(dir, 'single_owner', RISK);
      addConfig(dir, { merge_require_quality_receipt: true, gate2_rebind: 'patch_id' });
      const before = readConfig(dir);

      const toIndependent = switchMode(dir, 'independent');
      assert.strictEqual(toIndependent.status, 0, toIndependent.stdout + toIndependent.stderr);
      const independent = readConfig(dir);
      assert.strictEqual(independent.authorization_mode, 'independent');
      assert.strictEqual(independent.merge_require_quality_receipt, true);
      assert.strictEqual(independent.gate2_rebind, 'patch_id');
      assert.ok(independent.authorization_mode_epoch, '切换后必须写入授权纪元');
      assert.notStrictEqual(independent.authorization_mode_epoch, before.authorization_mode_epoch);

      const back = switchMode(dir, 'single_owner');
      assert.strictEqual(back.status, 0, back.stdout + back.stderr);
      const single = readConfig(dir);
      assert.strictEqual(single.authorization_mode, 'single_owner');
      assert.deepStrictEqual(single.single_owner_risk_acceptance, RISK);
      assert.strictEqual(single.merge_require_quality_receipt, true);
      assert.strictEqual(single.gate2_rebind, 'patch_id');
      assert.ok(single.authorization_mode_epoch);
      assert.notStrictEqual(single.authorization_mode_epoch, independent.authorization_mode_epoch);
      assert.strictEqual(auth.validateAuthConfig(single), '');
    } finally { h.cleanup(dir); }
  });
});

describe('ADR-0020 config set authorization-mode：参数与确认 fail-closed', () => {
  test('② 非法模式 / 未知键 exit 2；非 TTY 无 --confirm 拒写', () => {
    const dir = h.makeSandbox('adr20-guard-');
    try {
      h.writeConfig(dir, 'single_owner', RISK);

      const badMode = h.run(dir, ['config', 'set', 'authorization-mode', 'root']);
      assert.strictEqual(badMode.status, 2, badMode.stdout + badMode.stderr);

      const badKey = h.run(dir, ['config', 'set', 'review.max_rounds', '9']);
      assert.strictEqual(badKey.status, 2, badKey.stdout + badKey.stderr);

      const badSub = h.run(dir, ['config', 'set']);
      assert.strictEqual(badSub.status, 2, badSub.stdout + badSub.stderr);

      const noConfirm = h.run(dir, ['config', 'set', 'authorization-mode', 'independent']);
      assert.notStrictEqual(noConfirm.status, 0, noConfirm.stdout + noConfirm.stderr);
      assert.match(noConfirm.stderr + noConfirm.stdout, /FAIL-CLOSED|confirm|确认/);

      const wrongConfirm = h.run(dir, ['config', 'set', 'authorization-mode', 'independent', '--confirm', 'single_owner']);
      assert.notStrictEqual(wrongConfirm.status, 0, wrongConfirm.stdout + wrongConfirm.stderr);

      const after = readConfig(dir);
      assert.strictEqual(after.authorization_mode, 'single_owner');
      assert.strictEqual(after.authorization_mode_epoch, undefined, '拒绝路径不得写纪元或改配置');
    } finally { h.cleanup(dir); }
  });
});

describe('ADR-0020 config set authorization-mode：生产 stdin 确认可达', () => {
  test('⑥ 管道 stdin 输入模式名可真正完成切换；不匹配输入仍 fail-closed', () => {
    const dir = h.makeSandbox('adr20-stdin-');
    try {
      h.writeConfig(dir, 'single_owner', RISK);
      const script = path.join(dir, 'bin/loopx-flow');
      const env = {
        ...process.env,
        PATH: path.join(dir, '.mockbin') + ':' + (process.env.PATH || ''),
        HOME: path.join(dir, '.home'),
        LOOPX_REGISTRY: path.join(dir, '.loopx/registry.json'),
      };
      const ok = spawnSync(process.execPath, [script, 'config', 'set', 'authorization-mode', 'independent'], {
        cwd: dir, env, input: 'independent\n', encoding: 'utf8', timeout: 60000,
      });
      assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
      assert.strictEqual(readConfig(dir).authorization_mode, 'independent');
      assert.ok(readConfig(dir).authorization_mode_epoch);

      const wrong = spawnSync(process.execPath, [script, 'config', 'set', 'authorization-mode', 'single_owner'], {
        cwd: dir, env, input: 'nope\n', encoding: 'utf8', timeout: 60000,
      });
      assert.notStrictEqual(wrong.status, 0, '不匹配的 stdin 必须 fail-closed');
      assert.strictEqual(readConfig(dir).authorization_mode, 'independent', '拒绝路径不得写配置');
    } finally { h.cleanup(dir); }
  });
});

describe('ADR-0020：adr-accepted 评论绑定授权纪元', () => {
  test('⑦ 有 epoch 时旧 adr-accepted 评论失效；无 epoch 的存量项目保持兼容', () => {
    const ctxOpts = { mode: 'single_owner', headRef: 'fix/issue-19' };
    const marker = {
      level: 'R2', issue: 19, contract_impact: 'changed',
      adrs: ['docs/adr/0023-x.md'], regression: ['tests/unit/issues/issue-19.test.js'], rollback: 'revert',
    };
    const files = ['tests/unit/issues/issue-19.test.js', 'docs/adr/0023-x.md'];

    const withEpoch = setup(ctxOpts);
    try {
      addConfig(withEpoch.dir, { authorization_mode_epoch: '2026-12-12T00:00:00Z#beef' });
      setImpact(withEpoch.dir, marker, files);
      fs.writeFileSync(path.join(withEpoch.dir, 'adr-content.md'), '# ADR-0023\n\n- **状态**：Accepted\n');
      const adrComment = (extra) => JSON.stringify([{
        body: `adr-accepted: docs/adr/0023-x.md\nhead=${HEAD}\n${extra}`,
        user: { login: 'owner' },
      }]);
      fs.writeFileSync(path.join(withEpoch.dir, 'comments.json'), adrComment(''));

      const stale = h.run(withEpoch.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.strictEqual(stale.status, 1, stale.stdout + stale.stderr);
      assert.match(stale.stderr + stale.stdout, /authorization_mode_epoch/, '无纪元的 adr-accepted 必须被拒');

      fs.writeFileSync(path.join(withEpoch.dir, 'comments.json'), adrComment('authorization_mode_epoch=2026-12-12T00:00:00Z#beef\n'));
      const fresh = h.run(withEpoch.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.doesNotMatch(fresh.stderr, /adr-accepted|authorization_mode_epoch/, '绑定纪元后 ADR 门应放行');
      assert.match(fresh.stderr, /未登记/, '继续在 Goal 登记门 fail-closed，证明 ADR 门已通过');
    } finally { h.cleanup(withEpoch.dir); }

    const legacy = setup(ctxOpts);
    try {
      setImpact(legacy.dir, marker, files);
      fs.writeFileSync(path.join(legacy.dir, 'adr-content.md'), '# ADR-0023\n\n- **状态**：Accepted\n');
      fs.writeFileSync(path.join(legacy.dir, 'comments.json'), JSON.stringify([{
        body: `adr-accepted: docs/adr/0023-x.md\nhead=${HEAD}\n`,
        user: { login: 'owner' },
      }]));
      const r = h.run(legacy.dir, ['merge', '1'], { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
      assert.doesNotMatch(r.stderr, /adr-accepted|authorization_mode_epoch/, '无 epoch 的存量项目必须 100% 兼容');
      assert.match(r.stderr, /未登记/);
    } finally { h.cleanup(legacy.dir); }
  });
});

describe('ADR-0020：切换后旧 Gate1 授权立即失效', () => {
  test('③/⑤ 切换后 gate verify contract 非 0；切回原模式仍非 0，直到用新纪元重新授权', () => {
    const dir = h.makeSandbox('adr20-gate1-');
    const feature = 'gate2';
    try {
      const capsule = h.writeCapsule(dir, feature);
      const locked = h.lockedContractText(fs.readFileSync(capsule.contractPath, 'utf8'));
      fs.writeFileSync(capsule.contractPath, locked);
      const sha = h.sha256(locked);
      h.registryWithGoal(dir, `${feature}-goal`, sha);
      h.writeConfig(dir, 'single_owner', RISK);

      const oldEvidence = h.gate1Evidence({
        mode: 'single_owner', sha, spec: 'b'.repeat(40), feature, principal: 'owner',
        risk: 'owner@2026-11-12T00:00:00Z',
      });
      const todosFile = path.join(dir, 'todos.json');
      fs.writeFileSync(todosFile, h.userGateTodos(sha, oldEvidence));
      h.mockLoopx(dir, `if [[ "$*" == *"todo list"* ]]; then cat "$_d/../todos.json"; exit 0; fi`);

      const pre = h.run(dir, ['gate', 'verify', 'contract', feature]);
      assert.strictEqual(pre.status, 0, pre.stdout + pre.stderr);

      assert.strictEqual(switchMode(dir, 'independent').status, 0);
      const afterSwitch = h.run(dir, ['gate', 'verify', 'contract', feature]);
      assert.notStrictEqual(afterSwitch.status, 0, afterSwitch.stdout + afterSwitch.stderr);

      assert.strictEqual(switchMode(dir, 'single_owner').status, 0);
      const afterSwitchBack = h.run(dir, ['gate', 'verify', 'contract', feature]);
      assert.notStrictEqual(afterSwitchBack.status, 0, '切回原模式不得复活旧 Gate1 授权');
      assert.match(afterSwitchBack.stderr + afterSwitchBack.stdout, /authorization_mode_epoch|授权纪元/);

      const epoch = readConfig(dir).authorization_mode_epoch;
      const newEvidence = `${oldEvidence};authorization_mode_epoch=${epoch}`;
      fs.writeFileSync(todosFile, h.userGateTodos(sha, newEvidence));
      const reAuthorized = h.run(dir, ['gate', 'verify', 'contract', feature]);
      assert.strictEqual(reAuthorized.status, 0, reAuthorized.stdout + reAuthorized.stderr);
    } finally { h.cleanup(dir); }
  });
});

describe('ADR-0020：切换后旧 Gate2 授权失效且不可被 gate2_rebind 复活', () => {
  test('④ merge 拒绝旧 Gate2 评论；开启 gate2_rebind 也不能复活', () => {
    const { dir, contractSha } = setup({ mode: 'single_owner' });
    try {
      addConfig(dir, { authorization_mode_epoch: '2026-12-12T00:00:00Z#deadbeef' });
      fs.writeFileSync(path.join(dir, 'comments.json'), releaseComment(contractSha));

      const exact = h.run(dir, ['merge', '1', FEATURE]);
      assert.notStrictEqual(exact.status, 0, exact.stdout + exact.stderr);
      assert.match(exact.stderr + exact.stdout, /release-authorization/);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');

      addConfig(dir, { gate2_rebind: 'patch_id' });
      const rebind = h.run(dir, ['merge', '1', FEATURE]);
      assert.notStrictEqual(rebind.status, 0, rebind.stdout + rebind.stderr);
      assert.match(rebind.stderr + rebind.stdout, /release-authorization/);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'gh-merge.log'), 'utf8'), '');
    } finally { h.cleanup(dir); }
  });

  test('④b 可 rebind 的真实提交图上，旧纪元评论仍被拒；补上新纪元后才放行', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adr20-rebind-'));
    try {
      git(dir, ['init', '-q', '-b', 'main']);
      git(dir, ['config', 'user.email', 'adr20@example.com']);
      git(dir, ['config', 'user.name', 'adr20']);
      git(dir, ['config', 'commit.gpgsign', 'false']);
      commitFile(dir, 'base.txt', 'base\n', 'base');
      git(dir, ['checkout', '-q', '-b', 'feature']);
      const signedHead = commitFile(dir, 'feature.txt', 'feature v1\n', 'feature v1');
      git(dir, ['checkout', '-q', 'main']);
      commitFile(dir, 'main-only.txt', 'main\n', 'main advance');
      git(dir, ['checkout', '-q', 'feature']);
      const merge = spawnSync('git', ['merge', '--no-ff', '-m', 'merge main', 'main'], { cwd: dir, encoding: 'utf8' });
      assert.strictEqual(merge.status, 0, merge.stdout + merge.stderr);
      const head = git(dir, ['rev-parse', 'HEAD']);

      const epoch = '2026-12-12T00:00:00Z#feedface';
      h.writeConfig(dir, 'single_owner', RISK);
      const cfg = readConfig(dir);
      fs.writeFileSync(configPath(dir), JSON.stringify({
        ...cfg, authorization_mode_epoch: epoch, gate2_rebind: 'patch_id',
      }, null, 2) + '\n');

      const body = (extra) => `<!-- loopx-flow:release-authorization:1@${signedHead} -->\n`
        + `gate=2;mode=single_owner;head=${signedHead};contract_sha=${SHA};principal=owner;risk_acceptance=owner@2026-11-12T00:00:00Z${extra}`;
      const mk = (commentBody) => new FlowContext({
        cwd: dir,
        env: {
          ...process.env,
          LOOPX_REGISTRY: path.join(dir, '.loopx', 'registry.json'),
          LOOPX_TMP_DIR: path.join(dir, '.loopx', 'tmp'),
        },
        stdout: () => {}, stderr: () => {},
        gh: {
          getRepo: () => ({ ok: true, repo: 'owner/repo' }),
          getIssueComments: () => ({
            ok: true,
            comments: [{ id: 1, createdAt: '2026-12-01T00:00:00Z', author: { login: 'owner' }, body: commentBody }],
          }),
        },
      });

      const stale = auth.resolveGate2Authorization(mk(body('')), 1, head, SHA, 'main');
      assert.strictEqual(stale.ok, false, '旧纪元评论不得被 rebind 复活');
      assert.strictEqual(stale.code, 'no_candidate');

      const fresh = auth.resolveGate2Authorization(mk(body(`;authorization_mode_epoch=${epoch}`)), 1, head, SHA, 'main');
      assert.strictEqual(fresh.ok, true, JSON.stringify(fresh));
      assert.strictEqual(fresh.source, 'rebind');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
