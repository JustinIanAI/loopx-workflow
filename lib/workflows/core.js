// @ts-check
'use strict';

/**
 * Basic lifecycle commands: doctor / gc / init / feature / context / archive.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawnSync } = require('node:child_process');
const paths = require('../paths');
const prProgram = require('../pr-program');
const { FlowFailure, COLOR } = require('./runtime');
const auth = require('./auth-gate'), ciScaffold = require('../infra/ci-scaffold');
const { inspectProjectRegistry, projectGoalAmbiguity, featureBoundGoals, findGoalInProject, readGoalStateStatus, isPartialGoalStatus, isActiveGoalStatus, effectiveGoalStatus } = require('../goal-registry');

/** @param {any} ctx */
async function cmdDoctor(ctx) {
  const { runDoctor } = require('./doctor');
  const env = { ...ctx.env, LOOPX_REGISTRY_PATH: ctx.registryPath, LOOPX_REGISTRY_EXPLICIT: ctx.registryExplicit ? '1' : '0' };
  return runDoctor({
    projectRoot: ctx.projectRoot,
    workflowRoot: ctx.workflowRoot,
    env,
    stdout: (s) => ctx.out(s),
    stderr: (s) => ctx.errt(s),
  });
}

/** @param {any} ctx @param {string[]} argv */
function cmdGc(ctx, argv) {
  let days = 14;
  let force = false;
  let asJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--days') { days = Number(argv[++i]); }
    else if (a === '--force') force = true;
    else if (a === '--json') asJson = true;
    else if (a === '-h' || a === '--help') { ctx.out('用法: loopx-flow gc [--days N] [--force] [--json]\n'); return 0; }
    else throw new FlowFailure(`[-] 未知参数: ${a}`, 2);
  }
  if (!Number.isFinite(days) || days < 0) throw new FlowFailure('[FAIL-CLOSED] --days 必须是非负数字。', 2);
  const res = paths.gcWorkspaceArtifacts({ repoRoot: ctx.projectRoot, tmpDir: ctx.tmpDir, days, force });
  if (asJson) ctx.out(JSON.stringify(res, null, 2) + '\n');
  else ctx.out(`[✓] GC 完成 (days=${res.days}, force=${res.force}): 清理 ${res.removedCount} 项 (cache=${res.cache.removed.length}, tmp=${res.tmp.removed.length})，保护活跃项 ${res.skippedActiveCount}，跳过符号链接 ${res.skippedSymlinkCount}。\n`);
  return 0;
}

/**
 * Snapshot a filesystem entry before init writes so a later failure (for
 * example a failed `loopx bootstrap`) can restore the exact pre-init state.
 * @param {string} targetPath
 */
function snapshotPathState(targetPath) {
  let lst = null;
  try { lst = fs.lstatSync(targetPath); } catch (_) {}
  if (!lst) return { kind: 'absent', path: targetPath };
  if (lst.isSymbolicLink()) {
    const link = fs.readlinkSync(targetPath);
    let realState = { kind: 'absent', path: '' };
    try {
      const real = fs.realpathSync(targetPath);
      const st = fs.statSync(real);
      if (st.isFile()) realState = { kind: 'file', path: real, content: fs.readFileSync(real), mode: st.mode };
      else if (st.isDirectory()) realState = { kind: 'dir', path: real };
    } catch (_) {}
    return { kind: 'symlink', path: targetPath, link, realState };
  }
  if (lst.isFile()) return { kind: 'file', path: targetPath, content: fs.readFileSync(targetPath), mode: lst.mode };
  if (lst.isDirectory()) return { kind: 'dir', path: targetPath };
  return { kind: 'other', path: targetPath };
}

/** @param {ReturnType<typeof snapshotPathState>} snap */
function restorePathState(snap) {
  if (!snap || !snap.path) return;
  if (snap.kind === 'absent') {
    try { fs.rmSync(snap.path, { force: true }); } catch (_) {}
    return;
  }
  if (snap.kind === 'file') {
    try {
      if (fs.existsSync(snap.path) && fs.readFileSync(snap.path).equals(snap.content)) return;
      fs.rmSync(snap.path, { force: true });
      fs.writeFileSync(snap.path, snap.content, { mode: snap.mode });
      fs.chmodSync(snap.path, snap.mode);
    } catch (_) {}
    return;
  }
  if (snap.kind === 'symlink') {
    try {
      let currentLink = '';
      try { currentLink = fs.readlinkSync(snap.path); } catch (_) {}
      if (currentLink !== snap.link) {
        fs.rmSync(snap.path, { force: true });
        fs.symlinkSync(snap.link, snap.path);
      }
      if (snap.realState) restorePathState(snap.realState);
    } catch (_) {}
  }
}

