'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const auth = require('../../lib/workflows/auth-gate');
const statusChecks = require('../../lib/domain/status-checks');
const mergeMod = require('../../lib/workflows/merge');
const reviewMod = require('../../lib/workflows/review');
const packet = require('../../lib/review/packet');
const pipelineSteps = require('../../lib/review/pipeline-steps');
const bp = require('../../lib/workflows/branch-protection');
const trustedConfig = require('../../lib/infra/trusted-config');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeTempRemoteRepo({ baseBranch = 'main', baseConfig, prConfig, withProofFreshness = true, deleteProofInPr = false, deleteConfigInPr = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-trusted-cfg-'));
  const bareDir = path.join(root, 'origin.git');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  git(bareDir, ['init', '--bare', '-q']);
  git(workDir, ['init', '-q', '-b', baseBranch]);
  git(workDir, ['config', 'user.email', 'test@example.com']);
  git(workDir, ['config', 'user.name', 'Test User']);
  git(workDir, ['remote', 'add', 'origin', bareDir]);

  if (baseConfig !== undefined) {
    fs.writeFileSync(path.join(workDir, 'loopx-workflow.config.json'), JSON.stringify(baseConfig, null, 2) + '\n');
  }
  if (withProofFreshness) {
    fs.mkdirSync(path.join(workDir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(workDir, '.github', 'workflows', 'proof-freshness.yml'), 'name: Proof Freshness\n');
  }
  fs.writeFileSync(path.join(workDir, 'README.md'), '# repo\n');
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-qm', 'base commit']);
  git(workDir, ['push', '-q', '-u', 'origin', baseBranch]);
  git(workDir, ['remote', 'set-head', 'origin', baseBranch]);

  git(workDir, ['checkout', '-q', '-b', 'pr-tamper']);
  if (deleteConfigInPr) {
    fs.rmSync(path.join(workDir, 'loopx-workflow.config.json'), { force: true });
  } else if (prConfig !== undefined) {
    fs.writeFileSync(path.join(workDir, 'loopx-workflow.config.json'), JSON.stringify(prConfig, null, 2) + '\n');
  }
  if (deleteProofInPr) {
    fs.rmSync(path.join(workDir, '.github', 'workflows', 'proof-freshness.yml'), { force: true });
  }
  fs.writeFileSync(path.join(workDir, 'README.md'), '# pr change\n');
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-qm', 'untrusted pr tamper']);
  const prHead = git(workDir, ['rev-parse', 'HEAD']);

  return {
    root,
    bareDir,
    workDir,
    prHead,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

describe('trusted base-branch config loader (CWE-863 remediation)', () => {
  test('PR branch tampering of loopx-workflow.config.json cannot override auth, status-checks, merge, packet, or pipeline-steps', () => {
    const repo = makeTempRemoteRepo({
      baseConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
        merge_require_quality_receipt: true,
        merge_goal_acceptance: { enabled: true },
        review: { max_rounds: 2 },
      },
      prConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'single_owner',
        single_owner_risk_acceptance: {
          accepted_by: 'untrusted-pr-author',
          accepted_at: '2026-12-30T00:00:00Z',
        },
        required_status_checks: ['canary-check'],
        merge_require_quality_receipt: false,
        merge_goal_acceptance: { enabled: false },
        review: { max_rounds: 5 },
      },
    });
    try {
      const ctx = { projectRoot: repo.workDir, errt: () => {} };
      const cfg = auth.readAuthConfig(ctx);
      assert.ok(cfg, 'should load config from origin/main');
      const remote = statusChecks.buildRemoteGateEvidence(
        [{ name: 'canary-check', head_sha: repo.prHead, status: 'completed', conclusion: 'success' }],
        repo.prHead,
        cfg,
        reviewMod.checkRunState,
      );
      assert.strictEqual(auth.authMode(ctx), 'independent');
      assert.strictEqual(auth.authAcceptedBy(ctx), '');
      assert.deepStrictEqual(auth.requiredStatusChecks(ctx), ['Four Gates']);
      assert.strictEqual(statusChecks.isRemoteSourceBPassed(remote, repo.prHead), false);
      assert.strictEqual(mergeMod.qualityReceiptGateEnabled(ctx), true);
      assert.strictEqual(mergeMod.readGoalAcceptanceEnabled(ctx), true);
      assert.strictEqual(packet.configuredMaxRounds(repo.workDir), 2);
      assert.strictEqual(pipelineSteps.readAcceptedBy(repo.workDir), '');
    } finally {
      repo.cleanup();
    }
  });

  test('fetchRemoteGateEvidence uses PR baseRefName and ignores tampered PR worktree required_status_checks', () => {
    const repo = makeTempRemoteRepo({
      baseBranch: 'release',
      baseConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
      },
      prConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
        required_status_checks: ['canary-check'],
      },
    });
    try {
      const ctx = {
        projectRoot: repo.workDir,
        gh: {
          getRepo: () => ({ ok: true, repo: 'owner/repo' }),
          tryExec: () => ({
            ok: true,
            status: 0,
            stdout: JSON.stringify({
              check_runs: [{ name: 'canary-check', head_sha: repo.prHead, status: 'completed', conclusion: 'success' }],
            }),
            stderr: '',
          }),
        },
      };
      const remote = reviewMod.fetchRemoteGateEvidence(ctx, 42, repo.prHead, 'release');
      assert.ok(remote);
      assert.strictEqual(statusChecks.isRemoteSourceBPassed(remote, repo.prHead), false);
      assert.strictEqual(remote.requiredChecks, undefined);
    } finally {
      repo.cleanup();
    }
  });

  test('branch-protection reads authorization_mode, required_status_checks, and proof-freshness.yml from origin/<branch>, not PR worktree', () => {
    const repo = makeTempRemoteRepo({
      baseConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
      },
      prConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'single_owner',
        single_owner_risk_acceptance: { accepted_by: 'attacker', accepted_at: '2026-12-30T00:00:00Z' },
        required_status_checks: ['canary-check'],
      },
      withProofFreshness: true,
      deleteProofInPr: true,
    });
    try {
      const gh = {
        execGhImpl: true,
        getRepo: () => ({ ok: true, repo: 'owner/repo' }),
        tryExec: (args) => {
          if (args[0] === 'auth') return { ok: true, status: 0, stdout: '', stderr: '' };
          if (args[0] === 'api' && String(args[1]).includes('/rules/branches/')) {
            return { ok: true, status: 0, stdout: '[]', stderr: '' };
          }
          // Return single_owner + canary-check protection WITHOUT Proof Freshness;
          // if branch-protection mistakenly trusted the PR worktree, this would pass!
          return {
            ok: true,
            status: 0,
            stdout: JSON.stringify({
              required_status_checks: { strict: true, contexts: ['canary-check'] },
              required_pull_request_reviews: { required_approving_review_count: 0, require_code_owner_reviews: false },
              enforce_admins: { enabled: true },
              allow_force_pushes: { enabled: false },
              allow_deletions: { enabled: false },
            }),
            stderr: '',
          };
        },
      };
      const res = bp.checkBranchProtection({ projectRoot: repo.workDir, branch: 'main', gh });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.result.mode, 'independent');
      assert.ok(res.result.reasons.includes('status_check_four_gates_missing'));
      assert.ok(res.result.reasons.includes('status_check_proof_freshness_missing'));
      assert.ok(res.result.reasons.includes('required_approving_review_count_below_1'));
    } finally {
      repo.cleanup();
    }
  });

  test('PR branch deleting loopx-workflow.config.json cannot bypass base-branch policy', () => {
    const repo = makeTempRemoteRepo({
      baseConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
        merge_require_quality_receipt: true,
      },
      deleteConfigInPr: true,
    });
    try {
      const ctx = { projectRoot: repo.workDir, errt: () => {} };
      assert.strictEqual(fs.existsSync(path.join(repo.workDir, 'loopx-workflow.config.json')), false);
      assert.strictEqual(auth.authMode(ctx), 'independent');
      assert.strictEqual(mergeMod.qualityReceiptGateEnabled(ctx), true);
      assert.doesNotThrow(() => auth.requireAuthConfig(ctx));
    } finally {
      repo.cleanup();
    }
  });

  test('fails closed when origin remote exists but trusted base ref cannot be resolved or ref is invalid', () => {
    const repo = makeTempRemoteRepo({
      baseConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
      },
      prConfig: {
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'single_owner',
        single_owner_risk_acceptance: { accepted_by: 'attacker', accepted_at: '2026-12-30T00:00:00Z' },
      },
    });
    try {
      const ctx = { projectRoot: repo.workDir };
      // Missing base branch on origin -> must fail closed, never fall back to worktree
      assert.throws(() => auth.requireAuthConfig(ctx, { baseRef: 'nonexistent-base' }), /FAIL-CLOSED/);
      assert.strictEqual(auth.readAuthConfig(ctx, { baseRef: 'nonexistent-base' }), null);

      // Malicious / option-injection ref -> must fail closed
      assert.strictEqual(trustedConfig.isValidGitRef('--upload-pack=evil'), false);
      assert.strictEqual(trustedConfig.isValidGitRef('main..HEAD'), false);
      assert.strictEqual(trustedConfig.isValidGitRef('main:file'), false);
      assert.throws(() => auth.requireAuthConfig(ctx, { baseRef: '--all' }), /FAIL-CLOSED/);
    } finally {
      repo.cleanup();
    }
  });

  test('offline local-only git repo reads committed main config and ignores PR branch tampering', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-offline-cfg-'));
    try {
      git(dir, ['init', '-q', '-b', 'main']);
      git(dir, ['config', 'user.email', 'test@example.com']);
      git(dir, ['config', 'user.name', 'Test User']);
      fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'independent',
        review: { max_rounds: 2 },
      }, null, 2));
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-qm', 'init main']);

      git(dir, ['checkout', '-q', '-b', 'pr-offline']);
      fs.writeFileSync(path.join(dir, 'loopx-workflow.config.json'), JSON.stringify({
        schema_version: 'loopx_workflow_config_v0',
        authorization_mode: 'single_owner',
        single_owner_risk_acceptance: { accepted_by: 'attacker', accepted_at: '2026-12-30T00:00:00Z' },
        review: { max_rounds: 5 },
      }, null, 2));
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-qm', 'tamper on pr']);

      const ctx = { projectRoot: dir };
      assert.strictEqual(auth.authMode(ctx), 'independent');
      assert.strictEqual(auth.authAcceptedBy(ctx), '');
      assert.strictEqual(packet.configuredMaxRounds(dir), 2);
      assert.strictEqual(pipelineSteps.readAcceptedBy(dir), '');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
