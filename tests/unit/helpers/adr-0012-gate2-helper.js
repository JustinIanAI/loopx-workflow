'use strict';
const fs = require('node:fs');
const path = require('node:path');
const h = require('./m0-sandbox');
const { createFakeBin } = require('./fake-adapters');

const FEATURE = 'gate2';
const HEAD = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const RISK = { accepted_by: 'owner', accepted_at: '2026-11-12T00:00:00Z' };

function setup(opts = {}) {
  const dir = h.makeSandbox('adr12-');
  const mode = opts.mode || 'independent';
  const capsule = h.writeCapsule(dir, FEATURE);
  const contractSha = capsule.contractSha;
  h.writeConfig(dir, mode, mode === 'single_owner' ? RISK : undefined);
  fs.writeFileSync(path.join(dir, 'bp-exit'), String(opts.bpExit || 0));
  const bpJson = mode === 'single_owner'
    ? { required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] }, required_pull_request_reviews: { required_approving_review_count: 0, require_code_owner_reviews: false }, enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } }
    : { required_status_checks: { strict: true, contexts: ['Four Gates', 'Proof Freshness'] }, required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_last_push_approval: true }, enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } };
  fs.writeFileSync(path.join(dir, 'bp.json'), JSON.stringify(bpJson));

  const head = opts.head || HEAD;
  const headRef = opts.headRef || ('feature/' + FEATURE);
  const draft = opts.draft === true ? 'true' : 'false';
  const decision = opts.decision || 'APPROVED';
  const state = opts.state || 'OPEN';
  const reviews = opts.reviews || JSON.stringify(['pr-author', decision, draft, [{ author: { login: 'reviewer' }, commit: { oid: head }, state: 'APPROVED' }]]);
  // V1.1.2 KR1：Mode B 放行必须绑定 accepted_by 的真实 APPROVE review。
  // 夹具默认提供该权威证据；需要验证缺失/拒绝路径的用例显式覆盖 comments。
  const approvedReview = {
    id: 1,
    created_at: '2026-01-01T00:00:00Z',
    body: '<!-- loopx-flow:review:1@' + head + ' -->\n\nEnglish verdict: APPROVE\n',
    user: { login: RISK.accepted_by },
  };
  const comments = opts.comments || JSON.stringify([approvedReview]);
  const pullReviews = opts.pullReviews || JSON.stringify([{ state: 'COMMENT', commit_id: head }]);
  const readiness = opts.readiness || JSON.stringify({ ready: true, blocking_reasons: [] });
  const login = opts.login || 'owner';

  const files = { reviews: path.join(dir, 'reviews.json'), comments: path.join(dir, 'comments.json'), pullReviews: path.join(dir, 'pull-reviews.json'), readiness: path.join(dir, 'readiness.json'), mergeLog: path.join(dir, 'gh-merge.log'), impact: path.join(dir, 'impact.json'), body: path.join(dir, 'pr-body.txt'), paths: path.join(dir, 'impact-paths.txt') };
  fs.writeFileSync(files.paths, 'tests/unit/issues/issue-19.test.js\n');
  fs.writeFileSync(files.reviews, reviews);
  fs.writeFileSync(files.comments, comments);
  fs.writeFileSync(files.pullReviews, pullReviews);
  fs.writeFileSync(files.readiness, readiness);
  fs.writeFileSync(files.mergeLog, '');
  files.receipt = path.join(dir, 'receipt.json');
  fs.writeFileSync(files.receipt, JSON.stringify({ schema_version: 'change_quality_receipt_verification_v2', ok: opts.receiptOk === false ? false : true }));
  fs.writeFileSync(files.body, 'no marker');
  files.issueBody = path.join(dir, 'issue-body.txt');
  fs.writeFileSync(files.issueBody, opts.issueBody === undefined ? 'Issue body' : opts.issueBody);
  files.adr = path.join(dir, 'adr-content.md');
  fs.writeFileSync(files.adr, '');
  fs.writeFileSync(files.impact, JSON.stringify({
    body: '<!-- loopx-impact: {"level":"R1","issue":19,"contract_impact":"none","adrs":[],"regression":["tests/unit/issues/issue-19.test.js"],"rollback":"revert"} -->',
    files: [{ path: 'tests/unit/issues/issue-19.test.js' }]
  }));

  if (/^fix\/issue-[0-9]+/.test(headRef)) {
    const issueNo = Number(headRef.match(/^fix\/issue-([0-9]+)/)[1]);
    const defaultRegression = 'tests/unit/issues/issue-' + issueNo + '.test.js';
    const defaultBody = '<!-- loopx-impact: ' + JSON.stringify({
      level: 'R1', issue: issueNo, contract_impact: 'none', adrs: [], regression: [defaultRegression], rollback: 'revert'
    }) + ' -->';
    fs.writeFileSync(files.body, defaultBody);
    fs.writeFileSync(files.impact, JSON.stringify({ body: defaultBody, files: [{ path: defaultRegression }] }));
  }

  fs.writeFileSync(path.join(dir, 'gh-vars.sh'), [
    `GH_LOGIN=${JSON.stringify(login)}`,
    `GH_STATE=${JSON.stringify(state)}`,
    `GH_DECISION=${JSON.stringify(decision)}`,
    `GH_HEAD=${JSON.stringify(head)}`,
    `GH_HEAD_REF=${JSON.stringify(headRef)}`,
    `GH_DRAFT=${JSON.stringify(draft)}`,
    `GH_BODY_FAIL=${opts.bodyFail ? '1' : '0'}`,
    `GH_FILES_FAIL=${opts.filesFail ? '1' : '0'}`,
  ].join('\n') + '\n');

  const gh = [
    'source "$_d/../gh-vars.sh"',
    'if [[ "$1" == "auth" && "$2" == "status" ]]; then exit 0; fi',
    'if [[ "$1" == "repo" && "$2" == "view" ]]; then echo "owner/repo"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/branches/"*"/protection" ]]; then if [[ "$(cat "$_d/../bp-exit" 2>/dev/null || echo 0)" != "0" ]]; then echo "HTTP 404 Not Found" >&2; exit 1; fi; cat "$_d/../bp.json"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/rules/branches/"* ]]; then echo "[]"; exit 0; fi',
    'if [[ "$1" == "issue" && "$2" == "view" ]]; then cat "$_d/../issue-body.txt"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == "user" ]]; then echo "$GH_LOGIN"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "view" ]]; then',
    '  args="$*"',
    '  if [[ "$args" == *"reviews,author,reviewDecision,isDraft"* ]]; then cat "$_d/../reviews.json"; exit 0; fi',
    '  if [[ "$args" == *"state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName"* ]]; then echo "${GH_STATE}%%${GH_DECISION}%${GH_HEAD}%${GH_HEAD_REF}%main"; exit 0; fi',
    '  if [[ "$args" == *"body,files"* ]]; then cat "$_d/../impact.json"; exit 0; fi',
    '  if [[ "$args" == *"--json body"* ]]; then [[ "$GH_BODY_FAIL" == "1" ]] && exit 1; cat "$_d/../pr-body.txt"; exit 0; fi',
    '  if [[ "$args" == *"--json comments"* ]]; then cat "$_d/../comments.json"; exit 0; fi',
    '  if [[ "$args" == *"--json files"* ]]; then [[ "$GH_FILES_FAIL" == "1" ]] && exit 1; cat "$_d/../impact-paths.txt"; exit 0; fi',
    '  if [[ "$args" == *"headRefOid,headRefName,isDraft"* ]]; then echo "${GH_HEAD}%${GH_HEAD_REF}%${GH_DRAFT}"; exit 0; fi',
    '  if [[ "$args" == *"isDraft"* ]]; then echo "$GH_DRAFT"; exit 0; fi',
    '  if [[ "$args" == *"headRefOid"* ]]; then echo "$GH_HEAD"; exit 0; fi',
    '  exit 0',
    'fi',
    'if [[ "$1" == "pr" && "$2" == "merge" ]]; then echo "merged $*" >> "$_d/../gh-merge.log"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/pulls/"* && "$2" == *"/files"* ]]; then [[ "$GH_FILES_FAIL" == "1" ]] && exit 1; cat "$_d/../impact-paths.txt"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/contents/"* ]]; then cat "$_d/../adr-content.md"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/issues/"* && "$2" == *"/comments"* ]]; then cat "$_d/../comments.json"; exit 0; fi',
    'if [[ "$1" == "api" && "$2" == *"/pulls/"* && "$2" == *"/reviews"* ]]; then cat "$_d/../pull-reviews.json"; exit 0; fi',
    'if [[ "$1" == "pr" && "$2" == "comment" ]]; then echo "commented" >> "$_d/../gh-merge.log.comment"; exit 0; fi',
    'exit 0'
  ].join('\n');
  h.mockGh(dir, gh);

  const loopx = [
    'if [[ "$*" == *"check-merge-readiness"* ]]; then cat "$_d/../readiness.json"; exit 0; fi',
    'if [[ "$*" == *"change-quality verify"* ]]; then cat "$_d/../receipt.json"; exit 0; fi',
    'exit 0'
  ].join('\n');
  h.mockLoopx(dir, loopx);

  return { dir, contractSha, files };
}