/** @param {string} projectRoot */
function resolveInitHookPath(projectRoot) {
  const r = spawnSync('git', ['-C', projectRoot, 'rev-parse', '--git-path', 'hooks/pre-commit'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  const raw = r.status === 0 && r.stdout ? r.stdout.trim() : '';
  if (!raw) return '';
  return path.isAbsolute(raw) ? raw : path.resolve(projectRoot, raw);
}

/** @param {any} ctx @param {string[]} [argv] */
async function cmdInit(ctx, argv = []) {
  let noGitignore = false, withCi = false;
  for (const arg of argv) {
    if (arg === '--no-gitignore') noGitignore = true;
    else if (arg === '--with-ci') withCi = true;
    else if (arg === '-h' || arg === '--help') { ctx.out('用法: loopx-flow init [--no-gitignore] [--with-ci]\n'); return 0; }
    else throw new FlowFailure(`[-] 未知参数: ${arg}（用法: loopx-flow init [--no-gitignore] [--with-ci]）`, 2);
  }
  ctx.requireGoalProjectRoot();
  if (!ctx.loopx.available && ctx.loopx.availability && ctx.loopx.availability.source === 'EXPLICIT') {
    throw new FlowFailure(`[-] [FAIL-CLOSED] ${ctx.loopx.availability.error || '显式 loopx 可执行路径无效'}`);
  }
  const configFile = auth.authConfigPath(ctx);
  const ignoreFile = path.join(ctx.projectRoot, '.gitignore');
  const hookPath = resolveInitHookPath(ctx.projectRoot);
  const hookDir = hookPath ? path.dirname(hookPath) : '';
  const preInit = {
    ignore: snapshotPathState(ignoreFile),
    hook: hookPath ? snapshotPathState(hookPath) : null,
    hookDirExisted: hookDir ? fs.existsSync(hookDir) : true,
    loopxDirExisted: fs.existsSync(path.join(ctx.projectRoot, '.loopx')),
    tmpDirExisted: fs.existsSync(path.join(ctx.projectRoot, '.loopx', 'tmp')),
    createdDirs: [],
  };
  for (const rel of ['specs', 'specs/features', 'specs/archive']) {
    if (!fs.existsSync(path.join(ctx.projectRoot, rel))) preInit.createdDirs.push(rel);
  }
  let createdAuthConfig = false, ciResult = null;
  try {
    if (fs.existsSync(configFile)) {
      auth.requireAuthConfig(ctx);
      ctx.out(`${COLOR.green}[✓] 授权配置已存在: ${configFile} (authorization_mode=${auth.authMode(ctx)})${COLOR.nc}\n`);
    } else {
      ctx.out(`\n${COLOR.blue}==> Gate 授权模式确认 (REQ-AUTH-MODE-1，不静默默认)...${COLOR.nc}\n`);
      if (!ctx.isTTY) throw new FlowFailure('[-] [FAIL-CLOSED] 首次 init 必须在 TTY 下确认 authorization_mode；非 TTY 拒绝静默默认。');
      ctx.out('  1) independent  多账号：Draft PR 上第二 GitHub 账号 gate=1 评论（账号级分离）\n');
      ctx.out('  2) single_owner 单人维护：TTY + 风险接受；Gate2 走 release-approve\n');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
      const choice = String(await ask('选择 authorization_mode [1/2]: ')).trim();
      const mode = choice === '1' ? 'independent' : choice === '2' ? 'single_owner' : '';
      if (!mode) { rl.close(); throw new FlowFailure(`[-] [FAIL-CLOSED] 无效选择: ${choice}`); }
      let acceptedBy = '';
      let acceptedAt = '';
      if (mode === 'single_owner') {
        if (!ctx.gh.getRepo().ok) { rl.close(); throw new FlowFailure('[-] [FAIL-CLOSED] single_owner 需要 gh 读取 accepted_by login'); }
        acceptedBy = auth.ghLogin(ctx);
        if (!acceptedBy) { rl.close(); throw new FlowFailure('[-] [FAIL-CLOSED] 无法读取 gh api user login'); }
        const confirm = String(await ask('风险接受：single_owner 不提供自然人分离，确认接受？输入 YES: ')).trim();
        if (confirm !== 'YES') { rl.close(); throw new FlowFailure('[-] [FAIL-CLOSED] 未接受 single_owner 风险，配置未写入'); }
        acceptedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      }
      rl.close();
      auth.writeAuthConfig(ctx, mode, acceptedBy, acceptedAt);
      createdAuthConfig = true;
      auth.requireAuthConfig(ctx);
      ctx.out(`${COLOR.green}[✓] 已写入授权配置: ${configFile} (authorization_mode=${mode})${COLOR.nc}\n`);
    }
    ctx.out(`${COLOR.blue}==> 正在初始化 LoopX 工作流环境...${COLOR.nc}\n`);
    const initScript = path.join(ctx.workflowRoot, 'scripts', 'workflow-init.sh');
    const initArgs = noGitignore ? ['--no-gitignore'] : [];
    const r = spawnSync('bash', [initScript, ...initArgs], {
      cwd: ctx.projectRoot,
      env: ctx.env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error || r.status !== 0) {
      const code = r.status ?? 1;
      const detail = r.error ? `：${r.error.message}` : '';
      const captured = `${r.stdout || ''}${r.stderr || ''}`.trim();
      throw new FlowFailure(
        `[-] [FAIL-CLOSED] workflow-init.sh 初始化失败 (exit=${code})${detail}`
        + (captured ? `\n${captured}` : '')
        + `\n🛠️ 修复指令: 按上方输出修复后重试 loopx-flow init${noGitignore ? ' --no-gitignore' : ''}${withCi ? ' --with-ci' : ''}。`
      );
    }
    if (r.stdout) ctx.out(r.stdout);
    if (r.stderr) ctx.errt(r.stderr);
    const covered = paths.gitignoreCoversLoopx(ignoreFile);
    if (noGitignore) {
      ctx.out(`${COLOR.yellow}[!] 已按 --no-gitignore 跳过 .gitignore 管理块；未创建 .loopx/tmp（.loopx/ 运行态可能出现在 git status）${COLOR.nc}\n`);
    } else if (!covered) {
      throw new FlowFailure('[-] [FAIL-CLOSED] init 成功但 .gitignore 未覆盖 .loopx/；拒绝创建未受保护的 .loopx/tmp。\n🛠️ 修复指令: 检查 .gitignore 是否包含 /.loopx/ 后重试。');
    } else {
      const tmpPath = path.join(ctx.projectRoot, '.loopx', 'tmp');
      fs.mkdirSync(tmpPath, { recursive: true });
      ctx.out(`${COLOR.green}[✓] 项目本地临时沙箱已就绪: .loopx/tmp (已 gitignore，可用 LOOPX_TMP_DIR 覆盖)${COLOR.nc}\n`);
    }
    if (withCi) {
      ciResult = ciScaffold.scaffoldCiWorkflow({ projectRoot: ctx.projectRoot, workflowRoot: ctx.workflowRoot });
      if (!ciResult.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] ${ciResult.error}`);
      ctx.out(`${COLOR.green}[✓] 已生成可选 CI 模板草稿: ${ciResult.file}（请按项目技术栈审阅、手工提交，并在 GitHub 配置目标分支保护或 required_status_checks）${COLOR.nc}\n`);
    }
    if (ctx.loopx.available) {
      ctx.out(`${COLOR.blue}==> 正在连接 LoopX 本地项目状态...${COLOR.nc}\n`);
      const b = ctx.loopxBootstrap(['bootstrap', '--project', ctx.goalProjectRoot]);
      if (b.status !== 0) { const detail = `${b.stdout || ''}${b.stderr || ''}`.trim(); throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] LoopX 本地项目状态初始化失败 (exit=${b.status ?? 1})${detail ? `:\n${detail}` : ''}${COLOR.nc}`); }
    } else ctx.out(`${COLOR.yellow}[!] 未检测到 loopx，命令将使用本地降级/只读模式。${COLOR.nc}\n`);
    ctx.out(`${COLOR.green}[✓] 初始化完成！${COLOR.nc}\n`);
    ctx.out('    下一步：\n');
    ctx.out('      1. 审核变更: git status\n');
    ctx.out('      2. 若当前在 main/master，先切换分支: git checkout -b feature/<name>\n');
    ctx.out('      3. 人工提交受控文件（例: git add .gitignore && git commit -m "chore(workflow): initialize LoopX workflow"）\n');
    ctx.out('      4. 运行全局诊断: loopx-flow doctor\n');
    ctx.out('      5. 查看下一步: loopx-flow status --next <feature>\n');
    return 0;
  } catch (err) {
    ciScaffold.rollbackCiScaffold(ctx.projectRoot, ciResult);
    if (createdAuthConfig) { try { fs.rmSync(configFile, { force: true }); } catch (_) {} }
    if (hookPath) restorePathState(preInit.hook);
    if (hookDir && !preInit.hookDirExisted) {
      try { fs.rmdirSync(hookDir); } catch (_) {}
    }
    for (let i = preInit.createdDirs.length - 1; i >= 0; i -= 1) {
      try { fs.rmdirSync(path.join(ctx.projectRoot, preInit.createdDirs[i])); } catch (_) {}
    }
    restorePathState(preInit.ignore);
    if (!preInit.tmpDirExisted) {
      try { fs.rmdirSync(path.join(ctx.projectRoot, '.loopx', 'tmp')); } catch (_) {}
    }
    if (!preInit.loopxDirExisted) {
      try { fs.rmdirSync(path.join(ctx.projectRoot, '.loopx')); } catch (_) {}
    }
    throw err;
  }
}

/**
 * ADR-0020 P3：生产非 TTY 的管道 stdin 确认。
 * 用带超时的异步读取，既支持 `printf 'mode\n' | loopx-flow ...`（FIFO）与
 * spawn 的 socket stdin，又不会在无输入的 CI/测试运行器上永久阻塞。
 * 单测仍可通过 `ctx.stdin` 注入，优先级高于真实管道。
 * @param {number} [timeoutMs]
 * @returns {Promise<string>} 首个非空行（无输入/超时返回空串）
 */
function readPipedStdinLine(timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    /** @type {NodeJS.Timeout|null} */
    let timer = null;
    let buf = '';
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        process.stdin.off('data', onData);
        process.stdin.off('end', onEnd);
        process.stdin.pause();
      } catch (_) {}
      resolve(String(buf).split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '');
    };
    const onData = (chunk) => {
      buf += String(chunk);
      if (buf.includes('\n')) finish();
    };
    const onEnd = () => finish();
    try {
      if (process.stdin.isTTY) return resolve('');
      const st = fs.fstatSync(0);
      // /dev/null 等字符设备没有可读确认内容，直接 fail-closed，不阻塞等待。
      if (st.isCharacterDevice()) return resolve('');
      timer = setTimeout(finish, timeoutMs);
      process.stdin.on('data', onData);
      process.stdin.on('end', onEnd);
      process.stdin.resume();
      if (process.stdin.readableEnded) finish();
    } catch (_) { resolve(''); }
  });
}

