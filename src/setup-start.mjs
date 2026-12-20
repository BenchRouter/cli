// SETUP-001 / AUTH-006: `benchrouter setup` with no subcommand is the one command a coding agent
// runs to start. It never waits for the browser: with no login it saves the pending approval,
// prints the link and exits; the next run finishes that approval; with a login it prints the
// server's agent guide.
import {
  benchRouterConfigDir,
  clearPendingLogin,
  DEFAULT_API_URL,
  readPendingLogin,
  resolveAccountToken,
  SavedLoginOriginMismatch,
  savePendingLogin
} from "./config.mjs";
import { apiRequest, ApiError, defaultApiUrl } from "./http.mjs";
import { authorizationStatus, exchangeAuthorization, openBrowser, startAuthorization } from "./login.mjs";
import { customerPaths } from "./control-api.mjs";
import { shellQuote } from "./control-helpers.mjs";

const SETUP_LOGIN_TTL_DAYS = 90;

/** The stages `GET /v1/agent-guide` serves, in the order an agent meets them. */
export const GUIDE_STAGES = [
  ["start", "What BenchRouter is, how to pick the route, and which stage to read next."],
  ["fast-eval", "Write the cases and scorer, push the eval, approve it, and read the first result."],
  ["github-eval", "Install the GitHub App, run init, and open the eval pull request."],
  ["switch", "Create the API key and point the app at the route."],
  ["keep-current", "Save the eval in the repository and push each change."]
];

function cliCommand(apiUrl, rest) {
  const flag = apiUrl === DEFAULT_API_URL ? "" : ` --api-url ${shellQuote(apiUrl)}`;
  return `npx --yes benchrouter@latest ${rest}${flag}`;
}

export async function runSetupStart(ctx) {
  const apiUrl = defaultApiUrl(ctx.stringArg("api-url"));
  try {
    const account = await signedInAccount(ctx, apiUrl) ?? await finishOrStartApproval(ctx, apiUrl);
    if (!account) return;
    process.stdout.write(`Signed in to ${account}.\n\n`);
    await printGuide(ctx, apiUrl, "start");
  } catch (error) {
    const blocked = sandboxLine(error, apiUrl);
    if (blocked) return ctx.fail(blocked.message, blocked.code, 1, { suppressFeedback: true });
    throw error;
  }
}

function formatAccountName({ displayName, slug, id }) {
  const name = displayName ?? slug ?? id ?? "your account";
  return slug && slug !== name ? `${name} (${slug})` : name;
}

