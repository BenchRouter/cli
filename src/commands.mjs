import { controlFlagsEntry, unknownControlFlags } from "./control-flags.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { DEFAULT_API_URL, normalizeRepoFullName, saveAccountToken, saveAdminToken, saveRepoToken, setupKeyPrefix } from "./config.mjs";
import { adminPaths, adminKeysMintBrowserSessionRequired, customerPaths, publicPaths } from "./control-api.mjs";
import {
  accountClient,
  accountRequest,
  findSyncedRepo,
  waitForSyncedRepo,
  refreshRepoAccess,
  adminRequest,
  emit,
  publicRequest,
  requireMutationConfirmation,
  shellQuote,
  subcommand,
  unknown
} from "./control-helpers.mjs";
import { apiRequest, ApiError, defaultApiUrl } from "./http.mjs";
import * as render from "./render.mjs";
import { BACKGROUND_TESTING_SENTENCE, resolveControlUsageName } from "./usage-text.mjs";
import { runLogin } from "./login.mjs";
import { runDatabricksConnect } from "./databricks-connect.mjs";
import { runDatabricksCommand } from "./databricks-commands.mjs";
import { buildStatusPayload, runEvalsWait, setupFailureMessage } from "./evals-wait.mjs";
import { runFeedback } from "./feedback.mjs";
import { runGuide, runSetupStart } from "./setup-start.mjs";

import { RUNTIME_KEY_PATH, withRuntimeKeyFile } from "./generated-kit.mjs";
import { runtimeKeyInstructions, runtimeKeyPrefix, validateApiKeyEnv } from "./runtime-key.mjs";

export const CUSTOMER_ROOT_COMMANDS = new Set([
  "login",
  "feedback",
  "databricks",
  "account",
  "billing",
  "keys",
  "repos",
  "groups",
  "setup",
  "guide",
  "routes",
  "evals",
  "baseline",
  "blocks",
  "public"
]);

export const ADMIN_ROOT_COMMANDS = new Set(["proposals", "admin"]);

export function isControlPlaneCommand(command) {
  return CUSTOMER_ROOT_COMMANDS.has(command) || ADMIN_ROOT_COMMANDS.has(command);
}

/**
 * @param {object} ctx
 * @param {object} ctx.args
 * @param {string} ctx.command
 * @param {(name: string, fallback?: string) => string|undefined} ctx.stringArg
 * @param {(message: string, code?: string, exitCode?: number, options?: object) => void} ctx.fail
 * @param {(status: number, commandName?: string, message?: string) => never} ctx.usage
 * @param {(question: string) => Promise<boolean>} ctx.confirmPrompt
 * @param {() => string|undefined} ctx.detectGitHubRepo
 */
export async function runControlCommand(ctx) {
  const { command } = ctx;
  const flagsEntry = controlFlagsEntry(ctx.args._);
  if (flagsEntry !== null) {
    const unknownFlags = unknownControlFlags(flagsEntry, ctx.optionNames, ctx.args._);
    if (unknownFlags.length > 0) {
      return ctx.usage(1, resolveControlUsageName(ctx.args._) ?? command,
        `Unknown flag${unknownFlags.length > 1 ? "s" : ""} for benchrouter ${flagsEntry}: ${unknownFlags.join(", ")}. Nothing was changed.`);
    }
  }
  // One help gate for the whole tree: resolve the deepest matching usage entry
  // so every nesting level answers --help without reaching the network.
  if (ctx.args.help) {
    const usageName = resolveControlUsageName(ctx.args._);
    if (usageName) return ctx.usage(0, usageName);
  }
  try {
    if (command === "feedback") return await runFeedback(ctx);
    if (command === "databricks") {
      if (ctx.args._[1] === "connect") return await runDatabricksConnect(ctx);
      if (["status", "add-eval", "disconnect"].includes(ctx.args._[1])) return await runDatabricksCommand(ctx);
      return unknown(ctx, "databricks", ctx.args._[1]);
    }
    if (command === "login") return await runLogin(ctx);
    if (command === "account") return await runAccount(ctx);
    if (command === "billing") return await runBilling(ctx);
    if (command === "keys") return await runKeys(ctx);
    if (command === "repos") return await runRepos(ctx);
    if (command === "groups") return await runGroups(ctx);
    if (command === "setup") return await runSetup(ctx);
    if (command === "guide") return await runGuide(ctx);
    if (command === "routes") return await runRoutes(ctx);
    if (command === "evals") return await runEvals(ctx);
    if (command === "baseline") return await runBaseline(ctx);
    if (command === "blocks") return await runBlocks(ctx);
    if (command === "public") return await runPublic(ctx);
    if (command === "proposals") return await runProposals(ctx);
    if (command === "admin") return await runAdmin(ctx);
    ctx.usage(1, "all", `Unknown command: ${command}`);
  } catch (error) {
    if (error instanceof ApiError) {
      const nextStep = error.code === "route_context_busy" ? routeContextBusyNextStep(error.body) : null;
      ctx.fail(nextStep ? `${error.message}\n${nextStep}` : error.message, error.code ?? "command_failed");
    }
    ctx.fail(error instanceof Error ? error.message : "BenchRouter command failed.");
  }
}

/**
 * 409 route_context_busy: another eval holds the route. The server names the open result set
 * (with its PR number, null for production) and, when it knows, when that set is expected to close (an ISO-8601 UTC time).
 */
function routeContextBusyNextStep(body) {
  const detail = body?.error && typeof body.error === "object" ? body.error : {};
  const pr = Number.isSafeInteger(detail.pr_number) && detail.pr_number > 0 ? ` for PR #${detail.pr_number}` : "";
  const setId = typeof detail.open_result_set_id === "string" && detail.open_result_set_id ? ` (${detail.open_result_set_id})` : "";
  const closeAt = typeof detail.expected_close_at === "string" ? detail.expected_close_at : null;
  const closeMs = closeAt === null ? Number.NaN : Date.parse(closeAt);
  const when = Number.isFinite(closeMs) ? `; it is expected to finish around ${render.localMinute(closeAt)}` : "";
  return `An eval is already running${pr}${setId}${when}. Rerun this command after that.`;
}

async function runAccount(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "account", "Missing subcommand. Try: account show | account token save");
  if (sub === "show") {
    // MCP-001 / BILL-001: the website's account page, with the credential's role and visible groups from the control read.
    const [self, page] = await Promise.all([
      accountRequest(ctx, customerPaths.accountSelf()),
      accountRequest(ctx, customerPaths.dashboardAccount())
    ]);
    const payload = {
      ok: true,
      account_id: self.account?.id ?? null,
      role: self.membership_role ?? null,
      visible_groups: self.visible_products ?? [],
      ...page
    };
    return emit(ctx, payload, () => render.renderAccountShow(payload));
  }
  if (sub === "token") {
    if (ctx.args._[2] !== "save") return unknown(ctx, "account token", ctx.args._[2]);
    const token = ctx.stringArg("account-token") ?? process.env.BENCHROUTER_ACCOUNT_TOKEN;
    if (!token) return ctx.usage(1, "account token save", "Pass --account-token or set BENCHROUTER_ACCOUNT_TOKEN.");
    const target = await saveAccountToken(token, defaultApiUrl(ctx.stringArg("api-url")));
    process.stdout.write(`Saved account token in ${target}.\n`);
    return;
  }
  return unknown(ctx, "account", sub);
}

