import {
  defaultApiUrl,
  requireAccountCredential,
  requireAdminCredential,
  apiRequest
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
  return `${access} To grant the BenchRouter GitHub App access, open ${url} and select the repository. If you already granted access, run \`${REPOS_REFRESH_COMMAND}\`.`;
}

export function findSyncedRepo(body, repoFullName) {
  const repos = Array.isArray(body?.repos) ? body.repos : [];
  const wanted = repoFullName.toLowerCase();
  return repos.find((repo) => typeof repo?.repo_full_name === "string" && repo.repo_full_name.toLowerCase() === wanted);
}

/** One line for a failed automatic refresh. Never throws. */
export function refreshFailureLine(error) {
  if (error?.code === "github_reauth_required") {
    return "BenchRouter could not refresh your GitHub access: sign in with GitHub again (`npx --yes benchrouter@latest login`), then retry.";
  }
  return `BenchRouter could not refresh your GitHub access automatically. Run \`${REPOS_REFRESH_COMMAND}\`, then retry.`;
}

export function accountClient(ctx) {
  const credential = requireAccountCredential(ctx.stringArg("account-token"));
  return { apiUrl: defaultApiUrl(ctx.stringArg("api-url")), token: credential.token };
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
    ctx.fail(`Plan: ${summary}. Nothing was changed. JSON mode cannot prompt; rerun with --yes to confirm.`, "confirmation_required");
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
