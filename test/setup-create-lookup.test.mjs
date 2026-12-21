import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/benchrouter.mjs", import.meta.url));

// GET /v1/setup/repos in the shape the server returns (src/installations.ts): active
// installations first, repository_id a string, installation_id a number.
const reposBody = {
  ok: true,
  repos: [
    { repository_id: "901", repo_full_name: "Example/App", name: "App", owner_login: "Example", installation_id: 77, private: true, default_branch: "main", html_url: "https://github.com/Example/App" },
    { repository_id: "901", repo_full_name: "Example/App", name: "App", owner_login: "Example", installation_id: 12, private: true, default_branch: "main", html_url: null }
  ],
  installations: [
    { installation_id: 77, owner_login: "Example", owner_type: "Organization", status: "active", status_reason: null, install_url: "https://github.com/apps/benchrouter/installations/77" },
    { installation_id: 12, owner_login: "Example", owner_type: "Organization", status: "suspended", status_reason: "suspended", install_url: "https://github.com/apps/benchrouter/installations/12" }
  ]
};
const recordedRepos = await readFile(new URL("./fixtures/setup-packet/repos.json", import.meta.url), "utf8");
const recordedPacketError = await readFile(new URL("./fixtures/setup-packet/provider-identity-review-required.json", import.meta.url), "utf8");
const installUrl = "https://github.com/apps/benchrouter/installations/new";

const createBody = JSON.parse(await readFile(new URL("./fixtures/setup-packet/setup-session-create.json", import.meta.url), "utf8"));
const setupCode = createBody.setup_code;
const approvalRequired = await readFile(new URL("./fixtures/setup-packet/model-replacement-confirmation-required.json", import.meta.url), "utf8");
const approvedPacket = await readFile(new URL("./fixtures/setup-packet/approved.json", import.meta.url), "utf8");

async function isolatedConfig(t) {
  const config = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-config-"));
  t.after(() => rm(config, { recursive: true, force: true }));
  return config;
}

function assertNoKey(result, key = setupCode) {
  assert.equal(result.stdout.includes(key), false, "stdout contains the setup key");
  assert.equal(result.stderr.includes(key), false, "stderr contains the setup key");
}

