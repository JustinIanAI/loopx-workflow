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

const PR_SNAPSHOT_FIELDS = [
    'number url state isDraft headRefName headRefOid baseRefName mergedAt reviewDecision body author { login }',
    'reviews(first: 100, after: $reviewsAfter) { nodes { state body author { login } commit { oid } submittedAt } pageInfo { hasNextPage endCursor } }',
    'comments(first: 100, after: $commentsAfter) { nodes { id body author { login } createdAt } pageInfo { hasNextPage endCursor } }',
    'files(first: 100, after: $filesAfter) { nodes { path } pageInfo { hasNextPage endCursor } }',
  ].join('\n'),
  PR_SNAPSHOT_QUERY = [
    'query($owner: String!, $repo: String!, $number: Int!, $commentsAfter: String, $filesAfter: String, $reviewsAfter: String) {',
    '  viewer { login }',
    `  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {\n${PR_SNAPSHOT_FIELDS}\n  } }`,
    '}',
  ].join('\n'),
  PR_BRANCH_SNAPSHOT_QUERY = [
    'query($owner: String!, $repo: String!, $headRefName: String!, $commentsAfter: String, $filesAfter: String, $reviewsAfter: String) {',
    '  viewer { login }',
    '  repository(owner: $owner, name: $repo) {',
    '    pullRequests(headRefName: $headRefName, states: [OPEN], first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) {',
    `      nodes {\n${PR_SNAPSHOT_FIELDS}\n      }`,
    '    }',
    '  }',
    '}',
  ].join('\n');

const REVIEWS_PAGE_QUERY = 'query($owner: String!, $repo: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $repo) {'
  + ' pullRequest(number: $number) { reviews(first: 100, after: $after) {'
  + ' nodes { state body author { login } commit { oid } submittedAt } pageInfo { hasNextPage endCursor } } } } }';
const COMMENTS_PAGE_QUERY = 'query($owner: String!, $repo: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $repo) {'
  + ' pullRequest(number: $number) { comments(first: 100, after: $after) {'
  + ' nodes { id body author { login } createdAt } pageInfo { hasNextPage endCursor } } } } }';
const FILES_PAGE_QUERY = 'query($owner: String!, $repo: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $repo) {'
  + ' pullRequest(number: $number) { files(first: 100, after: $after) {'
  + ' nodes { path } pageInfo { hasNextPage endCursor } } } } }';

