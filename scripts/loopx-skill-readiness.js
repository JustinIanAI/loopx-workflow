'use strict';

/**
 * Decide whether a `loopx doctor --format json` payload proves that required
 * LoopX skills, their routes, and install freshness are ready.
 *
 * Core evaluation logic lives in `lib/domain/skill-readiness.js`.
 */

const {
  evaluateDoctorPayload,
  formatFailure,
  DEFAULT_REPAIR,
} = require('../lib/domain/skill-readiness');

function runDoctorCli() {
  const { spawnSync } = require('node:child_process');
  const { resolveLoopxAvailability } = require('../lib/paths');
  const resolved = resolveLoopxAvailability(process.env);
  if (!resolved.available) {
    process.stdout.write(`      - LoopX skills/routes/新鲜度: \x1b[0;31mFAIL\x1b[0m (loopx 不可用, fail-closed)\n`);
    process.stdout.write(`        \x1b[0;31m[FAIL-CLOSED] ${resolved.error || 'loopx CLI unavailable'}${'\x1b[0m'}\n`);
    process.stdout.write('        修复指令: 检查 LOOPX_BIN 或 PATH / active runtime 中的 loopx 可执行文件\n');
    process.exit(1);
  }
  const r = spawnSync(resolved.bin, ['doctor', '--format', 'json'], { encoding: 'utf8' });
  if (r.status !== 0) {
    process.stdout.write(`      - LoopX skills/routes/新鲜度: \x1b[0;31mFAIL\x1b[0m (loopx doctor 退出码 ${r.status ?? 1})\n`);
    process.stdout.write('        \x1b[0;31m[FAIL-CLOSED] loopx doctor 验证未通过，不得把环境标记为就绪。\x1b[0m\n');
    if (r.stderr && r.stderr.trim()) {
      for (const line of r.stderr.replace(/\n$/, '').split('\n')) {
        process.stdout.write(`        ${line}\n`);
      }
    }
    process.stdout.write('        修复指令: loopx doctor --format json\n');
    process.stdout.write('        若提示 skills 缺失或过期，再执行: loopx workflow-skills --install && loopx slash-commands --install && loopx doctor --format json\n');
    process.exit(1);
  }
  let payload = null;
  try { payload = r.stdout && r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (_) {}
  const result = evaluateDoctorPayload(payload);
  if (!result.ok) {
    process.stderr.write(formatFailure(result));
    process.stdout.write('      - LoopX skills/routes/新鲜度: \x1b[0;31mFAIL\x1b[0m\n');
    process.exit(1);
  }
  process.stdout.write('LoopX required skills、routes 与安装新鲜度通过。\n');
  process.stdout.write('      - LoopX skills/routes/新鲜度: \x1b[0;32mPASS\x1b[0m\n');
  process.exit(0);
}

function main() {
  if (process.argv.includes('--check-node-version')) {
    const [major, minor, patch] = process.versions.node.split('.').map(Number);
    const ok = major > 22 || (major === 22 && (minor > 22 || (minor === 22 && patch >= 3)));
    process.stdout.write(ok ? 'true' : 'false');
    process.exit(0);
  }
  if (process.argv.includes('--check-loopx-doctor')) {
    runDoctorCli();
    return;
  }
  const raw = require('node:fs').readFileSync(0, 'utf8');
  let payload = null;
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (_) {
      payload = null;
    }
  }
  const result = evaluateDoctorPayload(payload);
  if (result.ok) {
    process.stdout.write('LoopX required skills、routes 与安装新鲜度通过。\n');
    process.exit(0);
  }
  process.stderr.write(formatFailure(result));
  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  evaluateDoctorPayload,
  formatFailure,
  DEFAULT_REPAIR,
};