async function server(t, { repos = JSON.stringify(reposBody), refreshed = repos, session = createBody, packets = [], onList } = {}) {
  const requests = [];
  let refreshedOnce = false;
  const listener = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    requests.push({ method: request.method, url: request.url, body: raw ? JSON.parse(raw) : null, authorization: request.headers.authorization });
    if (request.url === "/v1/control/setup-packet") {
      const packet = packets.shift() ?? recordedPacketError;
      response.writeHead(packet === approvedPacket ? 200 : 409, { "content-type": "application/json" });
      response.end(packet);
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    if (request.url === "/v1/setup/repos/refresh") {
      refreshedOnce = true;
      response.end('{"ok":true}');
    } else if (request.url === "/v1/setup/repos") {
      await onList?.();
      response.end(refreshedOnce ? refreshed : repos);
    }
    else response.end(JSON.stringify({
      ...session,
      setup_session: { ...session.setup_session, setup_expires_at: new Date(Date.now() + 60_000).toISOString() }
    }));
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  return { url: `http://127.0.0.1:${listener.address().port}`, requests };
}

async function runCli(t, args, config) {
  config ??= await isolatedConfig(t);
  const env = { ...process.env, npm_config_registry: "http://127.0.0.1:9", BENCHROUTER_CONFIG_DIR: config };
  delete env.BENCHROUTER_SETUP_KEY;
  delete env.BENCHROUTER_ACCOUNT_TOKEN;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: config, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("setup create looks up both ids from --repo, ignoring case and taking the first (active) row", { timeout: 4900 }, async (t) => {
  const api = await server(t);
  const result = await runCli(t, ["setup", "create", "--repo", "example/app", "--intent", "new_route", "--yes", "--json",
    "--api-url", api.url, "--account-token", "br_ctrl_recorded_fixture"]);
  assert.equal(result.status, 0, result.stderr);
  assertNoKey(result);
  const output = JSON.parse(result.stdout);
  assert.equal("linked_group" in output, false);
  assert.equal(output.setup_session.repo_full_name, "example/app");
  for (const field of ["setup_key_prefix", "command", "prompt"]) assert.equal(field in output, false);
  assert.doesNotMatch(result.stdout, /br_setup_/);
  assert.doesNotMatch(result.stdout + result.stderr, /@benchrouter\/cli/);
  assert.deepEqual(api.requests.map((request) => `${request.method} ${request.url}`), ["GET /v1/setup/repos", "POST /v1/setup/sessions"]);
  assert.deepEqual(api.requests[1].body, { repository_id: "901", repo_full_name: "example/app", installation_id: 77, intent: "new_route" });
});

test("setup create preserves the linked group in JSON and prints its message without exposing the key", async (t) => {
  const group = { group_id: "prod_app", short_name: "app", message: "Linked group app to example/app." };
  const session = { ...createBody, linked_group: { ...group, setup_code: setupCode } };
  const api = await server(t, { session });
  const args = ["setup", "create", "--repo", "example/app", "--yes", "--api-url", api.url, "--account-token", "br_ctrl_recorded_fixture"];
  const json = await runCli(t, [...args, "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assertNoKey(json);
  assert.deepEqual(JSON.parse(json.stdout).linked_group, group);

  const human = await runCli(t, args);
  assert.equal(human.status, 0, human.stderr);
  assertNoKey(human);
  assert.ok(human.stdout.split("\n").includes(group.message));

  session.linked_group.message += ` ${setupCode}`;
  const redacted = await runCli(t, [...args, "--json"]);
  assert.equal(redacted.status, 0, redacted.stderr);
  assertNoKey(redacted);
  const output = JSON.parse(redacted.stdout);
  assert.equal(output.linked_group.message, `${group.message} [redacted]`);
});

test("setup create waits for the repository before creating a session", { timeout: 12000 }, async (t) => {
  const initial = JSON.parse(recordedRepos);
  initial.repos = initial.repos.filter((repo) => repo.repo_full_name !== "example/exampleapp");
  const api = await server(t, { repos: JSON.stringify(initial), refreshed: recordedRepos });
  const result = await runCli(t, ["setup", "create", "--repo", "example/exampleapp", "--yes",
    "--api-url", api.url, "--account-token", "br_ctrl_recorded_fixture"]);
  assert.equal(result.status, 0, result.stderr);
  assertNoKey(result);
  assert.ok(result.stdout.includes("saved in private local config"));
  assert.ok(result.stderr.includes(`${installUrl}?suggested_target_id=example`));
  assert.ok(result.stderr.includes("Waiting for GitHub access to example/exampleapp"));
  assert.deepEqual(api.requests.map((request) => request.url), [
    "/v1/setup/repos", "/v1/setup/repos/refresh", "/v1/setup/repos", "/v1/setup/sessions"
  ]);
});

test("init prints the public installer and waits before requesting a packet", { timeout: 12000 }, async (t) => {
  const empty = { ...JSON.parse(recordedRepos), repos: [], installations: [] };
  const api = await server(t, { repos: JSON.stringify(empty), refreshed: recordedRepos });
  const result = await runCli(t, ["init", "--repo", "example/exampleapp", "--route", "app/chat", "--name", "Chat",
    "--original-model", "openai/gpt-4o-mini", "--dry-run",
    "--api-url", api.url, "--account-token", "br_ctrl_recorded_fixture"]);
  assert.equal(result.status, 1);
  const firstLine = result.stderr.split("\n")[0];
  assert.ok(firstLine.includes(`open ${installUrl} and select the repository`), result.stderr);
  assert.ok(result.stderr.includes("Waiting for GitHub access to example/exampleapp"));
  assert.ok(result.stderr.includes("provider_identity_review_required"), result.stderr);
  assert.deepEqual(api.requests.map((request) => `${request.method} ${request.url}`), [
    "GET /v1/setup/repos", "POST /v1/setup/repos/refresh", "GET /v1/setup/repos", "POST /v1/control/setup-packet"
  ]);
});

test("setup create with both ids skips the lookup", { timeout: 4900 }, async (t) => {
  const api = await server(t);
  const result = await runCli(t, ["setup", "create", "--repo", "example/app", "--repository-id", "5", "--installation-id", "6", "--yes", "--json",
    "--api-url", api.url, "--account-token", "br_ctrl_recorded_fixture"]);
  assert.equal(result.status, 0, result.stderr);
  assertNoKey(result);
  assert.equal(JSON.parse(result.stdout).setup_session.installation_id, 6);
  assert.deepEqual(api.requests.map((request) => request.url), ["/v1/setup/sessions"]);
  assert.deepEqual(api.requests[0].body, { repository_id: "5", repo_full_name: "example/app", installation_id: 6, intent: "initial" });
});

test("init uses the setup create key for that repository with a login present and honors an explicit key", async (t) => {
  const config = await isolatedConfig(t);
  const account = "br_ctrl_recorded_fixture";
  const api = await server(t, { repos: recordedRepos });
  await writeFile(path.join(config, "account.json"), JSON.stringify({ token: account, api_origin: api.url }), { mode: 0o600 });
  const repo = "example/exampleapp";
  const create = await runCli(t, ["setup", "create", "--repo", repo, "--yes", "--json", "--api-url", api.url], config);
  assert.equal(create.status, 0, create.stderr);
  assertNoKey(create);

  const stored = path.join(config, "repositories", Buffer.from(repo).toString("base64url") + ".json");
  assert.equal(JSON.parse(await readFile(stored, "utf8")).token, setupCode);
  if (process.platform !== "win32") assert.equal((await stat(stored)).mode & 0o777, 0o600);

  const init = ["init", "--route", "app/chat", "--name", "Chat", "--original-model", "openai/gpt-4o-mini", "--dry-run", "--api-url", api.url];
  const automatic = await runCli(t, [...init, "--repo", repo], config);
  assertNoKey(automatic);
  assert.ok(automatic.stderr.includes("provider_identity_review_required"));
  assert.equal(api.requests.at(-1).authorization, `Bearer ${setupCode}`);
  await runCli(t, [...init, "--repo", repo, "--setup-key", "br_setup_explicit_fixture"], config);
  assert.equal(api.requests.at(-1).authorization, "Bearer br_setup_explicit_fixture");

  await rm(path.join(config, "account.json"));
  const differentApi = await server(t, { repos: recordedRepos });
  const wrongApi = await runCli(t, [...init.slice(0, -2), "--api-url", differentApi.url, "--repo", repo], config);
  assert.ok(wrongApi.stderr.includes("Not signed in"));
  assert.deepEqual(differentApi.requests, []);
  const unauthenticated = await runCli(t, [...init, "--repo", "example/another"], config);
  assert.ok(unauthenticated.stderr.includes("Not signed in"));
});

test("setup github uses private repository access for the init preview", { timeout: 4900 }, async (t) => {
  const api = await server(t);
  const config = await isolatedConfig(t);
  const command = ["setup", "github", "--repo", "example/app", "--route", "app/chat",
    "--name", "Chat", "--original-model", "openai/gpt-4o-mini", "--yes", "--api-url", api.url,
    "--account-token", "br_ctrl_recorded_fixture"];
  const result = await runCli(t, command, config);
  assertNoKey(result);
  assert.deepEqual(api.requests.map(r => r.url), ["/v1/setup/repos", "/v1/setup/sessions", "/v1/control/setup-packet"]);
  assert.equal(api.requests[2].authorization, `Bearer ${setupCode}`);
  assert.equal(api.requests[2].body.dry_run, true);
  assert.equal(result.status, 1);
  const retry = await runCli(t, command, config);
  assertNoKey(retry);
  assert.equal(api.requests.length, 4);
  assert.equal(api.requests[3].authorization, `Bearer ${setupCode}`);
  await runCli(t, [...command.slice(0, -1), "br_ctrl_other_fixture"], config);
  assert.equal(api.requests.filter(r => r.url === "/v1/setup/sessions").length, 2);
});

test("setup github resumes approval, applies the route and releases the pending session", { timeout: 4900 }, async (t) => {
  const config = await isolatedConfig(t);
  const api = await server(t, { repos: recordedRepos, packets: [approvalRequired, approvedPacket, approvedPacket] });
  const login = "br_ctrl_recorded_fixture";
  await writeFile(path.join(config, "account.json"), JSON.stringify({ token: login, api_origin: api.url }), { mode: 0o600 });
  const model = "grok-4-1-fast-reasoning-latest";
  const options = ["--repo", "example/exampleapp", "--route", "exampleapp/request-router", "--name", "Speaker Mapping",
    "--original-model", model, "--provider-id", "xai", "--provider-ref", model, "--base-url-env", "OPENAI_BASE_URL",
    "--api-family", "openai_chat_completions", "--api-url", api.url];
  const command = ["setup", "github", "--yes", ...options];
  const blocked = await runCli(t, command, config);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /setup\/authorize/);
  assertNoKey(blocked);
  const approved = await runCli(t, command, config);
  assert.equal(approved.status, 0, approved.stderr);
  assertNoKey(approved);
  const manifest = await readFile(path.join(config, ".benchrouter/benchrouter.yml"), "utf8");
  assert.match(manifest, /x-ai\/grok-4\.3/);
  assert.deepEqual(api.requests.map(r => r.authorization), [login, login, setupCode, setupCode, setupCode].map(key => `Bearer ${key}`));
  assert.deepEqual(api.requests.slice(2).map(r => r.body.dry_run), [true, true, undefined]);
  await runCli(t, ["init", "--dry-run", ...options], config);
  assert.equal(api.requests.at(-1).url, "/v1/control/setup-packet");
  assert.equal(api.requests.at(-1).authorization, `Bearer ${login}`);
});

test("a login change during repository lookup cannot rebind setup or authorize the next init", { timeout: 4900 }, async (t) => {
  const config = await isolatedConfig(t);
  const first = "br_ctrl_recorded_fixture";
  const second = "br_ctrl_other_fixture";
  const signIn = token => writeFile(path.join(config, "account.json"), JSON.stringify({ token, api_origin: api.url }), { mode: 0o600 });
  const api = await server(t, { repos: recordedRepos, onList: () => signIn(second) });
  await signIn(first);
  const repo = "example/exampleapp";
  const created = await runCli(t, ["setup", "create", "--repo", repo, "--yes", "--api-url", api.url], config);
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(api.requests.map(r => r.authorization), [`Bearer ${first}`, `Bearer ${first}`]);
  const init = ["init", "--repo", repo, "--route", "exampleapp/chat", "--name", "Chat", "--original-model",
    "openai/gpt-4o-mini", "--dry-run", "--api-url", api.url];
  await runCli(t, init, config);
  assert.equal(api.requests.at(-1).url, "/v1/control/setup-packet");
  assert.equal(api.requests.at(-1).authorization, `Bearer ${second}`);
  await signIn(first);
  await runCli(t, init, config);
  assert.equal(api.requests.at(-1).authorization, `Bearer ${setupCode}`);
});
