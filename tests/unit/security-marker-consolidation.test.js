'use strict';

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const markers = require('../../lib/domain/markers');
const writeScope = require('../../lib/domain/write-scope');
const impactPolicy = require('../../lib/domain/impact-policy');
const decisions = require('../../lib/domain/decisions');
const skillReadiness = require('../../lib/domain/skill-readiness');
const rg = require('../../lib/review-governance');
const verifyFixes = require('../../lib/review/verify-fixes');
const receiptStore = require('../../lib/review/receipt-store');
const runtime = require('../../lib/workflows/runtime');
const writeScopeGuard = require('../../lib/write-scope-guard');
const contractBinding = require('../../lib/contract-binding');
const featureIdentity = require('../../lib/feature-identity');
const hostDelegation = require('../../lib/review/host-delegation');
const resultNormalizer = require('../../lib/review/result-normalizer');
const prImpactMarkers = require('../../lib/workflows/pr-impact-markers');
const preReviewCheck = require('../../lib/workflows/pre-review-check');
const archGuard = require('../../scripts/arch-guard');

const tmpDirs = [];
function makeTmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopx-consolidate-'));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

describe('1. Canonical hardened marker parser primitives (lib/domain/markers.js)', () => {
  test('findJsonObjectEnd enforces opening-brace guard and ignores braces in strings', () => {
    assert.strictEqual(markers.findJsonObjectEnd('abc {}', 0), -1);
    const src = '{"a":"} --> \\" {","b":{"c":1}} -->';
    const end = markers.findJsonObjectEnd(src, 0);
    assert.strictEqual(src.slice(0, end + 1), '{"a":"} --> \\" {","b":{"c":1}}');
  });

  test('assertJsonNoDuplicateKeys rejects direct, nested, and unicode-escaped duplicate keys', () => {
    assert.doesNotThrow(() => markers.assertJsonNoDuplicateKeys('{"a":1,"b":{"c":[1,2]}}'));
    assert.throws(() => markers.assertJsonNoDuplicateKeys('{"verdict":"REQUEST_CHANGES","verdict":"APPROVE"}'), SyntaxError);
    assert.throws(() => markers.assertJsonNoDuplicateKeys('{"a":{"k":1,"k":2}}'), SyntaxError);
    assert.throws(() => markers.assertJsonNoDuplicateKeys('{"status":"open","\\u0073tatus":"fixed"}'), SyntaxError);
  });

  test('tilde fences, unclosed fences, inline code, embedded closing braces, and duplicate keys fail closed across all marker types', () => {
    const markerPayloads = [
      {
        name: 'loopx-meta',
        valid: '{"goal_id":"g1","note":"contains } --> safely"}',
        dup: '{"goal_id":"g1","goal_id":"g2"}',
        parse: (body) => markers.extractHtmlCommentJson(body, 'loopx-meta'),
        checkValid: (res) => assert.strictEqual(res.note, 'contains } --> safely'),
      },
      {
        name: 'loopx-impact',
        valid: '{"issue":42,"level":"R1","note":"x } --> y"}',
        dup: '{"issue":42,"level":"R0","level":"R2"}',
        parse: (body) => markers.extractHtmlCommentJson(body, 'loopx-impact'),
        checkValid: (res) => assert.strictEqual(res.note, 'x } --> y'),
      },
      {
        name: 'loopx-topic',
        valid: '{"key":"adr:0001","roots":["adr:0001"],"note":"} -->"}',
        dup: '{"key":"a","key":"b","roots":["adr:0001"]}',
        parse: (body) => rg.parseTopicMarker(body),
        checkValid: (res) => assert.deepStrictEqual(res.roots, ['adr:0001']),
      },
      {
        name: 'loopx-review-findings',
        valid: '{"schema_version":"loopx_review_findings_v1","pr":7,"head":"abcdef1","verdict":"APPROVE","findings":[{"id":"f1","severity":"P3","file":"a.js","line":1,"summary":"uses } --> here"}],"p3":[]}',
        dup: '{"schema_version":"loopx_review_findings_v1","pr":7,"head":"abcdef1","verdict":"REQUEST_CHANGES","verdict":"APPROVE","findings":[],"p3":[]}',
        parse: (body) => rg.parseFindingsMarker(body),
        checkValid: (res) => assert.strictEqual(res.findings[0].summary, 'uses } --> here'),
      },
      {
        name: 'loopx-review-verify',
        valid: '{"schema_version":"loopx_review_verify_v1","pr":7,"head":"abcdef1","verify_cycle":1,"manifest_hash":"abc","receipt_id":"r1","verdict":"APPROVE","items":[{"key":"k","disposition":"fixed","evidence":"ok } -->"}],"new_p0_p1":[]}',
        dup: '{"schema_version":"loopx_review_verify_v1","pr":7,"head":"abcdef1","verify_cycle":1,"manifest_hash":"abc","receipt_id":"r1","verdict":"NOT_VERIFIED","verdict":"APPROVE","items":[],"new_p0_p1":[]}',
        parse: (body) => verifyFixes.parseReviewVerifyMarker(body),
        checkValid: (res) => assert.strictEqual(res.items[0].evidence, 'ok } -->'),
      },
    ];

    for (const tc of markerPayloads) {
      const comment = `<!-- ${tc.name}: ${tc.valid} -->`;
      // Valid with embedded `} -->` inside JSON string
      const parsed = tc.parse(comment);
      assert.ok(parsed, `${tc.name}: valid marker with embedded closing brace must parse`);
      tc.checkValid(parsed);

      // Tilde fence
      assert.strictEqual(tc.parse(`~~~\n${comment}\n~~~`), null, `${tc.name}: tilde fence must be ignored`);
      // Backtick fence
      assert.strictEqual(tc.parse(`\`\`\`\n${comment}\n\`\`\``), null, `${tc.name}: backtick fence must be ignored`);
      // Unclosed fence
      assert.strictEqual(tc.parse(`\`\`\`\n${comment}`), null, `${tc.name}: unclosed backtick fence must fail closed`);
      assert.strictEqual(tc.parse(`~~~\n${comment}`), null, `${tc.name}: unclosed tilde fence must fail closed`);
      // Inline code (single and double backticks)
      assert.strictEqual(tc.parse(`Example: \`${comment}\``), null, `${tc.name}: inline code must be ignored`);
      assert.strictEqual(tc.parse(`Example: \`\` ${comment} \`\``), null, `${tc.name}: double-backtick inline code must be ignored`);
      // Duplicate JSON key
      assert.strictEqual(tc.parse(`<!-- ${tc.name}: ${tc.dup} -->`), null, `${tc.name}: duplicate JSON keys must fail closed`);
    }
  });

  test('buildFindingsMarker and buildReviewVerifyMarker round-trip special characters safely', () => {
    const findingsText = rg.buildFindingsMarker({
      pr: 99,
      head: 'ABCDEF1',
      verdict: 'REQUEST_CHANGES',
      findings: [{ id: 'F1', severity: 'P1', file: 'lib/a.js', line: 10, summary: 'avoid `<!--` and } --> in output' }],
      p3: [],
    });
    const reparsedFindings = rg.parseFindingsMarker(findingsText);
    assert.strictEqual(reparsedFindings.findings[0].summary, 'avoid `<!--` and } --> in output');

    const verifyText = verifyFixes.buildReviewVerifyMarker({
      pr: 99,
      head: 'ABCDEF1',
      verify_cycle: 1,
      manifest_hash: 'deadbeef',
      receipt_id: 'rec-1',
      verdict: 'APPROVE',
      items: [{ key: 'k1', disposition: 'fixed', evidence: 'escaped `<!-- } -->`' }],
      new_p0_p1: [],
    });
    const reparsedVerify = verifyFixes.parseReviewVerifyMarker(verifyText);
    assert.strictEqual(reparsedVerify.items[0].evidence, 'escaped `<!-- } -->`');
  });

  test('stripFencedCodeBlocks, unwrapFencedCode, and reviewMarker are shared across modules', () => {
    assert.strictEqual(decisions.stripFencedCodeBlocks, markers.stripFencedCodeBlocks);
    assert.strictEqual(verifyFixes.stripFencedCodeBlocks, markers.stripFencedCodeBlocks);
    assert.strictEqual(hostDelegation.reviewMarker, markers.reviewMarker);
    assert.strictEqual(markers.reviewMarker(42, 'AbCd123'), '<!-- loopx-flow:review:42@abcd123 -->');
    assert.strictEqual(markers.stripFencedCodeBlocks('ok\n```\n<!-- hidden -->'), 'ok\n');
    const repair = skillReadiness.evaluateDoctorPayload({
      checks: [],
      fix: '~~~bash\nloopx doctor --fix\n~~~',
    }).repair;
    assert.strictEqual(repair, 'loopx doctor --fix');
  });
});

