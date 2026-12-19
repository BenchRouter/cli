import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifySearchStatus, parseDurationSeconds, pollEvals } from "../src/evals-wait.mjs";
import { parseRetryAfterMs } from "../src/http.mjs";

const cli = fileURLToPath(new URL("../bin/benchrouter.mjs", import.meta.url));
const fixture = async (name) => JSON.parse(await readFile(new URL(`fixtures/search-status/wait-${name}.json`, import.meta.url)));
const main = await fixture("production");
const preview = await fixture("preview");
const route = main.route_key;
const token = "br_ctrl_recorded_fixture";
const statusPath = "GET /v1/hosted-evals/example%2Fchat/status";
const prPath = statusPath + "?pr=1";
const catalogPath = "GET /v1/dashboard/routes/example/chat/catalog";
const resultsPath = "GET /v1/hosted-evals/example%2Fchat/results?view=pr-1";
const running = { ...main, polling: true, search_status: preview.search_status };
const done = { ...preview, polling: false, search_status: { ...main.search_status, state: "done_pr_search",
  result_set: { ...main.search_status.result_set, id: "preview" } } };
const missing = { ...preview, polling: false, search_status: null };
const waiting = (reason, until = null) => ({ state: "waiting", waiting: { reason, until } });
const held = { ...main, search_status: { ...main.search_status, ...waiting("setup_hold") } };
const clock = { nowMs: Date.UTC(2026, 0), deadlineMs: Date.UTC(2026, 0, 1, 1) };
const soon = new Date(clock.deadlineMs).toISOString();
const late = new Date(clock.deadlineMs + 1).toISOString();
const classify = (status) => classifySearchStatus(status, clock);
const retry = (at) => ({ action: "self_heal_retry", at });

test("all search states and waiting reasons fail closed except explicit decisions and pending work", () => {
  for (const state of ["done_target_met", "done_catalog_exhausted", "owed"]) assert.equal(classify({ state }).exitCode, 0);
  for (const state of [null, undefined, "future"]) assert.equal(classify({ state }).code, "unknown_search_state");
  assert.equal(classify({ state: "searching" }).exitCode, null);
  assert.equal(classify(waiting("catalog_request_pending")).exitCode, null);
  for (const reason of ["setup_hold", "billing_required", "repository_block", "no_eval", "no_runnable_snapshot",
    "no_reference", "surface_broken", "judge_refused", "no_case_passed", "databricks_unavailable", "github_not_starting_jobs",
    "search_stopped", "executable_pr_not_searched", "not_scheduled", null, undefined, "future"]) {
    assert.equal(classify(waiting(reason)).code, "eval_wait_blocked", reason);
  }
  for (const reason of ["retry_due", "breaker_open"]) {
    assert.equal(classify(waiting(reason, soon)).exitCode, null);
    assert.equal(classify(waiting(reason, late)).code, "retry_beyond_deadline");
    assert.equal(classify(waiting(reason, "invalid")).exitCode, 2);
    assert.equal(classify({ ...waiting(reason), next: [retry(soon)] }).exitCode, null);
  }
  for (const stop_reason of ["eligible_target_reached", "no_admissible_challenger", "no_reference", "surface_broken",
    "judge_refused", "no_case_passed", null, undefined, "future"]) {
    const result_set = { stop_reason };
    const clean = ["eligible_target_reached", "no_admissible_challenger"].includes(stop_reason);
    assert.equal(classify({ state: "done_pr_search", result_set, next: [retry(null)] }).exitCode, clean ? 0 : 1);
    assert.equal(classify({ ...waiting("workflow_not_ready"), result_set }).exitCode, clean || !stop_reason || stop_reason === "future" ? 0 : 1);
    assert.equal(classify({ ...waiting("scheduled_batch", soon), result_set }).code, "scheduled_batch_pending");
  }
  assert.equal(classify(waiting("scheduled_batch", soon)).retryAt, soon);
});

test("scheduled self-heal takes precedence even after a version change or a failed PR", () => {
  for (const status of [{ state: "owed" }, { state: "done_pr_search" }, waiting("workflow_not_ready"), waiting("executable_pr_not_searched")]) {
    for (const prefix of [[], [{ action: "version_change" }], [retry("invalid")]]) {
      const check = (at) => classify({ ...status, result_set: { stop_reason: "no_case_passed" }, next: [...prefix, retry(at)] });
      assert.equal(check(soon).exitCode, null);
      assert.equal(check(new Date(clock.nowMs - 1000).toISOString()).exitCode, null);
      assert.equal(check(late).exitCode, 2);
      assert.equal(check(late).retryAt, late);
    }
  }
});

