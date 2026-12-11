# Evidence: thin-review-adapter

> 本文件在实现与验证过程中持续追加。所有结论必须附实际命令与观测结果。

## TDD / 单测

- [ ] `tests/unit/review-result-normalizer.test.js`
- [ ] `tests/unit/review-host-delegation.test.js`
- [ ] `tests/unit/review-bundled-runner.test.js`
- [ ] `tests/unit/review-salvage-disclosure.test.js`（移植 #193@ef2316b）
- [ ] `tests/unit/review-pipeline-stage-state.test.js`（移植 owner.lock / 跨进程预算 / 收据）

## 全量门禁

```bash
npm run typecheck && npm run lint && npm run build && npm run test
```

## 实时 Proof 与零残留

```bash
node scripts/prove-freshness.js --verify-live
git ls-files 'specs/**/cli-surface-proof.*'
git status --short
```

## Gate 模板探针（不签批）

```bash
./bin/loopx-flow approve contract thin-review-adapter --prepare
./bin/loopx-flow release-approve <PR> --prepare
```
