// EVAL-004 / ROUTE-005: a route ranked by a graded metric leads with that metric, and its pass
// count is only the scorer's pass check. A real route's winner scored a 0.707 mean over 4 cases
// with 0/4 strict passes and read as a model that failed every case. A baseline pick still being
// measured is named beside the baseline it replaces.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(testDir, "../bin/benchrouter.mjs");
const fixture = async (name) => JSON.parse(await readFile(path.join(testDir, "fixtures/graded", name), "utf8"));
// Real responses (see fixtures/graded/README.md).
const repoStatus = await fixture("status.json");
const frontier = await fixture("frontier.json");
const explain = await fixture("explain.json");
const evalsStatus = await fixture("evals-status.json");
const evalsResults = await fixture("evals-results.json");
const evalsModel = await fixture("evals-model.json");
const summary = await fixture("summary-graded-route.json");
const pending = await fixture("pending-baseline.json");

const token = ["--account-token", "br_ctrl_recorded_fixture"];
const setupKey = { BENCHROUTER_SETUP_KEY: "br_setup_recorded_fixture" };
const configDir = await mkdtemp(path.join(os.tmpdir(), "br-graded-config-"));
process.on("exit", () => rmSync(configDir, { recursive: true, force: true }));

test("frontier names the graded metric and shows each alternative's mean beside its scorer pass check", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/repo/shop%2Fgrouping/frontier": { ...frontier, pending_baseline: pending.config }
  });
  const out = await runCli(["frontier", "shop/grouping", "--repo", "example-org/shop", "--api-url", replay.url], setupKey);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, [
    "shop/grouping",
    "Original model: openai/gpt-6-luna",
    "Best: deepseek/deepseek-v4.1-flash",
    "Serving: deepseek/deepseek-v4.1-flash",
    "Wired: yes",
    `First runtime call: ${frontier.production_wiring.first_runtime_call_id}`,
    pending.config.message,
    "Ranked by: mean score",
    "Alternatives:",
    "  1. meta/muse-ember; $0.28/1K; 67% mean score; scorer pass check 1/4",
    ""
  ].join("\n"));
});

test("explain leads the winner's evidence with its mean score, not a 0 pass rate", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/repo/shop%2Fgrouping/models/deepseek%2Fdeepseek-v4.1-flash": explain
  });
  const out = await runCli(
    ["explain", "deepseek/deepseek-v4.1-flash", "--route", "shop/grouping", "--repo", "example-org/shop", "--api-url", replay.url],
    setupKey
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.split("\n").at(-2), "Evidence: 71% mean score; scorer pass check 0/4; eval_cost $0.019111; rank 1; eligible");
});

test("status prints a pending baseline pick under its route", async (t) => {
  const route = { ...repoStatus.routes[0], pending_baseline: pending.config };
  const replay = await startServer(t, { "GET /v1/repo/status": { ...repoStatus, routes: [route] } });
  const out = await runCli(["status", "--repo", "example-org/shop", "--api-url", replay.url], setupKey);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.split("\n").slice(2), [`  ${pending.config.message}`, ""]);

  // The recorded route has no pick: its line stands alone, as before.
  const plain = await startServer(t, { "GET /v1/repo/status": repoStatus });
  const before = await runCli(["status", "--repo", "example-org/shop", "--api-url", plain.url], setupKey);
  assert.equal(before.status, 0, before.stderr);
  assert.equal(before.stdout.split("\n").length, 3);
});

test("evals status shows graded scores as the mean, the view's metric included for a model that names none", async (t) => {
  const replay = await startServer(t, { "GET /v1/hosted-evals/shop%2Fgrouping/status": evalsStatus });
  const out = await runCli(["evals", "status", "shop/grouping", "--api-url", replay.url, ...token]);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  const models = lines.slice(lines.indexOf("Models:") + 1, -1);
  assert.deepEqual(models.map((line) => line.split("  cost ")[0].trim()), [
    "deepseek/deepseek-v4.1-flash  71% mean score (scorer pass check 0%)",
    "meta/muse-ember               67% mean score (scorer pass check 25%)",
    "amazon/nova-lite-v1           0% mean score (scorer pass check 0%)",
    "anthropic/claude-haiku-5.5    55% mean score (scorer pass check 25%)",
    // EVAL-004: one line names the number to report.
    "Quality is the mean score (0-100%); report it as the quality. Scorer pass check is the share of cases the scorer marked pass."
  ]);
});

test("evals results lead each model with its mean and print a pending pick", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/shop%2Fgrouping/results": { ...evalsResults, pending_baseline: pending.manual }
  });
  const out = await runCli(["evals", "results", "shop/grouping", "--api-url", replay.url, ...token]);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  assert.equal(lines[lines.indexOf("Serving: deepseek/deepseek-v4.1-flash. Original model: openai/gpt-6-luna.") + 1], pending.manual.message);
  const winner = lines.find((line) => line.startsWith("  deepseek/deepseek-v4.1-flash"));
  assert.equal(winner.split("  $")[0].trim(), "deepseek/deepseek-v4.1-flash  71% mean score, scorer pass check 0/4");
  // EVAL-004: a graded model at 0 scored 0 on every case; the pass check alone does not say "passed no case".
  assert.ok(lines.find((line) => line.startsWith("  amazon/nova-lite-v1")).endsWith("scored 0 on every case"), out.stdout);
  assert.ok(!out.stdout.includes("pass 0/4"), out.stdout);
});

test("evals model leads the result with the mean and names failed cases as failing the scorer pass check", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/shop%2Fgrouping/models/deepseek%2Fdeepseek-v4.1-flash": evalsModel
  });
  const out = await runCli(["evals", "model", "shop/grouping", "deepseek/deepseek-v4.1-flash", "--api-url", replay.url, ...token]);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  assert.equal(lines[2], "Result: 71% mean score  scorer pass check 0/4  cost $0.0191  p95 57764ms");
  assert.ok(lines.includes("Cases that failed the scorer pass check: 4"), out.stdout);
  assert.ok(lines.some((line) => line.includes("score 66%, assertion_failure")), out.stdout);
});

test("routes show prints the latest graded eval with its mean and a pending baseline pick", async (t) => {
  const route = { ...summary.routes[0], pending_baseline: pending.config };
  const replay = await startServer(t, { "GET /v1/dashboard/summary": { routes: [route] } });
  const out = await runCli(["routes", "show", route.route_key, "--api-url", replay.url, ...token]);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  assert.equal(lines[lines.findIndex((line) => line.startsWith("Baseline: ")) + 1], pending.config.message);
  assert.ok(lines.some((line) => line.startsWith("Original model: ")), out.stdout);
  assert.equal(lines.at(-2), `Latest eval: ${route.latest_eval.model} reused; 89% mean score; scorer pass check 3/15`);
});

test("routes show prints the baseline reasoning setting in the form baseline.reasoning takes", async (t) => {
  const route = { ...summary.routes[0], baseline_reasoning_profile: "effort:medium@1" };
  const replay = await startServer(t, { "GET /v1/dashboard/summary": { routes: [route] } });
  const out = await runCli(["routes", "show", route.route_key, "--api-url", replay.url, ...token]);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.split("\n").includes("Baseline reasoning: effort:medium@1"), out.stdout);
});

async function startServer(t, responses) {
  const server = createServer((request, response) => {
    const body = responses[`${request.method} ${request.url}`];
    response.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? { error: { message: `no fixture for ${request.method} ${request.url}`, code: "not_found" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}` };
}

function runCli(argv, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...argv], {
      env: { ...process.env, BENCHROUTER_CONFIG_DIR: configDir, ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