test("duration bounds and strict capped and uncapped Retry-After", () => {
  const duration = (raw) => parseDurationSeconds(raw, { minSeconds: 1, maxSeconds: 21600 });
  for (const [raw, expected] of [["1", 1], ["6h", 21600], ["1h30m", 5400], ["1m30s", 90], ["90s", 90]]) {
    assert.equal(duration(raw), expected);
  }
  for (const raw of ["", "0", "0s", "1.5m", "-2", "30s1m", "1m1m", "6h1s", true]) assert.equal(duration(raw), null);
  for (const raw of [null, "01", "+1", "1.5", "2025-01-01", "Wed, 06 Nov 1994 08:49:37 GMT"]) assert.equal(parseRetryAfterMs(raw), null);
  assert.equal(parseRetryAfterMs("Sun, 06 Nov 1994 08:49:37 GMT"), 0);
  assert.equal(parseRetryAfterMs("11"), 11000);
  assert.equal(parseRetryAfterMs("11", { maxMs: 10000 }), null);
});

function run(api, args, onStart) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "evals", ...args, "--api-url", api, "--account-token", token], { timeout: 4100 });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    onStart?.(child);
  });
}

/** A healthy search with no decision yet: exit 0, the last status, and `wait.done` false. */
function stillRunning(result, code) {
  assert.equal(result.status, 0, result.stderr.slice(0, 500));
  assert.equal(result.stderr, "");
  const body = JSON.parse(result.stdout);
  assert.equal(body.wait.done, false);
  assert.equal(body.wait.code, code);
  assert.ok(body.wait.message);
  return body;
}

function failure(result, exitCode, code) {
  assert.equal(result.status, exitCode, result.stderr.slice(0, 500));
  assert.equal(result.stdout, "");
  const body = JSON.parse(result.stderr);
  assert.deepEqual(Object.keys(body).sort(), ["error", "last_status", "ok"]);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, code);
  assert.ok(body.error.message);
  return body;
}

for (const sub of ["wait", "status"]) {
  test(`${sub} validates arguments before HTTP and documents wait options`, async () => {
    const args = [sub, route, ...(sub === "status" ? ["--wait"] : [])];
    const invalid = ["extra", "--pr 1 --pr 2", "--pr 0", "--pr 9007199254740992", "--timeout 1m --timeout 2m",
      "--timeout 0", "--timeout 7h", "--timeout 30s1m", "--timeout 1m1m", "--timeout 1.5m", "--interval 1s",
      "--interval 61s", "--interval 2 --interval 3", "--head=", "--head abcdef", "--head abcdefg", "--head " + "a".repeat(41),
      "--head abcdef0 --head abcdef1", "--all=false", "--quiet --quiet", "--wait", "--timeout", "--head"];
    const url = "http://127.0.0.1:9";
    for (const flags of invalid) {
      const result = await run(url, [...args, ...flags.split(" "), "--json"]);
      assert.equal(failure(result, 1, "invalid_arguments").last_status, null);
    }
    const help = await run(url, [sub, "--help"]);
    assert.equal(help.status, 0);
    for (const name of ["head", "timeout", "interval", "quiet", "pr"]) assert.ok(help.stdout.includes("--" + name));
  });
}

test("one-shot status rejects wait-only flags and extra positionals", async () => {
  for (const flag of ["--timeout", "--interval", "--quiet", "--head"]) {
    const result = await run("http://127.0.0.1:9", ["status", route, flag]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--timeout, --interval, --quiet, and --head require --wait\./);
  }
  for (const args of [["extra"], ["--wait=false"], ["--wait", "false"]]) {
    assert.equal((await run("http://127.0.0.1:9", ["status", route, ...args])).status, 1);
  }
});