async function runBilling(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "billing", "Missing subcommand. Try: billing show | activity | statement | top-up");
  if (sub === "show") {
    const summary = await accountRequest(ctx, customerPaths.dashboardSummary("billing show"));
    const payload = {
      ok: true,
      account: summary.account ?? null,
      billing: summary.billing ?? null,
      recent_ledger: summary.recent_ledger ?? [],
      top_up: summary.top_up ?? null
    };
    return emit(ctx, payload, () => render.renderBillingShow(summary));
  }
  if (sub === "activity" || sub === "statement") {
    // BILL-001: the account page's billing history (activity) and period summary (statement).
    const usageName = `billing ${sub}`;
    const from = optionValue(ctx, "from", usageName);
    const to = optionValue(ctx, "to", usageName);
    if (sub === "statement") {
      const body = await accountRequest(ctx, customerPaths.billingActivity({ from, to, summary: true }, usageName));
      return emit(ctx, body, () => render.renderBillingStatement(body));
    }
    const payments = flagOnly(ctx, "payments", usageName);
    const cursor = optionValue(ctx, "cursor", usageName);
    const body = await accountRequest(ctx, customerPaths.billingActivity({ from, to, payments, cursor }, usageName));
    return emit(ctx, body, () => render.renderBillingActivity(body, { payments }));
  }
  if (sub === "top-up") {
    const amountUsd = Number(ctx.stringArg("amount") ?? ctx.args._[2]);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      return ctx.usage(1, "billing top-up", "Missing or invalid --amount (USD).");
    }
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Create billing top-up checkout", `amount_usd=${amountUsd}`)
    );
    const body = await accountRequest(ctx, customerPaths.billingTopUpCheckout(amountUsd));
    return emit(ctx, body, () => render.renderBillingTopUp(body));
  }
  if (sub === "auto-reload") {
    const action = ctx.args._[2];
    if (action === "setup") {
      const thresholdUsd = Number(optionValue(ctx, "threshold", "billing auto-reload setup"));
      const reloadAmountUsd = Number(optionValue(ctx, "amount", "billing auto-reload setup"));
      if (!Number.isFinite(thresholdUsd) || thresholdUsd <= 0 || !Number.isFinite(reloadAmountUsd) || reloadAmountUsd <= 0) {
        return ctx.usage(1, "billing auto-reload setup", "--threshold and --amount must be positive USD amounts.");
      }
      await requireMutationConfirmation(
        ctx,
        render.mutationSummary("Set up automatic credit reload", `threshold_usd=${thresholdUsd} reload_amount_usd=${reloadAmountUsd}`)
      );
      const body = await accountRequest(ctx, customerPaths.autoReloadSetup({ thresholdUsd, reloadAmountUsd }));
      return emit(ctx, body, () => render.renderAutoReloadSetup(body));
    }
    if (action === "disable") {
      await requireMutationConfirmation(ctx, render.mutationSummary("Turn off automatic credit reload", "auto_reload=off"));
      const body = await accountRequest(ctx, customerPaths.autoReloadDisable());
      return emit(ctx, body, () => render.renderAutoReloadDisable(body));
    }
    return unknown(ctx, "billing auto-reload", action);
  }
  return unknown(ctx, "billing", sub);
}

async function runKeys(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "keys", "Missing subcommand. Try: keys list | create | revoke");
  if (sub === "list") {
    const groupId = ctx.stringArg("group-id");
    const summary = await accountRequest(ctx, customerPaths.dashboardSummary("keys list"));
    const keys = (Array.isArray(summary.api_keys) ? summary.api_keys : [])
      .filter((key) => !groupId || key?.product_id === groupId);
    return emit(ctx, { ok: true, api_keys: keys }, () => render.renderApiKeysList(keys));
  }
  if (sub === "create") {
    const name = ctx.stringArg("name", "CLI key");
    const productId = ctx.stringArg("group-id");
    if (!productId) return ctx.usage(1, "keys create", "Missing --group-id. Find it with: " + render.cliCommand("groups list"));
    const toStdout = Boolean(ctx.args.stdout);
    if (toStdout && process.stdout.isTTY) return ctx.fail("--stdout requires a pipe or redirection.", "stdout_is_tty");
    if (toStdout && (ctx.args.json || !ctx.args.yes)) {
      return ctx.fail("Use --stdout with --yes and without --json.", "invalid_stdout_options");
    }
    const apiKeyEnv = validateApiKeyEnv(optionValue(ctx, "api-key-env", "keys create"));
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Create API key", `name=${JSON.stringify(name)} group_id=${productId}`)
    );
    const mint = async (saveKey) => {
      const body = await accountRequest(ctx, customerPaths.apiKeyCreate({ name, productId }));
      const { id, key, prefix: statedPrefix } = body.api_key ?? {};
      if (typeof key !== "string" || key.length === 0) throw new Error("BenchRouter did not return the new API key.");
      const prefix = runtimeKeyPrefix(key, statedPrefix);
      try { await saveKey(key); }
      catch (error) { throw new Error(`${error.message} Check the new key ${id ?? prefix} on the Keys page before retrying.`); }
      return { ok: true, api_key: { id, name, prefix, group_id: productId }, runtime_key_file: RUNTIME_KEY_PATH };
    };
    if (toStdout) {
      await mint((key) => new Promise((resolve, reject) => {
        process.stdout.write(key, (error) => error ? reject(new Error("Could not pipe the API key. Rotate it and retry.")) : resolve());
      }));
      return;
    }
    const outputDir = process.cwd();
    const result = await withRuntimeKeyFile(outputDir, mint);
    return emit(ctx, result, () => process.stdout.write(runtimeKeyInstructions(result.api_key.prefix, outputDir, apiKeyEnv)));
  }
  if (sub === "revoke") {
    const keyId = ctx.stringArg("key-id") ?? ctx.args._[2];
    if (!keyId) return ctx.usage(1, "keys revoke", "Missing key id.");
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Revoke API key", `key_id=${keyId}`)
    );
    const body = await accountRequest(ctx, customerPaths.apiKeyRevoke(keyId));
    return emit(ctx, body, () => render.renderApiKeyRevoke(body, keyId));
  }
  if (sub === "disable" || sub === "enable") {
    const keyId = ctx.stringArg("key-id") ?? ctx.args._[2];
    if (!keyId) return ctx.usage(1, `keys ${sub}`, "Missing key id.");
    const enabled = sub === "enable";
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary(`${enabled ? "Enable" : "Disable"} API key`, `key_id=${keyId}`)
    );
    const body = await accountRequest(ctx, customerPaths.apiKeySetEnabled(keyId, enabled));
    return emit(ctx, body, () => render.renderApiKeyState(body, keyId, enabled));
  }
  return unknown(ctx, "keys", sub);
}

async function runRepos(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "repos", "Missing subcommand. Try: repos list | repos refresh");
  if (sub === "refresh") {
    // AUTH-003: the Setup page's Refresh, then the list it shows.
    const body = render.withGitHubAccessAge(await refreshRepoAccess(accountClient(ctx)));
    return emit(ctx, body, () => {
      process.stdout.write("Refreshed GitHub repository access.\n");
      render.renderReposList(body);
    });
  }
  if (sub !== "list") return unknown(ctx, "repos", sub);
  const body = render.withGitHubAccessAge(await accountRequest(ctx, customerPaths.setupRepos()));
  return emit(ctx, body, () => render.renderReposList(body));
}

function setupInstructions(text, key, apiUrl) {
  if (typeof text !== "string") return undefined;
  // The API's setupInitCommand renders the key on a dedicated continuation line.
  const keyFlag = `--setup-key ${key}`;
  const keyLine = keyFlag + " \\";
  const replacement = apiUrl === DEFAULT_API_URL ? [] : [`  --api-url ${shellQuote(apiUrl)} \\`];
  const lines = text.split("\n").flatMap((line) => line.trim() === keyLine ? replacement : [line]);
  return redactIssuedSetupKey(lines.join("\n"), key);
}

function redactIssuedSetupKey(text, key) {
  return typeof text === "string" ? text.replaceAll(key, setupKeyPrefix(key) + "…") : undefined;
}