const PR_VIEW_FIELDS = 'state,number,url,isDraft,headRefName,headRefOid,baseRefName,mergedAt,reviewDecision,body,author,reviews,comments,files';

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

  /** @param {string} owner @param {string} repo @param {any} pr @param {string} viewer */
  _hydrateGraphqlPr(owner, repo, pr, viewer) {
    const norm = normalizePr(pr);
    const number = norm.number;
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
    const pr = data.repository && data.repository.pullRequest;
    const viewer = data.viewer && data.viewer.login ? String(data.viewer.login) : '';
    if (!pr) return { ok: false, error: 'pullRequest not found', hard: true };
    return this._hydrateGraphqlPr(owner, repo, pr, viewer);
  }

  /** @param {string} ownerRepo @param {string} headRefName */
  graphqlBranchSnapshot(ownerRepo, headRefName) {
    const [owner, repo] = String(ownerRepo || '').split('/');
    if (!owner || !repo || !headRefName) return { ok: false, error: 'invalid owner/repo or branch', hard: false };
    const first = this.graphql(PR_BRANCH_SNAPSHOT_QUERY, { owner, repo, headRefName });
    if (!first.ok) return first;
    const data = first.data || {};
    const nodes = data.repository && data.repository.pullRequests && data.repository.pullRequests.nodes;
    const pr = Array.isArray(nodes) && nodes.length ? nodes[0] : null;
    const viewer = data.viewer && data.viewer.login ? String(data.viewer.login) : '';
    if (!pr || !Number.isFinite(Number(pr.number)) || Number(pr.number) <= 0) {
      return { ok: false, error: 'pullRequest not found', hard: false };
    }
    return this._hydrateGraphqlPr(owner, repo, pr, viewer);
  }

  /** @param {string|number} prOrBranch @param {{ fresh?: boolean }} [opts] */
  getPrSnapshot(prOrBranch, opts = {}) {
    const ref = String(prOrBranch || '').trim();
    const key = `pr:${String(prOrBranch)}`;
    if (!opts.fresh && this._cache.has(key)) return this._cache.get(key);
    const repo = this.getRepo().repo;
    const numeric = Number(prOrBranch);
    if (repo && ((Number.isFinite(numeric) && numeric > 0) || ref)) {
      const g = Number.isFinite(numeric) && numeric > 0
        ? this.graphqlSnapshot(repo, numeric)
        : this.graphqlBranchSnapshot(repo, ref);
      if (g.ok) {
        const out = { ok: true, pr: g.pr, source: 'graphql', viewer: g.viewer };
        this._cache.set(key, out);
        if (g.pr && g.pr.number > 0) this._cache.set(`pr:${g.pr.number}`, out);
        if (g.pr && g.pr.headRefName) this._cache.set(`pr:${g.pr.headRefName}`, out);
        if (g.viewer) this._cache.set('__viewer__', { ok: true, login: g.viewer });
        return out;
      }
      if (g.hard) return { ok: false, pr: null, error: g.error };
    }
    const pr = this.fallbackPrView(String(prOrBranch));
    if (!pr) return { ok: false, pr: null, error: 'unparseable gh pr view output' };
    const out = { ok: true, pr, source: 'rest-fallback' };
    this._cache.set(key, out);
    if (pr.number > 0) this._cache.set(`pr:${pr.number}`, out);
    return out;
  }

  /** @param {any} pr @param {string} ref */
  _fallbackRestFiles(pr, ref) {
    const prNum = pr.number > 0 ? pr.number : (/^\d+$/.test(ref) ? Number(ref) : 0);
    if (pr.files.length > 0 || !prNum) return;
    const repo = this.getRepo().repo;
    if (!repo) return;
    const f = this.tryExec(['api', `repos/${repo}/pulls/${prNum}/files`, '--paginate']);
    if (f.ok) {
      const arr = parseConcatArrays(f.stdout);
      if (arr) { pr.files = arr.map((x) => ({ path: x.filename || x.path })); pr.files_read_failed = false; }
    } else {
      pr.files_read_failed = true;
    }
  }

  /**
   * Single-call `gh pr view --json` fallback with backward-compatible legacy probes
   * for older percent-joined test doubles and constrained `gh` installations.
   * @param {string} ref
   */
  fallbackPrView(ref) {
    const pr = normalizePr({});
    const single = this.tryExec(['pr', 'view', ref, '--json', PR_VIEW_FIELDS]);
    if (!single.ok && (/no pull requests found/i.test(single.stderr) || isHardGhFailure(single.stderr))) return null;
    let reviewsParsed = false;
    if (single.ok && String(single.stdout).trim()) {
      const raw = stripAnsi(single.stdout).trim();
      const parsed = parseJsonLoose(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        Object.assign(pr, normalizePr(parsed));
        if (parsed.state && 'body' in parsed && ('author' in parsed || 'reviews' in parsed || 'comments' in parsed)) {
          if (!Array.isArray(parsed.files)) this._fallbackRestFiles(pr, ref);
          return pr;
        }
      }
      if (Array.isArray(parsed) && parsed.length >= 4) {
        pr.author = { login: String(parsed[0] || '') };
        pr.reviewDecision = String(parsed[1] || pr.reviewDecision || '');
        pr.isDraft = String(parsed[2]) === 'true';
        pr.reviews = Array.isArray(parsed[3]) ? parsed[3] : [];
        reviewsParsed = true;
      }
    }
    const stateJq = '[.number, (.url // ""), .state, (.mergedAt // ""), (.reviewDecision // ""), .headRefOid, .headRefName, .baseRefName] | join("%")';
    const state = this.tryExec(['pr', 'view', ref, '--json', 'number,url,state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName', '--jq', stateJq]);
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
          [pr.url, pr.state, pr.mergedAt, pr.reviewDecision, pr.headRefOid, pr.headRefName, pr.baseRefName] = [p[1] || '', p[2] || '', p[3] || null, p[4] || '', p[5] || '', p[6] || '', p[7] || ''];
        } else if (p.length >= 5) {
          [pr.state, pr.mergedAt, pr.reviewDecision, pr.headRefOid, pr.headRefName, pr.baseRefName] = [p[0] || '', p[1] || null, p[2] || '', p[3] || '', p[4] || '', p[5] || ''];
        }
      }
    }
    if (!reviewsParsed) {
      const revJq = '[(.author.login // ""), (.reviewDecision // ""), ((.isDraft // false) | tostring), (.reviews // [])] | @json';
      const reviews = this.tryExec(['pr', 'view', ref, '--json', 'reviews,author,reviewDecision,isDraft', '--jq', revJq]);
      if (reviews.ok && String(reviews.stdout).trim()) {
        const parsed = parseJsonLoose(stripAnsi(reviews.stdout).trim());
        if (Array.isArray(parsed) && parsed.length >= 4) {
          pr.author = { login: String(parsed[0] || '') };
          pr.reviewDecision = String(parsed[1] || pr.reviewDecision || '');
          pr.isDraft = String(parsed[2]) === 'true';
          pr.reviews = Array.isArray(parsed[3]) ? parsed[3] : [];
        } else if (parsed && typeof parsed === 'object') Object.assign(pr, normalizePr(parsed));
      }
    }
    if (!pr.headRefOid) {
      const h = this.tryExec(['pr', 'view', ref, '--json', 'headRefOid', '--jq', '.headRefOid']);
      if (h.ok) { const raw = stripAnsi(h.stdout).trim(); pr.headRefOid = raw.includes('%') ? raw.split('%')[0] : raw; }
    }
    if (!pr.headRefName) {
      const h = this.tryExec(['pr', 'view', ref, '--json', 'headRefName', '--jq', '.headRefName']);
      if (h.ok) { const raw = stripAnsi(h.stdout).trim(); const parts = raw.split('%'); pr.headRefName = parts.length >= 2 ? parts[1] : raw; }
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
      const parsed = text.startsWith('[') || text.startsWith('{') ? parseJsonLoose(text) : null;
      if (Array.isArray(parsed)) pr.files = parsed.map((x) => (typeof x === 'string' ? { path: x } : x));
      else if (parsed && Array.isArray(parsed.files)) pr.files = parsed.files;
      else pr.files = text.split('\n').map((s) => s.trim()).filter(Boolean).map((p) => ({ path: p }));
    } else pr.files_read_failed = true;
    this._fallbackRestFiles(pr, ref);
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
    const cached = this._cache.get(`pr:${String(pr)}`);
    this._cache.delete(`pr:${String(pr)}`);
    if (cached && cached.pr) {
      if (cached.pr.number) this._cache.delete(`pr:${cached.pr.number}`);
      if (cached.pr.headRefName) this._cache.delete(`pr:${cached.pr.headRefName}`);
    }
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
  // P2-2：Mode A formal review 的唯一实现是 host-delegation.submitFormalReview
  // （严格 GET readback commit_id/state/body）。这里曾有一份无调用方的
  // `submitPullReview` 重复封装，readback 校验更弱，已按 delete-first 清理，
  // 避免两套 formal review 语义漂移。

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
    isDraft: pr.isDraft === true || pr.isDraft === 'true',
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

/** @param {{ cwd: string, env?: NodeJS.ProcessEnv, repo?: string, execGh?: Function }} opts */
function createGhClient(opts) {
  return new GhClient(opts);
}

module.exports = { createGhClient, GhClient, PR_SNAPSHOT_QUERY, PR_BRANCH_SNAPSHOT_QUERY, PR_VIEW_FIELDS };