async function replay(t, path, steps) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const step = steps[Math.min(requests.length - 1, steps.length - 1)];
    assert.equal(requests.at(-1), step.path ?? path);
    assert.equal(req.headers.authorization, "Bearer " + token);
    if (typeof step === "function") return step(res);
    res.writeHead(step.status ?? 200, step.headers);
    res.end(step.raw ?? JSON.stringify(step.body ?? step));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const prNumber = path === prPath ? 1 : null;
  return {
    requests,
    cli: (args, onStart) => run(apiUrl, args, onStart),
    async poll(options = {}) {
      let elapsed = 0;
      const delays = [], lines = [];
      const result = await pollEvals({
        client: { apiUrl, token }, routeKey: route, prNumber, timeoutMs: 900_000, intervalMs: 10_000,
        userSignal: new AbortController().signal, deadlineSignal: new AbortController().signal,
        writeProgress: (line) => lines.push(line), ...options
      }, {
        now: () => elapsed,
        pause: (ms, signal) => { signal.throwIfAborted(); elapsed += ms; delays.push(ms); }
      });
      return { ...result, elapsed, lines, delays };
    }
  };
}

test("progress only on structured changes and a minute heartbeat", async (t) => {
  const tick = { ...running, search_status: { ...running.search_status, summary: "One minute later" } };
  const changed = { ...tick, search_status: { ...tick.search_status, eligible: { count: 1 }, summary: "One eligible" } };
  const api = await replay(t, statusPath, [running, tick, changed, changed, changed, main]);
  const result = await api.poll({ intervalMs: 30_000 });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.lines, [
    `[00:00] Waiting on ${route} (production): ${running.search_status.summary}\n`,
    "[01:00] One eligible\n", "[02:00] Still waiting: One eligible\n"
  ]);
});

