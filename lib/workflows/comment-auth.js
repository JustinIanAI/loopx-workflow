// @ts-check
'use strict';

/**
 * Shared PR comment author verification helper for governance parsers.
 * Enforces fail-closed author filtering across single_owner and independent modes.
 */
const { normalizeLogin } = require('../domain/decisions');
const { readAuthConfig } = require('./gate1-contract');
const { readTrustedConfig } = require('../infra/trusted-config');

/**
 * Extract normalized login from a PR comment row (GraphQL, REST, or normalized row).
 * Returns empty string for strings or rows without an author (fail-closed).
 * @param {any} row
 * @returns {string}
 */
function rowAuthorLogin(row) {
  if (!row || typeof row !== 'object') return '';
  if (typeof row.author === 'string') return normalizeLogin(row.author);
  return normalizeLogin(
    (row.author && row.author.login) || (row.user && row.user.login) || '',
  );
}

/**
 * Normalize a raw PR comment into `{ id, body, author, createdAt }`.
 * @param {any} c
 * @returns {{ id: any, body: string, author: string, createdAt: string }}
 */
function normalizeCommentRow(c) {
  if (!c || typeof c !== 'object') return { id: undefined, body: '', author: '', createdAt: '' };
  return {
    id: c.id,
    body: String(c.body || ''),
    author: rowAuthorLogin(c),
    createdAt: String(c.createdAt || c.created_at || ''),
  };
}

/**
 * Extract explicit independent reviewer allowlist from config/opts if configured.
 * @param {any} cfg
 * @param {any} opts
 * @returns {string[]}
 */
function configuredAllowlist(cfg, opts) {
  const raw = (opts && Array.isArray(opts.allowedReviewers) && opts.allowedReviewers)
    || (cfg && Array.isArray(cfg.independent_reviewers) && cfg.independent_reviewers)
    || (cfg && Array.isArray(cfg.allowed_reviewers) && cfg.allowed_reviewers)
    || (cfg && cfg.review && Array.isArray(cfg.review.allowed_reviewers) && cfg.review.allowed_reviewers)
    || [];
  return raw.map(normalizeLogin).filter(Boolean);
}

/**
 * Build a cached repository collaborator checker from opts or ctx.gh, or null if unavailable.
 * @param {any} gh
 * @param {any} opts
 * @returns {((login: string) => boolean) | null}
 */
function buildCollaboratorChecker(gh, opts) {
  if (opts && typeof opts.isCollaborator === 'function') {
    const cache = new Map();
    return (login) => {
      if (cache.has(login)) return cache.get(login);
      let ok = false;
      try { ok = Boolean(opts.isCollaborator(login)); } catch (_) { ok = false; }
      cache.set(login, ok);
      return ok;
    };
  }
  if (gh && typeof gh.isCollaborator === 'function') {
    const cache = new Map();
    return (login) => {
      if (cache.has(login)) return cache.get(login);
      let ok = false;
      try {
        const r = gh.isCollaborator(login);
        ok = typeof r === 'boolean' ? r : Boolean(r && r.ok && r.isCollaborator !== false);
      } catch (_) { ok = false; }
      cache.set(login, ok);
      return ok;
    };
  }
  if (gh && typeof gh.tryExec === 'function' && typeof gh.getRepo === 'function') {
    const cache = new Map();
    let repoResolved = null;
    return (login) => {
      if (cache.has(login)) return cache.get(login);
      if (repoResolved === null) {
        try {
          const r = gh.getRepo();
          repoResolved = r && r.ok && r.repo ? String(r.repo) : '';
        } catch (_) { repoResolved = ''; }
      }
      if (!repoResolved) { cache.set(login, false); return false; }
      let ok = false;
      try {
        const res = gh.tryExec(['api', `repos/${repoResolved}/collaborators/${encodeURIComponent(login)}`]);
        ok = Boolean(res && res.ok);
      } catch (_) { ok = false; }
      cache.set(login, ok);
      return ok;
    };
  }
  return null;
}

/**
 * Filter PR comment rows by authorized authors according to authorization_mode.
 * Fails closed when authorization configuration is missing or unconfigured.
 * @param {any} cfg
 * @param {Array<any>} rows
 * @param {any} [snap]
 * @param {{ acceptedBy?: string, prAuthor?: string, allowedReviewers?: string[], isCollaborator?: (login: string) => boolean, gh?: any }} [opts]
 * @returns {{ ok: boolean, rows: Array<{ id: any, body: string, author: string, createdAt: string }>, bodies: string[], snap: any, error?: string }}
 */
