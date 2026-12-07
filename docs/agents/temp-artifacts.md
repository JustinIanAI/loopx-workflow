# 临时文件与交付物沙箱

规则由代码强制，不以散文为准：

- 生产脚本：`npm run lint` 拒绝裸 `mktemp`、`os.tmpdir()`、外部 `which`、隐式 `python3` 与宿主机绝对路径；临时工件写 `.loopx/tmp/`（可用 `LOOPX_TMP_DIR` 覆盖），文件名唯一。
- 测试：私有目录用 `os.tmpdir()` + `fs.mkdtempSync()`，并在 `after`/`finally` 清理；禁止共享固定文件名。
- 需要切分支、写 config/registry/Goal state 或 review cache 的单测，使用 `tests/unit/helpers/hermetic-repo.js` 的 `createHermeticRepo()`；真实 checkout 只读。
- 持久证据写 `specs/features/<feature>/`，合入后移入 `specs/archive/<feature>/`；不得用系统临时目录承载。
- 回归守卫：`tests/unit/issues/issue-8.test.js` 与 `scripts/gate-lint.sh` 第 4、5 步。
