'use strict';
/**
 * ADR-0034 / KR4-Wave 1B 薄编排器接线守卫。
 *
 * 目标：证明 `lib/workflows/authentic-review.js`（真实生产 L2 入口）不是"复制了一份实现"，
 * 而是真的 require 并调用下沉模块：
 *   - `lib/review/bundled-runner.js`（planBundles / runBundledScan / microRepairLoop）
 *   - `lib/review/result-normalizer.js`（normalizeResult / precheckResult）
 *   - `lib/review/host-delegation.js`（publishReviewComment / readback 底座）
 * 并守住 <=600 行的薄编排器红线与 100% 向后兼容的 module.exports。
 *
 * 行为级端到端覆盖见 `authentic-review-pipeline.test.js` / `review-pipeline-throttle.test.js`
 * （fake gh/loopx/codex 驱动真实 CLI）；本文件补的是"接线与体量"的结构性证据。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const IMPL = path.join(PROJECT_ROOT, 'lib/workflows/authentic-review.js');
const src = fs.readFileSync(IMPL, 'utf8');

const LEGACY_EXPORTS = [
  'finalizeReviewBody', 'buildNativePrompt', 'buildStage2Prompt', 'formatEvidenceRequirementsForPrompt',
  'capVerdictInBody', 'runReviewAgent', 'TIMEOUT_MS', 'MAX_TIMEOUT_MS', 'BUDGET_MS', 'reviewAgentArgs',
  'materializeReviewSandbox', 'formatArtifactManifest', 'assertCompactStdin', 'hostOutputTruncated',
  'stdinByteLimit', 'parsePolicyRevision', 'resolveLoopxExecutable', 'resolveReviewPolicyRevision',
  'isolatedGateEnv', 'gates', 'buildSkippedValidation', 'resolveReviewRuntimeSelection', 'runEntry',
  'main', 'declaredModelFamily', 'resolveReviewerDeclaration', 'readJobHandle', 'writeJobHandle',
  'runStageWithState', 'readStageState', 'writeStageState', 'reviewStateDir', 'reviewStateDirForResume',
  'discoverPriorStateDir', 'pipelineLogPath', 'appendPipelineLog', 'classifyStageFailure', 'formatStageError',
  'STAGE_STATE_SCHEMA', 'MAX_STAGE_ATTEMPTS', 'MAX_TOTAL_ATTEMPTS', 'resolveMaxTotalMs',
  'readPartialStageOutput', 'salvageCompleteness', 'hasModelDeclaration', 'salvageDisclosureLine',
  'appendSalvageDisclosure', 'pidIsAlive', 'claimOwnerLock', 'readOwnerLock', 'ownerLockPath',
  'allocateIsolatedStateDir', 'resolveReviewReceiptRoots', 'gateReceiptFilesInStateDir', 'localGateAnchor',
  'projectRecordedGates', 'readReviewGateReceipt', 'incompleteHostObservation', 'refuseIncompleteHostObservation',
];

test('薄编排器：lib/workflows/authentic-review.js <= 600 行（零重复实现）', () => {
  const lines = src.split('\n').length;
  assert.ok(lines <= 600, `expected <=600 lines, got ${lines}`);
});

test('生产入口真的 require 下沉模块（bundled-runner / result-normalizer / host-delegation）', () => {
  for (const mod of ['bundled-runner', 'result-normalizer', 'host-delegation', 'native-check', 'pipeline-steps']) {
    assert.match(src, new RegExp(`require\\('\\.\\./review/${mod}'\\)`), `must require lib/review/${mod}.js`);
  }
});

test('生产入口真的调用分包 / 归一化 / 预检 / 微修回环 / host-delegation 发布', () => {
  const callSites = [
    /planBundles\(\{ diff, surfaces: l1QuickSurfaces\(\) \}\)/,
    /runBundledScan\(\{/,
    /normalizeResult\(buildResultFile\(\)\)/,
    /precheckResult\(\{ result: payload, packet, reviewBody: payload\.review_body, priorFindings \}\)/,
    /microRepairLoop\(\{/,
    /hostDelegation\.publishReviewComment\(\{/,
    /runNativeCheckResult\(resultPath, packetPath, loopxResolved\.bin\)/,
  ];
  for (const re of callSites) assert.match(src, re, `missing production call site: ${re}`);
});

test('module.exports 对现有单测 100% 向后兼容（59 个既有符号）', () => {
  // 去掉 require.main 守卫后再加载，避免 CLI 副作用。
  const exported = require(IMPL);
  for (const name of LEGACY_EXPORTS) {
    assert.ok(name in exported, `missing legacy export: ${name}`);
  }
  assert.strictEqual(typeof exported.main, 'function');
  assert.strictEqual(typeof exported.runEntry, 'function');
});