describe('2. Shared isolatedGateEnv across receipt-store and runtime', () => {
  test('receipt-store and runtime export the exact same isolatedGateEnv function', () => {
    assert.strictEqual(receiptStore.isolatedGateEnv, runtime.isolatedGateEnv);
    const cleaned = runtime.isolatedGateEnv({
      PATH: '/usr/bin',
      LOOPX_TMP_DIR: '/tmp/x',
      LOOPX_KEEP_TMP: '1',
      LOOPX_REGISTRY: '/tmp/reg.json',
      REVIEW_MODEL: 'gpt-5',
      REVIEW_CUSTOM_FUTURE_FLAG: 'yes',
      LC_ALL: 'C.UTF-8',
      LANG: 'C.UTF-8',
      LC_CTYPE: 'C.UTF-8',
    }, { platform: 'darwin' });

    assert.strictEqual(cleaned.PATH, '/usr/bin');
    assert.strictEqual(cleaned.LOOPX_TMP_DIR, undefined);
    assert.strictEqual(cleaned.LOOPX_KEEP_TMP, undefined);
    assert.strictEqual(cleaned.LOOPX_REGISTRY, undefined);
    assert.strictEqual(cleaned.REVIEW_MODEL, undefined);
    assert.strictEqual(cleaned.REVIEW_CUSTOM_FUTURE_FLAG, undefined);
    assert.strictEqual(cleaned.LC_ALL, 'en_US.UTF-8');
    assert.strictEqual(cleaned.LANG, 'en_US.UTF-8');
    assert.strictEqual(cleaned.LC_CTYPE, 'en_US.UTF-8');
  });
});

