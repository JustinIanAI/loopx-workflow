'use strict';
/**
 * Hermetic test repository:
 * - clone the current committed HEAD into a temp independent repo;
 * - apply the current working-tree diff so local uncommitted fixes are tested;
 * - never point tests at the developer's real checkout.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const REAL_PROJECT_ROOT = path.resolve(__dirname, '../../..');
let sequence = 0;
const activeRoots = new Set();

process.on('exit', () => {
  for (const root of activeRoots) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
});

function digest(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (_) {
    return 'missing';
  }
}

function filesUnder(dir) {
  const out = [];
  function walk(current) {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  }
  walk(dir);
  return out.sort();
}

function snapshotRealProject() {
  const registry = path.join(REAL_PROJECT_ROOT, '.loopx/registry.json');
  const config = path.join(REAL_PROJECT_ROOT, 'loopx-workflow.config.json');
  const branch = execFileSync('git', ['-C', REAL_PROJECT_ROOT, 'branch', '--show-current'], { encoding: 'utf8' }).trim();
  return {
    registry: digest(registry),
    config: digest(config),
    branch,
    goals: filesUnder(path.join(REAL_PROJECT_ROOT, '.loopx/goals')),
    reviews: filesUnder(path.join(REAL_PROJECT_ROOT, '.loopx/cache/reviews')),
  };
}

function assertRealProjectUnchanged(before) {
  const after = snapshotRealProject();
  const changed = Object.keys(before).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  if (changed.length) {
    throw new Error(`真实项目根被测试修改: ${changed.join(', ')}`);
  }
}

function createHermeticRepo(options = {}) {
  sequence += 1;
  const prefix = options.prefix || 'loopx-hermetic-';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${process.pid}-${sequence}-`));
  activeRoots.add(root);
  try {
    const head = execFileSync('git', ['-C', REAL_PROJECT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['clone', '--no-hardlinks', '--quiet', REAL_PROJECT_ROOT, root], { stdio: 'ignore' });
    try {
      execFileSync('git', ['-C', root, 'remote', 'set-head', 'origin', '-a'], { stdio: 'ignore' });
    } catch (_) {
      // Local clones can omit origin/HEAD; tests that need it set their own
      // explicit base refs, so this is best-effort.
    }
    try {
      const remoteRefs = execFileSync('git', [
        '-C', root, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin',
      ], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
      const preferred = remoteRefs.find((ref) => ref === 'refs/remotes/origin/main')
        || remoteRefs.find((ref) => ref === 'refs/remotes/origin/master')
        || remoteRefs[0];
      if (preferred) {
        execFileSync('git', ['-C', root, 'symbolic-ref', 'refs/remotes/origin/HEAD', preferred], { stdio: 'ignore' });
      }
    } catch (_) {
      // The test can still pass an explicit base ref when no remote refs exist.
    }
    try {
      const headSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', root, 'update-ref', 'refs/remotes/origin/main', headSha], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { stdio: 'ignore' });
    } catch (_) {
      // Base-ref discovery will fail closed if the fixture cannot provide one.
    }
    const branch = options.branch || `test/hermetic-${process.pid}-${sequence}`;
    execFileSync('git', ['-C', root, 'checkout', '-q', '-B', branch, head], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'config', 'user.email', 'hermetic@example.com'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'config', 'user.name', 'hermetic'], { stdio: 'ignore' });

    // Keep local uncommitted production changes visible without touching the real tree.
    const diff = execFileSync('git', ['-C', REAL_PROJECT_ROOT, 'diff', '--binary', 'HEAD'], { encoding: 'utf8' });
    if (diff.trim()) {
      execFileSync('git', ['-C', root, 'apply', '--binary', '-'], { input: diff, stdio: ['pipe', 'ignore', 'pipe'] });
    }

    const runtime = path.join(root, '.loopx-runtime');
    const home = path.join(root, '.home');
    const tmp = path.join(root, '.loopx/tmp');
    const registry = path.join(root, '.loopx/registry.json');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(tmp, { recursive: true });
    fs.mkdirSync(path.join(root, '.loopx/cache/reviews'), { recursive: true });
    fs.writeFileSync(registry, JSON.stringify({
      schema_version: '0.1',
      common_runtime_root: runtime,
      goals: [],
    }, null, 2) + '\n');

    const configPath = path.join(root, 'loopx-workflow.config.json');
    if (options.config === 'none') {
      fs.rmSync(configPath, { force: true });
    }

    const env = {
      ...process.env,
      HOME: home,
      CODEX_HOME: path.join(root, '.codex'),
      LOOPX_RUNTIME_ROOT: runtime,
      LOOPX_REGISTRY: registry,
      LOOPX_TMP_DIR: tmp,
    };
    delete env.LOOPX_WORKFLOW_CONFIG;

    return {
      root,
      branch,
      registry,
      runtime,
      home,
      tmp,
      loopxFlow: path.join(root, 'bin/loopx-flow'),
      env,
      cleanup() {
        activeRoots.delete(root);
        try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
      },
    };
  } catch (error) {
    activeRoots.delete(root);
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
    throw error;
  }
}

module.exports = {
  REAL_PROJECT_ROOT,
  createHermeticRepo,
  snapshotRealProject,
  assertRealProjectUnchanged,
};