for (const path of [prPath, statusPath]) {
  const args = path === prPath ? ["--pr", "1"] : [];
  const winner = path === prPath ? done : main;
  const old = { ...winner, head_sha: "c".repeat(40) };
  test(`${path} skips an old decision until the requested head appears`, async (t) => {
    const api = await replay(t, path, [old, winner]);
    const result = await api.cli(["wait", route, ...args, "--head", winner.head_sha.slice(0, 7).toUpperCase(), "--interval", "2", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(result.stdout).view_id, args.length ? "pr-1" : "production");
    assert.equal(api.requests.length, 2);
  });
  test(`${path} head grace, deadline and unsupported server`, async (t) => {
    const expectedHead = "abcdef0";
    const api = await replay(t, path, [{ ...old, head_sha: null }, old]);
    const expired = await api.poll({ expectedHead, intervalMs: 60_000 });
    assert.equal(expired.elapsed, 180_000);
    assert.equal(expired.code, "head_not_evaluated");
    assert.match(expired.message, /abcdef0.*ccccccc/);
    assert.equal((await api.poll({ expectedHead, timeoutMs: 180_000 })).code, "wait_timeout");
    const legacy = { ...winner };
    delete legacy.head_sha;
    const older = await replay(t, path, [legacy]);
    const result = await older.cli(["status", route, "--wait", ...args, "--head", expectedHead, "--json"]);
    assert.equal(failure(result, 1, "head_sha_unsupported").last_status, null);
  });
}

const setup = {
  pr_number: 1, head_sha: done.head_sha, owner: "unknown", result_set_id: "preview",
  message: `Failed to fetch ${token}`, github_run_url: `https://example.test/${token}`
};
test("retained setup failure yields to active work, another set, another head and self-heal", async (t) => {
  const recovering = { ...done, search_status: { ...done.search_status, next: [retry(soon)] } };
  const api = await replay(t, prPath, [
    { ...done, head_sha: "a".repeat(40), setup_failure: setup },
    { ...preview, setup_failure: setup }, { ...recovering, setup_failure: setup },
    { ...done, setup_failure: { ...setup, result_set_id: "older" } }
  ]);
  assert.equal((await api.poll({ expectedHead: "bbbbbbb" })).exitCode, 0);
  assert.equal(api.requests.length, 4);
  const prior = await replay(t, prPath, [{ ...done, setup_failure: { ...setup, head_sha: "a".repeat(40) } }]);
  assert.equal((await prior.poll({ expectedHead: "bbbbbbb" })).exitCode, 0);
  const customer = await replay(t, prPath, [{ ...recovering, setup_failure: { ...setup, owner: "customer" } }]);
  assert.equal((await customer.poll()).code, "pr_setup_failed");
  const unlinked = await replay(t, prPath, [{ ...done, setup_failure: { ...setup, result_set_id: null } }]);
  assert.equal((await unlinked.poll({ expectedHead: "bbbbbbb" })).code, "pr_setup_failed");
});

test("confirmed PR setup failures redact the account token with and without a view", async (t) => {
  for (const view of [missing, done]) {
    const api = await replay(t, prPath, [{ ...view, setup_failure: setup }]);
    const result = await api.cli(["wait", route, "--pr", "1", "--head", "bbbbbbb", "--json"]);
    const body = failure(result, 1, "pr_setup_failed");
    assert.equal(result.stderr.includes(token), false);
    assert.match(body.error.message, /\[redacted\]\nGitHub run: .*\[redacted\]/);
  }
});

test("PR lifecycle, grace, disappearance, and merge while searching", async (t) => {
  for (const pr_state of ["merged", "closed"]) {
    for (const before of [[], [preview]]) {
      const api = await replay(t, prPath, [...before, { ...missing, pr_state, pr_state_message: "Preview ended." }]);
      const result = await api.poll();
      assert.equal(result.code, "pr_" + pr_state);
      assert.match(result.message, /Preview ended/);
      if (pr_state === "merged") assert.ok(result.message.includes("npx --yes benchrouter@latest evals wait " + route));
    }
  }
  const appear = await replay(t, prPath, [missing, preview, done]);
  assert.equal((await appear.poll()).exitCode, 0);
  for (const [steps, elapsed] of [[[missing], 180000], [[preview, missing], 10000]]) {
    const api = await replay(t, prPath, steps);
    const result = await api.poll();
    assert.equal(result.code, "view_not_found");
    assert.equal(result.elapsed, elapsed);
  }
});

const refusal = (status, code, message = code) => ({ status, body: { error: { code, message } } });
test("legacy PR server falls back only without a head and diagnoses missing previews", async (t) => {
  const catalog = (view_evidence) => ({ path: catalogPath, body: { route_key: route, view_evidence } });
  const absent = catalog([]);
  const diagnostic = (message) => ({ path: resultsPath, ...refusal(404, "evidence_view_not_found", message) });
  const api = await replay(t, prPath, [main, absent, diagnostic("Not found"), catalog([{ ...done, id: "pr-1" }])]);
  assert.equal((await api.poll()).exitCode, 0);
  assert.equal(api.requests.length, 4);
  for (const state of ["merged", "closed"]) {
    const ended = await replay(t, prPath, [main, absent, diagnostic(`PR #1 was ${state}.`)]);
    assert.equal((await ended.poll()).code, "pr_" + state);
  }
  const old = await replay(t, prPath, [main]);
  assert.equal((await old.poll({ expectedHead: "aaaaaaa" })).code, "head_sha_unsupported");
  const malformed = await replay(t, prPath, [main, catalog(null)]);
  assert.equal((await malformed.poll()).code, "invalid_response");
});

test("rate limits respect both forms of Retry-After and the deadline", async (t) => {
  const limit = (value) => ({ ...refusal(429, "rate_limited"), headers: { "retry-after": value } });
  const api = await replay(t, statusPath, [limit("12"), limit(new Date(Date.now() + 30000).toUTCString()), limit("1"), main]);
  const result = await api.poll();
  assert.equal(result.exitCode, 0);
  assert.equal(result.delays[0], 12000);
  assert.ok(result.delays[1] > 25000 && result.delays[1] <= 30000);
  assert.equal(result.delays[2], 10000);
  const long = await replay(t, statusPath, [limit("60")]);
  stillRunning(await long.cli(["wait", route, "--timeout", "60", "--json"]), "wait_timeout");
});

test("transient failures back off, recover, reset and exhaust the continuous outage budget", async (t) => {
  const down = refusal(503, "temporarily_unavailable");
  const transient = await replay(t, statusPath, [{ raw: "" }, { raw: "{" }, refusal(429, "rate_limited"), down, running, down, main]);
  const result = await transient.poll();
  assert.equal(result.exitCode, 0);
  assert.equal(result.lines.filter((line) => line.includes("Transient error")).length, 2);
  for (const [i, base] of [10000, 15000, 22500, 33750, 10000, 10000].entries()) {
    assert.ok(Math.abs(result.delays[i] - base) <= Math.ceil(base * 0.15));
  }
  const retry503 = await replay(t, statusPath, [{ ...down, headers: { "retry-after": "25" } }, main]);
  const floored = await retry503.poll();
  assert.equal(floored.exitCode, 0);
  assert.equal(floored.delays[0], 25000);
  const prolonged = await replay(t, statusPath, [down, { ...refusal(429, "rate_limited"), headers: { "retry-after": "300" } }, down]);
  const outage = await prolonged.poll();
  assert.equal(outage.exitCode, 1);
  assert.ok(outage.elapsed >= 600000 && outage.elapsed <= 669000);
  assert.equal(outage.lines.length, 1);
});

test("permanent refusals and missing production status fail immediately", async (t) => {
  for (const code of ["workspace_switch_required", "forbidden", "insufficient_scope", "role_required", "route_archived", "account_deleted", "github_reauth_required"]) {
    const api = await replay(t, statusPath, [{ ...refusal(503, code), headers: { "retry-after": "0" } }]);
    assert.equal((await api.poll()).code, code);
    assert.equal(api.requests.length, 1);
  }
  for (const status of [400, 401, 403, 404, 409, 410]) {
    const api = await replay(t, statusPath, [refusal(status, "refused")]);
    assert.equal((await api.poll()).code, "refused");
  }
  const api = await replay(t, statusPath, [{ ...main, search_status: null }]);
  failure(await api.cli(["wait", route, "--json"]), 1, "search_status_missing");
});

test("stale access refresh happens once and preserves refresh failures", async (t) => {
  const stale = refusal(503, "repo_access_stale");
  const refresh = { path: "POST /v1/setup/repos/refresh", body: { ok: true } };
  const repos = { path: "GET /v1/setup/repos", body: { repos: [] } };
  for (const end of [main, stale]) {
    const api = await replay(t, statusPath, [stale, refresh, repos, end]);
    const result = await api.poll();
    assert.equal(result.exitCode, end === main ? 0 : 1);
    assert.equal(result.elapsed, 0);
    assert.equal(api.requests.length, 4);
  }
  const api = await replay(t, statusPath, [stale, { ...refresh, ...refusal(403, "github_reauth_required") }]);
  const result = await api.poll();
  assert.equal(result.code, "github_reauth_required");
  assert.match(result.message, /sign in with GitHub/);
});

for (const args of [["wait", route], ["status", route, "--wait"]]) {
  test(`${args.join(" ")} matches one-shot JSON and reports blocked and timeout status`, async (t) => {
    const api = await replay(t, statusPath, [main, main, held, running]);
    const one = await api.cli(["status", route, "--json"]);
    const success = await api.cli([...args, "--json"]);
    assert.equal(success.status, 0);
    assert.equal(success.stdout, one.stdout);
    assert.equal(success.stderr, "");
    const blocked = failure(await api.cli([...args, "--json"]), 1, "eval_wait_blocked");
    assert.deepEqual(blocked.last_status.search_status, held.search_status);
    const timeout = stillRunning(await api.cli([...args, "--json", "--timeout", "1"]), "wait_timeout");
    assert.deepEqual(timeout.search_status, running.search_status);
  });
  test(`${args.join(" ")} aborts a stalled ${args[0] === "wait" ? "request" : "response body"}`, async (t) => {
    const api = await replay(t, statusPath, [(res) => { if (args[0] === "status") res.write("{"); }]);
    const result = await api.cli([...args, "--json", "--timeout", "1s"]);
    assert.equal(stillRunning(result, "wait_timeout").search_status, undefined);
    assert.equal(api.requests.length, 1);
  });
}

test("large piped success and error JSON is complete, including retry_at", async (t) => {
  const summary = "x".repeat(500000);
  const until = new Date(Date.now() + 86400000).toISOString();
  const api = await replay(t, statusPath, [
    { ...main, search_status: { ...main.search_status, summary } },
    { ...main, search_status: { ...waiting("retry_due", until), summary } },
    { ...main, search_status: waiting("scheduled_batch", until) }
  ]);
  const success = await api.cli(["wait", route, "--json"]);
  assert.equal(success.status, 0);
  assert.equal(JSON.parse(success.stdout).search_status.summary.length, summary.length);
  for (const code of ["retry_beyond_deadline", "scheduled_batch_pending"]) {
    const pending = stillRunning(await api.cli(["wait", route, "--json"]), code);
    assert.equal(pending.wait.retry_at, until);
    if (code === "retry_beyond_deadline") assert.equal(pending.search_status.summary.length, summary.length);
  }
});

test("quiet retains final human output and errors, all includes queued models", async (t) => {
  const api = await replay(t, statusPath, [running, main, held]);
  const quiet = await api.cli(["wait", route, "--timeout", "1", "--quiet", "--all"]);
  assert.equal(quiet.status, 0);
  assert.match(quiet.stdout, /Queued in the search/);
  assert.match(quiet.stdout, /\nStill running: the search on example\/chat has no decision after 1s\. Run again: npx --yes benchrouter@latest evals wait example\/chat --timeout 45s\n$/);
  assert.equal(quiet.stderr, "");
  const success = await api.cli(["wait", route, "--quiet"]);
  assert.equal(success.status, 0);
  assert.equal(success.stderr, "");
  assert.match(success.stdout, /No admissible challenger/);
  const blocked = await api.cli(["wait", route, "--quiet"]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /Waiting: setup_hold/);
  assert.match(blocked.stderr, /blocked/);
  assert.doesNotMatch(blocked.stderr, /feedback/);
});

for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  test(`${signal} during a request and sleep preserves streams and exit code`, async (t) => {
    for (const sleeping of [false, true]) {
      let child;
      const api = await replay(t, statusPath, [(res) => {
        if (sleeping) res.end(JSON.stringify(running));
        setTimeout(() => child.kill(signal), sleeping ? 150 : 0);
      }]);
      const result = await api.cli(["wait", route, "--json"], (proc) => { child = proc; });
      const body = failure(result, exitCode, "wait_interrupted");
      assert.equal(body.last_status?.search_status.state ?? null, sleeping ? "searching" : null);
    }
    const api = await replay(t, statusPath, [running]);
    const result = await api.cli(["wait", route], (child) => child.stderr.once("data", () => child.kill(signal)));
    assert.equal(result.status, exitCode);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^\[00:0\d\] Waiting on .*\nInterrupted while waiting…\n$/);
    let child;
    const quiet = await replay(t, statusPath, [() => child.kill(signal)]);
    const silent = await quiet.cli(["wait", route, "--quiet"], (proc) => { child = proc; });
    assert.deepEqual(silent, { status: exitCode, stdout: "", stderr: "" });
  });
}