/** The saved login's account name, or null with no login (or a saved login the server no longer accepts). */
async function signedInAccount(ctx, apiUrl) {
  let credential;
  try {
    credential = resolveAccountToken(ctx.stringArg("account-token"), apiUrl);
  } catch (error) {
    // The saved login is for another API origin: sign in for this one.
    if (error instanceof SavedLoginOriginMismatch) return null;
    throw error;
  }
  if (!credential) return null;
  try {
    const self = await apiRequest({ apiUrl, token: credential.token, ...customerPaths.accountSelf(), label: "login check" });
    const account = self?.account ?? {};
    return formatAccountName({ displayName: account.display_name, slug: account.slug, id: account.id });
  } catch (error) {
    // An expired or revoked saved login starts a new approval; an explicit token is the caller's to fix.
    if (credential.source === "config" && error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

/**
 * Finish the saved approval when the user approved it; print its link again while it waits;
 * otherwise start a new one. Returns the account name once signed in, else null.
 */
async function finishOrStartApproval(ctx, apiUrl) {
  const pending = readPendingLogin(apiUrl);
  if (pending && Date.parse(pending.expires_at) > Date.now()) {
    const status = await pendingStatus(apiUrl, pending);
    if (status === "pending") {
      printApprovalLink(apiUrl, pending.authorize_url, pending.expires_at);
      return null;
    }
    if (status === "approved") {
      const exchange = await exchangePending(apiUrl, pending);
      if (exchange) {
        return formatAccountName({ displayName: exchange.displayName, slug: exchange.accountSlug, id: exchange.accountId });
      }
    }
  }
  const authorization = await startAuthorization(apiUrl, { tokenName: "CLI login", ttlDays: SETUP_LOGIN_TTL_DAYS });
  await savePendingLogin({
    api_url: apiUrl,
    transaction_id: authorization.transactionId,
    authorize_url: authorization.authorizeUrl,
    expires_at: authorization.expiresAt,
    nonce: authorization.nonce,
    code_verifier: authorization.verifier
  });
  if (!ctx.args["no-open"]) openBrowser(authorization.authorizeUrl);
  printApprovalLink(apiUrl, authorization.authorizeUrl, authorization.expiresAt);
  return null;
}

/** "pending", "approved", or "restart" when the server no longer has a usable approval. */
async function pendingStatus(apiUrl, pending) {
  try {
    const body = await authorizationStatus(apiUrl, pending.transaction_id, pending.nonce);
    if (body?.status === "pending" || body?.status === "approved") return body.status;
    return "restart";
  } catch (error) {
    if (error instanceof ApiError && [404, 409, 410].includes(error.status)) return "restart";
    throw error;
  }
}

async function exchangePending(apiUrl, pending) {
  try {
    return await exchangeAuthorization(apiUrl, {
      transactionId: pending.transaction_id,
      nonce: pending.nonce,
      verifier: pending.code_verifier
    }, undefined, clearPendingLogin);
  } catch (error) {
    if (error instanceof ApiError && [404, 409, 410].includes(error.status)) return null;
    throw error;
  }
}

function printApprovalLink(apiUrl, url, expiresAt) {
  const minutes = Math.max(1, Math.round((Date.parse(expiresAt) - Date.now()) / 60_000));
  process.stdout.write([
    `Approve BenchRouter access in the browser: ${url}`,
    `Show this link to the user. After the user approves, run \`${cliCommand(apiUrl, "setup")}\` again. The link works for ${minutes} more minute${minutes === 1 ? "" : "s"}.`,
    ""
  ].join("\n"));
}

/** One plain line for a sandbox that blocks the network or the private config directory. */
function sandboxLine(error, apiUrl) {
  if (error?.networkError) {
    const host = new URL(apiUrl).host;
    return {
      code: "network_unavailable",
      message: `Setup could not reach ${host} (${error.message}). Ask the user to allow network access to ${host} for this command, then run setup again.`
    };
  }
  if (["EACCES", "EPERM", "EROFS"].includes(error?.code)) {
    const dir = benchRouterConfigDir();
    return {
      code: "config_not_writable",
      message: `Setup could not write its login file in ${dir} (${error.code}). Ask the user to allow writes to ${dir} for this command, then run setup again.`
    };
  }
  return null;
}

async function printGuide(ctx, apiUrl, stage) {
  let body;
  try {
    body = await apiRequest({
      apiUrl,
      method: "GET",
      path: `/v1/agent-guide?stage=${encodeURIComponent(stage)}`,
      label: "agent guide",
      requireBody: true
    });
  } catch (error) {
    if (!(error instanceof ApiError) && !error?.invalidJson) throw error;
    const retry = cliCommand(apiUrl, `guide ${stage}`);
    return ctx.fail(`BenchRouter did not return the ${stage} guide: ${error.message}\nRun \`${retry}\` to try again.`,
      error.code ?? "guide_unavailable");
  }
  if (typeof body?.text !== "string" || body.text.trim() === "") {
    return ctx.fail(`BenchRouter returned an empty ${stage} guide.`, "guide_unavailable");
  }
  process.stdout.write(body.text.endsWith("\n") ? body.text : `${body.text}\n`);
}

/** `benchrouter guide [stage]`: the server's agent guide for one stage, or the list of stages. */
export async function runGuide(ctx) {
  const stage = ctx.args._[1];
  const apiUrl = defaultApiUrl(ctx.stringArg("api-url"));
  if (ctx.args._.length > 2) return ctx.usage(1, "guide", "Pass one stage.");
  if (!stage) {
    const width = Math.max(...GUIDE_STAGES.map(([name]) => name.length));
    process.stdout.write([
      "Stages:",
      ...GUIDE_STAGES.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`),
      `Print one: ${cliCommand(apiUrl, "guide <stage>")}`,
      ""
    ].join("\n"));
    return;
  }
  try {
    await printGuide(ctx, apiUrl, stage);
  } catch (error) {
    const blocked = sandboxLine(error, apiUrl);
    if (blocked) return ctx.fail(blocked.message, blocked.code, 1, { suppressFeedback: true });
    throw error;
  }
}