function filterAuthorizedCommentRows(cfg, rows, snap = null, opts = {}) {
  const mode = cfg && typeof cfg.authorization_mode === 'string' ? cfg.authorization_mode : '';
  const normalized = (Array.isArray(rows) ? rows : []).map(normalizeCommentRow);
  if (normalized.length === 0) return { ok: true, rows: [], bodies: [], snap };
  if (mode === 'single_owner') {
    const expected = normalizeLogin(
      (opts && opts.acceptedBy)
      || (cfg.single_owner_risk_acceptance && cfg.single_owner_risk_acceptance.accepted_by),
    );
    if (!expected) {
      return { ok: false, rows: [], bodies: [], snap, error: 'accepted_by_missing' };
    }
    const kept = normalized.filter((r) => Boolean(r.author) && r.author === expected);
    return { ok: true, rows: kept, bodies: kept.map((r) => r.body), snap };
  }
  if (mode === 'independent') {
    const prAuthor = normalizeLogin(
      (opts && opts.prAuthor) || (snap && snap.author && snap.author.login) || '',
    );
    const explicitApprover = normalizeLogin(opts && opts.acceptedBy);
    if (explicitApprover) {
      if (prAuthor && explicitApprover === prAuthor) {
        return { ok: true, rows: [], bodies: [], snap };
      }
      const kept = normalized.filter((r) => Boolean(r.author) && r.author === explicitApprover);
      return { ok: true, rows: kept, bodies: kept.map((r) => r.body), snap };
    }
    if (!prAuthor) {
      return { ok: false, rows: [], bodies: [], snap, error: 'pr_author_missing' };
    }
    const allowlist = configuredAllowlist(cfg, opts);
    if (allowlist.length > 0) {
      const allowed = new Set(allowlist);
      const kept = normalized.filter((r) => Boolean(r.author) && r.author !== prAuthor && allowed.has(r.author));
      return { ok: true, rows: kept, bodies: kept.map((r) => r.body), snap };
    }
    const collabCheck = buildCollaboratorChecker(opts && opts.gh, opts);
    if (!collabCheck) {
      return { ok: false, rows: [], bodies: [], snap, error: 'independent_reviewers_unconfigured' };
    }
    const kept = normalized.filter((r) => Boolean(r.author) && r.author !== prAuthor && collabCheck(r.author));
    return { ok: true, rows: kept, bodies: kept.map((r) => r.body), snap };
  }
  return { ok: false, rows: [], bodies: [], snap, error: 'auth_config_missing' };
}

/**
 * Load PR comments from `ctx.gh.getPrSnapshot(pr)` (or `opts.comments`) and filter by authorized authors.
 * Fails closed when comments cannot be loaded or authorization configuration is missing/unconfigured.
 * @param {any} ctx
 * @param {string|number} pr
 * @param {{ comments?: any[], acceptedBy?: string, prAuthor?: string, allowedReviewers?: string[],
 *   isCollaborator?: (login: string) => boolean }} [opts]
 * @returns {{ ok: boolean, rows: Array<{ id: any, body: string, author: string, createdAt: string }>, bodies: string[], snap: any, error?: string }}
 */
function authorizedPrCommentRows(ctx, pr, opts = {}) {
  let rawRows = null;
  let snap = null;
  if (opts && Array.isArray(opts.comments)) {
    rawRows = opts.comments;
    if (ctx && ctx.gh && typeof ctx.gh.getPrSnapshot === 'function' && !opts.acceptedBy) {
      const s = ctx.gh.getPrSnapshot(pr);
      if (s && s.ok && s.pr) snap = s.pr;
    }
  } else {
    if (!ctx || !ctx.gh || typeof ctx.gh.getPrSnapshot !== 'function') {
      return { ok: false, rows: [], bodies: [], snap: null, error: 'gh_unavailable' };
    }
    const s = ctx.gh.getPrSnapshot(pr);
    if (!s || !s.ok || !s.pr) {
      return { ok: false, rows: [], bodies: [], snap: null, error: (s && s.error) || 'pr_unreadable' };
    }
    snap = s.pr;
    rawRows = Array.isArray(s.pr.comments) ? s.pr.comments : [];
  }
  const cfg = ctx ? readAuthConfig(ctx) : null;
  return filterAuthorizedCommentRows(cfg, rawRows, snap, { ...opts, gh: ctx && ctx.gh });
}

/**
 * Filter PR comments using `loopx-workflow.config.json` from `repoRoot` (for standalone pipeline steps).
 * @param {string} repoRoot
 * @param {any} head
 * @param {{ repo?: string, gh?: any, baseRef?: string, isCollaborator?: (login: string) => boolean, allowedReviewers?: string[] }} [opts]
 * @returns {{ ok: boolean, rows: Array<{ id: any, body: string, author: string, createdAt: string }>, bodies: string[], snap: any, error?: string }}
 */
function authorizedCommentsFromRepo(repoRoot, head, opts = {}) {
  let cfg = null;
  try {
    const res = readTrustedConfig(String(repoRoot || ''), opts && opts.baseRef ? { baseRef: opts.baseRef } : undefined);
    if (res && res.ok && res.config) cfg = res.config;
  } catch (_) { cfg = null; }
  let gh = opts && opts.gh;
  if (!gh && cfg && cfg.authorization_mode === 'independent' && opts && opts.repo && !configuredAllowlist(cfg, opts).length) {
    try {
      const { GhClient } = require('../adapters/gh');
      gh = new GhClient({ cwd: String(repoRoot || process.cwd()), repo: String(opts.repo) });
    } catch (_) { gh = null; }
  }
  const raw = Array.isArray(head && head.comments) ? head.comments : [];
  return filterAuthorizedCommentRows(cfg, raw, head || null, { ...opts, gh });
}

module.exports = {
  rowAuthorLogin,
  normalizeCommentRow,
  filterAuthorizedCommentRows,
  authorizedPrCommentRows,
  authorizedCommentsFromRepo,
};