test("PR view ID alone selects hosted status and --head ignores old workflow and owed decisions", async (t) => {
  const view = { ...done, view_id: "pr-1" };
  delete view.pr_state;
  const old = { ...view, head_sha: "a".repeat(40) };
  const api = await replay(t, prPath, [
    { ...old, search_status: waiting("workflow_not_ready") },
    { ...old, search_status: { state: "owed" } },
    { ...view, head_sha: "B".repeat(40) }
  ]);
  const result = await api.poll({ expectedHead: "bbbbbbb" });
  assert.equal(result.exitCode, 0);
  assert.equal(api.requests.length, 3);
});

test("legacy PR diagnostics run at grace expiry and immediately after disappearance", async (t) => {
  const absent = { path: catalogPath, body: { route_key: route, view_evidence: [] } };
  const present = { path: catalogPath, body: { route_key: route, view_evidence: [{ ...preview, id: "pr-1" }] } };
  const missingView = { path: resultsPath, ...refusal(404, "evidence_view_not_found") };
  const expired = await replay(t, prPath, [main, absent, missingView, absent, absent, absent, missingView]);
  assert.equal((await expired.poll({ intervalMs: 60000 })).code, "view_not_found");
  assert.equal(expired.requests.length, 7);
  const gone = await replay(t, prPath, [main, present, absent, missingView]);
  assert.equal((await gone.poll()).code, "view_not_found");
  assert.equal(gone.requests.length, 4);
});

test("a disconnected server retries once before the next successful poll", async (t) => {
  const api = await replay(t, statusPath, [(res) => res.destroy(), main]);
  const result = await api.poll();
  assert.equal(result.exitCode, 0);
  assert.equal(result.delays.length, 1);
  assert.match(result.lines[0], /Transient error/);
});
