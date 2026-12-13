// @ts-check
'use strict';

/**
 * Single-Flight GitHub CLI / GraphQL adapter (`lib/adapters/gh.js`).
 *
 * The adapter is the only module under `lib/workflows/**` allowed to execute `gh`.
 * Reads are memoized per process (in-flight reads are also deduplicated when the
 * async API is used). Writes invalidate the affected PR snapshot.
 */
const { execFileSync, execFile } = require('node:child_process');

const PR_SNAPSHOT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $commentsAfter: String, $filesAfter: String, $reviewsAfter: String) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number
      url
      state
      isDraft
      headRefName
      headRefOid
      baseRefName
      mergedAt
      reviewDecision
      body
      author { login }
      reviews(first: 100, after: $reviewsAfter) {
        nodes { state body author { login } commit { oid } submittedAt }
        pageInfo { hasNextPage endCursor }
      }
      comments(first: 100, after: $commentsAfter) {
        nodes { id body author { login } createdAt }
        pageInfo { hasNextPage endCursor }
      }
      files(first: 100, after: $filesAfter) {
        nodes { path }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;


const REVIEWS_PAGE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $after) {
        nodes { state body author { login } commit { oid } submittedAt }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const COMMENTS_PAGE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      comments(first: 100, after: $after) {
        nodes { id body author { login } createdAt }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const FILES_PAGE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        nodes { path }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

const PR_VIEW_FIELDS = 'number,url,state,isDraft,headRefName,headRefOid,baseRefName,mergedAt,reviewDecision,body,author,reviews,comments,files';

/** @param {string} text */
function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
}

/** @param {string} stderr */
function isHardGhFailure(stderr) {
  return /HTTP\s+(401|403|404)\b|authentication|not logged in|rate limit|secondary rate/i.test(String(stderr || ''));
}

/** @param {string} raw */
function parseJsonLoose(raw) {
  try { return JSON.parse(raw); } catch (_) { return null; }
}

/** @param {string} raw */
function parseOwnerRepo(raw) {
  const text = stripAnsi(raw).trim();
  if (!text) return '';
  const obj = parseJsonLoose(text);
  if (obj && typeof obj === 'object' && obj.nameWithOwner) return String(obj.nameWithOwner);
  const line = text.split('\n').map((s) => s.trim()).filter(Boolean).pop() || '';
  return /^[^/\s]+\/[^/\s]+$/.test(line) ? line : '';
}

class GhClient {
  /** @param {{ cwd: string, env?: NodeJS.ProcessEnv, repo?: string, execGh?: Function }} opts */
  constructor(opts) {
    this.cwd = opts.cwd;
    this.env = opts.env || process.env;
    this.repo = opts.repo || '';
    this.execGhImpl = opts.execGh || null;
    /** @type {Map<string, any>} */
    this._cache = new Map();
    /** @type {Map<string, Promise<any>>} */
    this._inflight = new Map();
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] */
  exec(args, opts = {}) {
    if (this.execGhImpl) {
      const r = this.execGhImpl(args, opts);
      return { status: r.status ?? (r.error ? 1 : 0), stdout: r.stdout || '', stderr: r.stderr || '', error: r.error };
    }
    const res = execFileSync('gh', args, {
      cwd: opts.cwd || this.cwd,
      env: opts.env || this.env,
      input: opts.input,
      encoding: 'utf8',
      timeout: opts.timeout || 30000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, stdout: res || '', stderr: '' };
  }

  /** @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv, timeout?: number, cwd?: string }} [opts] */
  tryExec(args, opts = {}) {
    try {
      const stdout = this.execGhImpl
        ? String((this.execGhImpl(args, opts) || {}).stdout || '')
        : execFileSync('gh', args, {
          cwd: opts.cwd || this.cwd,
          env: opts.env || this.env,
          input: opts.input,
          encoding: 'utf8',
          timeout: opts.timeout || 30000,
          maxBuffer: 64 * 1024 * 1024,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      return { ok: true, status: 0, stdout: stdout || '', stderr: '' };
    } catch (err) {
      return {
        ok: false,
        status: typeof err.status === 'number' ? err.status : 1,
        stdout: String(err.stdout || ''),
        stderr: String(err.stderr || err.message || ''),
      };
    }
  }

  /** @param {string} query @param {Record<string, any>} vars */
  graphql(query, vars) {
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined || v === null || v === '') continue;
      args.push('-F', `${k}=${v}`);
    }
    const r = this.tryExec(args);
    if (!r.ok) return { ok: false, error: r.stderr || r.stdout, hard: isHardGhFailure(r.stderr) };
    const parsed = parseJsonLoose(r.stdout);
    if (!parsed || !parsed.data) return { ok: false, error: r.stdout || 'empty graphql output', hard: false };
    return { ok: true, data: parsed.data };
  }

  /** @returns {{ ok: boolean, repo: string, error?: string }} */
  getRepo() {
    if (this.repo) return { ok: true, repo: this.repo };
    if (this._cache.has('__repo__')) return this._cache.get('__repo__');
    const r = this.tryExec(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
    const repo = r.ok ? parseOwnerRepo(r.stdout) : '';
    const out = repo ? { ok: true, repo } : { ok: false, repo: '', error: r.stderr || r.stdout };
    if (repo) {
      this.repo = repo;
      this._cache.set('__repo__', out);
    }
    return out;
  }

  /** @returns {{ ok: boolean, login: string }} */
  getViewer() {
    if (this._cache.has('__viewer__')) return this._cache.get('__viewer__');
    const r = this.tryExec(['api', 'user', '--jq', '.login']);
    const login = r.ok ? stripAnsi(r.stdout).trim().split('\n').filter(Boolean).pop() || '' : '';
    const out = { ok: Boolean(login), login };
    if (login) this._cache.set('__viewer__', out);
    return out;
  }

  /** @param {string} ownerRepo @param {number} number @param {{ commentsAfter?: string, filesAfter?: string, reviewsAfter?: string }} [cursor] */
  graphqlSnapshot(ownerRepo, number, cursor = {}) {
    const [owner, repo] = String(ownerRepo || '').split('/');
    if (!owner || !repo || !Number.isFinite(number)) return { ok: false, error: 'invalid owner/repo or pr number', hard: true };
    const first = this.graphql(PR_SNAPSHOT_QUERY, {
      owner, repo, number,
      commentsAfter: cursor.commentsAfter || '',
      filesAfter: cursor.filesAfter || '',
      reviewsAfter: cursor.reviewsAfter || '',
    });
    if (!first.ok) return first;
    const data = first.data || {};
    const repoNode = data.repository || {};
    const pr = repoNode.pullRequest;
    const viewer = data.viewer && data.viewer.login ? String(data.viewer.login) : '';
    if (!pr) return { ok: false, error: 'pullRequest not found', hard: true };
    const norm = normalizePr(pr);
    const reviewsPage = pr.reviews || {};
    const commentsPage = pr.comments || {};
    const filesPage = pr.files || {};
    norm.reviews = Array.isArray(reviewsPage.nodes) ? reviewsPage.nodes.slice() : [];
    norm.comments = Array.isArray(commentsPage.nodes) ? commentsPage.nodes.slice() : [];
    norm.files = Array.isArray(filesPage.nodes) ? filesPage.nodes.slice() : [];
    // Forward pagination is per-connection: a finished connection is never
    // re-queried from page 1 while another connection is still advancing.
    const pages = {
      reviews: { pageInfo: reviewsPage.pageInfo || {}, seen: new Set(), list: norm.reviews, field: 'reviews', query: REVIEWS_PAGE_QUERY },
      comments: { pageInfo: commentsPage.pageInfo || {}, seen: new Set(), list: norm.comments, field: 'comments', query: COMMENTS_PAGE_QUERY },
      files: { pageInfo: filesPage.pageInfo || {}, seen: new Set(), list: norm.files, field: 'files', query: FILES_PAGE_QUERY },
    };
    for (let i = 0; i < 150; i += 1) {
      let progressed = false;
      for (const [name, page] of Object.entries(pages)) {
        if (!page.pageInfo || page.pageInfo.hasNextPage !== true) continue;
        const after = page.pageInfo.endCursor;
        if (!after || page.seen.has(after)) return { ok: false, error: `${name} pagination cursor did not advance`, hard: true };
        page.seen.add(after);
        const res = this.graphql(page.query, { owner, repo, number, after });
        if (!res.ok) return res;
        const node = res.data && res.data.repository && res.data.repository.pullRequest;
        const conn = node && node[page.field];
        if (!conn) return { ok: false, error: `${name} disappeared during pagination`, hard: true };
        page.list.push(...(Array.isArray(conn.nodes) ? conn.nodes : []));
        page.pageInfo = conn.pageInfo || {};
        progressed = true;
      }
      if (!progressed) break;
    }
    norm.viewer = viewer;
    return { ok: true, viewer, pr: norm };
  }

  /** @param {string|number} prOrBranch @param {{ fresh?: boolean }} [opts] */
  getPrSnapshot(prOrBranch, opts = {}) {
    const key = `pr:${String(prOrBranch)}`;
    if (!opts.fresh && this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    const repo = repoRes.repo;
    const numeric = Number(prOrBranch);
    if (repo && Number.isFinite(numeric) && numeric > 0) {
      const g = this.graphqlSnapshot(repo, numeric);
      if (g.ok) {
        const out = { ok: true, pr: g.pr, source: 'graphql', viewer: g.viewer };
        this._cache.set(key, out);
        return out;
      }
      if (g.hard) return { ok: false, pr: null, error: g.error };
    }
    const pr = this.fallbackPrView(String(prOrBranch));
    if (!pr) return { ok: false, pr: null, error: 'unparseable gh pr view output' };
    const out = { ok: true, pr, source: 'rest-fallback' };
    this._cache.set(key, out);
    return out;
  }


  /**
   * Legacy/rest fallback, intentionally shaped like the former shell queries so
   * existing test doubles and constrained `gh` versions keep working.
   * @param {string} ref
   */
  fallbackPrView(ref) {
    const pr = normalizePr({});
    // `number,url` MUST be part of the compound probe: branch-name callers
    // (Gate1 publication preflight) depend on them, and a real `gh` honours
    // the `--jq` projection, so omitting them silently yields 0/''.
    const state = this.tryExec(['pr', 'view', ref, '--json', 'number,url,state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName', '--jq', '[.number, (.url // ""), .state, (.mergedAt // ""), (.reviewDecision // ""), .headRefOid, .headRefName, .baseRefName] | join("%")']);
    if (state.ok && String(state.stdout).trim()) {
      const text = stripAnsi(state.stdout).trim();
      if (text.startsWith('{')) {
        const o = parseJsonLoose(text);
        if (o) Object.assign(pr, normalizePr(o));
      } else {
        const p = text.split('%');
        if (p.length >= 8) {
          const number = Number(p[0]);
          if (Number.isFinite(number) && number > 0) pr.number = number;
          pr.url = p[1] || '';
          pr.state = p[2] || '';
          pr.mergedAt = p[3] || null;
          pr.reviewDecision = p[4] || '';
          pr.headRefOid = p[5] || '';
          pr.headRefName = p[6] || '';
          pr.baseRefName = p[7] || '';
        } else if (p.length >= 5) {
          // Legacy doubles echo the former 6-field layout (no number/url).
          pr.state = p[0] || '';
          pr.mergedAt = p[1] || null;
          pr.reviewDecision = p[2] || '';
          pr.headRefOid = p[3] || '';
          pr.headRefName = p[4] || '';
          pr.baseRefName = p[5] || '';
        }
      }
    }
    const reviews = this.tryExec(['pr', 'view', ref, '--json', 'reviews,author,reviewDecision,isDraft', '--jq', '[(.author.login // ""), (.reviewDecision // ""), ((.isDraft // false) | tostring), (.reviews // [])] | @json']);
    if (reviews.ok && String(reviews.stdout).trim()) {
      const raw = stripAnsi(reviews.stdout).trim();
      const arr = parseJsonLoose(raw);
      if (Array.isArray(arr) && arr.length >= 4) {
        pr.author = { login: String(arr[0] || '') };
        pr.reviewDecision = String(arr[1] || pr.reviewDecision || '');
        pr.isDraft = String(arr[2]) === 'true';
        pr.reviews = Array.isArray(arr[3]) ? arr[3] : [];
      } else {
        const obj = parseJsonLoose(raw);
        if (obj) Object.assign(pr, normalizePr(obj));
      }
    }
    if (!pr.headRefOid) {
      const h = this.tryExec(['pr', 'view', ref, '--json', 'headRefOid', '--jq', '.headRefOid']);
      if (h.ok) {
        const raw = stripAnsi(h.stdout).trim();
        pr.headRefOid = raw.includes('%') ? raw.split('%')[0] : raw;
      }
    }
    if (!pr.headRefName) {
      const h = this.tryExec(['pr', 'view', ref, '--json', 'headRefName', '--jq', '.headRefName']);
      if (h.ok) {
        const raw = stripAnsi(h.stdout).trim();
        const parts = raw.split('%');
        pr.headRefName = parts.length >= 2 ? parts[1] : raw;
      }
    }
    const isDraft = this.tryExec(['pr', 'view', ref, '--json', 'isDraft', '--jq', '.isDraft']);
    if (isDraft.ok) {
      const raw = stripAnsi(isDraft.stdout).trim();
      const parts = raw.split('%');
      pr.isDraft = (parts.length >= 3 ? parts[2] : parts[0]) === 'true';
    }
    const body = this.tryExec(['pr', 'view', ref, '--json', 'body', '--jq', '.body // ""']);
    if (body.ok) pr.body = stripAnsi(body.stdout);
    else pr.body_read_failed = true;
    const comments = this.tryExec(['pr', 'view', ref, '--json', 'comments', '--jq', '.comments[].body']);
    if (comments.ok && String(comments.stdout).trim()) {
      const arr = parseJsonLoose(stripAnsi(comments.stdout).trim());
      if (Array.isArray(arr)) pr.comments = arr.map((x) => (typeof x === 'string' ? { body: x } : x));
    }
    const files = this.tryExec(['pr', 'view', ref, '--json', 'files', '--jq', '.files[].path']);
    if (files.ok) {
      const text = stripAnsi(files.stdout).trim();
      if (text.startsWith('[')) {
        const arr = parseJsonLoose(text);
        pr.files = Array.isArray(arr) ? arr.map((x) => (typeof x === 'string' ? { path: x } : x)) : [];
      } else if (text.startsWith('{')) {
        const obj = parseJsonLoose(text);
        if (obj && Array.isArray(obj.files)) pr.files = obj.files;
      } else {
        pr.files = text.split('\n').map((s) => s.trim()).filter(Boolean).map((p) => ({ path: p }));
      }
    }
    else pr.files_read_failed = true;
    const repoRes = this.getRepo();
    if (repoRes.repo) {
      if (pr.files.length === 0) {
        const f = this.tryExec(['api', `repos/${repoRes.repo}/pulls/${ref}/files`, '--paginate']);
        if (f.ok) {
          const arr = parseConcatArrays(f.stdout);
          if (arr) { pr.files = arr.map((x) => ({ path: x.filename || x.path })); pr.files_read_failed = false; }
        } else {
          pr.files_read_failed = true;
        }
      }
    }
    const hasAny = pr.state || pr.headRefOid || pr.headRefName || pr.body || pr.files.length || pr.number;
    return hasAny ? pr : null;
  }


  /** @param {string|number} pr @param {{ fresh?: boolean }} [opts] */
  async getPrSnapshotAsync(pr, opts = {}) {
    const key = `pr:${String(pr)}`;
    if (!opts.fresh && this._cache.has(key)) return this._cache.get(key);
    if (this._inflight.has(key)) return this._inflight.get(key);
    const pending = Promise.resolve().then(() => this.getPrSnapshot(pr, opts));
    this._inflight.set(key, pending);
    try {
      return await pending;
    } finally {
      this._inflight.delete(key);
    }
  }

  /** @param {string|number} pr @param {string} [key] */
  invalidatePr(pr, key = '') {
    this._cache.delete(`pr:${String(pr)}`);
    this._cache.delete(`reviews:${String(pr)}`);
    this._cache.delete(`comments:${String(pr)}`);
    if (key) this._cache.delete(key);
  }

  /** @param {string|number} issueId */
  getIssue(issueId) {
    const key = `issue:${String(issueId)}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const r = this.tryExec(['issue', 'view', String(issueId), '--json', 'number,title,state,body,labels']);
    if (!r.ok) return { ok: false, issue: null, error: r.stderr || r.stdout };
    const obj = parseJsonLoose(r.stdout);
    if (obj) {
      const out = { ok: true, issue: obj };
      this._cache.set(key, out);
      return out;
    }
    // Legacy/stub channels print the raw body (they ignore --json/--jq).
    const out = { ok: true, issue: { number: Number(issueId), title: '', body: stripAnsi(r.stdout), state: '', labels: [] } };
    this._cache.set(key, out);
    return out;
  }



  /** @param {string|number} pr */
  getIssueComments(pr) {
    const key = `comments:${String(pr)}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, comments: [], error: 'repo unresolved' };
    const r = this.tryExec(['api', `repos/${repoRes.repo}/issues/${pr}/comments`, '--paginate']);
    if (!r.ok) return { ok: false, comments: [], error: r.stderr || r.stdout };
    const arr = parseConcatArrays(r.stdout);
    const out = Array.isArray(arr) ? { ok: true, comments: arr.map((c) => ({ id: c.id, body: c.body, author: c.user || c.author || {}, createdAt: c.created_at })) } : { ok: false, comments: [], error: 'non-json comments output' };
    if (out.ok) this._cache.set(key, out);
    return out;
  }

  /** @param {string|number} pr */
  getPullReviews(pr) {
    const key = `reviews:${String(pr)}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, reviews: [], error: 'repo unresolved' };
    const r = this.tryExec(['api', `repos/${repoRes.repo}/pulls/${pr}/reviews`, '--paginate']);
    if (!r.ok) return { ok: false, reviews: [], error: r.stderr || r.stdout };
    const arr = parseConcatArrays(r.stdout);
    const out = Array.isArray(arr) ? { ok: true, reviews: arr } : { ok: false, reviews: [], error: 'non-json reviews output' };
    if (out.ok) this._cache.set(key, out);
    return out;
  }

  /** @param {string} path @param {string} ref */
  getFileContent(path, ref) {
    const key = `file:${path}@${ref}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, content: '', error: 'repo unresolved' };
    const r = this.tryExec(['api', `repos/${repoRes.repo}/contents/${path}?ref=${ref}`, '-H', 'Accept: application/vnd.github.raw']);
    if (!r.ok) return { ok: false, content: '', error: r.stderr || r.stdout };
    const out = { ok: true, content: r.stdout };
    this._cache.set(key, out);
    return out;
  }


  /** @param {string} branch @param {{ draftOnly?: boolean }} [opts] */
  findPrNumberByHead(branch, opts = {}) {
    const jq = opts.draftOnly ? '.[0] | select(.isDraft == true) | .number' : '.[0].number // empty';
    const r = this.tryExec(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,isDraft', '--jq', jq]);
    if (!r.ok) return '';
    const text = stripAnsi(r.stdout).trim();
    const m = text.match(/^[0-9]+$/m);
    return m ? m[0] : '';
  }

  /** @param {string} [head] */
  listOpenPrs(head) {
    const key = `open:${head || ''}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const args = ['pr', 'list', '--state', 'open', '--json', 'number,body,files,headRefName,headRefOid,state,isDraft,url', '--limit', '100'];
    if (head) args.push('--head', head);
    const r = this.tryExec(args);
    if (!r.ok) return { ok: false, prs: [], error: r.stderr || r.stdout };
    const arr = parseJsonLoose(r.stdout);
    const out = Array.isArray(arr) ? { ok: true, prs: arr } : { ok: false, prs: [], error: 'non-json pr list output' };
    if (out.ok) this._cache.set(key, out);
    return out;
  }

  /** @param {string} branch @param {string} state @param {number} limit */
  listPrsByHead(branch, state = 'all', limit = 30) {
    const key = `head:${branch}:${state}:${limit}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const r = this.tryExec(['pr', 'list', '--head', branch, '--state', state, '--limit', String(limit), '--json', 'number,state,isDraft,url,headRefOid,reviewDecision,mergeable,headRefName']);
    if (!r.ok) return { ok: false, prs: [], error: r.stderr || r.stdout };
    const arr = parseJsonLoose(r.stdout);
    let out;
    if (Array.isArray(arr)) out = { ok: true, prs: arr };
    else {
      const text = stripAnsi(r.stdout).trim();
      out = /^https?:\/\//.test(text) ? { ok: true, prs: [{ url: text }] } : { ok: false, prs: [], error: 'non-json pr list output' };
    }
    if (out.ok) this._cache.set(key, out);
    return out;
  }

  /**
   * 全量分页拉取仓库 PR（含 OPEN/MERGED/CLOSED），用于单 PR Feature 归属判定。
   *
   * `gh pr list --limit N` 会静默截断（仓库 PR 数超过 limit 时更早的 PR 不可见），
   * 从而把多 PR Feature 误判成单 PR。这里改用 REST `--paginate --slurp` 读回完整
   * 清单；任何一页读回/解析失败都返回 `ok:false`，由调用方 fail-closed。
   */
  listAllPulls() {
    const key = 'pulls:all';
    if (this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, pulls: [], error: 'repo unresolved' };
    const r = this.tryExec(['api', '--paginate', '--slurp', `repos/${repoRes.repo}/pulls?state=all&per_page=100`]);
    if (!r.ok) return { ok: false, pulls: [], error: r.stderr || r.stdout };
    const pages = parseJsonLoose(stripAnsi(r.stdout).trim());
    if (!Array.isArray(pages)) return { ok: false, pulls: [], error: 'non-json pulls output' };
    const flat = [];
    for (const page of pages) {
      if (!Array.isArray(page)) return { ok: false, pulls: [], error: 'pagination page is not an array' };
      flat.push(...page);
    }
    const pulls = flat.map(normalizeRestPull).filter((p) => Number.isFinite(p.number) && p.number > 0);
    const out = { ok: true, pulls };
    this._cache.set(key, out);
    return out;
  }

  /**
   * 读取某个 commit 的真实 check-runs（全量分页）。缺失或读回失败返回 `ok:false`。
   * @param {string} ref
   */
  getCommitCheckRuns(ref) {
    const key = `checks:${String(ref)}`;
    if (this._cache.has(key)) return this._cache.get(key);
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, runs: [], error: 'repo unresolved' };
    const r = this.tryExec(['api', '--paginate', '--slurp', `repos/${repoRes.repo}/commits/${ref}/check-runs?per_page=100`]);
    if (!r.ok) return { ok: false, runs: [], error: r.stderr || r.stdout };
    const pages = parseJsonLoose(stripAnsi(r.stdout).trim());
    if (!Array.isArray(pages)) return { ok: false, runs: [], error: 'non-json check-runs output' };
    const runs = [];
    for (const page of pages) {
      if (!page || typeof page !== 'object' || !Array.isArray(page.check_runs)) {
        return { ok: false, runs: [], error: 'pagination page is not a check-runs object' };
      }
      runs.push(...page.check_runs);
    }
    const out = { ok: true, runs };
    this._cache.set(key, out);
    return out;
  }

  // ---- writes -----------------------------------------------------------
  /**
   * Mode A Formal Review via REST `POST /repos/<owner>/<repo>/pulls/<pr>/reviews`.
   * Binds the review to an exact `commit_id` and verifies the readback commit so
   * a stale-head approval can never be mistaken for a review of the current head.
   * @param {string|number} pr
   * @param {{ commitId: string, event: string, body: string }} review
   * @returns {{ ok: boolean, review?: { id: number|null, state: string, commitId: string }, error?: string, stale?: boolean }}
   */
  submitPullReview(pr, review) {
    const commitId = String((review && review.commitId) || '').trim();
    const event = String((review && review.event) || '').trim().toUpperCase();
    const body = String((review && review.body) || '');
    const allowed = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'];
    if (!/^[0-9a-f]{7,40}$/i.test(commitId)) return { ok: false, error: `commit_id must be an exact head oid (got ${JSON.stringify(commitId)})` };
    if (!allowed.includes(event)) return { ok: false, error: `invalid review event ${JSON.stringify(event)}; expected ${allowed.join('|')}` };
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, error: 'repo unresolved' };
    const posted = this.tryExec([
      'api', '-X', 'POST', `repos/${repoRes.repo}/pulls/${pr}/reviews`,
      '-f', `commit_id=${commitId}`,
      '-f', `event=${event}`,
      '-F', 'body=@-',
    ], { input: body });
    if (!posted.ok) return { ok: false, error: String(posted.stderr || posted.stdout || 'formal review POST failed') };
    const created = parseJsonLoose(stripAnsi(posted.stdout));
    const createdId = created && Number(created.id || (created.data && created.data.id) || 0);
    this.invalidatePr(pr);
    const listed = this.getPullReviews(pr);
    const items = listed.ok && Array.isArray(listed.reviews) ? listed.reviews : [];
    const match = items.find((item) => {
      if (!item) return false;
      if (createdId) return Number(item.id) === createdId;
      return String(item.commit_id || (item.commit && item.commit.id) || '').toLowerCase() === commitId.toLowerCase();
    });
    if (!match) return { ok: false, error: 'formal review readback missing from pulls/<pr>/reviews' };
    const observed = String(match.commit_id || (match.commit && match.commit.id) || '');
    if (observed && observed.toLowerCase() !== commitId.toLowerCase()) {
      return { ok: false, stale: true, error: `formal review readback commit_id ${observed} != ${commitId}` };
    }
    return {
      ok: true,
      review: { id: Number(match.id || createdId || 0) || null, state: String(match.state || ''), commitId: observed || commitId },
    };
  }

  /** @param {string|number} pr @param {string} body */
  commentPr(pr, body) {
    const r = this.tryExec(['pr', 'comment', String(pr), '--body-file', '-'], { input: body });
    this.invalidatePr(pr);
    return r;
  }

  /** @param {number} commentId @param {string} body */
  patchComment(commentId, body) {
    const repoRes = this.getRepo();
    if (!repoRes.repo) return { ok: false, stderr: 'repo unresolved' };
    return this.tryExec(['api', '-X', 'PATCH', `repos/${repoRes.repo}/issues/comments/${commentId}`, '-F', 'body=@-'], { input: body });
  }

  /** @param {string|number} pr @param {{ title?: string, body?: string }} fields */
  editPr(pr, fields) {
    const args = ['pr', 'edit', String(pr)];
    if (fields.title) args.push('--title', fields.title);
    if (fields.body !== undefined) args.push('--body-file', '-');
    const r = this.tryExec(args, fields.body !== undefined ? { input: fields.body } : {});
    this.invalidatePr(pr);
    return r;
  }

  /** @param {string|number} pr */
  readyPr(pr) {
    const r = this.tryExec(['pr', 'ready', String(pr)]);
    this.invalidatePr(pr);
    return r;
  }

  /** @param {string|number} pr */
  closePr(pr) {
    const r = this.tryExec(['pr', 'close', String(pr)]);
    this.invalidatePr(pr);
    return r;
  }

  /** @param {string|number} pr @param {{ squash?: boolean, deleteBranch?: boolean, matchHeadCommit?: string }} [opts] */
  mergePr(pr, opts = {}) {
    const args = ['pr', 'merge', String(pr)];
    if (opts.squash !== false) args.push('--squash');
    if (opts.deleteBranch !== false) args.push('--delete-branch');
    if (opts.matchHeadCommit) args.push('--match-head-commit', opts.matchHeadCommit);
    const r = this.tryExec(args);
    this.invalidatePr(pr);
    return r;
  }

  /** @param {{ title: string, base: string, body: string, draft?: boolean, head?: string, extra?: string[] }} opts */
  createPr(opts) {
    const args = ['pr', 'create', '--title', opts.title, '--base', opts.base, '--body-file', '-'];
    if (opts.head) args.push('--head', opts.head);
    if (opts.draft) args.push('--draft');
    if (Array.isArray(opts.extra)) args.push(...opts.extra);
    return this.tryExec(args, { input: opts.body });
  }
}


/** @param {string} raw */
function parseConcatArrays(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const arr = parseJsonLoose(s);
  if (Array.isArray(arr)) return arr;
  const rows = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1;
    if (i >= s.length) break;
    if (s[i] !== '[') return null;
    let depth = 0; let inStr = false; let esc = false; const start = i;
    for (; i < s.length; i += 1) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') { inStr = true; continue; }
      if (c === '[') depth += 1;
      else if (c === ']') { depth -= 1; if (depth === 0) { i += 1; break; } }
    }
    if (depth !== 0) return null;
    rows.push(...JSON.parse(s.slice(start, i)));
  }
  return rows;
}

