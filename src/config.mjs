import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_API_URL = "https://api.benchrouter.com";
export const ACCOUNT_CONTROL_TOKEN_PREFIX = "br_ctrl_";
export const ADMIN_TOKEN_PREFIX = "bradm_";
const OWNER_FILE_MODE = 0o600;
const OWNER_DIR_MODE = 0o700;

export function benchRouterConfigDir() {
  const override = process.env.BENCHROUTER_CONFIG_DIR?.trim();
  return path.resolve(override || path.join(os.homedir(), ".config", "benchrouter"));
}

function repoTokenPath(repoFullName) {
  const token = Buffer.from(normalizeRepoFullName(repoFullName), "utf8").toString("base64url");
  return path.join(benchRouterConfigDir(), "repositories", `${token}.json`);
}

function accountTokenPath() {
  return path.join(benchRouterConfigDir(), "account.json");
}

function adminTokenPath() {
  return path.join(benchRouterConfigDir(), "admin.json");
}

function loginDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function saveRepoToken(repoFullName, token, { apiUrl = DEFAULT_API_URL, pendingInitUntil, loginToken, intent } = {}) {
  assertRepoToken(token);
  const normalizedRepo = normalizeRepoFullName(repoFullName);
  const target = repoTokenPath(normalizedRepo);
  await mkdir(path.dirname(target), { recursive: true, mode: OWNER_DIR_MODE });
  chmodSync(path.dirname(target), OWNER_DIR_MODE);
  writeOwnerJson(target, {
    repo_full_name: normalizedRepo,
    token,
    api_url: apiUrl,
    pending_init_until: pendingInitUntil,
    login_digest: loginToken && loginDigest(loginToken),
    intent,
    saved_at: new Date().toISOString()
  });
  return target;
}

export function resolveRepoToken(repoFullName, explicitToken, apiUrl = DEFAULT_API_URL) {
  const environmentToken = process.env.BENCHROUTER_SETUP_KEY?.trim();
  const candidate = explicitToken?.trim() || environmentToken;
  if (candidate) {
    assertRepoToken(candidate);
    return { token: candidate, source: explicitToken ? "argument" : "environment" };
  }
  return savedRepoToken(repoFullName, apiUrl);
}

// SETUP-001: replacement approvals belong to the session that requested them.
// Resume only for the same login, API, repository and setup intent.
export function pendingGitHubSetup(repoFullName, apiUrl, loginToken, intent) {
  const saved = savedRepoToken(repoFullName, apiUrl);
  if (!(Date.parse(saved?.pendingInitUntil) > Date.now()) || saved.intent !== intent) return null;
  if (saved.loginDigest !== loginDigest(loginToken)) return null;
  return { token: saved.token, kind: "setup", source: "config" };
}

function savedRepoToken(repoFullName, apiUrl) {
  const normalizedRepo = normalizeRepoFullName(repoFullName);
  const target = repoTokenPath(normalizedRepo);
  if (!existsSync(target)) {
    return null;
  }
  const parsed = readJsonFile(target, "Stored BenchRouter credentials are not valid JSON");
  if (parsed?.repo_full_name !== normalizedRepo) {
    throw new Error(`Stored BenchRouter credentials do not match ${normalizedRepo}.`);
  }
  if ((parsed.api_url ?? DEFAULT_API_URL) !== apiUrl) return null;
  assertRepoToken(parsed.token);
  const pendingInit = parsed.pending_init_until && !existsSync(setupCompletionPath(target, parsed.token));
  return {
    token: parsed.token,
    source: "config",
    path: target,
    ...(pendingInit ? { pendingInitUntil: parsed.pending_init_until, loginDigest: parsed.login_digest, intent: parsed.intent } : {})
  };
}

export const LOGIN_COMMAND = "npx --yes benchrouter@latest setup";

/** The saved login belongs to another API origin; its token is never sent to this one. */
export class SavedLoginOriginMismatch extends Error {}

function apiOrigin(apiUrl) {
  return new URL(apiUrl).origin;
}

