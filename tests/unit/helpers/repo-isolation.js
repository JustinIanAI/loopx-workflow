'use strict';
/**
 * 仓库根级授权配置隔离：通过 LOOPX_WORKFLOW_CONFIG 指向一个不存在的临时路径，
 * 让仍按“旧接线/纯 SHA/readiness”断言的测试看不到真实配置。
 * 不重命名、不移动真实 loopx-workflow.config.json，避免测试中断后留下脏工作区。
 */
const os = require('node:os');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
let absentCounter = 0;

function absentConfigPath() {
  absentCounter += 1;
  return path.join(os.tmpdir(), `loopx-workflow-config-absent-${process.pid}-${absentCounter}.json`);
}

function withAbsentConfig(fn) {
  const previous = process.env.LOOPX_WORKFLOW_CONFIG;
  process.env.LOOPX_WORKFLOW_CONFIG = absentConfigPath();
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.LOOPX_WORKFLOW_CONFIG;
    else process.env.LOOPX_WORKFLOW_CONFIG = previous;
  }
}

// 用于“整个测试体都要在无 config 下运行”的场景：返回 restore 函数，必须在 finally 调用。
function detachRepoConfig() {
  const previous = process.env.LOOPX_WORKFLOW_CONFIG;
  process.env.LOOPX_WORKFLOW_CONFIG = absentConfigPath();
  return function restore() {
    if (previous === undefined) delete process.env.LOOPX_WORKFLOW_CONFIG;
    else process.env.LOOPX_WORKFLOW_CONFIG = previous;
  };
}

module.exports = { PROJECT_ROOT, withoutRepoConfig: withAbsentConfig, detachRepoConfig };
