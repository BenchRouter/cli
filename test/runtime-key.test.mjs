import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/benchrouter.mjs", import.meta.url));
const recording = await readFile(new URL("./fixtures/setup-packet/runtime-key-create.json", import.meta.url), "utf8");
const { api_key: { key, prefix, product_id: productId } } = JSON.parse(recording);
const keyFile = ".benchrouter/runtime-key";

async function replay(t, status = 200) {
  const root = await mkdtemp(path.join(os.tmpdir(), "benchrouter-key-replay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  const requests = [];
  const api = createServer(async (request, response) => {
    for await (const _ of request) { /* Drain the body. */ }
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(recording);
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => api.close(resolve)));
  const args = ["keys", "create", "--yes", "--product-id", productId, "--account-token", "br_ctrl_recorded_fixture",
    "--api-url", `http://127.0.0.1:${api.address().port}`];
  const env = { ...process.env, npm_config_registry: "http://127.0.0.1:9" };
  return { root, args, requests, env };
}

async function run({ root, args, env }, ...flags) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args, ...flags], { cwd: root, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function assertNoKeyOutput({ stdout, stderr }) {
  assert.ok(!stdout.includes(key), "stdout contained the raw key");
  assert.ok(!stderr.includes(key), "stderr contained the raw key");
}

test("keys create writes an ignored 0600 file, and refuses to replace an unimported key", async (t) => {
  const api = await replay(t);
  const result = await run(api);
  assertNoKeyOutput(result);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(prefix + "…"));
  assert.ok(result.stdout.includes("BENCHROUTER_API_KEY is a placeholder"));
  assert.ok(result.stdout.includes(`gh secret set BENCHROUTER_API_KEY < ${keyFile}`));
  assert.ok(result.stdout.includes(`rm -- ${keyFile}`));
  const stored = path.join(api.root, keyFile);
  assert.ok((await readFile(stored, "utf8")) === key);
  if (process.platform === "win32") assert.match(result.stderr, /is not owner-restricted on Windows/);
  else assert.equal((await stat(stored)).mode & 0o777, 0o600);
  assert.equal(spawnSync("git", ["check-ignore", "-q", keyFile], { cwd: api.root }).status, 0);

  const retry = await run(api);
  assertNoKeyOutput(retry);
  assert.equal(retry.status, 1);
  assert.ok(retry.stderr.includes("Move the existing key"));
  assert.ok((await readFile(stored, "utf8")) === key);
  assert.deepEqual(api.requests, ["POST /v1/dashboard/api-keys"]);
});

test("keys create with --json returns the file path and metadata without the key", async (t) => {
  const api = await replay(t);
  const result = await run(api, "--json");
  assertNoKeyOutput(result);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.runtime_key_file, keyFile);
  assert.equal(body.api_key.prefix, prefix);
  assert.ok((await readFile(path.join(api.root, keyFile), "utf8")) === key);
});

test("keys create removes its reservation and redacts a key reflected in an HTTP failure", async (t) => {
  const api = await replay(t, 500);
  const result = await run(api);
  assertNoKeyOutput(result);
  assert.equal(result.status, 1);
  await assert.rejects(stat(path.join(api.root, keyFile)), { code: "ENOENT" });
});

const keyFileModule = new URL("../src/generated-kit.mjs", import.meta.url).href;
for (const [termination, code] of [["exit", 7], ["SIGINT", 130], ["SIGTERM", 143]]) {
  test(`runtime key reservation is removed on ${termination}`, { timeout: 5000 }, async (t) => {
    if (process.platform === "win32" && termination !== "exit") return t.skip("Windows does not deliver these signals from child.kill");
    const root = await mkdtemp(path.join(os.tmpdir(), "benchrouter-key-exit-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = `
      import { existsSync, fstatSync, readdirSync, statSync } from "node:fs";
      import path from "node:path";
      import { withRuntimeKeyFile } from ${JSON.stringify(keyFileModule)};
      await withRuntimeKeyFile(process.argv[1], () => {
        if (existsSync("/dev/fd")) {
          const reserved = statSync(path.join(process.argv[1], ${JSON.stringify(keyFile)}));
          process.once("exit", () => {
            const stillOpen = readdirSync("/dev/fd").some((entry) => {
              try {
                const file = fstatSync(Number(entry));
                return file.dev === reserved.dev && file.ino === reserved.ino;
              } catch { return false; }
            });
            if (stillOpen) process.exitCode = 99;
          });
        }
        if (process.argv[2] === "exit") process.exit(7);
        process.stdout.write("reserved");
        return new Promise(() => setInterval(() => {}, 1000));
      });
    `;
    const child = spawn(process.execPath, ["--input-type=module", "--eval", source, root, termination]);
    const closed = once(child, "close");
    t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
    if (termination !== "exit") {
      const ready = await Promise.race([once(child.stdout, "data"), closed]);
      assert.equal(String(ready[0]), "reserved");
      assert.equal((await stat(path.join(root, keyFile))).size, 0);
      child.kill(termination);
    }
    assert.deepEqual(await closed, [code, null]);
    await assert.rejects(stat(path.join(root, keyFile)), { code: "ENOENT" });
  });
}

test("keys create with --stdout writes only the raw key to a pipe", async (t) => {
  const api = await replay(t);
  const result = await run(api, "--stdout");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout === key);
  assert.ok(!result.stderr.includes(key));
  await assert.rejects(stat(path.join(api.root, keyFile)), { code: "ENOENT" });
});

test("keys create with --stdout refuses a terminal before contacting the server", async (t) => {
  const api = await replay(t);
  const command = [process.execPath, cli, ...api.args, "--stdout"];
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  const scriptArgs = process.platform === "darwin"
    ? ["-q", "/dev/null", ...command]
    : ["-q", "-e", "-c", command.map(quote).join(" "), "/dev/null"];
  const result = spawnSync("script", scriptArgs, { cwd: api.root, env: api.env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 5000 });
  if (result.error?.code === "ENOENT") return t.skip("script is unavailable");
  assert.ifError(result.error);
  assertNoKeyOutput(result);
  assert.ok(result.stdout.includes("--stdout requires a pipe or redirection."), result.stderr);
  assert.deepEqual(api.requests, []);
});