/**
 * The credential for init and the repo reads (status, frontier, failures, explain). The CLI
 * login (br_ctrl_) serves every repository the person can see, so no setup key is needed after
 * `benchrouter login`. Order: --setup-key, --account-token, BENCHROUTER_SETUP_KEY, then
 * BENCHROUTER_ACCOUNT_TOKEN or the saved login, then a setup key `init --save-token` saved.
 * Only a pending session from the same login can override that login during init.
 * Runtime keys are never accepted. Returns null when nothing is available.
 */
export function resolveRepoCredential(repoFullName, { setupKey, accountToken, apiUrl, forInit = false } = {}) {
  if (setupKey?.trim()) return { ...resolveRepoToken(repoFullName, setupKey), kind: "setup" };
  if (accountToken?.trim()) return { ...resolveAccountToken(accountToken, apiUrl), kind: "account" };
  if (process.env.BENCHROUTER_SETUP_KEY?.trim()) return { ...resolveRepoToken(repoFullName), kind: "setup" };
  let account = null;
  let mismatch = null;
  try {
    account = resolveAccountToken(undefined, apiUrl);
  } catch (error) {
    if (!(error instanceof SavedLoginOriginMismatch)) throw error;
    mismatch = error;
  }
  if (account && !forInit) return { ...account, kind: "account" };
  let saved;
  try {
    saved = repoFullName ? resolveRepoToken(repoFullName, undefined, apiUrl) : null;
  } catch (error) {
    if (!account) throw error;
  }
  if (forInit && saved?.pendingInitUntil && (!account || saved.loginDigest !== loginDigest(account.token))) {
    if (mismatch) throw mismatch;
    return account ? { ...account, kind: "account" } : null;
  }
  if (account && !(Date.parse(saved?.pendingInitUntil) > Date.now())) return { ...account, kind: "account" };
  if (!saved && mismatch) throw mismatch;
  return saved ? { ...saved, kind: "setup" } : null;
}

function setupCompletionPath(tokenPath, token) {
  const digest = createHash("sha256").update(token).digest("hex");
  return `${tokenPath}.init-${digest}`;
}

export function completeRepoSetup(repoFullName, token, apiUrl) {
  const saved = savedRepoToken(repoFullName, apiUrl);
  if (saved?.token === token && saved.pendingInitUntil) {
    // Another process can publish a new setup key while init is running.
    // Mark this key complete without replacing the current credential file.
    writeOwnerJson(setupCompletionPath(saved.path, token), {});
  }
}

/**
 * Owner-only local account token (br_ctrl_), bound to the API origin it was issued for. Never
 * stores API keys.
 */
export async function saveAccountToken(token, apiUrl, meta = {}) {
  assertAccountToken(token);
  const origin = apiOrigin(apiUrl);
  const target = accountTokenPath();
  await mkdir(path.dirname(target), { recursive: true, mode: OWNER_DIR_MODE });
  chmodSync(path.dirname(target), OWNER_DIR_MODE);
  writeOwnerJson(target, {
    token,
    api_origin: origin,
    saved_at: new Date().toISOString(),
    ...(typeof meta.account_id === "string" ? { account_id: meta.account_id } : {}),
    ...(typeof meta.account_slug === "string" ? { account_slug: meta.account_slug } : {})
  });
  return target;
}

function pendingLoginPath() {
  return path.join(benchRouterConfigDir(), "login-pending.json");
}

/**
 * AUTH-006: the browser approval that `benchrouter setup` started and has not exchanged yet, with
 * its nonce and PKCE verifier. Owner-only, like the account token, so a second `setup` run can
 * finish the same approval.
 */
export async function savePendingLogin(pending) {
  const target = pendingLoginPath();
  await mkdir(path.dirname(target), { recursive: true, mode: OWNER_DIR_MODE });
  chmodSync(path.dirname(target), OWNER_DIR_MODE);
  writeOwnerJson(target, { ...pending, saved_at: new Date().toISOString() });
  return target;
}

