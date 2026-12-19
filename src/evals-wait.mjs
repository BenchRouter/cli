import { setTimeout as sleep } from "node:timers/promises";
import { customerPaths } from "./control-api.mjs";
import { accountClient, emit, isRepoAccessStale, refreshFailureLine, refreshRepoAccess } from "./control-helpers.mjs";
import { apiRequest, parseRetryAfterMs, responseError } from "./http.mjs";
import { cliCommand, localMinute, renderEvalsStatus } from "./render.mjs";

const APPEAR_GRACE_MS = 180_000;
const PERMANENT_REFUSALS = new Set([
  "workspace_switch_required", "forbidden", "insufficient_scope", "role_required",
  "route_archived", "account_deleted", "github_reauth_required"
]);
const EXPECTED_OUTCOMES = new Set([
  "wait_timeout", "eval_wait_blocked", "retry_beyond_deadline", "scheduled_batch_pending", "wait_interrupted"
]);
/** Outcomes of a search that is healthy and still working; `evals wait` exits 0 for them. */
const DEFERRED_OUTCOMES = new Set(["wait_timeout", "scheduled_batch_pending", "retry_beyond_deadline"]);
const FAILED_STOPS = new Set(["no_case_passed", "no_reference", "surface_broken", "judge_refused"]);

