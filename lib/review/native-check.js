'use strict';
/**
 * native-check — LoopX 原生 `pr-review --check-result` 的唯一调用点。
 *
 * 返回值保持改造前的形状 `{ status, raw, parsed }`，供 `bodyFormatPasses`
 * （body-format）与宿主委派/Standalone 两条生产路径共用，禁止第二套实现。
 */
const { sh } = require('./shell');

function runNativeCheckResult(resultPath, packetPath, loopxBin, env) {
  const r = sh(loopxBin, ['pr-review', '--check-result', resultPath, '--packet', packetPath], 300000, env);
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch (_) { /* non-json */ }
  return { status: r.status, raw: r.stdout, parsed };
}

module.exports = { runNativeCheckResult };