async function runSetup(ctx) {
  const sub = subcommand(ctx);
  // SETUP-001 / AUTH-006: bare `setup` signs in without waiting, then prints the agent guide.
  if (!sub) return runSetupStart(ctx);
  if (sub === "status") {
    const repoFullName = requireRepoFullName(ctx, "setup status");
    const body = await accountRequest(ctx, customerPaths.setupDiagnostic(repoFullName));
    return emit(ctx, body, () => render.renderSetupStatus(body));
  }
  if (sub === "create") {
    const repoFullName = requireRepoFullName(ctx, "setup create");
    let repositoryId = optionValue(ctx, "repository-id", "setup create");
    const installationIdArg = optionValue(ctx, "installation-id", "setup create");
    const intent = ctx.stringArg("intent", "initial");
    if ((repositoryId === undefined) !== (installationIdArg === undefined)) {
      return ctx.usage(1, "setup create", "Pass --repository-id and --installation-id together, or neither to look both up from --repo.");
    }
    let installationId;
    if (installationIdArg !== undefined) {
      installationId = Number(installationIdArg);
      if (!Number.isInteger(installationId) || installationId <= 0 || String(installationId) !== installationIdArg) {
        return ctx.usage(1, "setup create", "--installation-id must be a positive integer.");
      }
    }
    if (intent !== "initial" && intent !== "new_route") {
      return ctx.usage(1, "setup create", "--intent must be initial or new_route.");
    }
    if (repositoryId === undefined) {
      ({ repositoryId, installationId } = await resolveSetupRepository(ctx, repoFullName));
    }
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Create setup session", `repo=${repoFullName} intent=${intent}`)
    );
    const body = await accountRequest(
      ctx,
      customerPaths.setupSessionCreate({ repositoryId, repoFullName, installationId, intent })
    );
    const { setup_session: session, setup_code: key, linked_group: group } = body;
    const { apiUrl } = accountClient(ctx);
    if (!Number.isFinite(Date.parse(session?.setup_expires_at))) {
      ctx.fail("BenchRouter returned a setup session without a valid expiry.");
    }
    try {
      await saveRepoToken(repoFullName, key, { apiUrl, pendingInitUntil: session.setup_expires_at });
    } catch (error) {
      const detail = error instanceof Error ? `: ${error.message}` : "";
      ctx.fail(`Could not save the setup key in private local config${detail}. Resolve the error and rerun setup create.`);
    }
    const payload = {
      ok: true,
      setup_session: {
        id: redactIssuedSetupKey(session.id, key),
        repo_full_name: repoFullName,
        installation_id: installationId,
        status: redactIssuedSetupKey(session.status, key),
        setup_expires_at: session.setup_expires_at,
        read_expires_at: redactIssuedSetupKey(session.read_expires_at, key)
      },
      setup_key_prefix: setupKeyPrefix(key),
      command: setupInstructions(body.command, key, apiUrl),
      prompt: setupInstructions(body.prompt, key, apiUrl)
    };
    if (group) {
      payload.linked_group = {
        group_id: redactIssuedSetupKey(group.group_id, key),
        short_name: redactIssuedSetupKey(group.short_name, key),
        message: redactIssuedSetupKey(group.message, key)
      };
    }
    return emit(ctx, payload, () => render.renderSetupSessionCreate(payload));
  }
  if (sub === "session") {
    if (ctx.args._[2] !== "show") return unknown(ctx, "setup session", ctx.args._[2]);
    const sessionId = ctx.stringArg("session-id") ?? ctx.args._[3];
    if (!sessionId) return ctx.usage(1, "setup session show", "Missing setup session id.");
    const body = await accountRequest(ctx, customerPaths.setupSessionGet(sessionId));
    return emit(ctx, body, () => render.renderSetupSessionShow(body));
  }
  if (sub === "approve") {
    // SETUP-001: the setup page's approval of a replacement model, by its id or the setup agent's link.
    const approvalId = approvalIdOf(ctx.args._[2]);
    if (!approvalId) return ctx.usage(1, "setup approve", "Pass the approval id or the approval link the setup agent gave.");
    const model = optionValue(ctx, "model", "setup approve");
    const current = await accountRequest(ctx, customerPaths.setupApproval(approvalId));
    if (!model) return emit(ctx, current, () => render.renderSetupApproval(current));
    const approval = current.approval ?? {};
    await requireMutationConfirmation(ctx, render.mutationSummary(
      "Approve setup baseline",
      `${approval.repo_full_name} ${approval.route_key}: ${approval.observed_model} -> ${model}`
    ));
    const body = await accountRequest(ctx, customerPaths.setupApprovalApprove(approvalId, model));
    return emit(ctx, body, () => render.renderSetupApproval(body));
  }
  return unknown(ctx, "setup", sub);
}

/**
 * SETUP-001: the GitHub repository ID and App installation ID for --repo, from the
 * person's synced repository access (GET /v1/setup/repos). GitHub names compare
 * without case. The server lists active installations first, so the first match wins.
 */
async function resolveSetupRepository(ctx, repoFullName) {
  const client = accountClient(ctx);
  let body;
  try {
    body = await apiRequest({ ...client, ...customerPaths.setupRepos("setup create") });
  } catch (error) {
    if (error?.code !== "account_selection_required") throw error;
    body = null;
  }
  const match = findSyncedRepo(body, repoFullName) ?? await waitForSyncedRepo(client, repoFullName, body);
  if (typeof match.repository_id === "string" && match.repository_id !== ""
    && Number.isInteger(match.installation_id) && match.installation_id > 0) {
    return { repositoryId: match.repository_id, installationId: match.installation_id };
  }
  return ctx.fail(`BenchRouter listed ${repoFullName} without a repository ID and installation ID.`, "setup_repo_invalid");
}

function requireRepoFullName(ctx, usageName) {
  const repoCandidate = ctx.stringArg("repo") ?? ctx.detectGitHubRepo();
  if (!repoCandidate) {
    ctx.usage(1, usageName, "Missing --repo and unable to detect one from git remote.");
  }
  try {
    return normalizeRepoFullName(repoCandidate);
  } catch (error) {
    return ctx.fail(
      error instanceof Error ? error.message : "Repository must use the owner/repo form.",
      "invalid_repository"
    );
  }
}

async function runGroups(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "groups", "Missing subcommand. Try: groups list");
  if (sub !== "list") return unknown(ctx, "groups", sub);
  const body = await accountRequest(ctx, customerPaths.groupsList());
  return emit(ctx, body, () => render.renderGroupsList(body.groups));
}

