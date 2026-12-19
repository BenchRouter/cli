import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { explanationDetail, repoReadPath } from "../src/repo-read.mjs";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(testDir, "../bin/benchrouter.mjs");
const fixtureDir = path.join(testDir, "fixtures/repo-read");
const repoToken = "br_setup_recorded_fixture";
const emptyConfigDir = await mkdtemp(path.join(os.tmpdir(), "br-read-config-"));
process.on("exit", () => rmSync(emptyConfigDir, { recursive: true, force: true }));

const fixtures = Object.fromEntries(
  await Promise.all(
    ["models", "status", "frontier", "failures", "invalid-token"].map(async (name) => [
      name,
      JSON.parse(await readFile(path.join(fixtureDir, `${name}.json`), "utf8"))
    ])
  )
);

test("models renders stable human and JSON output through the real CLI process", async (t) => {
  const replay = await startReplayServer(t);

  const human = await runCli(["models", "--api-url", replay.url]);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(
    human.stdout,
    "anthropic/claude-fable-5\nanthropic/claude-haiku-4.5\n"
  );

  const json = await runCli(["models", "--api-url", replay.url, "--filter", "haiku", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), {
    ok: true,
    models: ["anthropic/claude-haiku-4.5"]
  });
  assert.deepEqual(replay.requests.map((request) => request.pathname), ["/v1/models", "/v1/models"]);
});

test("a reader that closes stdout early does not crash the command with EPIPE", async (t) => {
  const replay = await startReplayServer(t);
  const child = spawn(process.execPath, [cliPath, "models", "--api-url", replay.url], {
    env: { ...process.env, BENCHROUTER_CONFIG_DIR: emptyConfigDir },
    stdio: ["ignore", "pipe", "pipe"]
  });
  // As `benchrouter models | head -0` does: the read end closes before the CLI writes.
  child.stdout.destroy();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const status = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(status, 0, stderr);
  assert.ok(!stderr.includes("EPIPE"), stderr);
});

