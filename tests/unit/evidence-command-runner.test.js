'use strict';
const { test, describe, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const {
  tokenizeEvidenceCommand,
  validateEvidenceCommand,
  runEvidenceCommands,
} = require('../../lib/review/packet');
const { runHostDelegation } = require('../../lib/workflows/review');

const tmpDirs = [];
function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return String(r.stdout || '').trim();
}

function initGitRepo(prefix = 'lx-evid-repo-') {
  const dir = makeTmp(prefix);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.mkdirSync(path.join(dir, 'dir with spaces'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dir with spaces', 'note.txt'), 'hello world\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'initial commit message']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  return { dir, head };
}

function writeExecutable(dir, name, script) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${script}\n`, { mode: 0o755 });
  return file;
}

describe('tokenizeEvidenceCommand & validateEvidenceCommand', () => {
  test('tokenizes quoted arguments with spaces cleanly without shell expansion', () => {
    const t1 = tokenizeEvidenceCommand('git log -n 1 --format="%H %s"');
    assert.strictEqual(t1.ok, true);
    assert.deepStrictEqual(t1.tokens, ['git', 'log', '-n', '1', '--format=%H %s']);

    const t2 = tokenizeEvidenceCommand("git diff -- 'dir with spaces/note.txt'");
    assert.strictEqual(t2.ok, true);
    assert.deepStrictEqual(t2.tokens, ['git', 'diff', '--', 'dir with spaces/note.txt']);

    const t3 = tokenizeEvidenceCommand('gh pr view 42 --repo owner/demo --json "number,title,state"');
    assert.strictEqual(t3.ok, true);
    assert.deepStrictEqual(t3.tokens, ['gh', 'pr', 'view', '42', '--repo', 'owner/demo', '--json', 'number,title,state']);
  });

  test('allows read-only git and gh commands', () => {
    const allowed = [
      'git diff HEAD~1..HEAD',
      'git --no-pager show HEAD --stat',
      'git log -n 5 --oneline',
      'git status --short',
      'git rev-parse HEAD',
      'gh pr view 42 --repo owner/demo --json number,title',
      'gh pr diff 42 --repo owner/demo --name-only',
      'gh pr checks 42 --repo owner/demo',
      'gh pr list --repo owner/demo --state open',
      'gh api repos/owner/demo/pulls/42',
      'gh api --method GET repos/owner/demo/pulls/42',
    ];
    for (const cmd of allowed) {
      const res = validateEvidenceCommand(cmd);
      assert.strictEqual(res.ok, true, `expected allowed: ${cmd} (got ${res.reason})`);
    }
  });

  test('rejects shell metacharacters, command substitution, pipes, redirections, and control chars', () => {
    const rejected = [
      'gh pr view 42; touch /tmp/pwn',
      'git status && id',
      'git status || id',
      'git status | cat',
      'git log $(id)',
      'git log `id`',
      'git status > /tmp/out',
      'git diff < /etc/passwd',
      'git status\nid',
      'git status\rid',
      'git diff -- "unterminated',
      "git diff -- 'unterminated",
      'git diff -- foo\\bar',
    ];
    for (const cmd of rejected) {
      const res = validateEvidenceCommand(cmd);
      assert.strictEqual(res.ok, false, `expected rejected: ${JSON.stringify(cmd)}`);
    }
  });

  test('rejects unlisted binaries, non-readonly subcommands, and dangerous flags', () => {
    const rejected = [
      'bash -c "id"',
      'sh -c "id"',
      'echo evidence-ok',
      'node -e "console.log(1)"',
      '/usr/bin/git status',
      'git push origin main',
      'git checkout -b evil',
      'git config user.name evil',
      'git -c core.fsmonitor=evil status',
      'git -C /tmp status',
      'git --git-dir=/tmp/.git status',
      'git diff --upload-pack=evil',
      'git diff --exec=evil',
      'git diff --ext-diff',
      'git diff --textconv',
      'git diff --output=/tmp/pwn',
      'git diff --no-index /etc/hosts /dev/null',
      'gh pr comment 42 --body hi',
      'gh pr merge 42',
      'gh pr edit 42 --title x',
      'gh auth token',
      'gh api --method POST repos/o/r/issues',
      'gh api --method=DELETE repos/o/r/issues/1',
      'gh api -X PATCH repos/o/r/issues/1',
      'gh api -XPOST repos/o/r/issues',
      'gh api -f body=hi repos/o/r/issues/1/comments',
      'gh api -F count=1 repos/o/r/issues',
      'gh api --input /tmp/body.json repos/o/r/issues',
      'gh pr view 42 --web',
    ];
    for (const cmd of rejected) {
      const res = validateEvidenceCommand(cmd);
      assert.strictEqual(res.ok, false, `expected rejected: ${cmd}`);
    }
  });
});

describe('runEvidenceCommands execution & fail-closed blocking', () => {
  test('executes allowlisted git/gh commands with shell:false and blocks injection payloads without side effects', () => {
    const { dir, head } = initGitRepo();
    const binDir = makeTmp('lx-evid-bin-');
    const canary = path.join(dir, 'canary.txt');
    writeExecutable(binDir, 'gh', 'printf "ARGV:" ; printf " [%s]" "$@" ; printf "\\n"');

    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
    const out = runEvidenceCommands([
      'git rev-parse HEAD',
      'git log -n 1 --format="%H %s"',
      'git show HEAD:"dir with spaces/note.txt"',
      'gh pr view 42 --repo owner/demo --json "number,title"',
      `gh pr view 42; printf 'LOOPX_CMDI_MARKER\\n' > ${canary}`,
      `git status && touch ${canary}`,
      `git log $(touch ${canary})`,
      `git diff --output=${canary}`,
    ], { cwd: dir, env });

    assert.strictEqual(fs.existsSync(canary), false, 'canary file must NOT be created');
    assert.ok(out.includes(head), 'git rev-parse HEAD output should appear');
    assert.ok(out.includes(`${head} initial commit message`), 'quoted --format argument should work');
    assert.ok(out.includes('hello world'), 'quoted path with spaces should work');
    assert.ok(
      out.includes('ARGV: [pr] [view] [42] [--repo] [owner/demo] [--json] [number,title]'),
      `gh should receive exact argv tokens: ${out}`,
    );
    const blockedMatches = out.match(/\[BLOCKED\] disallowed evidence command:/g) || [];
    assert.strictEqual(blockedMatches.length, 4, `expected 4 blocked entries, got ${blockedMatches.length}`);
  });
});

describe('runHostDelegation hardened evidence runner', () => {
  test('reuses safe gh pr diff and routes remaining evidence commands through allowlisted runner', async () => {
    const { dir, head } = initGitRepo('lx-host-evid-');
    const binDir = makeTmp('lx-host-bin-');
    const canary = path.join(dir, 'host-canary.txt');
    writeExecutable(binDir, 'gh', 'printf "GH_OK:%s\\n" "$*"');
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };

    const packet = {
      schema_version: 'pull_request_review_packet_v0',
      repository: 'owner/demo',
      agent_response_contract: { review_execution_contract: { policy_revision: 28 } },
      pull_requests: [{
        number: 42,
        head_oid: head,
        review_action_kind: 'fresh_audit',
        evidence_commands: [
          'gh pr diff 42 --repo owner/demo',
          'git rev-parse --short HEAD',
          `gh pr view 42; printf 'LOOPX_CMDI_MARKER\\n' > ${canary}`,
        ],
      }],
    };
    const diffText = 'diff --git a/a.js b/a.js\n+const x = 1;\n';
    const ctx = {
      projectRoot: dir,
      env,
      registryPath: '',
      branch: () => 'feature/demo',
      out: () => {},
      errt: () => {},
      loopxRun: () => ({ status: 0, stdout: JSON.stringify(packet), stderr: '' }),
      gh: {
        tryExec: (args) => {
          if (args[0] === 'pr' && args[1] === 'diff') return { ok: true, stdout: diffText, stderr: '' };
          if (args[0] === 'api' && String(args[1]).includes('/check-runs')) return { ok: true, stdout: '[]', stderr: '' };
          if (args[0] === 'pr' && args[1] === 'view') return { ok: true, stdout: JSON.stringify({ comments: [] }), stderr: '' };
          return { ok: false, stdout: '', stderr: 'not found' };
        },
      },
    };
    const snap = {
      pr: {
        number: 42,
        headRefOid: head,
        headRefName: 'feature/demo',
        baseRefName: 'main',
        baseRefOid: head,
        body: '<!-- loopx-meta: {"goal_id": "goal-demo", "feature": "demo"} -->',
        comments: [],
      },
    };

    const rc = await runHostDelegation(ctx, {
      pr: 42,
      prepare: true,
      json: true,
      allowUnverifiedGates: true,
      goalId: 'goal-demo',
    }, { repo: 'owner/demo', head, snap });

    assert.strictEqual(rc, 0);
    assert.strictEqual(fs.existsSync(canary), false, 'host delegation must NOT execute injected command');
    const workDir = path.join(dir, '.loopx', 'tmp', `review-pr42-${head.slice(0, 10)}`);
    const evidenceMd = fs.readFileSync(path.join(workDir, 'evidence-output.md'), 'utf8');
    assert.match(evidenceMd, /复用已拉取 PR diff/);
    assert.ok(evidenceMd.includes(head.slice(0, 7)), 'safe git rev-parse output should be present');
    assert.match(evidenceMd, /\[BLOCKED\] disallowed evidence command:/);
  });
});

describe('authentic-review.js CMDI regression', () => {
  test('semicolon-chained payload in packet.json evidence_commands does not create canary file', async () => {
    const { runAuthenticReview } = require('../../lib/workflows/authentic-review');
    const { dir, head } = initGitRepo('lx-cli-cmdi-');
    const binDir = makeTmp('lx-cli-bin-');
    const tmpDir = makeTmp('lx-cli-tmp-');
    const canary = path.join(dir, 'cmdi-canary.txt');
    const packetFile = path.join(dir, 'packet.json');
    const diffFile = path.join(dir, 'pr.diff');

    fs.writeFileSync(diffFile, 'diff --git a/demo.js b/demo.js\n+const ok = 1;\n');
    fs.writeFileSync(packetFile, JSON.stringify({
      schema_version: 'pull_request_review_packet_v0',
      repository: 'owner/demo',
      agent_response_contract: { review_execution_contract: { policy_revision: 28 } },
      pull_requests: [{
        number: 42,
        head_oid: head,
        headRefOid: head,
        headRefName: 'feature/demo',
        title: 'demo',
        review_action_kind: 'review',
        review_template: {
          schema: 'pr_review_five_block_template_v0',
          sections: ['动机', '改动思路', '具体改动', '对主干的风险', '我的整体评价']
            .map((label) => ({ label, minimum_prose_characters: 10, agent_instruction: `${label}约束` })),
          output_hint: 'ok',
        },
        review_plan: { required_evidence_ids: [], applicability: { behavior_bearing_change: false } },
        evidence_commands: [
          `gh pr view 42; printf 'LOOPX_CMDI_MARKER\\n' > ${canary}`,
        ],
        motivation: 'demo motivation',
      }],
    }, null, 2));

    writeExecutable(binDir, 'gh', `
if [[ "$*" == *"pr view"* ]]; then
  echo '{"headRefOid":"${head}","headRefName":"feature/demo","changedFiles":1,"comments":[]}'
  exit 0
fi
if [[ "$*" == *"check-runs"* ]]; then
  echo '[{"check_runs":[]}]'
  exit 0
fi
if [[ "$*" == *"pr checks"* ]]; then
  echo '[]'
  exit 0
fi
echo '{}'
`);
    writeExecutable(binDir, 'loopx', `
if [[ "$*" == *"--print-policy-revision"* ]]; then
  echo '28'
  exit 0
fi
if [[ "$*" == *"--check-result"* ]]; then
  echo '{"ok":true,"approval_consistent":true,"errors":[]}'
  exit 0
fi
echo '{}'
`);
    writeExecutable(binDir, 'codex', `
cat >/dev/null
cat <<'JSON'
{"verdict":"APPROVE","findings":[],"review_body":"## 动机\\n测试动机说明\\n## 改动思路\\n测试改动思路\\n## 具体改动\\n测试具体改动\\n## 对主干的风险\\n测试风险说明\\n## 我的整体评价\\nAPPROVE\\nReviewer: codex","reviewer":{"actor_kind":"model_agent","declaration_source":"self_reported","declared_model":"codex","declared_provider":"openai"},"headOid":"${head}"}
JSON
`);

    let stdout = '';
    let stderr = '';
    await runAuthenticReview([
      '--pr', '42',
      '--repo', 'owner/demo',
      '--packet-file', packetFile,
      '--diff-file', diffFile,
      '--agent-bin', 'codex',
      '--allow-pending-ci',
      '--no-publish',
    ], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        LOOPX_BIN: path.join(binDir, 'loopx'),
        LOOPX_TMP_DIR: tmpDir,
        REVIEW_KEEP_PROMPT: '1',
      },
      stdout: (s) => { stdout += s; },
      stderr: (s) => { stderr += s; },
    });

    assert.strictEqual(fs.existsSync(canary), false, `canary file must NOT be created (out=${stdout} err=${stderr})`);
    const runDirs = fs.readdirSync(tmpDir).filter((d) => d.startsWith('review-pr42-'));
    assert.ok(runDirs.length >= 1, `expected review run dir in ${tmpDir}, out=${stdout} err=${stderr}`);
    const evidenceMd = fs.readFileSync(path.join(tmpDir, runDirs[0], 'evidence-output.md'), 'utf8');
    assert.match(evidenceMd, /\[BLOCKED\] disallowed evidence command:/);
  });
});