async function runRoutes(ctx) {
  const sub = subcommand(ctx);
  if (!sub) {
    return ctx.usage(1, "routes", "Missing subcommand. Try: routes list | show | catalog | activity | startup-failures | create | pin | archive | unarchive");
  }
  if (sub === "list") {
    const repo = ctx.stringArg("repo");
    const summary = await accountRequest(ctx, customerPaths.dashboardSummary("routes list"));
    // Route DTOs carry repo_full_name; GitHub names compare without case.
    const inRepo = (route) => !repo || (typeof route?.repo_full_name === "string" && route.repo_full_name.toLowerCase() === repo.toLowerCase());
    const routes = (summary.routes ?? []).filter(inRepo);
    const archived = (summary.archived_routes ?? []).filter(inRepo);
    return emit(
      ctx,
      { ok: true, routes, archived_routes: archived },
      () => render.renderRoutesList(routes, archived)
    );
  }
  if (sub === "show") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes show", "Missing route key.");
    const summary = await accountRequest(ctx, customerPaths.dashboardSummary("routes show"));
    const route = (Array.isArray(summary.routes) ? summary.routes : []).find((entry) => entry.route_key === routeKey);
    if (!route) ctx.fail(`Route not found in account summary: ${routeKey}`, "route_not_found");
    return emit(ctx, { ok: true, route }, () => render.renderRouteShow(route));
  }
  if (sub === "catalog") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes catalog", "Missing route key.");
    const body = await accountRequest(ctx, customerPaths.routeCatalog(routeKey));
    return emit(ctx, body, () => render.renderRouteCatalog(body));
  }
  if (sub === "activity") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes activity", "Missing route key.");
    const body = await accountRequest(ctx, customerPaths.routeActivity(routeKey));
    // Activity can still be read when the production search read is unavailable.
    const search = await accountRequest(ctx, customerPaths.evalsStatus(routeKey)).catch(() => null);
    const status = search?.search_status;
    const searchStatus = status ? {
      state: status.state,
      summary: status.summary,
      result_set_id: status.result_set?.id ?? null
    } : null;
    const payload = { ...body, search_status: searchStatus };
    return emit(ctx, payload, () => render.renderRouteActivity(payload));
  }
  if (sub === "startup-failures") {
    // RUN-001 R5: the route page's blocked runner startups, each with GitHub's annotations.
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes startup-failures", "Missing route key.");
    const catalog = await accountRequest(ctx, customerPaths.routeCatalog(routeKey, "routes startup-failures"));
    const failures = [];
    for (const failure of Array.isArray(catalog.startup_failures) ? catalog.startup_failures : []) {
      try {
        failures.push({ ...failure, details: await accountRequest(ctx, customerPaths.routeStartupDetails(routeKey, failure.blocked_event_id)) });
      } catch (error) {
        // A block cleared between the two reads is no longer current; its details are gone.
        if (!(error instanceof ApiError && error.code === "startup_failure_stale")) throw error;
        failures.push({ ...failure, details: null });
      }
    }
    const payload = { ok: true, route_key: catalog.route_key, startup_failures: failures };
    return emit(ctx, payload, () => render.renderStartupFailures(payload));
  }
  if (sub === "create") {
    // SERVE-001: a pinned route (no eval) in a new group or an existing one.
    const name = optionValue(ctx, "name", "routes create");
    const model = optionValue(ctx, "model", "routes create");
    const groupName = optionValue(ctx, "group", "routes create");
    const groupId = optionValue(ctx, "group-id", "routes create");
    if (!name || !model || Boolean(groupName) === Boolean(groupId)) {
      return ctx.usage(1, "routes create", "Pass --name, --model, and exactly one of --group <name> or --group-id <id>.");
    }
    const groupSlug = optionValue(ctx, "group-slug", "routes create");
    if (groupSlug && !groupName) return ctx.usage(1, "routes create", "--group-slug goes with --group.");
    const body = { name, model };
    const routeSlug = optionValue(ctx, "route-slug", "routes create");
    if (routeSlug) body.route_slug = routeSlug;
    if (groupId) body.group_id = groupId;
    else body.group = groupSlug ? { name: groupName, slug: groupSlug } : { name: groupName };
    await requireMutationConfirmation(ctx, render.mutationSummary(
      "Create pinned route",
      `name=${name}; model=${model}; ${groupId ? `group_id=${groupId}` : `group=${groupName}`}`
    ));
    const created = await accountRequest(ctx, customerPaths.routeCreate(body));
    return emit(ctx, created, () => render.renderRouteCreated(created));
  }
  if (sub === "pin") {
    // ROUTE-004: read the pin, then re-pin with its generation id as the fence.
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes pin", "Missing route key.");
    const model = optionValue(ctx, "model", "routes pin");
    const current = await accountRequest(ctx, customerPaths.routePin(routeKey));
    if (!model) return emit(ctx, current, () => render.renderRoutePin(current));
    if (current.repin_blocked_reason) {
      ctx.fail(`${routeKey} cannot be re-pinned (${current.repin_blocked_reason}).`, current.repin_blocked_reason);
    }
    await requireMutationConfirmation(ctx, render.mutationSummary("Re-pin route", `${routeKey}: ${current.model} -> ${model}`));
    const body = await accountRequest(ctx, customerPaths.routeRepin(routeKey, model, current.route_id));
    return emit(ctx, body, () => render.renderRouteRepinned(body));
  }
  if (sub === "archive") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "routes archive", "Missing route key.");
    await requireMutationConfirmation(ctx, render.mutationSummary("Archive route", `route_key=${routeKey}`));
    const body = await accountRequest(ctx, customerPaths.routeArchive(routeKey));
    return emit(ctx, body, () => render.renderArchive(body));
  }
  if (sub === "unarchive") {
    // Archive and unarchive take the same route key. The server unarchives by the archived
    // route's id, so look it up; an archived id itself still works when a key is ambiguous.
    const routeRef = ctx.args._[2];
    if (!routeRef) return ctx.usage(1, "routes unarchive", "Missing route key.");
    await requireMutationConfirmation(ctx, render.mutationSummary("Unarchive route", `route_key=${routeRef}`));
    const summary = await accountRequest(ctx, customerPaths.dashboardSummary("routes unarchive"));
    const archived = Array.isArray(summary.archived_routes) ? summary.archived_routes : [];
    const byId = archived.find((route) => route?.id === routeRef);
    const byKey = archived.filter((route) => route?.route_key === routeRef);
    if (!byId && byKey.length > 1) {
      ctx.fail(`Several archived routes use ${routeRef}: ${byKey.map((route) => `${route.id} (archived ${route.archived_at ?? "unknown"})`).join(", ")}. Pass one id.`, "route_ambiguous");
    }
    const target = byId ?? byKey[0];
    if (!target) ctx.fail(`No archived route ${routeRef}. \`${render.cliCommand("routes list")}\` shows archived routes.`, "route_not_found");
    const body = await accountRequest(ctx, customerPaths.routeUnarchive(target.id));
    return emit(ctx, body, () => render.renderUnarchive(body));
  }
  return unknown(ctx, "routes", sub);
}