/** @param {any} pr */
function normalizePr(pr) {
  return {
    number: Number(pr.number || 0),
    url: String(pr.url || ''),
    state: String(pr.state || ''),
    isDraft: pr.isDraft === true,
    headRefName: String(pr.headRefName || ''),
    headRefOid: String(pr.headRefOid || ''),
    baseRefName: String(pr.baseRefName || ''),
    mergedAt: pr.mergedAt || null,
    reviewDecision: String(pr.reviewDecision || ''),
    body: String(pr.body || ''),
    author: { login: String((pr.author && pr.author.login) || '') },
    reviews: Array.isArray(pr.reviews) ? pr.reviews : [],
    comments: Array.isArray(pr.comments) ? pr.comments : [],
    files: Array.isArray(pr.files) ? pr.files : [],
  };
}

/** @param {any} pr */
function normalizeRestPull(pr) {
  const mergedAt = pr && pr.merged_at ? pr.merged_at : null;
  const rawState = String((pr && pr.state) || '').toLowerCase();
  const state = mergedAt ? 'MERGED' : rawState === 'open' ? 'OPEN' : 'CLOSED';
  return {
    number: Number((pr && pr.number) || 0),
    title: String((pr && pr.title) || ''),
    state,
    isDraft: Boolean(pr && pr.draft === true),
    url: String((pr && pr.html_url) || ''),
    headRefName: String((pr && pr.head && pr.head.ref) || ''),
    headRefOid: String((pr && pr.head && pr.head.sha) || ''),
    baseRefName: String((pr && pr.base && pr.base.ref) || ''),
    mergedAt,
    body: String((pr && pr.body) || ''),
  };
}

/** @param {string} raw */
function parsePrView(raw) {
  const text = stripAnsi(raw).trim();
  if (!text) return null;
  // Older mocks return `OPEN%APPROVED%<head>%<branch>%<base>` for a compound
  // `--json state,mergedAt,reviewDecision...` request.
  if (text.includes('%') && !text.startsWith('{')) {
    const parts = text.split('%');
    if (parts.length >= 5) {
      return normalizePr({
        state: parts[0], mergedAt: parts[1] || null, reviewDecision: parts[2],
        headRefOid: parts[3], headRefName: parts[4], baseRefName: parts[5] || '',
      });
    }
  }
  const obj = parseJsonLoose(text);
  if (!obj) return null;
  return normalizePr(obj);
}

/** @param {{ cwd: string, env?: NodeJS.ProcessEnv, repo?: string, execGh?: Function }} opts */
function createGhClient(opts) {
  return new GhClient(opts);
}

module.exports = { createGhClient, GhClient, PR_SNAPSHOT_QUERY, PR_VIEW_FIELDS };