export function parseDurationSeconds(raw, { minSeconds, maxSeconds }) {
  if (typeof raw !== "string" || !raw) return null;
  const units = /^(?:([1-9]\d*)h)?(?:([1-9]\d*)m)?(?:([1-9]\d*)s)?$/.exec(raw);
  let seconds;
  if (/^[1-9]\d*$/.test(raw)) seconds = Number(raw);
  else if (units) seconds = (units[1] ?? 0) * 3600 + (units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  return seconds >= minSeconds && seconds <= maxSeconds ? seconds : null;
}

const poll = { exitCode: null };
const settled = { exitCode: 0 };
const blocked = (code, message) => ({ exitCode: 1, code, message });
const deferred = (code, message, retryAt) => ({ exitCode: 2, code, message, retryAt });

function isTimestamp(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function findScheduledRecoveryAt(status) {
  const { waiting, next } = status;
  if (["retry_due", "breaker_open"].includes(waiting?.reason) && waiting.until != null) return waiting.until;
  if (!Array.isArray(next)) return null;
  return next.find((step) => step?.action === "self_heal_retry" && isTimestamp(step.at))?.at ?? null;
}

function recovery(at, { nowMs, deadlineMs }) {
  if (isTimestamp(at) && Date.parse(at) <= deadlineMs) return poll;
  const when = isTimestamp(at) ? localMinute(at) : "an unknown time";
  return deferred("retry_beyond_deadline",
    `BenchRouter retries automatically at ${when}, after the remaining ${Math.ceil((deadlineMs - nowMs) / 1000)}s of this wait`,
    isTimestamp(at) ? at : undefined);
}

export function classifySearchStatus(status, clock) {
  const at = findScheduledRecoveryAt(status);
  const stop = status.result_set?.stop_reason;
  const reason = status.waiting?.reason;
  const failure = (why) => blocked("eval_wait_blocked", `Eval search blocked (${why ?? "unknown reason"}). ${status.summary ?? ""}`.trim());
  switch (status.state) {
    case "searching": return poll;
    case "done_target_met":
    case "done_catalog_exhausted": return settled;
    case "owed": return at !== null ? recovery(at, clock) : settled;
    case "done_pr_search":
      if (at !== null) return recovery(at, clock);
      return ["eligible_target_reached", "no_admissible_challenger"].includes(stop) ? settled : failure(stop);
    case "waiting":
      switch (reason) {
        case "catalog_request_pending": return poll;
        case "retry_due":
        case "breaker_open": return recovery(at, clock);
        case "workflow_not_ready":
          if (at !== null) return recovery(at, clock);
          return FAILED_STOPS.has(stop) ? failure(stop) : settled;
        case "executable_pr_not_searched": return at !== null ? recovery(at, clock) : failure(reason);
        case "scheduled_batch": {
          const until = status.waiting.until;
          return deferred("scheduled_batch_pending", `the next scheduled batch runs${until ? ` at ${localMinute(until)}` : " later"}`,
            isTimestamp(until) ? until : undefined);
        }
        default: return failure(reason);
      }
    default: return blocked("unknown_search_state", `Unknown eval search state: ${status.state ?? "missing"}.`);
  }
}

function redact(text, token) {
  return token ? text.replaceAll(token, "[redacted]") : text;
}

export function setupFailureMessage(failure, prNumber, token) {
  const message = typeof failure.message === "string" && failure.message ? failure.message : "no message";
  const run = typeof failure.github_run_url === "string" && failure.github_run_url ? `\nGitHub run: ${failure.github_run_url}` : "";
  return redact(`PR #${prNumber} eval run failed at setup: ${message}${run}`, token);
}

// Preserve one-shot status field order and omit wait-only metadata from both streams.
export function buildStatusPayload(body, view, prNumber, token) {
  const payload = {
    ok: true,
    route_key: body.route_key,
    view_id: prNumber === null ? "production" : view.view_id ?? view.id ?? `pr-${prNumber}`,
    label: view.label,
    search_status: view.search_status
  };
  if (prNumber === null) {
    payload.spend_usd = body.spend_usd;
    payload.polling = body.polling;
  }
  // AUTH-012 applies to server-supplied status text as well as setup diagnostics.
  const json = JSON.stringify(payload);
  if (!token || !json.includes(JSON.stringify(token).slice(1, -1))) return payload;
  return JSON.parse(json, (_, value) => typeof value === "string" ? redact(value, token) : value);
}

function lifecycle(state, { routeKey, prNumber }, message) {
  if (typeof message !== "string") message = null;
  if (state === "merged") return blocked("pr_merged",
    `${message || `PR #${prNumber} was merged.`} Run \`${cliCommand(`evals wait ${routeKey}`)}\` for production.`);
  if (state === "closed") return blocked("pr_closed", message || `PR #${prNumber} was closed.`);
}

async function diagnoseMissingView(request, options) {
  try {
    await request(customerPaths.evalsResults(options.routeKey, `pr-${options.prNumber}`));
  } catch (error) {
    if (error.status !== 404 || error.code !== "evidence_view_not_found") throw error;
    const { message } = responseError(error.body);
    if (/\bmerged\b/i.test(message)) return lifecycle("merged", options, message);
    if (/\bclosed\b/i.test(message)) return lifecycle("closed", options, message);
  }
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const matchesHead = (sha, expected) => typeof sha === "string" && sha.toLowerCase().startsWith(expected);

async function readStatus(request, options, state, remainingGrace) {
  const { prNumber, routeKey, expectedHead, client: { token } } = options;
  const viewId = prNumber === null ? "production" : `pr-${prNumber}`;
  const unsupported = blocked("head_sha_unsupported", "This server does not report head_sha on evals status yet.");
  const malformed = blocked("invalid_response", "The server returned malformed eval status data.");
  let body, view, failure;
  if (!state.catalog) {
    body = await request(customerPaths.evalsStatus(routeKey, prNumber));
    if (!record(body)) return malformed;
    if (prNumber !== null) {
      if (Object.hasOwn(body, "pr_state") || body.view_id === viewId) {
        const result = lifecycle(body.pr_state, options, body.pr_state_message ?? body.message);
        if (result) return result;
        failure = body.setup_failure;
      } else {
        if (expectedHead) return unsupported;
        state.catalog = true;
      }
    }
    // A previous decision or retained failure cannot settle a different commit.
    if (expectedHead) {
      if (!Object.hasOwn(body, "head_sha")) return unsupported;
      if (!matchesHead(body.head_sha, expectedHead)) {
        if (remainingGrace() <= 0) return blocked("head_not_evaluated",
          `Expected --head ${expectedHead} on ${routeKey}, observed ${body.head_sha ?? "none"}.`);
        return { ...poll, progress: `Waiting for commit ${expectedHead} to be evaluated on ${routeKey}…` };
      }
    }
    view = prNumber !== null && body.search_status === null ? null : body;
  }
  if (state.catalog) {
    body = await request(customerPaths.routeCatalog(routeKey, "evals status"));
    if (!Array.isArray(body?.view_evidence)) return malformed;
    view = body.view_evidence.find((entry) => entry?.id === viewId);
    if (Array.isArray(body.setup_failures)) failure = body.setup_failures.find((entry) => entry?.pr_number === prNumber);
  }

  const status = view?.search_status;
  if (view) {
    if (!record(status)) return blocked("search_status_missing", `The server returned no search status for ${routeKey} (${viewId}).`);
    state.seenView = true;
    state.lastPayload = buildStatusPayload(body, view, prNumber, token);
    if (status.state === "searching") return poll;
  }
  // The catalog exposes the set on the view. Hosted status carries it in search_status.
  const setId = view && Object.hasOwn(view, "result_set_id") ? view.result_set_id : status?.result_set?.id;
  if (failure && (failure.pr_number == null || failure.pr_number === prNumber)
      && (!expectedHead || matchesHead(failure.head_sha, expectedHead))
      && ((!state.catalog && failure.result_set_id == null) || setId == null || setId === failure.result_set_id)
      && (!view || failure.owner === "customer" || findScheduledRecoveryAt(status) === null)) {
    return blocked("pr_setup_failed", setupFailureMessage(failure, prNumber, token));
  }
  if (!view) {
    if (state.catalog && (!state.diagnosed || state.seenView || remainingGrace() <= 0)) {
      const result = await diagnoseMissingView(request, options);
      if (result) return result;
      state.diagnosed = true;
    }
    if (state.seenView || remainingGrace() <= 0) return blocked("view_not_found", `No open PR #${prNumber} preview evidence on ${routeKey}.`);
    return { ...poll, progress: `Waiting for PR #${prNumber} preview to appear on ${routeKey}…` };
  }
  return { searchStatus: status };
}

function signature(status) {
  const models = Array.isArray(status.models) ? status.models : [];
  const count = (verdict) => models.filter((row) => row?.verdict === verdict).length;
  return JSON.stringify([
    status.state, status.waiting?.reason, status.waiting?.until, status.eligible?.count,
    status.result_set?.id, status.result_set?.measured_models, count("running"), count("queued"), count("failed"),
    Array.isArray(status.next) && status.next.map((step) => [step?.action, step?.at])
  ]);
}

function progressReporter(write, elapsed) {
  let previous, lastAt;
  function line(text) {
    const seconds = Math.floor(elapsed() / 1000);
    const time = [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
    write(`[${time}] ${text}\n`);
  }
  return {
    transient(error, delay) {
      line(`Transient error (${error.status ?? (error.invalidJson ? "invalid JSON" : "network")}); retrying in ${Math.ceil(delay / 1000)}s…`);
    },
    waiting(payload, progress) {
      const key = progress ?? signature(payload.search_status);
      const summary = progress ?? payload.search_status.summary ?? payload.search_status.state;
      if (key === previous) {
        if (elapsed() - lastAt < 60_000) return;
        line(`Still waiting: ${summary}`);
      } else if (!progress && previous === undefined) {
        line(`Waiting on ${payload.route_key} (${payload.view_id}): ${summary}`);
      } else line(summary);
      previous = key;
      lastAt = elapsed();
    }
  };
}

// Inject only elapsed time and sleep so long outages can be replayed over real HTTP.
export async function pollEvals(options, {
  now = () => performance.now(), pause = (ms, signal) => sleep(ms, undefined, { signal })
} = {}) {
  const { timeoutMs, intervalMs, userSignal, deadlineSignal, client, writeProgress } = options;
  const signal = AbortSignal.any([userSignal, deadlineSignal]);
  const start = now();
  const elapsed = () => now() - start;
  const remaining = () => timeoutMs - elapsed();
  const grace = () => Math.min(APPEAR_GRACE_MS, timeoutMs) - elapsed();
  const progress = writeProgress && progressReporter(writeProgress, elapsed);
  const state = { lastPayload: null, seenView: false, catalog: false, diagnosed: false };
  const finish = (result) => ({ ...result, lastStatus: state.lastPayload });
  const timeout = deferred("wait_timeout", `the search on ${options.routeKey} has no decision after ${timeoutMs / 1000}s`);
  function stopped() {
    if (userSignal.aborted) return { exitCode: userSignal.reason === "SIGINT" ? 130 : 143, code: "wait_interrupted", message: "Interrupted while waiting…" };
    if (deadlineSignal.aborted || remaining() <= 0) return timeout;
  }
  const requestOptions = () => ({
    ...client, signal, retry503: false, retryTimeout: false, requireBody: true,
    timeoutMs: Math.min(30_000, Math.max(1, Math.ceil(remaining())))
  });
  const request = (spec) => apiRequest({ ...requestOptions(), ...spec });
  let refreshed = false;
  let outageStartedAt = null;
  let consecutiveErrors = 0;
  let rateLimited = false;
  let delay = 0;
  while (true) {
    try {
      if (delay > 0) await pause(Math.ceil(Math.min(delay, Math.max(0, remaining()))), signal);
      delay = 0;
      const before = stopped();
      if (before) return finish(before);
      const result = await readStatus(request, options, state, grace);
      const after = stopped();
      if (after) return finish(after);
      outageStartedAt = null;
      consecutiveErrors = 0;
      rateLimited = false;
      let decision = result;
      if (result.searchStatus) {
        const nowMs = Date.now();
        decision = classifySearchStatus(result.searchStatus, { nowMs, deadlineMs: nowMs + remaining() });
      }
      if (decision.exitCode !== null) return finish(decision);
      progress?.waiting(state.lastPayload, decision.progress);
      delay = decision.progress ? Math.min(intervalMs, Math.max(0, grace())) : intervalMs;
    } catch (error) {
      const stop = stopped();
      if (stop) return finish(stop);
      const permanent = blocked(error.code ?? "command_failed", error.message);
      if (isRepoAccessStale(error)) {
        if (refreshed) return finish(permanent);
        refreshed = true;
        try {
          await refreshRepoAccess(requestOptions());
        } catch (refreshError) {
          return finish(stopped() ?? blocked(refreshError.code ?? "command_failed", refreshFailureLine(refreshError)));
        }
        continue;
      }
      if (error.status === 503 && PERMANENT_REFUSALS.has(error.code)) return finish(permanent);
      if (error.status === 429) {
        const retry = parseRetryAfterMs(error.retryAfter);
        if (retry !== null) {
          if (retry >= remaining()) return finish(timeout);
          delay = Math.max(intervalMs, retry);
          if (!rateLimited && !consecutiveErrors) progress?.transient(error, delay);
          rateLimited = true;
          // A server-directed pause does not consume the continuous outage budget.
          if (outageStartedAt !== null) outageStartedAt += delay;
          continue;
        }
      }
      if (!(error.status >= 500 || error.status === 429 || error.networkError || error.invalidJson)) return finish(permanent);
      outageStartedAt ??= now();
      consecutiveErrors++;
      if (consecutiveErrors >= 3 && now() - outageStartedAt >= 300_000) {
        return finish(blocked(error.code ?? "wait_poll_failed", error.message));
      }
      const base = Math.min(60_000, Math.round(intervalMs * 1.5 ** (consecutiveErrors - 1)));
      const floor = parseRetryAfterMs(error.retryAfter) ?? 0;
      delay = Math.min(remaining(), Math.max(floor, Math.round(base * (0.85 + Math.random() * 0.30))));
      if (consecutiveErrors === 1 && !rateLimited) progress?.transient(error, delay);
    }
  }
}

export async function runEvalsWait(ctx, { usageName, routeKey, prNumber }) {
  const { head, quiet, json, all } = ctx.args;
  if (head !== undefined && (typeof head !== "string" || !/^[0-9a-fA-F]{7,40}$/.test(head))) {
    return ctx.usage(1, usageName, "--head must contain 7 to 40 hexadecimal characters.");
  }
  const timeout = parseDurationSeconds(ctx.args.timeout ?? "30m", { minSeconds: 1, maxSeconds: 21600 });
  const interval = parseDurationSeconds(ctx.args.interval ?? "10s", { minSeconds: 2, maxSeconds: 60 });
  if (!timeout) return ctx.usage(1, usageName, "--timeout must be a duration from 1s to 6h.");
  if (!interval) return ctx.usage(1, usageName, "--interval must be a duration from 2s to 60s.");

  let client;
  try {
    client = accountClient(ctx);
  } catch (error) {
    return ctx.fail(error.message, "command_failed", 1, { lastStatus: null });
  }
  const timeoutMs = timeout * 1000;
  const userController = new AbortController();
  const deadlineController = new AbortController();
  const interrupt = () => userController.abort("SIGINT");
  const terminate = () => userController.abort("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  const timer = setTimeout(() => deadlineController.abort(), timeoutMs);
  let result;
  try {
    result = await pollEvals({
      routeKey, prNumber, expectedHead: head?.toLowerCase(), client,
      timeoutMs, intervalMs: interval * 1000, userSignal: userController.signal, deadlineSignal: deadlineController.signal,
      writeProgress: quiet || json ? null : (text) => process.stderr.write(redact(text, client.token))
    });
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
  const { lastStatus, exitCode, code, message, retryAt } = result;
  const render = () => renderEvalsStatus(lastStatus, { all });
  if (exitCode === 0) return emit(ctx, lastStatus, render);
  // A healthy search that has not decided yet is not a failure: exit 0 and say how to keep waiting.
  if (code !== undefined && DEFERRED_OUTCOMES.has(code)) {
    const again = cliCommand(`evals wait ${routeKey}${prNumber === null || prNumber === undefined ? "" : ` --pr ${prNumber}`} --timeout 45s`);
    const wait = { done: false, code, message: redact(message, client.token), retry_at: retryAt ?? null };
    return emit(ctx, { ...(lastStatus ?? {}), wait }, () => {
      if (lastStatus) render();
      process.stdout.write(`Still running: ${wait.message}. Run again: ${again}\n`);
    });
  }
  if (code === "wait_interrupted") {
    if (quiet && !json) {
      process.exitCode = exitCode;
      return;
    }
  } else if (lastStatus && !json) render();
  return ctx.fail(redact(message, client.token), redact(code, client.token), exitCode, {
    lastStatus, retryAt, suppressFeedback: EXPECTED_OUTCOMES.has(code)
  });
}