async function runEvals(ctx) {
  const sub = subcommand(ctx);
  if (!sub) {
    return ctx.usage(1, "evals", "Missing subcommand. Try: evals list | status | wait | results | model | case-output | overview | versions | pull | draft | approve | run | refresh-preview");
  }
  if (sub === "list") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "evals list", "Missing route key.");
    const body = await accountRequest(ctx, customerPaths.routeCatalog(routeKey, "evals list"));
    const payload = {
      ok: true,
      route_key: body.route_key,
      eval_history: body.eval_history ?? [],
      evals: body.evals ?? {},
      latest_eval_batch: body.latest_eval_batch ?? null,
      // EVAL-011 / ROUTE-005: each context's search status, by evidence view id.
      search_status: Object.fromEntries(
        (Array.isArray(body.view_evidence) ? body.view_evidence : [])
          .filter((view) => view && view.search_status)
          .map((view) => [view.id, view.search_status])
      )
    };
    return emit(ctx, payload, () => render.renderEvalsList(body));
  }
  if (sub === "status" || sub === "wait") {
    const usageName = `evals ${sub}`;
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, usageName, "Missing route key.");
    if (ctx.args._.length > 3) return ctx.usage(1, usageName, "Unexpected argument after route key.");
    const wait = sub === "wait" || flagOnly(ctx, "wait", usageName);
    if (!wait && ["timeout", "interval", "quiet", "head"].some((name) => ctx.args[name] !== undefined)) {
      return ctx.usage(1, "evals status", "--timeout, --interval, --quiet, and --head require --wait.");
    }
    for (const name of ["pr", "head", "timeout", "interval"]) {
      if (Array.isArray(ctx.args[name])) return ctx.usage(1, usageName, `Pass --${name} only once.`);
    }
    const prNumber = prOption(ctx, usageName);
    const all = flagOnly(ctx, "all", usageName);
    flagOnly(ctx, "json", usageName);
    if (wait) {
      flagOnly(ctx, "quiet", usageName);
      return runEvalsWait(ctx, { usageName, routeKey, prNumber });
    }

    // Keep one-shot PR status on the catalog, including its setup-failure precedence.
    const client = accountClient(ctx);
    const spec = prNumber === null ? customerPaths.evalsStatus(routeKey) : customerPaths.routeCatalog(routeKey, usageName);
    const body = await apiRequest({ ...client, ...spec });
    let view = body;
    if (prNumber !== null) {
      const failure = Array.isArray(body.setup_failures) && body.setup_failures.find((entry) => entry?.pr_number === prNumber);
      if (failure) ctx.fail(setupFailureMessage(failure, prNumber, client.token), "pr_setup_failed");
      view = Array.isArray(body.view_evidence) && body.view_evidence.find((entry) => entry?.id === `pr-${prNumber}`);
      if (!view) ctx.fail(`No open PR #${prNumber} preview evidence on ${routeKey}.`, "view_not_found");
    }
    const payload = buildStatusPayload(body, view, prNumber, client.token);
    if (!payload.search_status) ctx.fail(`The server returned no search status for ${routeKey} (${payload.view_id}).`, "search_status_missing");
    return emit(ctx, payload, () => render.renderEvalsStatus(payload, { all }));
  }
  if (sub === "run") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "evals run", "Missing route key.");
    if (ctx.args["full-refresh"] !== undefined) {
      if (ctx.args["full-refresh"] !== true || ctx.args.model !== undefined) {
        return ctx.usage(1, "evals run", "--full-refresh takes no value and no --model.");
      }
      await requireMutationConfirmation(
        ctx,
        render.mutationSummary("Run every model of the route again (spends eval credits)", `route_key=${routeKey}`)
      );
      const body = await accountRequest(ctx, customerPaths.routeFullRefresh(routeKey));
      return emit(ctx, body, () => render.renderEvalsFullRefresh(body));
    }
    const model = ctx.stringArg("model") ?? ctx.args._[3];
    if (!model) return ctx.usage(1, "evals run", "Missing --model.");
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Create eval result set", `route_key=${routeKey} model=${model}`)
    );
    const body = await accountRequest(ctx, customerPaths.routeResultSetCreate(routeKey, model));
    return emit(ctx, body, () => render.renderEvalsRun(body));
  }
  if (sub === "refresh-preview") {
    const routeKey = ctx.args._[2];
    const resultSetId = ctx.stringArg("result-set") ?? ctx.args._[3];
    const model = ctx.stringArg("model");
    if (!routeKey) return ctx.usage(1, "evals refresh-preview", "Missing route key.");
    if (!resultSetId) return ctx.usage(1, "evals refresh-preview", "Missing result set id.");
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary(
        "Refresh PR preview result set",
        `route_key=${routeKey} result_set_id=${resultSetId}${model ? ` model=${model}` : ""}`
      )
    );
    const body = await accountRequest(
      ctx,
      customerPaths.routeResultSetRefreshPreview(routeKey, resultSetId, model)
    );
    return emit(ctx, body, () => render.renderEvalsRefreshPreview(body));
  }
  if (sub === "retry") {
    // RUN-001 R5: Retry reruns failed models or wakes a stuck evaluation. It never clears a block.
    const resultSetId = optionValue(ctx, "result-set", "evals retry");
    const routeKey = optionValue(ctx, "route", "evals retry");
    if (Boolean(resultSetId) === Boolean(routeKey)) {
      return ctx.usage(1, "evals retry", "Pass exactly one of --result-set <id> or --route <route-key>.");
    }
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Retry evaluation", resultSetId ? `result_set_id=${resultSetId}` : `route_key=${routeKey}`)
    );
    const body = await accountRequest(ctx, customerPaths.evalsRetry({ resultSetId, routeKey }));
    return emit(ctx, body, () => render.renderEvalsRetry(body));
  }
  if (sub === "harness-retry") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "evals harness-retry", "Missing route key.");
    const catalog = await accountRequest(ctx, customerPaths.routeCatalog(routeKey, "evals harness-retry"));
    const block = catalog.route_harness_block;
    if (!block) ctx.fail(`No evaluator block on ${routeKey}.`, "harness_block_missing");
    const model = optionValue(ctx, "model", "evals harness-retry") ?? catalog.best_model ?? catalog.baseline_model;
    if (!model) return ctx.usage(1, "evals harness-retry", "Missing --model.");
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Retry the evaluator with one model (spends eval credits)", `route_key=${routeKey} model=${model}`)
    );
    const body = await accountRequest(ctx, customerPaths.routeHarnessRetry(routeKey, model, block));
    return emit(ctx, body, () => render.renderEvalsRun(body));
  }
  if (sub === "results") {
    const routeKey = ctx.args._[2];
    if (!routeKey) return ctx.usage(1, "evals results", "Missing route key.");
    const viewId = prViewId(prOption(ctx, "evals results"));
    const body = await accountRequest(ctx, customerPaths.evalsResults(routeKey, viewId));
    requireEchoedView(ctx, body, viewId);
    const all = flagOnly(ctx, "all", "evals results");
    return emit(ctx, body, () => render.renderEvalsResults(body, { all }));
  }
  if (sub === "overview") {
    const body = await accountRequest(ctx, customerPaths.evalsOverview());
    return emit(ctx, body, () => render.renderEvalsOverview(body));
  }
  if (sub === "model") {
    const routeKey = ctx.args._[2];
    const modelId = ctx.args._[3];
    if (!routeKey || !modelId) return ctx.usage(1, "evals model", "Missing route key or model id.");
    const viewId = prViewId(prOption(ctx, "evals model"));
    const body = await accountRequest(ctx, customerPaths.evalsModel(routeKey, modelId, viewId));
    requireEchoedView(ctx, body, viewId);
    return emit(ctx, body, () => render.renderEvalsModel(body));
  }
  if (sub === "case-output") {
    const routeKey = ctx.args._[2];
    const modelRunId = optionValue(ctx, "run", "evals case-output");
    const caseId = optionValue(ctx, "case", "evals case-output");
    if (!routeKey || !modelRunId || !caseId) {
      return ctx.usage(1, "evals case-output", "Pass the route key, --run <model-run-id> and --case <case-id>.");
    }
    const body = await accountRequest(ctx, customerPaths.evalsCaseOutput(routeKey, modelRunId, caseId));
    return emit(ctx, body, () => render.renderCaseOutput(body));
  }
  if (sub === "versions" || sub === "pull") {
    const usage = `evals ${sub}`;
    const route = ctx.args._[2];
    if (!route?.trim()) return ctx.usage(1, usage, "Missing route key.");
    if (ctx.args._.length > 3) return ctx.usage(1, usage, "Unexpected argument after route key.");
    if (sub === "pull") return pullEval(ctx, route);

    const limit = singleOption(ctx, "limit", usage);
    const cursor = singleOption(ctx, "cursor", usage);
    if (limit !== undefined && !/^(?:[1-9][0-9]?|100)$/.test(limit)) {
      return ctx.usage(1, usage, "--limit must be a decimal integer from 1 to 100.");
    }
    const body = await readEvalVersionResponse(ctx, customerPaths.evalsVersions(route, { limit, cursor }), isVersionPage);
    const next = body.has_more && body.next_cursor
      ? `${render.CLI} evals versions ${shellQuote(route)}${limit ? ` --limit ${limit}` : ""} --cursor ${shellQuote(body.next_cursor)}`
      : null;
    return emit(ctx, body, () => render.renderEvalsVersions(body, next));
  }
  if (sub === "draft") {
    const body = await evalDraftBody(ctx);
    try {
      const response = await accountRequest(ctx, customerPaths.evalsDraft(body));
      return emit(ctx, response, () => render.renderEvalsDraft(response));
    } catch (error) {
      if (error instanceof ApiError && error.status === 400 && error.code === "group_required") {
        ctx.fail(
          `${error.message}\nUse --group <name> for a new group or --group-id <id> for an existing group. Find the ID with ${render.cliCommand("groups list")}.`,
          error.code
        );
      }
      throw error;
    }
  }
  if (sub === "approve") {
    const draftId = ctx.args._[2];
    const cardHash = optionValue(ctx, "card", "evals approve");
    if (!draftId || !cardHash) return ctx.usage(1, "evals approve", "Pass the draft id and --card <card hash> from evals draft.");
    // EVAL-016: approval starts a search that spends from the balance, so it asks first.
    await requireMutationConfirmation(ctx, render.mutationSummary(
      "Approve hosted eval",
      `draft=${draftId}; ${BACKGROUND_TESTING_SENTENCE}`
    ));
    const body = await accountRequest(ctx, customerPaths.evalsApprove(draftId, cardHash));
    if (ctx.args.json) return render.printJson(body);
    // EVAL-016: no result set means the first search did not start; the route's status says why.
    let searchStatus = null;
    if (!body.result_set_id && body.route_key) {
      try {
        searchStatus = (await accountRequest(ctx, customerPaths.evalsStatus(body.route_key))).search_status ?? null;
      } catch {
        searchStatus = null;
      }
    }
    return render.renderEvalsApprove(body, searchStatus);
  }
  return unknown(ctx, "evals", sub);
}

function singleOption(ctx, name, usage) {
  if (Array.isArray(ctx.args[name])) return ctx.usage(1, usage, `Pass --${name} only once.`);
  const value = optionValue(ctx, name, usage);
  if (value !== undefined && !value.trim()) return ctx.usage(1, usage, `--${name} needs a value.`);
  return value;
}

async function readEvalVersionResponse(ctx, spec, validate) {
  let body;
  try {
    body = await accountRequest(ctx, { ...spec, requireBody: true });
  } catch (error) {
    if (!error.invalidJson) throw error;
    return ctx.fail(error.message, "invalid_response");
  }
  if (!isJsonObject(body) || !validate(body)) {
    return ctx.fail(`BenchRouter ${spec.label} returned missing or invalid version data.`, "invalid_response");
  }
  return body;
}

function isVersionPage(body) {
  return typeof body.route_key === "string" && typeof body.source === "string"
    && typeof body.has_more === "boolean"
    && (body.next_cursor === null || (typeof body.next_cursor === "string" && body.next_cursor.length > 0))
    && body.has_more === (body.next_cursor !== null)
    && (body.current_version_id === null || typeof body.current_version_id === "string")
    && Array.isArray(body.versions) && body.versions.every(isVersionRow);
}

function isVersionRow(row) {
  return isJsonObject(row) && typeof row.version_id === "string" && Number.isInteger(row.case_count)
    && typeof row.is_current === "boolean"
    && typeof row.created_via === "string" && row.created_via.length > 0
    && typeof row.created_at === "string"
    && (row.unreadable === true || (
      row.unreadable === undefined
      && isJsonObject(row.scorer) && typeof row.scorer.builtin === "string"
      && typeof row.original_model === "string"
      && (row.judge_model === null || typeof row.judge_model === "string")
    ));
}

