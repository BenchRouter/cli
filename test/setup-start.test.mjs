import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readPendingLogin, savePendingLogin } from "../src/config.mjs";

// SETUP-001 / AUTH-006: bare `setup` never waits for the browser. The local server answers with the
// shapes of the server's src/cli-authorizations.ts (create 201, status, exchange, 404/410 refusals)
// and the agent-guide contract `{ stage, text }`.
const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(testDir, "../bin/benchrouter.mjs");
const controlToken = "br_ctrl_live_setup_contract";
const guideText = "BenchRouter finds the best model for each LLM call in your app.\nNext: run `benchrouter guide fast-eval`.\n";

async function authServer(t, account = { id: "acct_setup", slug: "setup-co", display_name: "Setup Co" }) {
  const state = { status: "pending", created: [], statusCalls: 0, exchanges: 0, guideStages: [], challenges: new Map() };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    const body = text ? JSON.parse(text) : {};
    const url = new URL(request.url, "http://127.0.0.1");
    const send = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && url.pathname === "/v1/cli/authorizations") {
      const id = `cliauth_setup_${state.created.length + 1}`;
      state.created.push(id);
      state.challenges.set(id, { nonce: body.nonce, challenge: body.code_challenge });
      return send(201, {
        ok: true,
        transaction_id: id,
        authorize_url: `${baseUrl(server)}/cli/authorize?transaction=${id}`,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        poll_after_ms: 1000
      });
    }
    const match = url.pathname.match(/^\/v1\/cli\/authorizations\/([^/]+)\/(status|exchange)$/);
    if (request.method === "POST" && match) {
      const [, id, action] = match;
      const known = state.challenges.get(id);
      if (!known || known.nonce !== body.nonce) {
        return send(404, { error: { message: "CLI authorization transaction is invalid", code: "cli_authorization_invalid" } });
      }
      if (action === "status") {
        state.statusCalls += 1;
        return send(200, { ok: true, status: state.status, expires_at: new Date(Date.now() + 60_000).toISOString(), poll_after_ms: 1000 });
      }
      state.exchanges += 1;
      if (state.status !== "approved") {
        return send(409, { error: { message: "CLI authorization is not approved", code: `cli_authorization_${state.status}` } });
      }
      assert.equal(createHash("sha256").update(body.code_verifier, "utf8").digest("base64url"), known.challenge);
      state.status = "exchanged";
      return send(200, {
        ok: true,
        account,
        control_token: { id: "act_setup", token: controlToken, prefix: "br_ctrl_live", expires_at: new Date(Date.now() + 90 * 86_400_000).toISOString() }
      });
    }
    if (request.method === "GET" && url.pathname === "/v1/account/control/me") {
      if (request.headers.authorization !== `Bearer ${controlToken}`) return send(401, { error: { message: "Invalid account token", code: "unauthorized" } });
      return send(200, { ok: true, account });
    }
    if (request.method === "GET" && url.pathname === "/v1/agent-guide") {
      state.guideStages.push(url.searchParams.get("stage"));
      return send(200, { stage: url.searchParams.get("stage"), text: guideText });
    }
    return send(404, { error: { message: "Not found", code: "not_found" } });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: baseUrl(server), state };
}

test("setup prints the approval link and exits, shows it again while pending, then finishes the same approval", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const server = await authServer(t);
  const setup = () => runCli(["setup", "--no-open", "--api-url", server.url], { BENCHROUTER_CONFIG_DIR: configDir });
  const pendingPath = path.join(configDir, "login-pending.json");

  const first = await setup();
  assert.equal(first.status, 0, first.stderr);
  const link = `${server.url}/cli/authorize?transaction=cliauth_setup_1`;
  assert.ok(first.stdout.startsWith(`Approve BenchRouter access in the browser: ${link}\n`), first.stdout);
  assert.match(first.stdout, /Show this link to the user\. After the user approves, run `npx --yes benchrouter@latest setup --api-url .+` again\./);
  const pending = JSON.parse(await readFile(pendingPath, "utf8"));
  assert.equal(pending.transaction_id, "cliauth_setup_1");
  assert.equal(pending.api_url, server.url);
  assert.equal((await stat(pendingPath)).mode & 0o777, 0o600);
  assert.equal(server.state.statusCalls, 0);

  const waiting = await setup();
  assert.equal(waiting.status, 0, waiting.stderr);
  assert.ok(waiting.stdout.startsWith(`Approve BenchRouter access in the browser: ${link}\n`), waiting.stdout);
  assert.deepEqual(server.state.created, ["cliauth_setup_1"]);
  assert.equal(server.state.statusCalls, 1);

  server.state.status = "approved";
  const done = await setup();
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, `Signed in to Setup Co (setup-co).\n\n${guideText}`);
  assert.doesNotMatch(`${done.stdout}${done.stderr}`, new RegExp(controlToken));
  assert.equal(server.state.exchanges, 1);
  assert.deepEqual(server.state.guideStages, ["start"]);
  assert.equal(existsSync(pendingPath), false);
  const account = JSON.parse(await readFile(path.join(configDir, "account.json"), "utf8"));
  assert.equal(account.token, controlToken);

  // Signed in: setup only prints the guide again.
  const again = await setup();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, done.stdout);
  assert.deepEqual(server.state.created, ["cliauth_setup_1"]);
});