/** The saved pending approval for this API origin, or null when there is none or it is unreadable. */
export function readPendingLogin(apiUrl) {
  const target = pendingLoginPath();
  if (!existsSync(target)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(target, "utf8"));
  } catch (error) {
    if (error?.code) throw error;
    return null;
  }
  const fields = ["api_url", "transaction_id", "authorize_url", "expires_at", "nonce", "code_verifier"];
  if (!parsed || fields.some((field) => typeof parsed[field] !== "string" || parsed[field] === "")) return null;
  try {
    return apiOrigin(parsed.api_url) === apiOrigin(apiUrl) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearPendingLogin() {
  try {
    unlinkSync(pendingLoginPath());
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

/**
 * Resolve account control-plane credential for a request to `apiUrl`.
 * Order: --account-token, BENCHROUTER_ACCOUNT_TOKEN, mode-0600 local config.
 * The saved login serves only the API origin it was saved for; a login saved with no origin was
 * made for the default production origin. Any other origin throws SavedLoginOriginMismatch, so
 * the token never reaches that host. Never accepts runtime, repo-read, admin, or upgrade tokens.
 */
export function resolveAccountToken(explicitToken, apiUrl) {
  const environmentToken = process.env.BENCHROUTER_ACCOUNT_TOKEN?.trim();
  const candidate = explicitToken?.trim() || environmentToken;
  if (candidate) {
    assertAccountToken(candidate);
    return { token: candidate, source: explicitToken ? "argument" : "environment" };
  }
  const target = accountTokenPath();
  if (!existsSync(target)) {
    return null;
  }
  const parsed = readJsonFile(target, "Stored BenchRouter account credentials are not valid JSON");
  assertAccountToken(parsed?.token);
  const savedOrigin = typeof parsed.api_origin === "string" ? parsed.api_origin : apiOrigin(DEFAULT_API_URL);
  const requestOrigin = apiOrigin(apiUrl);
  if (savedOrigin !== requestOrigin) {
    throw new SavedLoginOriginMismatch(
      `The saved login is for ${savedOrigin}. Sign in for ${requestOrigin} with \`${LOGIN_COMMAND}${requestOrigin === apiOrigin(DEFAULT_API_URL) ? "" : ` --api-url ${apiUrl}`}\`.`
    );
  }
  return {
    token: parsed.token,
    source: "config",
    path: target,
    account_id: typeof parsed.account_id === "string" ? parsed.account_id : undefined,
    account_slug: typeof parsed.account_slug === "string" ? parsed.account_slug : undefined
  };
}

/** Owner-only local admin bearer (bradm_). */
export async function saveAdminToken(token) {
  assertAdminToken(token);
  const target = adminTokenPath();
  await mkdir(path.dirname(target), { recursive: true, mode: OWNER_DIR_MODE });
  chmodSync(path.dirname(target), OWNER_DIR_MODE);
  writeOwnerJson(target, {
    token,
    saved_at: new Date().toISOString()
  });
  return target;
}

/**
 * Resolve admin bearer credential.
 * Order: --admin-token, BENCHROUTER_ADMIN_TOKEN, mode-0600 local config.
 * Rejects runtime, repo-read, and account control tokens.
 */
export function resolveAdminToken(explicitToken) {
  const environmentToken = process.env.BENCHROUTER_ADMIN_TOKEN?.trim();
  const candidate = explicitToken?.trim() || environmentToken;
  if (candidate) {
    assertAdminToken(candidate);
    return { token: candidate, source: explicitToken ? "argument" : "environment" };
  }
  const target = adminTokenPath();
  if (!existsSync(target)) {
    return null;
  }
  const parsed = readJsonFile(target, "Stored BenchRouter admin credentials are not valid JSON");
  assertAdminToken(parsed?.token);
  return { token: parsed.token, source: "config", path: target };
}

export function normalizeRepoFullName(repoFullName) {
  const normalized = typeof repoFullName === "string"
    ? repoFullName.trim().replace(/^github\.com[:/]/i, "").replace(/\.git$/i, "").toLowerCase()
    : "";
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(normalized)) {
    throw new Error("Repository must use the owner/repo form.");
  }
  return normalized;
}

const SETUP_KEY_PREFIX = "br_setup_";
const SETUP_KEY_SUFFIX_LENGTH = 32;
const SETUP_KEY_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

export function redactSetupKeys(text) {
  if (typeof text !== "string") return undefined;
  let start = text.indexOf(SETUP_KEY_PREFIX);
  while (start !== -1) {
    let end = start + SETUP_KEY_PREFIX.length;
    while (end < text.length && SETUP_KEY_CHARACTERS.includes(text[end])) end += 1;
    if (end >= start + SETUP_KEY_PREFIX.length + SETUP_KEY_SUFFIX_LENGTH) {
      const redacted = "[redacted]";
      text = text.slice(0, start) + redacted + text.slice(end);
      end = start + redacted.length;
    }
    start = text.indexOf(SETUP_KEY_PREFIX, end);
  }
  return text;
}

function assertRepoToken(token) {
  if (typeof token !== "string" || !token.startsWith(SETUP_KEY_PREFIX) || token.length === SETUP_KEY_PREFIX.length ||
      !Array.from(token).every((character) => SETUP_KEY_CHARACTERS.includes(character))) {
    throw new Error("Invalid repository session. Run benchrouter setup.");
  }
}

export function assertAccountToken(token) {
  const value = requireNonEmptyToken(token, "Account access requires a br_ctrl_ account token.");
  rejectWrongScope(value, {
    runtime: "API keys (br_live_) cannot authorize control-plane commands. Use a br_ctrl_ account token.",
    setup: "Repo setup/read tokens cannot authorize account commands. Use a br_ctrl_ account token.",
    upgrade: "Upgrade tokens cannot authorize account commands. Use a br_ctrl_ account token.",
    admin: "Admin tokens cannot authorize account commands. Use a br_ctrl_ account token."
  });
  if (!value.startsWith(ACCOUNT_CONTROL_TOKEN_PREFIX)) {
    throw new Error("Account access requires a br_ctrl_ account token.");
  }
}

export function assertAdminToken(token) {
  const value = requireNonEmptyToken(token, "Admin access requires a bradm_ admin token.");
  rejectWrongScope(value, {
    runtime: "API keys (br_live_) cannot authorize admin commands. Use a bradm_ admin token.",
    setup: "Repo setup/read tokens cannot authorize admin commands. Use a bradm_ admin token.",
    account: "Account tokens cannot authorize admin commands. Use a bradm_ admin token.",
    upgrade: "Upgrade tokens cannot authorize admin commands. Use a bradm_ admin token."
  });
  if (!value.startsWith(ADMIN_TOKEN_PREFIX)) {
    throw new Error("Admin access requires a bradm_ admin token.");
  }
}

/** Atomically replace JSON through a mode-0600 sibling file. */
export function writeOwnerJson(target, payload) {
  const temporary = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let descriptor;
  try {
    descriptor = openSync(temporary, "wx", OWNER_FILE_MODE);
    writeFileSync(descriptor, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, target);
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file can be absent when open or rename failed.
    }
    throw error;
  }
  chmodSync(target, OWNER_FILE_MODE);
  assertOwnerFileMode(target);
}

export function assertOwnerFileMode(target) {
  const mode = statSync(target).mode & 0o777;
  if (mode !== OWNER_FILE_MODE) {
    throw new Error(`Expected owner-only mode 0600 for ${target}, found ${mode.toString(8).padStart(3, "0")}.`);
  }
  return mode;
}

function requireNonEmptyToken(token, message) {
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new Error(message);
  }
  return token.trim();
}

function rejectWrongScope(value, messages) {
  if (value.startsWith("br_live_") || value.startsWith("br_test_")) {
    throw new Error(messages.runtime);
  }
  if (value.startsWith("br_setup_")) {
    throw new Error(messages.setup);
  }
  if (value.startsWith("br_upgrade_")) {
    throw new Error(messages.upgrade);
  }
  if (messages.admin && value.startsWith(ADMIN_TOKEN_PREFIX)) {
    throw new Error(messages.admin);
  }
  if (messages.account && value.startsWith(ACCOUNT_CONTROL_TOKEN_PREFIX)) {
    throw new Error(messages.account);
  }
}

function readJsonFile(target, message) {
  try {
    return JSON.parse(readFileSync(target, "utf8"));
  } catch {
    throw new Error(`${message}: ${target}`);
  }
}
