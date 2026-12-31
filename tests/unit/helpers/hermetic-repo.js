'use strict';
/**
 * Hermetic test repository:
 * - clone the current committed HEAD into a temp independent repo;
 * - point origin at a temp bare repo so tests cannot push to the real checkout;
 * - apply the current working-tree diff so local uncommitted fixes are tested;
 * - copy non-ignored untracked production files so local new files are visible;
 * - never point tests at the developer's real checkout.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { fastCopyDir } = require('./fake-adapters');

const REAL_PROJECT_ROOT = path.resolve(__dirname, '../../..');
const TRACKED_SNAPSHOT_FILES = [
  'bin/loopx-flow',
  'lib/paths.js',
  'scripts/run-unit-tests.mjs',
  'package.json',
];
let sequence = 0;
const activeRoots = new Set();
let templateRepo = null;

process.on('exit', () => {
  for (const root of activeRoots) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
  if (templateRepo && templateRepo.root) {
    try { fs.rmSync(templateRepo.root, { recursive: true, force: true }); } catch (_) {}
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

function copyUntrackedProductionFiles(targetRoot) {
  let output;
  try {
    output = execFileSync('git', [
      '-C', REAL_PROJECT_ROOT, 'ls-files', '--others', '--exclude-standard', '-z',
    ], { encoding: 'buffer' });
  } catch (_) {
    return;
  }
  for (const rel of output.toString('utf8').split('\0').filter(Boolean)) {
    if (!/^(bin|lib|scripts|skills)\//.test(rel)) continue;
    const source = path.join(REAL_PROJECT_ROOT, rel);
    let stat;
    try { stat = fs.lstatSync(source); } catch (_) { continue; }
    if (!stat.isFile()) continue;
    const target = path.join(targetRoot, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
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
    tracked: Object.fromEntries(TRACKED_SNAPSHOT_FILES.map((rel) => [
      rel,
      digest(path.join(REAL_PROJECT_ROOT, rel)),
    ])),
  };
}

function diffSnapshots(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

function assertRealProjectUnchanged(before) {
  const after = snapshotRealProject();
  const changed = diffSnapshots(before, after);
  if (changed.length) {
    throw new Error(`真实项目根被测试修改: ${changed.join(', ')}`);
  }
}

function readSharedHermeticTemplate(sharedRoot) {
  const bareOrigin = path.join(sharedRoot, '.git', 'hermetic-origin.git');
  const metaPath = path.join(sharedRoot, '.git', 'hermetic-template.json');
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta && typeof meta.head === 'string' && meta.head) {
        return {
          root: sharedRoot,
          head: meta.head,
          bareOrigin: typeof meta.bareOrigin === 'string' && meta.bareOrigin ? meta.bareOrigin : bareOrigin,
        };
      }
    } catch (_) {}
  }
  const head = execFileSync('git', ['-C', sharedRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return { root: sharedRoot, head, bareOrigin };
}

function buildHermeticTemplate() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `loopx-hermetic-tpl-${process.pid}-`));
  try {
    const head = execFileSync('git', ['-C', REAL_PROJECT_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['clone', '--no-hardlinks', '--quiet', REAL_PROJECT_ROOT, root], { stdio: 'ignore' });
    const bareOrigin = path.join(root, '.git', 'hermetic-origin.git');
    execFileSync('git', ['init', '--bare', '--quiet', bareOrigin], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'remote', 'set-url', 'origin', bareOrigin], { stdio: 'ignore' });
    execFileSync('git', [
      '-C', root, 'push', '--quiet', 'origin',
      `${head}:refs/heads/main`, `${head}:refs/heads/master`,
    ], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'fetch', '--quiet', 'origin'], { stdio: 'ignore' });
    execFileSync('git', [
      '-C', root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main',
    ], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'config', 'user.email', 'hermetic@example.com'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'config', 'user.name', 'hermetic'], { stdio: 'ignore' });

    // Keep local uncommitted production changes visible without touching the real tree.
    // ADR-0034: write the diff to a temp patch file and pass the PATH to `git apply`
    // instead of piping it through stdin. A >256KB binary+text diff over a synchronous
    // stdin pipe can deadlock (observed 601s) because the child fills its stdout pipe
    // while the parent is still writing stdin. A file argument has no such coupling.
    const patchPath = path.join(root, '.git', `hermetic-wt-${process.pid}.patch`);
    try {
      const diffBuf = execFileSync('git', ['-C', REAL_PROJECT_ROOT, 'diff', '--binary', 'HEAD'], {
        maxBuffer: 64 * 1024 * 1024,
      });
      if (diffBuf.length > 0) {
        fs.writeFileSync(patchPath, diffBuf);
        execFileSync('git', ['-C', root, 'apply', '--binary', patchPath], { stdio: ['ignore', 'ignore', 'pipe'] });
      }
    } finally {
      try { fs.rmSync(patchPath, { force: true }); } catch (_) {}
    }
    copyUntrackedProductionFiles(root);

    fs.mkdirSync(path.join(root, '.loopx-runtime'), { recursive: true });
    fs.mkdirSync(path.join(root, '.home'), { recursive: true });
    fs.mkdirSync(path.join(root, '.loopx/tmp'), { recursive: true });
    fs.mkdirSync(path.join(root, '.loopx/cache/reviews'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.git', 'hermetic-template.json'),
      JSON.stringify({ head, bareOrigin }) + '\n',
    );
    return { root, head, bareOrigin };
  } catch (error) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
    throw error;
  }
}

function getHermeticTemplate(templateDirOverride) {
  const shared = templateDirOverride || process.env.LOOPX_TEST_HERMETIC_TEMPLATE;
  if (shared && fs.existsSync(shared) && fs.existsSync(path.join(shared, '.git'))) {
    return readSharedHermeticTemplate(shared);
  }
  if (templateRepo && fs.existsSync(templateRepo.root)) return templateRepo;
  templateRepo = buildHermeticTemplate();
  return templateRepo;
}

function prepareSharedTemplates(inheritedEnv = process.env) {
  const env = inheritedEnv || process.env;
  const inheritedSandbox = env.LOOPX_TEST_SANDBOX_TEMPLATE || '';
  const inheritedHermetic = env.LOOPX_TEST_HERMETIC_TEMPLATE || '';
  let ownedSandbox = null;
  let ownedHermetic = null;
  try {
    const sandboxTemplate = inheritedSandbox && fs.existsSync(inheritedSandbox)
      ? inheritedSandbox
      : (ownedSandbox = require('./m0-sandbox').buildTemplateSandbox());
    const hermeticTemplate = inheritedHermetic && fs.existsSync(inheritedHermetic)
      && fs.existsSync(path.join(inheritedHermetic, '.git'))
      ? inheritedHermetic
      : (ownedHermetic = buildHermeticTemplate().root);
    return {
      sandboxTemplate,
      hermeticTemplate,
      env: {
        LOOPX_TEST_SANDBOX_TEMPLATE: sandboxTemplate,
        LOOPX_TEST_HERMETIC_TEMPLATE: hermeticTemplate,
      },
      cleanup() {
        if (ownedSandbox) {
          try { fs.rmSync(ownedSandbox, { recursive: true, force: true }); } catch (_) {}
        }
        if (ownedHermetic) {
          try { fs.rmSync(ownedHermetic, { recursive: true, force: true }); } catch (_) {}
        }
      },
    };
  } catch (error) {
    if (ownedSandbox) {
      try { fs.rmSync(ownedSandbox, { recursive: true, force: true }); } catch (_) {}
    }
    if (ownedHermetic) {
      try { fs.rmSync(ownedHermetic, { recursive: true, force: true }); } catch (_) {}
    }
    throw error;
  }
}

function createHermeticRepo(options = {}) {
  sequence += 1;
  const prefix = options.prefix || 'loopx-hermetic-';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${process.pid}-${sequence}-`));
  activeRoots.add(root);
  try {
    const tpl = getHermeticTemplate(options.templateDir);
    fastCopyDir(tpl.root, root);
    const bareOrigin = path.join(root, '.git', 'hermetic-origin.git');
    const gitConfigPath = path.join(root, '.git', 'config');
    const gitCfg = fs.readFileSync(gitConfigPath, 'utf8');
    fs.writeFileSync(gitConfigPath, gitCfg.split(tpl.bareOrigin).join(bareOrigin));
    const branch = options.branch || `test/hermetic-${process.pid}-${sequence}`;
    execFileSync('git', ['-C', root, 'checkout', '-q', '-B', branch, tpl.head], { stdio: 'ignore' });

    const runtime = path.join(root, '.loopx-runtime');
    const home = path.join(root, '.home');
    const tmp = path.join(root, '.loopx/tmp');
    const registry = path.join(root, '.loopx/registry.json');
    fs.writeFileSync(registry, JSON.stringify({
      schema_version: '0.1',
      common_runtime_root: runtime,
      goals: [],
    }, null, 2) + '\n');

    const configPath = path.join(root, 'loopx-workflow.config.json');
    if (options.config === 'none') {
      fs.rmSync(configPath, { force: true });
      const tmpIdx = path.join(root, '.git', `hermetic-none-index-${process.pid}-${sequence}`);
      try {
        const envIdx = { ...process.env, GIT_INDEX_FILE: tmpIdx };
        execFileSync('git', ['-C', root, 'read-tree', 'origin/main'], { env: envIdx, stdio: 'ignore' });
        execFileSync('git', ['-C', root, 'update-index', '--force-remove', 'loopx-workflow.config.json'], { env: envIdx, stdio: 'ignore' });
        const tree = execFileSync('git', ['-C', root, 'write-tree'], { env: envIdx, encoding: 'utf8' }).trim();
        const noCfgCommit = execFileSync(
          'git',
          ['-C', root, 'commit-tree', tree, '-p', tpl.head, '-m', 'test: remove config on hermetic base'],
          { encoding: 'utf8' }
        ).trim();
        execFileSync('git', ['-C', root, 'update-ref', 'refs/remotes/origin/main', noCfgCommit], { stdio: 'ignore' });
        execFileSync('git', ['-C', root, 'update-ref', 'refs/remotes/origin/master', noCfgCommit], { stdio: 'ignore' });
        execFileSync('git', ['-C', root, 'update-ref', 'refs/heads/main', noCfgCommit], { stdio: 'ignore' });
        execFileSync('git', ['-C', root, 'reset', '--soft', '-q', noCfgCommit], { stdio: 'ignore' });
      } finally {
        try { fs.rmSync(tmpIdx, { force: true }); } catch (_) {}
      }
    }

    /** @type {Record<string, string | undefined>} */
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
  buildHermeticTemplate,
  getHermeticTemplate,
  prepareSharedTemplates,
  createHermeticRepo,
  snapshotRealProject,
  diffSnapshots,
  assertRealProjectUnchanged,
};