describe('3. Shared normalizePath, three-probe isScopeCoveredBy, and classifyChangedFiles', () => {
  test('write-scope-guard and review-governance share canonical normalizePath and isScopeCoveredBy', () => {
    assert.strictEqual(writeScopeGuard.normalizePath, writeScope.normalizePath);
    assert.strictEqual(writeScopeGuard.isScopeCoveredBy, writeScope.isScopeCoveredBy);
    assert.strictEqual(rg.normalizePath, writeScope.normalizePath);

    // Backslash normalization occurs before stripping `./`
    assert.strictEqual(writeScope.normalizePath('.\\lib\\domain\\markers.js'), 'lib/domain/markers.js');
    // Three-probe empty-string check: `lib/*.js` can match `lib/.js` while `lib/*a*.js` requires `a`
    assert.strictEqual(writeScope.isScopeCoveredBy('lib/*.js', 'lib/*a*.js'), false);
    assert.strictEqual(writeScope.isScopeCoveredBy('lib/foo-*.js', 'lib/*.js'), true);
    assert.strictEqual(rg.scopesOverlap('.\\lib\\a\\x.js', 'lib/a/**'), true);
  });

  test('impact-policy normalizes paths in classifyChangedFiles and review-governance preserves { docsOnly, roots }', () => {
    const res = impactPolicy.classifyChangedFiles(['.\\docs\\guide.md', './specs/features/demo/00-context.md']);
    assert.strictEqual(res.pureDocs, true);
    assert.deepStrictEqual(res.codeFiles, []);

    const adrRes = impactPolicy.classifyChangedFiles(['.\\docs\\adr\\0001-demo.md']);
    assert.deepStrictEqual(adrRes.adrFiles, ['docs/adr/0001-demo.md']);

    const govRes = rg.classifyChangedFiles(['.\\docs\\adr\\0001-demo.md']);
    assert.deepStrictEqual(govRes, { docsOnly: true, roots: ['adr:0001'] });
  });
});