function isDraftableVersion(body) {
  return typeof body.route_key === "string" && body.route_key.trim() !== ""
    && typeof body.version_id === "string" && body.version_id.trim() !== ""
    && typeof body.name === "string" && typeof body.original_model === "string"
    && isJsonObject(body.scorer) && typeof body.scorer.builtin === "string" && isJsonObject(body.scorer.params)
    && (body.judge_model === null || typeof body.judge_model === "string")
    && typeof body.is_current === "boolean"
    && Number.isInteger(body.case_count) && body.case_count > 0
    && Array.isArray(body.cases) && body.cases.length === body.case_count && body.cases.every(isJsonObject);
}

async function pullEval(ctx, route) {
  const version = singleOption(ctx, "version", "evals pull") ?? "current";
  const out = singleOption(ctx, "out", "evals pull");
  if (version !== "current" && !/^evv_[0-9a-f]{32}$/.test(version)) {
    return ctx.usage(1, "evals pull", "--version must be current or evv_ followed by 32 lowercase hex characters.");
  }
  const body = await readEvalVersionResponse(ctx, customerPaths.evalsVersion(route, version), isDraftableVersion);
  const draft = {
    route: body.route_key,
    parent_version: body.version_id,
    name: body.name,
    original_model: body.original_model,
    scorer: body.scorer,
    judge_model: body.judge_model ?? null,
    cases: body.cases
  };
  if (!out) return emit(ctx, body, () => render.printJson(draft));
  try {
    await writeFile(out, JSON.stringify(draft, null, 2) + "\n");
  } catch (error) {
    return ctx.fail(`Could not write ${out}: ${error.message}`, "file_unwritable");
  }
  const count = draft.cases.length;
  const historical = body.is_current === false;
  const parentFlag = historical ? " --parent-version <current-version-id>" : "";
  return emit(ctx, {
    ok: true, out, route_key: body.route_key, version_id: body.version_id, case_count: count, is_current: body.is_current
  }, () => render.printLines([
    `Wrote ${count} ${count === 1 ? "case" : "cases"} (${body.version_id}${historical ? ", historical" : ""}) to ${out}. Edit it and run: ${render.cliCommand(`evals draft --from ${shellQuote(out)}${parentFlag}`)}`
  ]));
}

function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readDraftFile(ctx, path) {
  const text = await readOptionFile(ctx, path, "--from");
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return ctx.fail(`--from file ${path} is not valid JSON.`, "invalid_draft_file");
  }
  if (!isJsonObject(file)) return ctx.fail(`--from file ${path} must hold a JSON object.`, "invalid_draft_file");
  return file;
}

async function evalDraftBody(ctx) {
  const usage = "evals draft";
  const option = (name) => optionValue(ctx, name, usage);
  const from = singleOption(ctx, "from", usage);
  const file = from ? await readDraftFile(ctx, from) : {};
  const judgeModel = option("judge-model");
  if (judgeModel === undefined && file.judge_model !== undefined && file.judge !== undefined && file.judge_model !== file.judge) {
    return ctx.fail("The judge_model and judge fields disagree. Keep only judge_model or pass --judge-model.", "invalid_draft_file");
  }
  const name = option("name") ?? file.name;
  const casesPath = option("cases");
  const scorerPath = option("scorer");
  const hasCases = casesPath || file.cases !== undefined || file.cases_jsonl !== undefined;
  const hasScorer = scorerPath || file.scorer !== undefined;
  if (typeof name !== "string" || !name || !hasCases || !hasScorer) {
    return ctx.usage(1, usage, from
      ? "Provide name, scorer and either cases or cases_jsonl in the file or use --name, --scorer and --cases."
      : "Pass --name, --cases <cases.jsonl> and --scorer <scorer.json>, or --from <file>.");
  }

  const groupName = option("group");
  const groupId = option("group-id");
  const group = groupName ? { name: groupName } : undefined;
  const target = groupName || groupId ? { group, group_id: groupId } : file;
  const route = option("route") ?? file.route ?? file.route_key;
  if (target.group && target.group_id) {
    return ctx.usage(1, usage, "Choose either --group <name> or --group-id <id>.");
  }
  if (route && (target.group || target.group_id)) {
    return ctx.usage(1, usage, from
      ? "Omit --group and --group-id for an existing route. Remove group and group_id from the draft file."
      : "Omit --group and --group-id when using --route.");
  }

  const scorer = scorerPath
    ? parseScorerFile(ctx, scorerPath, await readOptionFile(ctx, scorerPath, "--scorer"))
    : file.scorer;
  if (!isJsonObject(scorer)) return ctx.fail("The scorer field must be a JSON object.", "invalid_draft_file");
  const body = {
    name, scorer,
    judge_model: judgeModel ?? file.judge_model ?? file.judge ?? null,
    original_model: option("original-model") ?? file.original_model,
    parent_version: option("parent-version") ?? file.parent_version ?? file.version_id,
    request_id: option("request-id") ?? file.request_id,
    route,
    group: target.group,
    group_id: target.group_id
  };
  if (casesPath) {
    body.cases_jsonl = await readOptionFile(ctx, casesPath, "--cases");
  } else if (Array.isArray(file.cases) && file.cases_jsonl === undefined) {
    body.cases = file.cases;
  } else if (typeof file.cases_jsonl === "string" && file.cases === undefined) {
    body.cases_jsonl = file.cases_jsonl;
  } else {
    return ctx.fail("Provide exactly one cases array or cases_jsonl string in the draft file.", "invalid_draft_file");
  }
  return body;
}

async function readOptionFile(ctx, filePath, flag) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    return ctx.fail(`Could not read ${flag} file ${filePath}: ${error instanceof Error ? error.message : String(error)}`, "file_unreadable");
  }
}

/** The scorer file is the API's scorer object, `{ "builtin": "<id>@<version>", "params": { ... } }`; the server checks its fields. */
function parseScorerFile(ctx, filePath, text) {
  let scorer;
  try {
    scorer = JSON.parse(text);
  } catch (error) {
    return ctx.fail(`--scorer file ${filePath} is not JSON: ${error instanceof Error ? error.message : String(error)}`, "invalid_scorer");
  }
  if (!isJsonObject(scorer)) {
    return ctx.fail(`--scorer file ${filePath} must hold a JSON object: { "builtin": "<id>@<version>", "params": { ... } }.`, "invalid_scorer");
  }
  return scorer;
}

/**
 * A string option. `--repo` given without a value (`--repo --all-blocked`,
 * `--repo=`) is a usage error, never a silently absent option.
 */
function optionValue(ctx, name, usageName) {
  const value = ctx.args[name];
  if (value === true || value === "" || (Array.isArray(value) && (value.includes(true) || value.includes("")))) {
    return ctx.usage(1, usageName, `--${name} needs a value.`);
  }
  return ctx.stringArg(name);
}

/** The approval id: the argument itself, or the `approval` query value of the setup agent's link. */
function approvalIdOf(value) {
  if (!value) return null;
  let link;
  try {
    link = new URL(value);
  } catch {
    return value;
  }
  return link.searchParams.get("approval");
}

/** A pull request's evidence view id is `pr-<number>`; null reads the route page's default view. */
function prViewId(prNumber) {
  return prNumber === null ? null : `pr-${prNumber}`;
}

/** A read with `--pr` must come back as that view, never as production or another PR's. */
function requireEchoedView(ctx, body, viewId) {
  if (viewId !== null && body?.view_id !== viewId) {
    ctx.fail(`Asked for evidence view ${viewId}, but the server answered ${body?.view_id ?? "without a view"}.`, "view_mismatch");
  }
}

/** `--pr <number>`: null when absent. A decimal PR number only: `0x4c` or `7.6e1` is not PR 76. */
function prOption(ctx, usageName) {
  const prArg = optionValue(ctx, "pr", usageName);
  if (prArg === undefined) return null;
  const prNumber = Number.parseInt(prArg, 10);
  if (String(prNumber) !== prArg || !Number.isSafeInteger(prNumber) || prNumber < 1) {
    return ctx.usage(1, usageName, "--pr must be a pull request number.");
  }
  return prNumber;
}

function flagOnly(ctx, name, usageName) {
  const value = ctx.args[name];
  if (value !== undefined && value !== true) return ctx.usage(1, usageName, `--${name} takes no value.`);
  return value === true;
}