test("setup prints a matching display name and slug once on approval and on later runs", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const server = await authServer(t, { id: "acct_setup", slug: "nav", display_name: "nav" });
  const setup = () => runCli(["setup", "--no-open", "--api-url", server.url], { BENCHROUTER_CONFIG_DIR: configDir });
  assert.equal((await setup()).status, 0);
  server.state.status = "approved";
  const done = await setup();
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, `Signed in to nav.\n\n${guideText}`);
  assert.equal((await setup()).stdout, done.stdout);
});

test("pending login matches the normalized API origin and ignores invalid saved URLs", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  const previous = process.env.BENCHROUTER_CONFIG_DIR;
  process.env.BENCHROUTER_CONFIG_DIR = configDir;
  t.after(() => {
    if (previous === undefined) delete process.env.BENCHROUTER_CONFIG_DIR;
    else process.env.BENCHROUTER_CONFIG_DIR = previous;
    return rm(configDir, { recursive: true, force: true });
  });
  const pending = {
    api_url: "https://api.benchrouter.com", transaction_id: "cliauth_setup_1",
    authorize_url: "https://example.com/authorize", expires_at: new Date(Date.now() + 60_000).toISOString(),
    nonce: "nonce", code_verifier: "verifier"
  };
  await savePendingLogin(pending);
  assert.equal(readPendingLogin("https://API.BENCHROUTER.COM:443")?.transaction_id, pending.transaction_id);
  assert.equal(readPendingLogin("https://api.benchrouter.com:8443"), null);
  await savePendingLogin({ ...pending, api_url: "invalid URL" });
  assert.equal(readPendingLogin(pending.api_url), null);
});

test("setup starts a new approval when the saved one expired or the server no longer has it", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const server = await authServer(t);
  const setup = () => runCli(["setup", "--no-open", "--api-url", server.url], { BENCHROUTER_CONFIG_DIR: configDir });
  const pendingPath = path.join(configDir, "login-pending.json");

  assert.equal((await setup()).status, 0);
  // The approval's time ran out on this machine: no status call, a new approval.
  const saved = JSON.parse(await readFile(pendingPath, "utf8"));
  await writeFile(pendingPath, JSON.stringify({ ...saved, expires_at: new Date(Date.now() - 1000).toISOString() }), { mode: 0o600 });
  const expired = await setup();
  assert.equal(expired.status, 0, expired.stderr);
  assert.ok(expired.stdout.includes("transaction=cliauth_setup_2"), expired.stdout);
  assert.equal(server.state.statusCalls, 0);

  // The server says the approval expired.
  server.state.status = "expired";
  const serverExpired = await setup();
  assert.equal(serverExpired.status, 0, serverExpired.stderr);
  assert.ok(serverExpired.stdout.includes("transaction=cliauth_setup_3"), serverExpired.stdout);

  // The server no longer knows the transaction (404 cli_authorization_invalid).
  server.state.challenges.clear();
  const unknown = await setup();
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.ok(unknown.stdout.includes("transaction=cliauth_setup_4"), unknown.stdout);
  assert.equal(server.state.exchanges, 0);
});

test("a login saved for one API origin is never sent to another", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  const env = { BENCHROUTER_CONFIG_DIR: configDir };
  const origin = await authServer(t);
  origin.state.status = "approved";
  await runCli(["setup", "--no-open", "--api-url", origin.url], env);
  assert.equal(await runCli(["setup", "--no-open", "--api-url", origin.url], env).then((r) => r.status), 0);
  assert.equal(JSON.parse(await readFile(path.join(configDir, "account.json"), "utf8")).api_origin, origin.url);

  const seen = [];
  const other = createServer((request, response) => {
    seen.push(request.headers.authorization ?? null);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, api_keys: [] }));
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => other.close(resolve)));
  const otherUrl = baseUrl(other);

  const refused = await runCli(["keys", "list", "--api-url", otherUrl], env);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr.split("\n")[0],
    `The saved login is for ${origin.url}. Sign in for ${otherUrl} with \`npx --yes benchrouter@latest setup --api-url ${otherUrl}\`.`);
  // A login saved before origins were recorded was made for production and is valid only there.
  await writeFile(path.join(configDir, "account.json"), JSON.stringify({ token: controlToken }), { mode: 0o600 });
  const legacy = await runCli(["evals", "results", "a/b", "--api-url", otherUrl], env);
  assert.equal(legacy.status, 1);
  assert.match(legacy.stderr, /^The saved login is for https:\/\/api\.benchrouter\.com\. Sign in for /);
  assert.equal(seen.length, 0);
});

test("setup names the blocked network in one line", async (t) => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-setup-"));
  t.after(() => rm(configDir, { recursive: true, force: true }));
  // A closed port refuses the connection, as a sandbox without network access does.
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const url = baseUrl(closed);
  await new Promise((resolve) => closed.close(resolve));
  const result = await runCli(["setup", "--no-open", "--api-url", url], { BENCHROUTER_CONFIG_DIR: configDir });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  const lines = result.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], /^Setup could not reach 127\.0\.0\.1:\d+ \(.+\)\. Ask the user to allow network access to 127\.0\.0\.1:\d+ for this command, then run setup again\.$/);
});

function baseUrl(server) {
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function runCli(argv, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...argv], {
      env: { ...process.env, BENCHROUTER_ACCOUNT_TOKEN: "", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