describe('4. Unified parseBranchIdentity and matchPacketPr', () => {
  test('contract-binding delegates parseBranchIdentity to feature-identity with isSafeSegment and fix/issue-N', () => {
    assert.strictEqual(contractBinding.parseBranchIdentity, featureIdentity.parseBranchIdentity);
    assert.strictEqual(contractBinding.parseBranchIdentity('feature/../evil').kind, 'invalid');
    assert.strictEqual(contractBinding.parseBranchIdentity('feature/../evil').feature, '');
    assert.deepStrictEqual(contractBinding.parseBranchIdentity('fix/issue-042'), {
      kind: 'issue',
      feature: '',
      goal_id: 'issue-42-goal',
      slice_id: null,
      issue: '42',
    });
    assert.deepStrictEqual(contractBinding.parseBranchIdentity('feature/demo/S1'), {
      kind: 'feature',
      feature: 'demo',
      goal_id: '',
      slice_id: 'S1',
      issue: null,
    });
  });

  test('host-delegation and result-normalizer share matchPacketPr with 2-arg and 3-arg forms', () => {
    assert.strictEqual(hostDelegation.matchPacketPr, resultNormalizer.matchPacketPr);
    const packet = { pull_requests: [{ number: 12, head_oid: 'AbCd1234', review_action_kind: 'review' }] };
    assert.strictEqual(resultNormalizer.matchPacketPr(packet, '12@abcd1234').number, 12);
    assert.strictEqual(hostDelegation.matchPacketPr(packet, 12, 'ABCD1234').number, 12);
    assert.strictEqual(resultNormalizer.matchPacketPr(packet, ''), null);
  });
});

describe('5. Architecture guard rejects duplicate definitions outside canonical modules', () => {
  test('checkDuplicateDefinitions passes on repository and blocks local duplicates in temp fixture', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    assert.deepStrictEqual(archGuard.checkDuplicateDefinitions(repoRoot), []);

    const dir = makeTmpDir();
    fs.mkdirSync(path.join(dir, 'lib', 'workflows'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'lib', 'workflows', 'rogue.js'),
      "'use strict';\nfunction isolatedGateEnv(env) { return env; }\nfunction protectedCodeRanges(t) { return []; }\n",
    );
    const violations = archGuard.checkDuplicateDefinitions(dir);
    assert.ok(violations.some((v) => v.includes('isolatedGateEnv') && v.includes('lib/workflows/runtime.js')));
    assert.ok(violations.some((v) => v.includes('protectedCodeRanges') && v.includes('lib/domain/markers.js')));
  });

  test('checkDuplicateDefinitions catches unparenthesized single-arg sync/async arrow functions while allowing canonical re-exports', () => {
    const dir = makeTmpDir();
    fs.mkdirSync(path.join(dir, 'lib', 'workflows'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'lib', 'workflows', 'arrow-rogue.js'),
      [
        "'use strict';",
        'const writeScope = require("../domain/write-scope");',
        'const isScopeCoveredBy = writeScope.isScopeCoveredBy;',
        'const normalizePath = raw => String(raw || "");',
        'const stripFencedCodeBlocks = async text => String(text || "");',
      ].join('\n'),
    );
    const violations = archGuard.checkDuplicateDefinitions(dir);
    assert.ok(violations.some((v) => v.includes('normalizePath') && v.includes('lib/domain/write-scope.js')));
    assert.ok(violations.some((v) => v.includes('stripFencedCodeBlocks') && v.includes('lib/domain/markers.js')));
    assert.ok(!violations.some((v) => v.includes('isScopeCoveredBy')), 'direct canonical reference must pass');
  });
});