/** The website's public pages: service status and the public frontier. No credential. */
async function runPublic(ctx) {
  const sub = subcommand(ctx);
  if (sub === "status") {
    const body = await publicRequest(ctx, publicPaths.status());
    return emit(ctx, body, () => render.renderPublicStatus(body));
  }
  if (sub === "frontier") {
    const body = await publicRequest(ctx, publicPaths.frontier());
    return emit(ctx, body, () => render.renderPublicFrontier(body));
  }
  if (!sub) return ctx.usage(1, "public", "Missing subcommand. Try: public status | public frontier");
  return unknown(ctx, "public", sub);
}

/** RUN-001 R5: list blocks, and Unblock. Unblock clears blocks only; it creates no evaluation. */
async function runBlocks(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "blocks", "Missing subcommand. Try: blocks list | blocks unblock");
  if (sub === "list") {
    const repo = optionValue(ctx, "repo", "blocks list");
    const repos = [];
    let cursor = null;
    do {
      const page = await accountRequest(ctx, customerPaths.blocksList(repo ? normalizeRepoFullName(repo) : null, cursor));
      repos.push(...(Array.isArray(page.repos) ? page.repos : []));
      cursor = typeof page.next_cursor === "string" && page.next_cursor ? page.next_cursor : null;
    } while (cursor);
    return emit(ctx, { ok: true, repos }, () => render.renderBlocksList(repos));
  }
  if (sub === "unblock") {
    const repo = optionValue(ctx, "repo", "blocks unblock");
    const routeKey = optionValue(ctx, "route", "blocks unblock");
    const allBlocked = flagOnly(ctx, "all-blocked", "blocks unblock");
    if (allBlocked === Boolean(repo || routeKey)) {
      return ctx.usage(1, "blocks unblock", "Pass --repo owner/repo (or --route <route-key>), or --all-blocked alone.");
    }
    const repoFullName = repo ? normalizeRepoFullName(repo) : null;
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Unblock evaluations", allBlocked ? "every blocked repository you own" : `repo=${repoFullName ?? "(route's repository)"}${routeKey ? ` route_key=${routeKey}` : ""}`)
    );
    const repos = [];
    let cursor = null;
    do {
      const page = await accountRequest(ctx, customerPaths.blocksUnblock({ repoFullName, routeKey, allBlocked, cursor }));
      repos.push(...(Array.isArray(page.repos) ? page.repos : []));
      cursor = typeof page.next_cursor === "string" && page.next_cursor ? page.next_cursor : null;
    } while (cursor);
    return emit(ctx, { ok: true, repos }, () => render.renderUnblock(repos));
  }
  return unknown(ctx, "blocks", sub);
}

/** key@revision: a key with no whitespace or '@', and a revision that is a whole number without a leading zero. */
function isReasoningProfile(value) {
  const at = value.lastIndexOf("@");
  if (at < 1) return false;
  const key = value.slice(0, at);
  const revision = value.slice(at + 1);
  for (const char of key) {
    if (char === "@" || char.trim() === "") return false;
  }
  return revision !== "" && String(Number(revision)) === revision && Number.isSafeInteger(Number(revision)) && Number(revision) >= 0;
}

async function runBaseline(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "baseline", "Missing subcommand. Try: baseline set");
  if (sub !== "set") return unknown(ctx, "baseline", sub);
  const routeKey = ctx.args._[2];
  const resultSetId = ctx.stringArg("result-set") ?? ctx.stringArg("result-set-id");
  const model = ctx.stringArg("model");
  const reasoningProfile = optionValue(ctx, "reasoning-profile", "baseline set");
  if (!routeKey) return ctx.usage(1, "baseline set", "Missing route key.");
  if (!resultSetId) return ctx.usage(1, "baseline set", "Missing --result-set.");
  if (!model) return ctx.usage(1, "baseline set", "Missing --model.");
  if (reasoningProfile !== undefined && !isReasoningProfile(reasoningProfile)) {
    return ctx.usage(1, "baseline set", "--reasoning-profile must be <key>@<revision>, for example effort:low@2.");
  }
  await requireMutationConfirmation(
    ctx,
    render.mutationSummary(
      "Set the route's baseline (a model or setting with no result in this result set gets one new run)",
      `route_key=${routeKey} result_set_id=${resultSetId} model=${model}${reasoningProfile ? ` reasoning_profile=${reasoningProfile}` : ""}`
    )
  );
  const body = await accountRequest(ctx, customerPaths.routeBaselineSet(routeKey, resultSetId, model, reasoningProfile));
  return emit(ctx, body, () => render.renderBaselineSet(body, reasoningProfile));
}

async function runProposals(ctx) {
  const sub = subcommand(ctx);
  if (!sub) return ctx.usage(1, "proposals", "Missing subcommand. Try: proposals list | approve | reject");
  if (sub === "list") {
    const body = await adminRequest(ctx, adminPaths.proposalsList());
    return emit(ctx, body, () => render.renderProposalsList(body));
  }
  if (sub === "approve" || sub === "reject") {
    const proposalId = ctx.args._[2];
    if (!proposalId) return ctx.usage(1, `proposals ${sub}`, "Missing proposal id.");
    const verb = sub === "approve" ? "Approve" : "Reject";
    await requireMutationConfirmation(ctx, render.mutationSummary(`${verb} catalog proposal`, proposalId));
    const body = await adminRequest(ctx, planProposalAction(sub, proposalId));
    return emit(ctx, body, () => render.renderProposalDecision(proposalId, body, sub));
  }
  return unknown(ctx, "proposals", sub);
}

async function runAdmin(ctx) {
  const group = subcommand(ctx);
  if (!group) return ctx.usage(1, "admin", "Missing subcommand. Try: admin providers | catalog | keys | token");
  if (group === "token") return runAdminTokenSave(ctx);
  if (group === "providers") return runAdminProviders(ctx);
  if (group === "catalog") return runAdminCatalog(ctx);
  if (group === "keys") return runAdminKeys(ctx);
  return unknown(ctx, "admin", group);
}

async function runAdminTokenSave(ctx) {
  if (ctx.args._[2] !== "save") return unknown(ctx, "admin token", ctx.args._[2]);
  const token = ctx.stringArg("admin-token") ?? process.env.BENCHROUTER_ADMIN_TOKEN;
  if (!token) return ctx.usage(1, "admin token save", "Pass --admin-token or set BENCHROUTER_ADMIN_TOKEN.");
  const target = await saveAdminToken(token);
  process.stdout.write(`Saved admin token in ${target}.\n`);
}

async function runAdminProviders(ctx) {
  const action = ctx.args._[2];
  if (!action) return ctx.usage(1, "admin providers", "Missing subcommand.");
  if (action === "list") {
    const body = await adminRequest(ctx, adminPaths.providersList());
    return emit(ctx, body, () => render.renderProvidersList(body));
  }
  if (action === "key") {
    const keyAction = ctx.args._[3];
    const provider = ctx.args._[4];
    if (keyAction === "set") {
      if (!provider) return ctx.usage(1, "admin providers key set", "Missing provider.");
      const apiKey = ctx.stringArg("api-key");
      if (!apiKey) return ctx.usage(1, "admin providers key set", "Missing --api-key.");
      await requireMutationConfirmation(ctx, render.mutationSummary("Set provider key", provider));
      // The confirmation names the provider only; the secret never enters it.
      const spec = planAdminProviderKeySet(provider, { apiKey, baseUrl: ctx.stringArg("base-url") });
      const result = await adminRequest(ctx, spec);
      return emit(ctx, result, () => render.renderProviderKeySet(result, provider));
    }
    if (keyAction === "delete") {
      if (!provider) return ctx.usage(1, "admin providers key delete", "Missing provider.");
      await requireMutationConfirmation(ctx, render.mutationSummary("Delete provider key", provider));
      const result = await adminRequest(ctx, adminPaths.providerKeyDelete(provider));
      return emit(ctx, result, () => render.renderProviderKeyDelete(result, provider));
    }
    return unknown(ctx, "admin providers key", keyAction);
  }
  if (action === "smoke" || action === "disable" || action === "enable") {
    const provider = ctx.args._[3];
    if (!provider) return ctx.usage(1, `admin providers ${action}`, "Missing provider.");
    const summary = action === "enable"
      ? `Enable provider ${provider} (clear disable override)`
      : `${action[0].toUpperCase()}${action.slice(1)} provider ${provider}`;
    await requireMutationConfirmation(ctx, summary);
    const spec = action === "smoke"
      ? adminPaths.providerSmoke(provider)
      : action === "disable"
        ? adminPaths.providerDisable(provider)
        : adminPaths.providerEnable(provider);
    const body = await adminRequest(ctx, spec);
    return emit(ctx, body, () => {
      if (action === "smoke") return render.renderProviderSmoke(body, provider);
      return render.renderProviderDisableState(body, provider, action);
    });
  }
  return unknown(ctx, "admin providers", action);
}

