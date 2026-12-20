import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultApiUrl,
  requireAccountCredential,
  requireAdminCredential,
  apiRequest,
  ApiError
} from "./http.mjs";
import * as render from "./render.mjs";
import { customerPaths } from "./control-api.mjs";

/** The server refused a GitHub-backed action because the person's repo-access sync is stale (AUTH-003). */
export function isRepoAccessStale(error) {
  if (error?.code === "repo_access_stale") return true;
  const message = String(error?.body?.error?.message ?? error?.message ?? "");
  return error?.status === 403 && message.includes("BenchRouter upgrade token is no longer authorized");
}

export const REPOS_REFRESH_COMMAND = "npx --yes benchrouter@latest repos refresh";

/** What `repos refresh` does: re-read GitHub access, then list the repositories. */
export async function refreshRepoAccess(client) {
  await apiRequest({ ...client, ...customerPaths.setupReposRefresh() });
  return apiRequest({ ...client, ...customerPaths.setupRepos("repos refresh") });
}

// SETUP-001: use the synced installation's URL when available, or the public installer.
export function repoInstallHint(body, repoFullName) {
  const [owner] = repoFullName.toLowerCase().split("/");
  const installations = Array.isArray(body?.installations) ? body.installations : [];
  const installation = installations.find((item) => typeof item?.owner_login === "string" && item.owner_login.toLowerCase() === owner);
  const url = installation?.install_url || "https://github.com/apps/benchrouter/installations/new";
  const access = body ? `GitHub access does not list ${repoFullName}.` : `GitHub repository access is unavailable for ${repoFullName}.`;
  return `${access} To grant the BenchRouter GitHub App access, open ${url} and select the repository.`;
}

export function findSyncedRepo(body, repoFullName) {
  const repos = Array.isArray(body?.repos) ? body.repos : [];
  const wanted = repoFullName.toLowerCase();
  return repos.find((repo) => typeof repo?.repo_full_name === "string" && repo.repo_full_name.toLowerCase() === wanted);
}

// Refresh the existing login's GitHub grants while the owner completes the install.
export async function waitForSyncedRepo(client, repoFullName, body) {
  process.stderr.write(`${repoInstallHint(body, repoFullName)}\nWaiting for GitHub access to ${repoFullName}. Checking every 5 seconds for up to 10 minutes.\n`);
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  let nextPoll = performance.now() + 5000;
  let lastError;
  while (!signal.aborted) {
    try {
      await sleep(Math.max(0, nextPoll - performance.now()), undefined, { signal });
      nextPoll = performance.now() + 5000;
      const refreshed = await refreshRepoAccess({ ...client, signal, retry503: false });
      lastError = undefined;
      const match = findSyncedRepo(refreshed, repoFullName);
      if (match) return match;
    } catch (error) {
      if (signal.aborted) break;
      if (error.networkError || error.status === 429 || error.status >= 500 ||
          ["account_selection_required", "github_refresh_busy"].includes(error.code)) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  const detail = lastError
    ? `Last refresh error: ${lastError.message}`
    : "Grant repository access and retry.";
  throw new ApiError(`Timed out waiting for GitHub access to ${repoFullName}. ${detail}`, {
    code: "setup_repo_not_found"
  });
}

/** One line for a failed automatic refresh. Never throws. */
export function refreshFailureLine(error) {
  if (error?.code === "github_reauth_required") {
    return "BenchRouter could not refresh your GitHub access: sign in with GitHub again (`npx --yes benchrouter@latest login`), then retry.";
  }
  return `BenchRouter could not refresh your GitHub access automatically. Run \`${REPOS_REFRESH_COMMAND}\`, then retry.`;
}

export function accountClient(ctx) {
  const apiUrl = defaultApiUrl(ctx.stringArg("api-url"));
  const credential = requireAccountCredential(ctx.stringArg("account-token"), apiUrl);
  return { apiUrl, token: credential.token };
}

export function adminClient(ctx) {
  const credential = requireAdminCredential(ctx.stringArg("admin-token"));
  return { apiUrl: defaultApiUrl(ctx.stringArg("api-url")), token: credential.token };
}

/** Send a customer control-plane spec with the br_ctrl_ account token. */
export function accountRequest(ctx, spec) {
  return apiRequest({ ...accountClient(ctx), ...spec });
}

/** Send a public spec with no credential. */
export function publicRequest(ctx, spec) {
  return apiRequest({ apiUrl: defaultApiUrl(ctx.stringArg("api-url")), ...spec });
}

/** Send an admin spec with the bradm_ admin token. Never falls back to another scope. */
export function adminRequest(ctx, spec) {
  return apiRequest({ ...adminClient(ctx), ...spec });
}

/**
 * Every confirming command states its plan before it asks, so a shell that cannot answer
 * still sees what would happen and how to confirm it.
 */
export async function requireMutationConfirmation(ctx, summary) {
  const json = Boolean(ctx.args.json);
  const yes = Boolean(ctx.args.yes);
  if (yes) return;
  if (json) {
    const plan = summary.endsWith(".") ? summary : `${summary}.`;
    ctx.fail(`Plan: ${plan} Nothing was changed. JSON mode cannot prompt; rerun with --yes to confirm.`, "confirmation_required");
  }
  process.stdout.write(`Plan: ${summary}\n`);
  const confirmed = await ctx.confirmPrompt("Continue? [y/N] ");
  if (!confirmed) {
    process.stdout.write("Declined. No changes made.\n");
    process.exit(0);
  }
}

export function emit(ctx, body, human) {
  if (ctx.args.json) return render.printJson(body);
  return human();
}

export function subcommand(ctx) {
  return ctx.args._[1];
}

export function unknown(ctx, root, sub) {
  ctx.usage(1, root, `Unknown command: ${root}${sub ? ` ${sub}` : ""}`.trimEnd());
}

// Quote a value for use as one word in a POSIX shell.
export function shellQuote(value) {
  const plain = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@%+=:,./_-");
  const text = String(value);
  return text !== "" && [...text].every((char) => plain.has(char)) ? text : `'${text.split("'").join("'\\''")}'`;
}