/**
 * Mode B → Mode A 切换预检引导（REQ-AUTH-MODE-SWITCH-1 / REQ-GATE2-MODE-1）。
 * 纯静态提示：不发起网络请求，也不改变切换本身的 fail-closed 语义。
 * @param {string} mode
 * @returns {string[]}
 */
function configSwitchGuidance(mode) {
  if (mode !== 'independent') return [];
  return [
    '',
    'Mode A (independent) 切换预检清单：',
    '  1. 分支保护收敛：bash scripts/setup-branch-protection.sh --apply --mode independent',
    '  2. Gate2 只能由非 PR 作者的第二 GitHub 账号发布 formal review APPROVE（pulls/<pr>/reviews，commit_id=head）',
    '  3. 同作者自批 APPROVE 会被 fail-closed 拒绝；切换前请确认审阅账号已是仓库协作者',
    '  4. 切换会轮换 authorization_mode_epoch：既有 Gate1/Gate2 签批立即失效，需重新授权',
    '',
  ];
}

/**
 * ADR-0020：`loopx-flow config set authorization-mode <single_owner|independent>`。
 * 显式风险确认（TTY 交互输入完整模式名；非 TTY 必须 `--confirm <mode>` 或管道 stdin 同值）后，
 * 原子写入配置并轮换 `authorization_mode_epoch`，使切换前签署的所有 Gate1/Gate2 授权立即失效。
 * @param {any} ctx @param {string[]} argv
 */