function releaseComment(contractSha, opts = {}) {
  const head = opts.head || HEAD;
  const body = '<!-- loopx-flow:release-authorization:1@' + head + ' -->\n' +
    'gate=2;mode=single_owner;head=' + head + ';contract_sha=' + contractSha + ';principal=owner;approved_at=2026-11-12T00:00:00Z;risk_acceptance=owner@2026-11-12T00:00:00Z';
  const review = {
    id: 1,
    created_at: '2026-01-01T00:00:00Z',
    body: '<!-- loopx-flow:review:1@' + head + ' -->\n\nEnglish verdict: APPROVE\n',
    user: { login: 'owner' },
  };
  return JSON.stringify([review, { id: 2, created_at: '2026-01-02T00:00:00Z', body, user: { login: 'owner' } }]);
}

function registerGoal(dir, gid) {
  fs.writeFileSync(path.join(dir, '.loopx/registry.json'), JSON.stringify({
    schema_version: '0.1', goals: [h.fixtureGoalRecord(dir, gid, '0'.repeat(64))]
  }, null, 2));
}

function setImpact(dir, marker, files = ['tests/unit/issues/issue-19.test.js']) {
  const body = marker ? `<!-- loopx-impact: ${JSON.stringify(marker)} -->` : 'no marker';
  fs.writeFileSync(path.join(dir, 'impact.json'), JSON.stringify({
    body,
    files: files.map((file) => ({ path: file }))
  }));
  fs.writeFileSync(path.join(dir, 'pr-body.txt'), body);
  fs.writeFileSync(path.join(dir, 'impact-paths.txt'), files.join('\n') + '\n');
}