test("status, frontier, and failures replay unchanged recorded contracts end to end", async (t) => {
  const replay = await startReplayServer(t);
  const common = ["--repo", "example/app", "--api-url", replay.url];

  const statusHuman = await runCli(["status", ...common], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(statusHuman.status, 0, statusHuman.stderr);
  assert.equal(
    statusHuman.stdout,
    "example/app\n- app/chat: best minimax/minimax-m2.7; original model minimax/minimax-m2.7; wired in production; latest eval decided; production evidence ers_recorded\n"
  );
  const statusJson = await runCli(["status", ...common, "--json"], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(statusJson.status, 0, statusJson.stderr);
  assert.deepEqual(JSON.parse(statusJson.stdout), fixtures.status);

  const frontierHuman = await runCli(["frontier", "app/chat", ...common], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(frontierHuman.status, 0, frontierHuman.stderr);
  assert.equal(
    frontierHuman.stdout,
    [
      "app/chat",
      "Original model: minimax/minimax-m2.7",
      "Best: minimax/minimax-m2.7",
      "Alternatives: none",
      ""
    ].join("\n")
  );
  const frontierJson = await runCli(["frontier", "app/chat", ...common, "--json"], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(frontierJson.status, 0, frontierJson.stderr);
  assert.deepEqual(JSON.parse(frontierJson.stdout), fixtures.frontier);

  const failuresHuman = await runCli(
    ["failures", "app/chat", "minimax/minimax-m2.7", ...common],
    { BENCHROUTER_SETUP_KEY: repoToken }
  );
  assert.equal(failuresHuman.status, 0, failuresHuman.stderr);
  assert.equal(
    failuresHuman.stdout,
    [
      "app/chat: minimax/minimax-m2.7 (emrun_recorded)",
      "- tone-critical: critical; assertion_failure: expected concise reply",
      ""
    ].join("\n")
  );
  const failuresJson = await runCli(["failures", "app/chat", ...common, "--json"], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(failuresJson.status, 0, failuresJson.stderr);
  assert.deepEqual(JSON.parse(failuresJson.stdout), fixtures.failures);

  assert.ok(replay.requests.every((request) => request.authorization === `Bearer ${repoToken}`));
  assert.ok(replay.requests.some((request) => request.rawUrl === "/v1/repo/app%2Fchat/frontier"));
  assert.ok(
    replay.requests.some(
      (request) => request.rawUrl === "/v1/repo/app%2Fchat/failures?model=minimax%2Fminimax-m2.7"
    )
  );
});

test("explain targets the model-explanation endpoint and preserves published spellings", () => {
  assert.equal(
    repoReadPath("explain", { routeKey: "app/chat", modelId: "minimax/minimax-m2.7" }),
    "/v1/repo/app%2Fchat/models/minimax%2Fminimax-m2.7"
  );
  assert.equal(
    explanationDetail({ state: "original" }),
    "This is the route's original model."
  );
  assert.equal(
    explanationDetail({ state: "best" }),
    "This is the current best pick on the Personal Pareto Frontier."
  );
  assert.equal(
    explanationDetail({ state: "eligible", evidence: { eligible_rank: 2 } }),
    "This is eligible alternative 2."
  );
  assert.equal(
    explanationDetail({ state: "evaluated_ineligible" }),
    "This model was evaluated and is not on the eligible frontier for this route."
  );
});

test("repo reads give actionable errors for missing and invalid access", async (t) => {
  const replay = await startReplayServer(t, { invalidToken: true });
  const common = ["--repo", "example/app", "--api-url", replay.url];

  const missing = await runCli(["status", ...common], { BENCHROUTER_SETUP_KEY: undefined });
  assert.equal(missing.status, 1);
  assert.equal(
    missing.stderr,
    "Not signed in. Run `npx --yes benchrouter@latest setup`, then rerun this command. (A repository setup key also works: --setup-key or BENCHROUTER_SETUP_KEY.)\n" +
      "If BenchRouter's docs don't explain this, report it: npx --yes benchrouter@latest feedback --kind doc_gap '<what happened>'\n"
  );
  assert.equal(replay.requests.length, 0);

  const invalid = await runCli(["status", ...common], { BENCHROUTER_SETUP_KEY: repoToken });
  assert.equal(invalid.status, 1);
  assert.equal(
    invalid.stderr,
    "BenchRouter repo access expired or is invalid. Open https://benchrouter.com/cli to create a new repo token.\n" +
      "If BenchRouter's docs don't explain this, report it: npx --yes benchrouter@latest feedback --kind doc_gap '<what happened>'\n"
  );
  assert.equal(replay.requests.length, 1);

  // --setup-key is the same key init takes; it reaches the server without the env.
  const flag = await runCli(["status", ...common, "--setup-key", repoToken], { BENCHROUTER_SETUP_KEY: undefined });
  assert.equal(flag.status, 1);
  assert.equal(replay.requests.length, 2);
  assert.equal(replay.requests[1].authorization, `Bearer ${repoToken}`);
});

test("repo reads use the CLI login and name the repository; a setup key keeps its old request", async (t) => {
  const replay = await startReplayServer(t);
  const common = ["--repo", "example/app", "--api-url", replay.url];
  const login = { BENCHROUTER_ACCOUNT_TOKEN: "br_ctrl_recorded_fixture", BENCHROUTER_SETUP_KEY: undefined };

  const status = await runCli(["status", ...common, "--json"], login);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout), fixtures.status);
  const failures = await runCli(["failures", "app/chat", "minimax/minimax-m2.7", ...common, "--json"], login);
  assert.equal(failures.status, 0, failures.stderr);
  assert.deepEqual(replay.requests.map(({ authorization, rawUrl }) => [authorization, rawUrl]), [
    ["Bearer br_ctrl_recorded_fixture", "/v1/repo/status?repo_full_name=example%2Fapp"],
    ["Bearer br_ctrl_recorded_fixture", "/v1/repo/app%2Fchat/failures?model=minimax%2Fminimax-m2.7&repo_full_name=example%2Fapp"]
  ]);

  // A setup key passed on the command line wins over the login and sends no repo parameter.
  const setupKey = await runCli(["status", ...common, "--setup-key", repoToken], login);
  assert.equal(setupKey.status, 0, setupKey.stderr);
  assert.deepEqual([replay.requests[2].authorization, replay.requests[2].rawUrl], [`Bearer ${repoToken}`, "/v1/repo/status"]);
});

test("login reads refresh stale GitHub access once on the nested error shape, and print nested messages", async (t) => {
  const seen = [];
  let statusCalls = 0;
  const server = http.createServer((request, response) => {
    seen.push(`${request.method} ${new URL(request.url ?? "/", "http://127.0.0.1").pathname}`);
    request.resume();
    const reply = (status, body) => sendJson(response, status, body);
    if (request.url?.startsWith("/v1/repo/status")) {
      statusCalls += 1;
      // The server's controlTokenRepoRead error envelope: { error: { code, message } }.
      return statusCalls === 1
        ? reply(403, { error: { code: "repo_access_stale", message: "Your GitHub access sync is stale. Run `npx --yes benchrouter@latest repos refresh`." } })
        : reply(200, fixtures.status);
    }
    if (request.url === "/v1/setup/repos/refresh") return reply(200, { ok: true });
    if (request.url === "/v1/setup/repos") return reply(200, { ok: true, repos: [], installations: [] });
    if (request.url?.startsWith("/v1/repo/app%2Fchat/frontier")) return reply(404, { error: { code: "route_not_found", message: "No route app/chat for example/app." } });
    return reply(500, { error: { code: "unexpected", message: "unexpected" } });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const common = ["--repo", "example/app", "--api-url", `http://127.0.0.1:${server.address().port}`];
  const login = { BENCHROUTER_ACCOUNT_TOKEN: "br_ctrl_recorded_fixture", BENCHROUTER_SETUP_KEY: undefined };

  const status = await runCli(["status", ...common, "--json"], login);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(seen, ["GET /v1/repo/status", "POST /v1/setup/repos/refresh", "GET /v1/setup/repos", "GET /v1/repo/status"]);

  const missing = await runCli(["frontier", "app/chat", ...common], login);
  assert.equal(missing.status, 1);
  assert.ok(missing.stderr.startsWith("BenchRouter frontier failed (404): No route app/chat for example/app.\n"), missing.stderr);
});

async function startReplayServer(t, options = {}) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push({
      authorization: request.headers.authorization,
      pathname: url.pathname,
      rawUrl: request.url
    });

    if (url.pathname === "/v1/models") {
      return sendJson(response, 200, fixtures.models);
    }
    if (options.invalidToken) {
      return sendJson(response, 401, fixtures["invalid-token"]);
    }
    if (url.pathname === "/v1/repo/status") {
      return sendJson(response, 200, fixtures.status);
    }
    if (url.pathname === "/v1/repo/app%2Fchat/frontier") {
      return sendJson(response, 200, fixtures.frontier);
    }
    if (url.pathname === "/v1/repo/app%2Fchat/failures") {
      return sendJson(response, 200, fixtures.failures);
    }
    return sendJson(response, 404, { error: "fixture_not_found", message: `No fixture for ${request.url}` });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function runCli(cliArgs, envOverrides = {}) {
  return new Promise((resolve, reject) => {
    // An empty config dir and no account env, so a login saved on this computer never answers.
    const env = { ...process.env, BENCHROUTER_CONFIG_DIR: emptyConfigDir, BENCHROUTER_ACCOUNT_TOKEN: "", ...envOverrides };
    if (Object.hasOwn(envOverrides, "BENCHROUTER_SETUP_KEY") && envOverrides.BENCHROUTER_SETUP_KEY === undefined) {
      delete env.BENCHROUTER_SETUP_KEY;
    }
    const child = spawn(process.execPath, [cliPath, ...cliArgs], {
      cwd: testDir,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