async function cmdConfig(ctx, argv) {
  if (argv[0] !== 'set') throw new FlowFailure('[-] 错误: 用法: loopx-flow config set authorization-mode <single_owner|independent> [--confirm <mode>]', 2);
  if (argv[1] !== 'authorization-mode') throw new FlowFailure(`[-] 错误: 未知配置键: ${argv[1] || '<empty>'}（目前只支持 authorization-mode）`, 2);
  const mode = argv[2];
  if (mode !== 'single_owner' && mode !== 'independent') {
    throw new FlowFailure(`[-] 错误: 未知 authorization-mode: ${mode || '<empty>'}（只支持 single_owner|independent）`, 2);
  }
  let confirmFlag = '';
  for (let i = 3; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--confirm') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('-')) throw new FlowFailure('[-] 错误: --confirm 需要取值', 2);
      confirmFlag = v;
      i += 1;
    } else {
      throw new FlowFailure(`[-] 错误: 未知参数 ${a}（用法: loopx-flow config set authorization-mode <single_owner|independent> [--confirm <mode>]）`, 2);
    }
  }

  const file = auth.authConfigPath(ctx);
  if (!fs.existsSync(file)) throw new FlowFailure(`[-] [FAIL-CLOSED] 缺少授权配置: ${file}\n🛠️ 修复指令: 先运行 loopx-flow init 确认初始 authorization_mode。`);
  auth.requireAuthConfig(ctx);
  const current = auth.readAuthConfig(ctx) || {};
  const fromMode = String(current.authorization_mode || '');

  if (ctx.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const reply = await new Promise((resolve) => rl.question(
      `切换 authorization_mode ${fromMode} -> ${mode} 会立即作废所有既有未合入的 Gate1/Gate2 签批。输入 ${mode} 确认: `, resolve));
    rl.close();
    if (String(reply).trim() !== mode) throw new FlowFailure('[-] [FAIL-CLOSED] 授权模式切换已取消（需输入完整模式名确认）。');
  } else if (confirmFlag === mode) {
    // 非 TTY 的显式确认：调用者必须逐字写出目标模式，避免脚本静默切换授权模型。
  } else {
    const line = ctx.stdin !== undefined ? String(ctx.stdin || '') : await readPipedStdinLine();
    const confirmed = String(line).split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
    if (!confirmed) {
      throw new FlowFailure(`[-] [FAIL-CLOSED] 非 TTY 下切换授权模式必须显式确认：追加 --confirm ${mode}（或在 stdin 输入 ${mode}）。配置未写入。`);
    }
    if (confirmed !== mode) throw new FlowFailure('[-] [FAIL-CLOSED] stdin 确认与目标模式不一致，配置未写入。');
  }

  /** @type {Record<string, any>} */
  const next = { ...current, schema_version: 'loopx_workflow_config_v0', authorization_mode: mode };
  if (mode === 'single_owner') {
    const risk = next.single_owner_risk_acceptance;
    const valid = risk && typeof risk.accepted_by === 'string' && risk.accepted_by
      && typeof risk.accepted_at === 'string' && risk.accepted_at;
    if (!valid) {
      const acceptedBy = auth.ghLogin(ctx);
      if (!acceptedBy) throw new FlowFailure('[-] [FAIL-CLOSED] 切换为 single_owner 需要可读的 gh api user login 来登记风险接受；配置未写入。');
      next.single_owner_risk_acceptance = {
        accepted_by: acceptedBy,
        accepted_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      };
    }
  }
  // 纪元只前进：即使切回原模式，旧签批也不复活。
  next.authorization_mode_epoch = `${new Date().toISOString()}#${crypto.randomBytes(6).toString('hex')}`;

  const reason = auth.validateAuthConfig(next);
  if (reason) throw new FlowFailure(`[-] [FAIL-CLOSED] 写入前配置校验失败: ${reason}`);

  const dir = path.dirname(file);
  const tmp = path.join(dir, `.loopx-workflow.config.json.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw new FlowFailure(`[-] [FAIL-CLOSED] 原子写入授权配置失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  ctx.out(`${COLOR.green}[✓] authorization_mode: ${fromMode} -> ${mode}（authorization_mode_epoch 已轮换，旧 Gate1/Gate2 授权立即失效）${COLOR.nc}\n`);
  for (const line of configSwitchGuidance(mode)) ctx.out(`${line}\n`);
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
function cmdFeature(ctx, argv) {  ctx.requireGoalProjectRoot();
  let feature = '';
  let slice = '';
  let goalFlag = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--slice') {
      const v = argv[i + 1]; if (!v || v.startsWith('--')) throw new FlowFailure('[-] 错误: --slice 需要取值'); slice = v; i += 1;
    } else if (a === '--goal-id') {
      const v = argv[i + 1]; if (!v || v.startsWith('--')) throw new FlowFailure('[-] 错误: --goal-id 需要取值'); goalFlag = v; i += 1;
    } else if (a.startsWith('-')) throw new FlowFailure(`[-] 错误: 未知参数 ${a}（用法: loopx-flow feature <name> [--slice <slice>] [--goal-id <gid>]）`);
    else if (!feature) feature = a;
    else throw new FlowFailure(`[-] 错误: 多余参数 ${a}`);
  }
  if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称，例如: loopx-flow feature user-auth [--slice slice-a]');
  const sourceBranch = require('../feature-identity').issueIdFromBranch(ctx.branch()) ? '' : ctx.branch();
  const baseIdentity = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, cliSlice: slice, cliGoalId: goalFlag, branch: sourceBranch, mode: 'read' });
  if (!baseIdentity.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 非法特性名或切片名 (${baseIdentity.code}): feature=${feature}${slice ? ` slice=${slice}` : ''}${baseIdentity.message ? `: ${baseIdentity.message}` : ''}`);
  const branch = slice ? `feature/${feature}/${slice}` : `feature/${feature}`;
  const existingContractFile = path.join(ctx.projectRoot, 'specs', 'features', feature, '04-contract.md'); const existingContractText = fs.existsSync(existingContractFile) ? fs.readFileSync(existingContractFile, 'utf8') : '';
  // 重入先只读读取目标既有分支上的契约（不切分支、不做任何写盘），避免在生成随机 UUID 后
  // 才切到已有分支而丢失原 Goal 绑定并 bootstrap 第二个 Goal。
  let targetContractText = '';
  if (branch !== sourceBranch) {
    for (const rel of [`specs/features/${feature}/04-contract.md`, `specs/archive/${feature}/04-contract.md`]) {
      const shown = ctx.git(['show', `${branch}:${rel}`]);
      if (shown.status === 0 && shown.stdout) { targetContractText = shown.stdout; break; }
    }
  }
  // 当前工作树契约不得遮蔽目标分支契约：分别解析两者，明确 Goal 不同或目标契约非法时在切换/注册前失败。
  const resolver = require('../feature-identity');
  const parseContractIdentity = (text) => (text ? resolver.resolveFeatureIdentity({ cliFeature: feature, cliSlice: slice, branch: sourceBranch, contractText: text, mode: 'read' }) : null);
  const existingContractIdent = parseContractIdentity(existingContractText);
  const targetContractIdent = parseContractIdentity(targetContractText);
  if (existingContractIdent && !existingContractIdent.ok) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 当前工作树契约与当前身份不一致 (${existingContractIdent.code}): ${existingContractIdent.message}`);
  }
  if (targetContractIdent && !targetContractIdent.ok) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 目标分支 ${branch} 契约与当前身份不一致 (${targetContractIdent.code}): ${targetContractIdent.message}`);
  }
  const explicitContractGoal = (ident) => (ident && ident.ok && ident.source === 'contract' ? ident.goal_id : '');
  const existingContractGoal = explicitContractGoal(existingContractIdent);
  const targetContractGoal = explicitContractGoal(targetContractIdent);
  const explicitGoals = [];
  for (const rawGoal of [goalFlag, existingContractGoal, targetContractGoal]) {
    const normalizedGoal = resolver.normalizeIssueGoalId(String(rawGoal || '').trim());
    if (normalizedGoal && !explicitGoals.includes(normalizedGoal)) explicitGoals.push(normalizedGoal);
  }
  if (explicitGoals.length > 1) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 显式/当前契约/目标分支 ${branch} 声明的 Goal 不一致: ${explicitGoals.join(', ')}，拒绝互相遮蔽；请先统一 Goal。`);
  }
  const chosenContractText = existingContractGoal ? existingContractText : (targetContractGoal ? targetContractText : (existingContractText || targetContractText));
  let identity = chosenContractText || goalFlag
    ? resolver.resolveFeatureIdentity({ cliFeature: feature, cliSlice: slice, cliGoalId: goalFlag, contractText: chosenContractText, branch: sourceBranch, mode: 'write' })
    : baseIdentity;
  if (!identity.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] Goal 身份解析失败 (${identity.code}): ${identity.message}`);
  if (identity.kind === 'issue' || /^issue-[0-9]+-goal$/.test(identity.goal_id || '')) {
    throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 不得绑定 Issue Goal ${identity.goal_id || ''}；新建 Feature 必须使用独立 Goal（1 Feature : 1 Goal）。`);
  }
  let registryCheck = null;
  if (ctx.loopx.available) {
    registryCheck = inspectProjectRegistry(ctx, ctx.goalProjectRoot);
    if (!registryCheck.ok) {
      throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] ${registryCheck.error}${COLOR.nc}\n    🛠️ 修复指引: 核对 registry 路径与 JSON 格式（显式路径写错时不要用 bootstrap 覆盖）；修复后重跑: loopx-flow feature ${feature}`);
    }
    if (identity.legacy_derived) {
      const bound = featureBoundGoals(registryCheck, feature, ctx.goalProjectRoot);
      if (bound.length > 1) {
        throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] GOAL_AMBIGUOUS: 同一 Feature ${feature} 在本项目 registry 绑定多个 Goal: ${bound.join(', ')}，拒绝按首个条目重入${COLOR.nc}`);
      }
      if (bound.length === 1) {
        const cross = projectGoalAmbiguity(registryCheck, bound[0], feature, ctx.goalProjectRoot);
        if (cross) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] ${cross.code}: ${cross.message}${COLOR.nc}`);
        identity = { ...identity, goal_id: bound[0], legacy_derived: false, source: 'registry', kind: 'feature' };
        if (identity.kind === 'issue' || /^issue-[0-9]+-goal$/.test(identity.goal_id || '')) {
          throw new FlowFailure(`[-] [FAIL-CLOSED] GOAL_BINDING_CONFLICT: Feature ${feature} 不得绑定 Issue Goal ${identity.goal_id || ''}；新建 Feature 必须使用独立 Goal（1 Feature : 1 Goal）。`);
        }
      }
    }
  }
  const goalId = identity.legacy_derived ? `goal-${crypto.randomUUID()}` : identity.goal_id;
  const stateFile = `.loopx/goals/${goalId}/ACTIVE_GOAL_STATE.md`;
  let absState = path.join(ctx.goalProjectRoot, stateFile);
  const finishFeature = () => {
    ctx.out(`\n${COLOR.bold}${COLOR.green}======================================================================${COLOR.nc}\n`);
    ctx.out(`${COLOR.bold}${COLOR.green}  [✓] 特性 ${feature} 初始化完毕！${COLOR.nc}\n`);
    ctx.out(`${COLOR.bold}${COLOR.green}======================================================================${COLOR.nc}\n`);
    ctx.out(`  请审阅资产包: ${COLOR.bold}specs/features/${feature}/00-INDEX.md${COLOR.nc}\n`);
    ctx.out('  完成方案与契约核验后，请执行审批放行指令:\n');
    ctx.out(`  ${COLOR.bold}${COLOR.blue}loopx-flow approve contract ${feature}${COLOR.nc}\n\n`);
    return 0;
  };
  if (ctx.loopx.available) {
    // ADR-0010 决策 7 / T6：在任何分支切换/胶囊写入之前先做项目作用域 registry 可读性、
    // 登记与状态读回；registry 缺失（显式）/损坏 fail-closed，只有可读且未登记（将 bootstrap）
    // 才进入创建流程；已登记（含 PARTIAL/UNKNOWN/stopped）不创建分支或胶囊。
    const ambiguity = projectGoalAmbiguity(registryCheck, goalId, feature, ctx.goalProjectRoot);
    if (ambiguity) {
      throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] ${ambiguity.code}: ${ambiguity.message}${COLOR.nc}`);
    }
    const registered = findGoalInProject(ctx, goalId, ctx.goalProjectRoot);
    if (registered) {
      const declaredState = registered.goal && typeof registered.goal.state_file === 'string' ? registered.goal.state_file.trim() : '';
      if (declaredState) absState = path.isAbsolute(declaredState) ? declaredState : path.join(ctx.goalProjectRoot, declaredState);
      ctx.out(`    ${COLOR.yellow}[i] Goal ${goalId} 已登记，跳过 bootstrap（幂等重入，副作用不重放）${COLOR.nc}\n`);
      ctx.bindRegistry();
      const status = effectiveGoalStatus(registered.goal, readGoalStateStatus(absState));
      ctx.out(`    ${COLOR.blue}[i] 读回 Goal 状态: ${status}${COLOR.nc}\n`);
      if (!isActiveGoalStatus(status) && !isPartialGoalStatus(status)) {
        throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] Goal ${goalId} 已登记但状态无法确认（${status}），不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 检查 ${absState} 是否存在且声明 status；修复后重跑: loopx-flow feature ${feature}`);
      }
      if (!syncGlobalRequired(ctx, goalId)) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] Goal 已注册，但全局 registry 同步失败；修复 sync 后重跑 feature。${COLOR.nc}`);
      if (isPartialGoalStatus(status)) throw new FlowFailure(`${COLOR.red}[-] [PARTIAL] Goal ${goalId} 已登记但状态为 ${status}（未闭环），不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 读取 ${absState} 与 LoopX 状态，完成未闭环步骤后重跑: loopx-flow feature ${feature}`);
      ctx.out(`    ${COLOR.yellow}[i] Goal ${goalId} 已登记且状态 active：跳过分支切换与胶囊写入（幂等重入）。${COLOR.nc}\n`);
      return finishFeature();
    }
  }
  ctx.out(`${COLOR.blue}==> [1/3] 检查并切换特性分支: ${branch} ...${COLOR.nc}\n`);
  const exists = ctx.git(['rev-parse', '--verify', branch]).status === 0; const co = exists ? ctx.git(['checkout', branch]) : ctx.git(['checkout', '-b', branch]);
  if (co.status !== 0) throw new FlowFailure(`[-] [FAIL-CLOSED] ${exists ? '切换' : '创建'}特性分支 ${branch} 失败，流程已物理熔断！\n🛠️ 修复指令: 运行 git status 检查工作区状态或使用 git stash 暂存后重试。`);
  const specDir = path.join(ctx.projectRoot, 'specs', 'features', feature);
  fs.mkdirSync(specDir, { recursive: true });
  const files = {
    '00-INDEX.md': `# Feature Capsule: ${feature}\n\n> **特性描述**：${feature} 核心功能研发\n- **Feature Name**: \`${feature}\`\n- **Branch**: \`${branch}\`\n- **LoopX Goal**: \`${goalId}\`\n- **Current Status**: \`IN_PROGRESS (Stage 1~4 Initialized)\`\n- **Contract Status**: \`DRAFT (Pending Approval)\`\n\n## 过程文档索引\n1. [01-decisions.md](01-decisions.md) - 阶段 1：架构决策备忘录\n2. [02-prd.md](02-prd.md) - 阶段 2：精益 PRD 与承重假设\n3. [03-stories.md](03-stories.md) - 阶段 3：Job Stories 拆解\n4. [04-contract.md](04-contract.md) - 阶段 4：TypeScript 契约与任务图\n5. [05-evidence.md](05-evidence.md) - 阶段 5/6：门禁实测数据与质量收据\n`,
    '01-decisions.md': `# Architecture Decisions: ${feature}\n- **Status**: DRAFT (Pending Human Approval)\n- **Feature**: ${feature}\n\n## 1. 核心技术路线对比与权衡\n- **分支 1**: 采用最小侵入性实现，复用既有模块。\n`,
    '02-prd.md': `# Lean PRD: ${feature}\n\n## 1. 核心目标与用户旅程\n实现 ${feature} 特性。\n\n## 2. 承重假设矩阵\n- **假设 1**: 本地四大门禁全绿，无破坏性改动。\n`,
    '03-stories.md': `# User Stories & Sizing: ${feature}\n> Story 为可选需求建模单元（0..N，支持 User / Job / Technical Story；单一技术改造可留 0 Story 并在 04-contract.md 声明 Technical Requirement + Feature-level AC + Allowed Write Scope）。\n\n- **Story 1**: 完成核心接口契约固化与类型安全定义。\n- **Story 2**: TDD 红绿循环实现与单测覆盖。\n`,
    '04-contract.md': `# Feature Contract & Tasks: ${feature}\n\n- **Contract-Status**: DRAFT (Pending Approval)\n- **Feature Branch**: ${branch}\n- **LoopX Goal**: ${goalId}\n\n## 1. 契约冻结 (TypeScript Interfaces & Invariants)\n\`\`\`typescript\nexport interface ${feature.replace(/-/g, '')}Config {\n  enabled: boolean;\n}\n\`\`\`\n\n- **Spec Anchors**: \`REQ-*\` / \`ADR-*\`（至少一条；产品行为变更先立 ADR）\n\n## 2. AC 矩阵\n| AC | Story | 可核验断言 |\n|---|---|---|\n| AC-1 | \`Story-1\` | <填写可观察的 before -> after> |\n\n## 3. Scope\n- **In scope**：<列出本胶囊修改的模块/文件>\n- **Out of scope**：<明确不做的邻近能力>\n- **Allowed Write Scope**：<填写仓库相对 glob，例如 \`lib/**, bin/loopx-flow\`；空值或占位符将在 Gate1 阻断并同步至 LoopX coordination.write_scope>\n\n## 4. 五维 Verification Plan\n- **Surface**：\`loopx-flow\` 命令面与 \`usage()\` 一致\n- **Run**：单元测试 + 假 CLI 故障注入\n- **Drive**：真实 CLI 金丝雀（隔离 \`LOOPX_TMP_DIR\`）\n- **Observe**：\`05-evidence.md\` 六状态与 LoopX 收据\n- **Isolate**：\`.loopx/\` 运行态不入 Git，主 registry 零残留\n\n## 5. 依赖顺序 (Dependency Order)\n\`Story-1\` → \`Story-2\`（按实际依赖填写；0 Story 或无依赖写「无」）\n\n## 6. 任务清单 (Tasks)\n- [ ] 【 】t1: 阶段 1 架构决策落实 (\`01-decisions.md\`)\n- [ ] 【 】t2: 阶段 2 精益 PRD 与红队攻击 (\`02-prd.md\`)\n- [ ] 【 】t3: 阶段 3 需求与故事拆解 (\`03-stories.md\`，允许 0 Story)\n- [ ] 【 】t4: 阶段 4 契约冻结（AC 矩阵 / Scope / Allowed Write Scope / Verification / 依赖顺序）\n- [ ] 【 】t5: 阶段 5 \`todo plan\` 规划 + 原生 \`loopx todo add\` / \`todo claim\` TDD 实现与单测\n- [ ] 【 】t6: 阶段 6 代码质量与审查收据\n- [ ] 【 】t7: 阶段 7 交付 PR 发起与 L2 报告\n`,
    '05-evidence.md': `# Quality & Verification Evidence: ${feature}\n- **Status**: PENDING_EXECUTION\n`,
  };
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(specDir, name); if (!fs.existsSync(file)) fs.writeFileSync(file, content);
  }
  ctx.out(`    ${COLOR.green}[✓] 已生成自包含资产包: specs/features/${feature}/${COLOR.nc}\n`);
  ctx.out(`${COLOR.blue}==> [3/3] 注册 LoopX Goal 实体与持久化状态 (Capsule State Bound)...${COLOR.nc}\n`);
  if (ctx.loopx.available) {
    const b = ctx.loopxBootstrap(['bootstrap', '--project', ctx.goalProjectRoot, '--goal-id', goalId, '--display-name', `Feature: ${feature}`, '--state-file', stateFile]);
    if (b.status !== 0) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] 注册 LoopX Goal ${goalId} 失败，流程已阻断！${COLOR.nc}`);
    ctx.bindRegistry();
    if (!fs.existsSync(absState)) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] loopx bootstrap 返回成功但未生成 state_file: ${stateFile}，不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 检查 loopx bootstrap 输出与 ${absState} 后重跑: loopx-flow feature ${feature}`);
    const bootstrapped = findGoalInProject(ctx, goalId, ctx.goalProjectRoot);
    if (!bootstrapped) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] loopx bootstrap 返回成功但本项目 registry 未登记 Goal ${goalId}（repo 不匹配或条目缺失），不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 检查 ${ctx.goalProjectRoot}/.loopx/registry.json 与 loopx bootstrap 输出后重跑: loopx-flow feature ${feature}`);
    const postAmbiguity = projectGoalAmbiguity(inspectProjectRegistry(ctx, ctx.goalProjectRoot), goalId, feature, ctx.goalProjectRoot);
    if (postAmbiguity) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] ${postAmbiguity.code}: ${postAmbiguity.message}${COLOR.nc}`);
    const declaredState = bootstrapped.goal && typeof bootstrapped.goal.state_file === 'string' ? bootstrapped.goal.state_file.trim() : '';
    if (declaredState) absState = path.isAbsolute(declaredState) ? declaredState : path.join(ctx.goalProjectRoot, declaredState);
    const status = effectiveGoalStatus(bootstrapped.goal, readGoalStateStatus(absState));
    ctx.out(`    ${COLOR.blue}[i] 读回 Goal 状态: ${status}${COLOR.nc}\n`);
    if (!isActiveGoalStatus(status) && !isPartialGoalStatus(status)) {
      throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] loopx bootstrap 后 Goal ${goalId} 状态无法确认（${status}），不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 检查 ${absState} 是否存在且声明 status；修复后重跑: loopx-flow feature ${feature}`);
    }
    if (!syncGlobalRequired(ctx, goalId)) throw new FlowFailure(`${COLOR.red}[-] [FAIL-CLOSED] Goal 已注册，但全局 registry 同步失败；修复 sync 后重跑 feature。${COLOR.nc}`);
    if (isPartialGoalStatus(status)) throw new FlowFailure(`${COLOR.red}[-] [PARTIAL] Goal ${goalId} 状态为 ${status}（未闭环），不得视为初始化完成。${COLOR.nc}\n    🛠️ 修复指引: 读取 ${absState} 与 LoopX 状态，完成未闭环步骤后重跑: loopx-flow feature ${feature}`);
  } else {
    if (!fs.existsSync(absState)) {
      fs.mkdirSync(path.dirname(absState), { recursive: true });
      fs.writeFileSync(absState, `# Active Goal State: ${goalId}\n- **Feature**: ${feature}\n- **Created At**: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}\n- **Status**: active\n`);
    } else {
      ctx.out(`    ${COLOR.yellow}[i] 读回 Goal 状态: ${readGoalStateStatus(absState)}（未安装 loopx，仅本地模板）${COLOR.nc}\n`);
    }
    ctx.errt(`${COLOR.yellow}[!] 未安装 loopx：已生成本地模板，未注册 LoopX Goal。${COLOR.nc}`);
  }
  return finishFeature();
}