const GOAL_ACCEPTANCE_FIXTURES = path.join(__dirname, '../../fixtures/goal-acceptance');

function goalAcceptanceFixture(name) {
  return fs.readFileSync(path.join(GOAL_ACCEPTANCE_FIXTURES, name), 'utf8');
}

function writeGoalAcceptanceConfig(dir, enabled) {
  const cfgPath = path.join(dir, 'loopx-workflow.config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (_) { cfg = { schema_version: 'loopx_workflow_config_v0' }; }
  cfg.schema_version = 'loopx_workflow_config_v0';
  cfg.merge_goal_acceptance = { enabled: !!enabled };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
}

function installGoalAcceptanceMock(dir, opts = {}) {
  const stub = require('./capability-stub');
  const scenario = opts.scenario === undefined
    ? `if [[ "$*" == *"goal-acceptance verify"* ]]; then cat "$_d/../goal-acceptance-body.json"; exit ${opts.exitCode === undefined ? 0 : opts.exitCode}; fi`
    : opts.scenario;
  const prelude = opts.helpPrelude || stub.HELP_PRELUDE;
  const fullMock = `echo "$*" >> "$_d/../loopx-calls.log"
${scenario}
if [[ "$*" == *"check-merge-readiness"* ]]; then cat "$_d/../readiness.json"; exit 0; fi
if [[ "$*" == *"change-quality verify"* ]]; then cat "$_d/../receipt.json"; exit 0; fi
${prelude}
exit 0
`;
  h.mock(dir, 'loopx', fullMock);
  if (opts.body !== undefined) {
    fs.writeFileSync(path.join(dir, 'goal-acceptance-body.json'), opts.body);
  }
}

function loopxCalls(dir) {
  const file = path.join(dir, 'loopx-calls.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function tryGoalAcceptanceMerge(dir, args = ['merge', '1']) {
  return h.run(dir, args, { LOOPX_FLOW_MERGE_SKIP_GIT_SYNC: '1' });
}

module.exports = {
  FEATURE,
  HEAD,
  OLD,
  RISK,
  setup,
  releaseComment,
  registerGoal,
  setImpact,
  GOAL_ACCEPTANCE_FIXTURES,
  goalAcceptanceFixture,
  writeGoalAcceptanceConfig,
  installGoalAcceptanceMock,
  loopxCalls,
  tryGoalAcceptanceMerge,
};