describe('6. HeyDeer review regressions: fail-closed duplicate-key impact, 4+ fences, and pre-review loopx-meta', () => {
  test('duplicate-key or malformed loopx-impact in issue body fails closed with INVALID: instead of undeclared', () => {
    const dupBody = 'Issue summary\n<!-- loopx-impact: {"level":"R1","level":"R2"} -->\n';
    const res = prImpactMarkers.issueImpactFromBody(dupBody);
    assert.ok(res.startsWith('INVALID:'), `expected INVALID:, got ${res}`);

    const policyRes = impactPolicy.parseIssueImpactFromBody(dupBody);
    assert.strictEqual(policyRes.valid, false);
    assert.strictEqual(policyRes.explicit, true);
    assert.ok(policyRes.level.startsWith('INVALID:'));

    const malformedBody = '<!-- loopx-impact: {not valid json} -->\n';
    assert.ok(prImpactMarkers.issueImpactFromBody(malformedBody).startsWith('INVALID:'));

    // Duplicate-key example inside a fenced code block must remain ignored (undeclared).
    const fencedDup = '```markdown\n<!-- loopx-impact: {"level":"R1","level":"R2"} -->\n```\n';
    assert.strictEqual(prImpactMarkers.issueImpactFromBody(fencedDup), '');
  });

  test('4+ backtick and 4+ tilde fences protect nested 3-backtick/3-tilde marker examples', () => {
    const fourBacktick = [
      '````markdown',
      '```json',
      '<!-- loopx-impact: {"level":"R0"} -->',
      '```',
      '````',
    ].join('\n');
    assert.deepStrictEqual(markers.extractAllHtmlCommentJson(fourBacktick, 'loopx-impact'), []);
    assert.strictEqual(markers.stripFencedCodeBlocks(fourBacktick).trim(), '');
    assert.strictEqual(markers.stripProtectedCode(fourBacktick).trim(), '');
    assert.strictEqual(prImpactMarkers.issueImpactFromBody(fourBacktick), '');

    const fourTilde = [
      '~~~~',
      '~~~html',
      '<!-- loopx-meta: {"goal_id":"fake"} -->',
      '~~~',
      '~~~~',
      '<!-- loopx-meta: {"goal_id":"real"} -->',
    ].join('\n');
    assert.deepStrictEqual(markers.extractAllHtmlCommentJson(fourTilde, 'loopx-meta'), [{ goal_id: 'real' }]);
    assert.strictEqual(markers.stripFencedCodeBlocks(fourTilde).trim(), '<!-- loopx-meta: {"goal_id":"real"} -->');

    // Closing fence with trailing text must not terminate the outer fence.
    const trailingOnClose = [
      '```markdown',
      '```json',
      '<!-- loopx-impact: {"level":"R0"} -->',
      '```',
    ].join('\n');
    assert.deepStrictEqual(markers.extractAllHtmlCommentJson(trailingOnClose, 'loopx-impact'), []);
  });

  test('pre-review runPrStructuredCheck uses canonical loopx-meta parser (accepts } --> in string, rejects duplicate keys)', () => {
    const dir = makeTmpDir();
    fs.mkdirSync(path.join(dir, 'lib', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lib', 'workflows', 'pr.js'), 'const a = "loopx-meta"; const b = "loopx-impact";\n');
    fs.writeFileSync(path.join(dir, 'lib', 'review-governance.js'), 'function parseTopicMarker() {}\n');

    const withEmbeddedClose = '<!-- loopx-meta: {"goal_id":"g1","note":"contains } --> safely"} -->\n';
    const okRes = preReviewCheck.runPrStructuredCheck(dir, { prBody: withEmbeddedClose });
    assert.strictEqual(okRes.ok, true, okRes.violations.join('; '));

    const withDupKey = '<!-- loopx-meta: {"goal_id":"g1","goal_id":"g2"} -->\n';
    const dupKeyRes = preReviewCheck.runPrStructuredCheck(dir, { prBody: withDupKey });
    assert.strictEqual(dupKeyRes.ok, false);
    assert.ok(dupKeyRes.violations.some((v) => /合法 JSON/.test(v)), dupKeyRes.violations.join('; '));

    const withFourFence = [
      '<!-- loopx-meta: {"goal_id":"g1"} -->',
      '````markdown',
      '```html',
      '<!-- loopx-meta: {"goal_id":"example"} -->',
      '```',
      '````',
    ].join('\n');
    const fenceRes = preReviewCheck.runPrStructuredCheck(dir, { prBody: withFourFence });
    assert.strictEqual(fenceRes.ok, true, fenceRes.violations.join('; '));
  });
});

describe('7. CommonMark fence hardening across decisions, review-governance, and verify-fixes', () => {
  const HEAD = 'cccccccccccccccccccccccccccccccccccccccc';
  const SHA = '0'.repeat(64);
  const GATE1_MARKER = `<!-- loopx-flow:approve-contract:demo@${HEAD} -->`;
  const GATE2_MARKER = `<!-- loopx-flow:release-approve:42@${HEAD} -->`;
  const gate1Opts = {
    marker: GATE1_MARKER,
    idMode: 'eq',
    idLogin: 'maintainer',
    selfKey: 'principal',
    need: { gate: '1', mode: 'single_owner', contract_sha: SHA },
  };
  const gate2Opts = {
    marker: GATE2_MARKER,
    idMode: 'eq',
    idLogin: 'maintainer',
    selfKey: 'principal',
    need: { gate: '2', mode: 'single_owner', contract_sha: SHA },
  };
  const gate1Lines = [
    GATE1_MARKER,
    'gate=1',
    'mode=single_owner',
    'principal=maintainer',
    `contract_sha=${SHA}`,
  ].join('\n');
  const gate2Lines = [
    GATE2_MARKER,
    'gate=2',
    'mode=single_owner',
    'principal=maintainer',
    `contract_sha=${SHA}`,
  ].join('\n');

  test('CommonMark 0-3 leading spaces open/close fences while 4+ spaces or leading tab do not', () => {
    // Up to 3 leading spaces open and close a fence
    const threeSpaceFence = [
      '   ```markdown',
      GATE2_MARKER,
      '   ```   ',
    ].join('\n');
    assert.strictEqual(markers.stripFencedCodeBlocks(threeSpaceFence).trim(), '');

    // A 4-space-indented or tab-indented ``` inside a fenced block must NOT close the fence
    const indentedInnerClose = [
      '```markdown',
      '    ```',
      gate2Lines,
      '```',
    ].join('\n');
    assert.strictEqual(markers.stripFencedCodeBlocks(indentedInnerClose).trim(), '');
    assert.strictEqual(
      decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: indentedInnerClose }], gate2Opts),
      null,
    );

    const tabInnerClose = [
      '```markdown',
      '\t```',
      gate2Lines,
      '```',
    ].join('\n');
    assert.strictEqual(markers.stripFencedCodeBlocks(tabInnerClose).trim(), '');

    // A 4-space-indented ``` outside a fence is an indented code block, not an opening fence to EOF
    const fourSpaceNotOpen = [
      '    ```',
      gate2Lines,
    ].join('\n');
    assert.strictEqual(
      decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: fourSpaceNotOpen }], gate2Opts),
      'maintainer',
    );
  });

  test('decisions.matchGateCommentAuthor ignores Gate 1 and Gate 2 templates in 4-backtick, 4-tilde, and unclosed fences, and accepts markers immediately before/after valid fences', () => {
    for (const [label, lines, opts] of [
      ['Gate 1', gate1Lines, gate1Opts],
      ['Gate 2', gate2Lines, gate2Opts],
    ]) {
      const fourBacktick = [
        'Example template (do not execute):',
        '````markdown',
        '```',
        lines,
        '```',
        '````',
      ].join('\n');
      assert.strictEqual(
        decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: fourBacktick }], opts),
        null,
        `${label}: 4-backtick nested fence must return null`,
      );

      const fourTilde = [
        '~~~~markdown',
        '~~~',
        lines,
        '~~~',
        '~~~~',
      ].join('\n');
      assert.strictEqual(
        decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: fourTilde }], opts),
        null,
        `${label}: 4-tilde nested fence must return null`,
      );

      const unclosed = [
        'Example:',
        '```markdown',
        lines,
      ].join('\n');
      assert.strictEqual(
        decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: unclosed }], opts),
        null,
        `${label}: unclosed fence must return null`,
      );

      const beforeFence = [
        lines,
        '````markdown',
        '```',
        'quoted example',
        '```',
        '````',
      ].join('\n');
      assert.strictEqual(
        decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: beforeFence }], opts),
        'maintainer',
        `${label}: legitimate marker immediately before valid fence must match`,
      );

      const afterFence = [
        '````markdown',
        '```',
        'quoted example',
        '```',
        '````',
        lines,
      ].join('\n');
      assert.strictEqual(
        decisions.matchGateCommentAuthor([{ user: { login: 'maintainer' }, body: afterFence }], opts),
        'maintainer',
        `${label}: legitimate marker immediately after valid fence must match`,
      );
    }
  });

  test('review-governance.hasMarker, countReviewRounds, and parseFindingsMarker ignore markers in 4-backtick, 4-tilde, and unclosed fences', () => {
    const reviewTag = `<!-- loopx-flow:review:42@${HEAD} -->`;
    const findingsTag = rg.buildFindingsMarker({
      pr: 42,
      head: HEAD,
      verdict: 'APPROVE',
      findings: [],
      p3: [],
    });

    const cases = [
      ['4-backtick nested', ['````markdown', '```', reviewTag, findingsTag, '```', '````'].join('\n')],
      ['4-tilde nested', ['~~~~markdown', '~~~', reviewTag, findingsTag, '~~~', '~~~~'].join('\n')],
      ['unclosed fence', ['```markdown', reviewTag, findingsTag].join('\n')],
      ['4-space inner close', ['```markdown', '    ```', reviewTag, findingsTag, '```'].join('\n')],
    ];

    for (const [name, body] of cases) {
      assert.strictEqual(rg.hasMarker([body], reviewTag), false, `${name}: hasMarker must be false`);
      assert.strictEqual(rg.countReviewRounds([body], 42), 0, `${name}: countReviewRounds must be 0`);
      assert.strictEqual(rg.parseFindingsMarker(body), null, `${name}: parseFindingsMarker must be null`);
    }

    const beforeAndAfter = [
      reviewTag,
      '````markdown',
      '```',
      `<!-- loopx-flow:review:42@${'a'.repeat(40)} -->`,
      '```',
      '````',
      findingsTag,
    ].join('\n');
    assert.strictEqual(rg.hasMarker([beforeAndAfter], reviewTag), true);
    assert.strictEqual(rg.countReviewRounds([beforeAndAfter], 42), 1);
    assert.strictEqual(rg.parseFindingsMarker(beforeAndAfter).head, HEAD);
  });

  test('verify-fixes.parseVerifyFlowMarkers, parseReviewVerifyMarker, and stripFencedCodeBlocks ignore markers in 4-backtick, 4-tilde, and unclosed fences', () => {
    const flowTag = `<!-- loopx-flow:review-verify:42@${HEAD} -->`;
    const verifyTag = verifyFixes.buildReviewVerifyMarker({
      pr: 42,
      head: HEAD,
      verify_cycle: 1,
      manifest_hash: 'deadbeef',
      receipt_id: 'rec-42',
      verdict: 'APPROVE',
      items: [],
      new_p0_p1: [],
    });

    const cases = [
      ['4-backtick nested', ['````markdown', '```', flowTag, verifyTag, '```', '````'].join('\n')],
      ['4-tilde nested', ['~~~~markdown', '~~~', flowTag, verifyTag, '~~~', '~~~~'].join('\n')],
      ['unclosed fence', ['```markdown', flowTag, verifyTag].join('\n')],
      ['4-space inner close', ['```markdown', '    ```', flowTag, verifyTag, '```'].join('\n')],
    ];

    for (const [name, body] of cases) {
      assert.deepStrictEqual(verifyFixes.parseVerifyFlowMarkers([body], 42), [], `${name}: parseVerifyFlowMarkers must be []`);
      assert.strictEqual(verifyFixes.parseReviewVerifyMarker(body), null, `${name}: parseReviewVerifyMarker must be null`);
      assert.strictEqual(verifyFixes.stripFencedCodeBlocks(body).trim(), '', `${name}: stripFencedCodeBlocks must strip fence`);
    }

    const beforeAndAfter = [
      flowTag,
      '````markdown',
      '```',
      `<!-- loopx-flow:review-verify:42@${'b'.repeat(40)} -->`,
      '```',
      '````',
      verifyTag,
    ].join('\n');
    assert.deepStrictEqual(verifyFixes.parseVerifyFlowMarkers([beforeAndAfter], 42), [HEAD]);
    assert.strictEqual(verifyFixes.parseReviewVerifyMarker(beforeAndAfter).head, HEAD);
  });
});