/** @param {any} ctx @param {string} goalId */
function syncGlobalRequired(ctx, goalId) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const args = ['sync-global']; if (goalId) args.push('--goal-id', goalId); const r = ctx.loopxRun(args);
    if (r.status === 0) return true;
    ctx.errt(`${COLOR.yellow}[!] loopx sync-global 失败（第 ${attempt}/3 次），1 秒后重试...${COLOR.nc}`);
  }
  ctx.errt(`${COLOR.red}[-] [FAIL-CLOSED] loopx sync-global 重试 3 次仍失败，禁止静默放行。${COLOR.nc}`);
  return false;
}

/** @param {any} ctx @param {string[]} argv */
function cmdContext(ctx, argv) {
  const feature = argv[0] || ''; if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称，例如: loopx-flow context hard-guard'); const index = path.join(ctx.featurePath(feature), '00-INDEX.md');
  if (fs.existsSync(index)) ctx.out(fs.readFileSync(index, 'utf8'));
  else ctx.out(`${COLOR.yellow}未找到特性胶囊: ${index}${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string[]} argv */
function cmdArchive(ctx, argv) {
  const feature = argv[0] || '';
  if (!feature) throw new FlowFailure('[-] 错误: 请指定特性名称，例如: loopx-flow archive hard-guard', 2);
  // F5：Feature 名必须是单一安全路径段，杜绝 `../` 等目录穿越写入。
  if (!prProgram.isSafeFeatureName(feature)) {
    throw new FlowFailure(`[-] 错误: 非法特性名称 ${JSON.stringify(feature)}（只允许单一安全路径段，禁止 ../、/、\\\\、.、..）`, 2);
  }
  const src = ctx.featurePath(feature); const dst = ctx.archivedFeaturePath(feature); const hasSrc = fs.existsSync(src); const hasDst = fs.existsSync(dst);
  if (!hasSrc && hasDst) {
    // 幂等重入：已归档即成功，不重复移动、不嵌套。
    ctx.out(`${COLOR.yellow}[i] 特性 ${feature} 已在归档区: specs/archive/${feature}/（幂等重入，跳过）${COLOR.nc}\n`);
    if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
    const archiveIdent = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, contractText: fs.readFileSync(path.join(dst, '04-contract.md'), 'utf8'), registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
    if (!archiveIdent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 归档 Goal 身份解析失败 (${archiveIdent.code}): ${archiveIdent.message}`);
    writeArchiveStateSnapshot(ctx, feature, archiveIdent.goal_id, dst);
    return 0;
  }
  if (hasSrc && hasDst) {
    // 双目录共存属于不可机器判定的历史冲突，拒绝覆盖，交由人工核对。
    throw new FlowFailure(`[-] [FAIL-CLOSED] specs/features/${feature}/ 与 specs/archive/${feature}/ 同时存在，拒绝嵌套覆盖。请人工核对后删除其一再重试。`);
  }
  if (!hasSrc) {
    // 双边皆缺失：既没有可归档源，也没有既成归档，属于错误输入，不得假成功。
    throw new FlowFailure(`[-] [FAIL-CLOSED] 未找到特性目录: specs/features/${feature}/，且 specs/archive/${feature}/ 也不存在；拒绝以 exit 0 掩盖。`);
  }
  const archContract = path.join(src, '04-contract.md');
  if (typeof ctx.requireRegistry === 'function') ctx.requireRegistry();
  const archIdent = require('../feature-identity').resolveFeatureIdentity({ cliFeature: feature, contractText: fs.existsSync(archContract) ? fs.readFileSync(archContract, 'utf8') : '', registryPath: ctx.registryPath, projectRoot: ctx.goalProjectRoot || ctx.projectRoot || '', mode: 'write' });
  if (!archIdent.ok) throw new FlowFailure(`[-] [FAIL-CLOSED] 归档 Goal 身份解析失败 (${archIdent.code}): ${archIdent.message}`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  writeArchiveStateSnapshot(ctx, feature, archIdent.goal_id, dst);
  ctx.out(`${COLOR.green}[✓] 特性 ${feature} 已成功归档至: specs/archive/${feature}/${COLOR.nc}\n`);
  return 0;
}