async function runAdminCatalog(ctx) {
  const action = ctx.args._[2];
  if (!action) {
    return ctx.usage(
      1,
      "admin catalog",
      "Missing subcommand. Try: show | activity | observations | mappings | model-maps | refresh-report | drain-outbox | rebuild"
    );
  }
  if (action === "show") {
    const body = await adminRequest(ctx, adminPaths.catalogShow());
    return emit(ctx, body, () => render.renderAdminCatalogShow(body));
  }
  if (action === "activity") {
    const body = await adminRequest(ctx, adminPaths.catalogActivity());
    return emit(ctx, body, () => render.renderAdminCatalogActivity(body));
  }
  if (action === "observations") return runAdminCatalogObservations(ctx);
  if (action === "mappings") return runAdminCatalogMappings(ctx);
  if (action === "model-maps") {
    const body = await adminRequest(ctx, adminPaths.modelIdMaps());
    return emit(ctx, body, () => render.renderAdminModelIdMaps(body));
  }
  if (action === "refresh-report") {
    // Report-only: the server fetches upstream state and writes nothing, so this
    // needs no confirmation even though it is a POST.
    const body = await adminRequest(ctx, adminPaths.catalogRefreshReport());
    return emit(ctx, body, () => render.renderAdminCatalogRefreshReport(body));
  }
  if (action === "drain-outbox") {
    const limitArg = ctx.stringArg("limit");
    if (ctx.args.limit !== undefined && limitArg === undefined) {
      return ctx.usage(1, "admin catalog drain-outbox", "--limit requires a value from 1 to 25.");
    }
    const limit = limitArg === undefined ? 25 : Number(limitArg);
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
      return ctx.usage(1, "admin catalog drain-outbox", "--limit must be an integer from 1 to 25.");
    }
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Drain durable catalog work", `limit=${limit}`)
    );
    const body = await adminRequest(ctx, adminPaths.catalogDrainOutbox(limit));
    return emit(ctx, body, () => render.renderAdminCatalogDrainOutbox(body));
  }
  if (action === "rebuild") {
    await requireMutationConfirmation(ctx, "Rebuild catalog snapshot");
    const body = await adminRequest(ctx, adminPaths.catalogRebuild());
    return emit(ctx, body, () => render.renderAdminCatalogRebuild(body));
  }
  return unknown(ctx, "admin catalog", action);
}

async function runAdminCatalogObservations(ctx) {
  if (ctx.args._[3] !== "add") {
    const body = await adminRequest(ctx, adminPaths.catalogObservations(observationQuery(ctx)));
    return emit(ctx, body, () => render.renderAdminObservationsList(body));
  }
  const source = ctx.stringArg("source");
  const subjectKind = ctx.stringArg("subject-kind");
  if (!source || !subjectKind) {
    return ctx.usage(1, "admin catalog observations", "Requires --source and --subject-kind.");
  }
  let payload;
  const payloadJson = ctx.stringArg("payload-json");
  if (payloadJson !== undefined) {
    payload = parseJsonObjectArg(ctx, "--payload-json", payloadJson);
  }
  await requireMutationConfirmation(
    ctx,
    render.mutationSummary("Record catalog observation", `source=${source} subject_kind=${subjectKind}`)
  );
  const body = await adminRequest(
    ctx,
    adminPaths.observationCreate({
      source,
      subjectKind,
      derivedAction: ctx.stringArg("derived-action"),
      matchConfidence: ctx.stringArg("match-confidence"),
      canonicalId: ctx.stringArg("canonical-id"),
      sourceVersion: ctx.stringArg("source-version"),
      rawSourceId: ctx.stringArg("raw-source-id"),
      payload
    })
  );
  return emit(ctx, body, () => render.renderAdminObservationCreate(body));
}

/**
 * Parse a JSON flag with the real JSON parser and require a plain object,
 * which is what the server accepts for an observation payload.
 */
export function parseJsonObjectArg(ctx, flag, value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    return ctx.fail(
      `${flag} must be valid JSON: ${error instanceof Error ? error.message : "parse failed"}`,
      "invalid_json_argument"
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return ctx.fail(`${flag} must be a JSON object.`, "invalid_json_argument");
  }
  return parsed;
}

async function runAdminCatalogMappings(ctx) {
  const mappingAction = ctx.args._[3];
  const source = ctx.stringArg("source");
  const rawSourceId = ctx.stringArg("raw-source-id");
  if (!mappingAction || mappingAction === "list") {
    const body = await adminRequest(ctx, adminPaths.mappingsList());
    return emit(ctx, body, () => render.renderAdminMappingsList(body));
  }
  if (mappingAction === "resolve") {
    const canonicalId = ctx.stringArg("canonical-id");
    if (!source || !rawSourceId || !canonicalId) {
      return ctx.usage(1, "admin catalog mappings", "Requires --source, --raw-source-id, and --canonical-id.");
    }
    await requireMutationConfirmation(
      ctx,
      render.mutationSummary("Resolve mapping", `${source}:${rawSourceId} -> ${canonicalId}`)
    );
    const body = await adminRequest(ctx, adminPaths.mappingResolve({ source, rawSourceId, canonicalId }));
    return emit(ctx, body, () => render.renderAdminMappingDecision(body, { source, rawSourceId }));
  }
  if (mappingAction === "ignore") {
    if (!source || !rawSourceId) {
      return ctx.usage(1, "admin catalog mappings", "Requires --source and --raw-source-id.");
    }
    await requireMutationConfirmation(ctx, render.mutationSummary("Ignore mapping", `${source}:${rawSourceId}`));
    const body = await adminRequest(ctx, adminPaths.mappingIgnore({ source, rawSourceId }));
    return emit(ctx, body, () => render.renderAdminMappingDecision(body, { source, rawSourceId }));
  }
  return unknown(ctx, "admin catalog mappings", mappingAction);
}

function observationQuery(ctx) {
  const query = new URLSearchParams();
  for (const [flag, key] of [
    ["source", "source"],
    ["canonical-id", "canonical_id"],
    ["subject-kind", "subject_kind"],
    ["proposal-id", "proposal_id"],
    ["raw-source-id", "raw_source_id"],
    ["limit", "limit"]
  ]) {
    const value = ctx.stringArg(flag);
    if (value) query.set(key, value);
  }
  return query.toString();
}

async function runAdminKeys(ctx) {
  const action = ctx.args._[2];
  if (!action) return ctx.usage(1, "admin keys", "Missing subcommand. Try: admin keys list | revoke");
  if (action === "list") {
    const body = await adminRequest(ctx, adminPaths.adminKeysList());
    return emit(ctx, body, () => render.renderAdminKeysList(body));
  }
  if (action === "revoke") {
    const keyId = ctx.stringArg("key-id") ?? ctx.args._[3];
    if (!keyId) return ctx.usage(1, "admin keys", "Missing admin key id.");
    await requireMutationConfirmation(ctx, render.mutationSummary("Revoke admin key", `id=${keyId}`));
    const body = await adminRequest(ctx, adminPaths.adminKeysRevoke(keyId));
    return emit(ctx, body, () => render.renderAdminKeyRevoke(body, keyId));
  }
  if (action === "mint") {
    // The server answers a bradm_ bearer with admin_session_required, so state
    // that instead of sending a request that cannot succeed.
    ctx.fail(adminKeysMintBrowserSessionRequired(), "admin_session_required");
  }
  return unknown(ctx, "admin keys", action);
}

/** Pure request-construction helpers for regression tests. */
export function planAdminProviderKeySet(provider, { apiKey, baseUrl } = {}) {
  if (!provider) throw new Error("provider required");
  if (!apiKey) throw new Error("--api-key required");
  return adminPaths.providerKeySet(provider, { apiKey, baseUrl });
}

export function planProposalAction(action, proposalId) {
  if (action === "approve") return adminPaths.proposalsApprove(proposalId);
  if (action === "reject") return adminPaths.proposalsReject(proposalId);
  throw new Error(`Unknown proposals action: ${action}`);
}