/** @param {any} ctx @param {string} feature @param {string} goalId @param {string} archiveDir */
function writeArchiveStateSnapshot(ctx, feature, goalId, archiveDir) {
  if (!fs.existsSync(archiveDir)) return;
  let stateFile = ''; let goalStatus = 'stopped';
  try {
    const reg = JSON.parse(fs.readFileSync(ctx.registryPath, 'utf8'));
    const g = (reg.goals || []).find((x) => x && (x.id === goalId || x.goal_id === goalId || x.id === `${feature}-feature`));
    if (g) {
      if (g.state_file) stateFile = String(g.state_file); const act = g.activation && typeof g.activation === 'object' ? g.activation.state : '';
      if (act) goalStatus = String(act);
      else if (g.status) goalStatus = String(g.status);
    }
  } catch (_) {}
  const candidates = [
    stateFile ? (path.isAbsolute(stateFile) ? stateFile : path.join(ctx.projectRoot, stateFile)) : '',
    path.join(ctx.projectRoot, '.loopx', 'goals', goalId, 'ACTIVE_GOAL_STATE.md'),
    path.join(archiveDir, 'ACTIVE_STATE.md'),
  ].filter(Boolean);
  let source = '';
  let raw = '';
  for (const p of candidates) { if (fs.existsSync(p)) { source = p; raw = fs.readFileSync(p, 'utf8'); break; } }
  for (const stray of ['ACTIVE_STATE.md', 'ACTIVE_STATE.md.lock']) {
    const p = path.join(archiveDir, stray);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  let effectiveAt = String(ctx.git(['log', '-1', '--format=%cI', '--', `specs/features/${feature}`]).stdout || '').trim();
  if (!effectiveAt) effectiveAt = String(ctx.git(['log', '-1', '--format=%cI', '--', `specs/archive/${feature}`]).stdout || '').trim();
  if (!effectiveAt) effectiveAt = '1970-01-01T00:00:00Z';
  const snap = path.join(archiveDir, 'ACTIVE_STATE.snapshot.md');
  if (fs.existsSync(snap)) {
    const m = fs.readFileSync(snap, 'utf8').match(/^- \*\*generated_at\*\*: `([^`]+)`$/m);
    if (m && m[1] && m[1] !== 'undefined') effectiveAt = m[1];
  }
  const excerpt = raw ? raw.trim().split('\n').slice(0, 40).join('\n') : '_No runtime state file found at archive time._';
  fs.writeFileSync(snap, [
    `# Historical Goal State Snapshot: ${goalId}`, '',
    '- **historical_snapshot**: `true`',
    '- **authority**: `none (read-only archive snapshot; do not recover runtime authority from this file)`',
    `- **feature**: \`${feature}\``, `- **goal_id**: \`${goalId}\``,
    `- **goal_status**: \`${goalStatus}\``, `- **generated_at**: \`${effectiveAt}\``,
    `- **runtime_source**: \`${source ? path.relative(ctx.projectRoot, source) : 'not_found'}\``,
    '', '## State Summary', '', excerpt, '',
  ].join('\n'));
}

module.exports = { cmdDoctor, cmdGc, cmdInit, cmdConfig, configSwitchGuidance, cmdFeature, cmdContext, cmdArchive, writeArchiveStateSnapshot, syncGlobalRequired };
