import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(testDir, "../bin/benchrouter.mjs");
// Real server responses (see fixtures/hosted-evals/README.md).
const overview = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/overview.json"), "utf8"));
const results = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/results.json"), "utf8"));
const modelLowPass = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/model-low-pass.json"), "utf8"));
const resultsPrView = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/results-pr-view.json"), "utf8"));
const resultsGateReference = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/results-gate-reference.json"), "utf8"));
const resultsSearchRunning = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/results-search-running.json"), "utf8"));
const caseOutput = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/case-output-archived.json"), "utf8"));
const groups = JSON.parse(await readFile(path.join(testDir, "fixtures/routes/groups-list.json"), "utf8"));
const groupRequired = JSON.parse(await readFile(path.join(testDir, "fixtures/hosted-evals/draft-group-required.json"), "utf8"));
const token = ["--account-token", "br_ctrl_recorded_fixture"];
const currentId = "evv_0123456789abcdef0123456789abcdef";
const previousId = "evv_abcdef0123456789abcdef0123456789";
const newId = "evv_123456789abcdef0123456789abcdef0";
const cardHash = "sha256:6c1f0e1d9a7b";
const backgroundTesting = "After the first search, BenchRouter tests new models against this eval in the background and charges them to your balance.";
const draftResponse = {
  ok: true,
  draft_id: "evd_ticket_labels",
  card: { name: "Ticket labels" },
  card_hash: cardHash,
  estimate: { total_usd: 0.42 },
  card_text: [
    "Approve eval \"Ticket labels\"?",
    "Cases: 2. Scorer: json_structure@1 (sha256:aa).",
    "Judge: none. Incumbent: openai/gpt-5.4-mini.",
    "Estimate: Up to about $0.4200 for the first search (2 cases x 12 models)",
    backgroundTesting,
    `Draft evd_ticket_labels, card ${cardHash}.`
  ].join("\n"),
  replayed: false
};

test("evals overview and results print the hosted-eval reads (MCP-001, EVAL-016)", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/hosted-evals": overview,
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/results": results
  });
  const list = await runCli(["evals", "overview", "--api-url", replay.url, ...token]);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout, [
    "Account: patelnav (acct_patelnav)",
    "Routes:",
    "  pinned-smoke/br-b4-smoke  eval no_eval  serving google/gemini-2.5-flash-lite (no eval evidence)  saved $0.00  (Pinned, no eval)",
    "  timeywimey/voice-places   eval up_to_date  serving deepseek/deepseek-v4-flash  saved $0.04  (patelnav/timeywimey)",
    "Open drafts:",
    "  evd_fcba62966ce2409c90a4abc455ec0b9a  Smoke 608  new route  created 2026-10-24 12:51 EDT  card sha256:d7fae541efbad30267aa3f81a17d2c2a265a3eb4a38255492dcc9d4dbb5cc332",
    ""
  ].join("\n"));

  const human = await runCli(["evals", "results", "timeywimey/voice-places", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, [
    "timeywimey/voice-places · your eval, version 6ebfa4f47deae9c97cc02efb947875ee33875d50",
    "Search: Done: 5 of 4 eligible",
    "Recorded eval spend: $0.71",
    "Next:",
    "  2026-10-28 14:17 EDT  Background coverage checks one more challenger at the next batch.",
    "Serving: deepseek/deepseek-v4-flash. Original model: anthropic/claude-haiku-4.5.",
    "Best available: sao10k/l3-lunaris-8b",
    "Chain: sao10k/l3-lunaris-8b > mistralai/voxtral-small-24b-2507 > microsoft/phi-4 > meta-llama/llama-3.1-8b-instruct > openai/gpt-5.6-luna",
    "Models:",
    "  Model                             Quality       Cost         Speed       Result",
    "  sao10k/l3-lunaris-8b              10/10 passed  $0.0006/run  p95 1.3 s   eligible, rank 1 [previous]",
    "  mistralai/voxtral-small-24b-2507  10/10 passed  $0.0008/run  p95 1.3 s   eligible, rank 2",
    "  microsoft/phi-4                   10/10 passed  $0.0011/run  p95 1.9 s   eligible, rank 3",
    "  meta-llama/llama-3.1-8b-instruct  10/10 passed  $0.0014/run  p95 806 ms  eligible, rank 4",
    "  openai/gpt-6-luna                 10/10 passed  $0.0005/run  p95 21.5 s  too slow",
    "  openai/gpt-5.6-luna               10/10 passed  $0.0014/run  p95 3.4 s   baseline",
    "  deepseek/deepseek-v4-flash        10/10 passed  $0.0029/run  p95 4.5 s   too slow [serving]",
    "  anthropic/claude-haiku-4.5        10/10 passed  $0.0209/run  p95 3.1 s   too expensive [original model]",
    "1 model(s) not measured.",
    ""
  ].join("\n"));
  const json = await runCli(["evals", "results", "timeywimey/voice-places", "--api-url", replay.url, ...token, "--json"]);
  assert.deepEqual(JSON.parse(json.stdout), results);
  // The approval audit tells the CLI from the API by this header.
  assert.ok(replay.requests.every((request) => request.client === "cli" && request.authorization === "Bearer br_ctrl_recorded_fixture"));
});

test("evals results --pr reads that pull request's view and prints its quality tie", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/iphonesize%2Fcomparison-copy/results?view=pr-99": resultsPrView
  });
  const human = await runCli(["evals", "results", "iphonesize/comparison-copy", "--pr", "99", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  assert.equal(lines[1], "View: pr-99 (pull request preview)");
  assert.ok(lines.includes("Best available: google/gemma-4-31b-it"), human.stdout);
  assert.ok(lines.includes("Chain: google/gemma-4-31b-it > particle-ai/particle-1 > google/gemini-3.8-flash"), human.stdout);
  assert.ok(lines.includes(resultsPrView.quality_tie.message), human.stdout);
  assert.ok(lines.includes("Serving: inception/mercury-2.5. Original model: google/gemini-3.8-flash."), human.stdout);

  const json = await runCli(["evals", "results", "iphonesize/comparison-copy", "--pr", "99", "--api-url", replay.url, ...token, "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), resultsPrView);
  assert.deepEqual(replay.requests.map((request) => request.url), [
    "/v1/hosted-evals/iphonesize%2Fcomparison-copy/results?view=pr-99",
    "/v1/hosted-evals/iphonesize%2Fcomparison-copy/results?view=pr-99"
  ]);
});

// The reason texts are server #830's wording (POLICY); no live PR view with them is readable from our account.
test("evals results --pr lists why each unmeasured model has no result", async (t) => {
  const view = structuredClone(resultsPrView);
  const unmeasured = view.models.filter((model) => model.pass_rate === null);
  assert.ok(unmeasured.length >= 1);
  unmeasured[0].untested_reason = "Can't serve your request (response_format).";
  const replay = await startServer(t, { "GET /v1/hosted-evals/iphonesize%2Fcomparison-copy/results?view=pr-99": view });
  const human = await runCli(["evals", "results", "iphonesize/comparison-copy", "--pr", "99", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  const at = lines.indexOf(`${unmeasured.length} model(s) not measured.`);
  assert.notEqual(at, -1, human.stdout);
  assert.equal(lines[at + 1], `  ${unmeasured[0].model}: Can't serve your request (response_format).`);
  assert.equal(lines.filter((line) => line.includes("Can't serve")).length, 1);
});

// gate_reference comes from a live capture; results_state, eval and selection_rule are contract
// item 3, which the server sends after this capture, so the test adds them.
test("evals results labels quality, cost and speed, marks the current model and names each rejection", async (t) => {
  const recorded = resultsGateReference;
  const contract = {
    ...recorded,
    results_state: "interim",
    polling: true,
    eval: { cases: 10, scorer: "field_match@1", summary: "A case passes when `place` equals the expected value." },
    selection_rule: "The cheapest model that matches your current model's quality and stays within its latency limit ranks first."
  };
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/results": contract,
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/results?view=pr-1": { ...recorded, view_id: "pr-1" }
  });
  const human = await runCli(["evals", "results", "timeywimey/voice-places", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  assert.deepEqual(lines.slice(lines.indexOf("Next:") + 2, lines.indexOf("Next:") + 5), [
    "The search is still running. These are the results so far.",
    "Eval: 10 cases, scorer field_match@1. A case passes when `place` equals the expected value.",
    `How the best model is chosen: ${contract.selection_rule}`
  ]);
  assert.deepEqual(lines.slice(lines.indexOf("Models:") + 1), [
    "  Model                              Quality       Cost         Speed       Result",
    "  qwen/qwen4-35b-a3b:tee             10/10 passed  $0.0007/run  p95 3.0 s   eligible, rank 1 [serving]",
    "  mistralai/voxtral-small-24b-2507   10/10 passed  $0.0008/run  p95 1.5 s   eligible, rank 2 [previous]",
    "  deepseek/deepseek-v4.1-flash-1214  10/10 passed  $0.0010/run  p95 1.0 s   eligible, rank 3",
    "  microsoft/phi-4                    10/10 passed  $0.0011/run  p95 1.3 s   eligible, rank 4",
    "  openai/gpt-6-luna                  10/10 passed  $0.0005/run  p95 21.5 s  too slow",
    "  anthropic/claude-haiku-4.5         10/10 passed  $0.0209/run  p95 3.0 s   baseline [original model]",
    "  upstage/solar-mini-4-5             9/10 passed   $0.0002/run  p95 733 ms  below the baseline (the original model)",
    "1 model(s) not measured.",
    "  allenai/olmo-3-32b-think: No serving endpoint now.",
    ""
  ]);
  const json = await runCli(["evals", "results", "timeywimey/voice-places", "--api-url", replay.url, ...token, "--json"]);
  assert.deepEqual(JSON.parse(json.stdout), contract);

  // Today's server sends none of the contract fields: the CLI prints no line for them.
  const today = await runCli(["evals", "results", "timeywimey/voice-places", "--pr", "1", "--api-url", replay.url, ...token]);
  assert.equal(today.status, 0, today.stderr);
  assert.doesNotMatch(today.stdout, /still running\. These|^Eval:|How the best model/m);
});

// EVAL-004: a rejection names its limit only when gate_reference carries the server's effective
// limit. The recorded capture has no such fields, so this case adds them and one too_expensive model.
test("evals results names a rejection's limit when the server sends the effective limit", async (t) => {
  const recorded = resultsGateReference;
  const withLimits = {
    ...recorded,
    gate_reference: { ...recorded.gate_reference, effective_latency_limit_ms: 3281, effective_cost_limit_usd: 0.011 },
    models: recorded.models.map((model) => model.model === "microsoft/phi-4"
      ? { ...model, outcome: "too_expensive", eligible_rank: null, run_cost_usd: 0.013 }
      : model)
  };
  const replay = await startServer(t, { "GET /v1/hosted-evals/timeywimey%2Fvoice-places/results": withLimits });
  const human = await runCli(["evals", "results", "timeywimey/voice-places", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const rows = human.stdout.split("\n");
  assert.ok(rows.some((row) => row.startsWith("  openai/gpt-6-luna ") && row.endsWith("too slow: p95 21.5 s against a limit of 3.3 s")), human.stdout);
  assert.ok(rows.some((row) => row.startsWith("  microsoft/phi-4 ") && row.endsWith("too expensive: $0.0130/run against a limit of $0.0110/run")), human.stdout);
});

// EVAL-011: right after approval a coding agent reads a short page: that the search runs, the wait
// command, and counts instead of the catalog. --all lists the rest, grouped by the server's reason.
test("evals results stays short while the search runs and lists the rest with --all", async (t) => {
  const route = resultsSearchRunning.route_key;
  const replay = await startServer(t, {
    [`GET /v1/hosted-evals/${encodeURIComponent(route)}/results`]: resultsSearchRunning
  });
  const human = await runCli(["evals", "results", route, "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  assert.deepEqual(lines.slice(0, 3), [
    `${route} · ${resultsSearchRunning.label}`,
    "The search is running. No model is measured yet.",
    `Run next: npx --yes benchrouter@latest evals wait ${route} --timeout 45s`
  ]);
  // results_state says "final" while search_status says the search runs; the search status wins.
  assert.equal(resultsSearchRunning.results_state, "final");
  assert.deepEqual(lines.slice(lines.indexOf("Best available: none yet") + 1), [
    "5 model(s) not measured.",
    "6 queued.",
    "8 catalog models cannot run on this route. Run with --all to list them.",
    ""
  ]);

  const full = await runCli(["evals", "results", route, "--all", "--api-url", replay.url, ...token]);
  assert.equal(full.status, 0, full.stderr);
  const rest = full.stdout.split("\n");
  assert.equal(rest[rest.indexOf("Queued (6):") + 1], "  deepseek/deepseek-v4.1-flash-1017: Queued in the search: position 5; the search tests 4 new models per step.");
  const blocked = rest.slice(rest.indexOf("Cannot run on this route (8):") + 1, -1);
  assert.deepEqual(blocked.filter((line) => !line.startsWith("    ")), [
    "  above baseline eval-efficiency boundary (1):",
    "  readiness_gap:no_available_routing_target (2):",
    "  control_unsupported:response_format (2):",
    "  target_execution_mode_unsupported:batch (2):",
    "  reasoning_default_unverified (1):"
  ]);
  assert.equal(blocked.length, 13);
});

// EVAL-011: once a model is measured, the default page lists the next three queued models only.
test("evals results lists the next three queued models and counts the rest", async (t) => {
  const route = resultsSearchRunning.route_key;
  const [first, ...others] = resultsSearchRunning.models;
  const measured = {
    ...resultsSearchRunning,
    models: [{ ...first, pass_rate: 1, pass_count: 8, cases: 8, run_cost_usd: 0.0004, p95_latency_ms: 1200, outcome: "eligible", eligible_rank: 1 }, ...others]
  };
  const replay = await startServer(t, { [`GET /v1/hosted-evals/${encodeURIComponent(route)}/results`]: measured });
  const human = await runCli(["evals", "results", route, "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  assert.ok(lines.includes("The search is still running. These are the results so far."), human.stdout);
  assert.deepEqual(lines.slice(lines.indexOf("Queued next:")), [
    "Queued next:",
    "  deepseek/deepseek-v4.1-flash-1017: position 5",
    "  z-ai/glm-5.3-flash: position 6",
    "  qwen/qwen4-35b-a3b: position 7",
    "3 more queued.",
    "8 catalog models cannot run on this route. Run with --all to list them.",
    ""
  ]);
});

test("evals case-output prints the input, the expected answer and the scorer's reason beside the output", async (t) => {
  const run = "emrun_541d6bfe5b684ff6a1187503d7ed5347";
  const withCase = {
    ...caseOutput,
    case_input: { messages: [{ role: "user", content: "Add the cafe on Main St" }] },
    expected_output: { place: "Main St Cafe" },
    scorer_reason: "place: expected \"Main St Cafe\", got \"Main Street\"."
  };
  const replay = await startServer(t, {
    [`GET /v1/hosted-evals/timeywimey%2Fvoice-places/case-output?model_run_id=${run}&case_id=additive_preserves_existing`]: withCase
  });
  const output = await runCli(["evals", "case-output", "timeywimey/voice-places", "--run", run, "--case", "additive_preserves_existing", "--api-url", replay.url, ...token]);
  assert.equal(output.status, 0, output.stderr);
  const raw = caseOutput.raw_output.endsWith("\n") ? caseOutput.raw_output.slice(0, -1) : caseOutput.raw_output;
  assert.equal(output.stdout, [
    "Input:",
    JSON.stringify(withCase.case_input, null, 2),
    "",
    "Expected:",
    JSON.stringify(withCase.expected_output, null, 2),
    "",
    "Output:",
    raw,
    "",
    `Scorer: ${withCase.scorer_reason}`,
    ""
  ].join("\n"));
});

test("evals results and evals model refuse an answer for a different view than --pr asked for", async (t) => {
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/results?view=pr-5": { ...results, view_id: "production" },
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/models/bytedance-seed%2Fseed-2.0-mini?view=pr-5": { ...modelLowPass, view_id: "pr-6" }
  });
  const wrongResults = await runCli(["evals", "results", "timeywimey/voice-places", "--pr", "5", "--api-url", replay.url, ...token]);
  assert.equal(wrongResults.status, 1);
  assert.equal(wrongResults.stdout, "");
  assert.match(wrongResults.stderr, /Asked for evidence view pr-5, but the server answered production\./);
  const wrongModel = await runCli(["evals", "model", "timeywimey/voice-places", "bytedance-seed/seed-2.0-mini", "--pr", "5", "--api-url", replay.url, ...token, "--json"]);
  assert.equal(wrongModel.status, 1);
  assert.equal(wrongModel.stdout, "");
  assert.equal(JSON.parse(wrongModel.stderr).error.code, "view_mismatch");
});

test("evals model prints a model's failing cases and evals case-output prints an archived output as it is (MCP-001)", async (t) => {
  const run = "emrun_541d6bfe5b684ff6a1187503d7ed5347";
  const replay = await startServer(t, {
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/models/bytedance-seed%2Fseed-2.0-mini": modelLowPass,
    // The capture predates BenchRouter #775, which echoes the view read as view_id.
    "GET /v1/hosted-evals/timeywimey%2Fvoice-places/models/bytedance-seed%2Fseed-2.0-mini?view=pr-76": { ...modelLowPass, view_id: "pr-76" },
    [`GET /v1/hosted-evals/timeywimey%2Fvoice-places/case-output?model_run_id=${run}&case_id=additive_preserves_existing`]: caseOutput
  });
  const human = await runCli(["evals", "model", "timeywimey/voice-places", "bytedance-seed/seed-2.0-mini", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  const lines = human.stdout.split("\n");
  assert.deepEqual(lines.slice(0, 6), [
    "timeywimey/voice-places / bytedance-seed/seed-2.0-mini · your eval, version 6ebfa4f47deae9c97cc02efb947875ee33875d50",
    "Context: Production; role none",
    "Result: pass 0/10 (0.000)  cost $0.0038  p95 -",
    `Latest run: ${run} decided, 2026-08-05 17:37 EDT; 10 case(s)`,
    "Failing cases: 10",
    "  additive_preserves_existing      critical  assertion_failure: The case reported a failure. (output archived)"
  ]);
  assert.equal(lines[11], "  add_and_set_home_new_by_address            assertion_failure: The case reported a failure. (output archived)");
  assert.deepEqual(lines.slice(-4), [
    "Earlier runs: 1 (--json lists them)",
    `Full output of a case: npx --yes benchrouter@latest evals case-output timeywimey/voice-places --run ${run} --case <case-id>`,
    "Think this case is scored wrong? Fix the case or scorer in the repository's eval files and push.",
    ""
  ]);
  const preview = await runCli(["evals", "model", "timeywimey/voice-places", "bytedance-seed/seed-2.0-mini", "--pr", "76", "--api-url", replay.url, ...token, "--json"]);
  assert.deepEqual(JSON.parse(preview.stdout), { ...modelLowPass, view_id: "pr-76" });

  const output = await runCli(["evals", "case-output", "timeywimey/voice-places", "--run", run, "--case", "additive_preserves_existing", "--api-url", replay.url, ...token]);
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.stdout, `${caseOutput.raw_output}\n`);
  const missing = await runCli(["evals", "case-output", "timeywimey/voice-places", "--run", run, "--api-url", replay.url, ...token]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--run <model-run-id> and --case <case-id>/);
  assert.equal(replay.requests.length, 3);
});

test("evals draft sends the cases file and scorer file as the documented draft body", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-hosted-draft-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cases = '{"id":"t1","input":{"messages":[{"role":"user","content":"Printer is down"}]}}\n{"id":"t2","input":{"messages":[{"role":"user","content":"Refund"}]}}\n';
  const scorer = { builtin: "json_structure@1", params: { schema: { type: "object", required: ["label"] } } };
  await writeFile(path.join(dir, "cases.jsonl"), cases);
  await writeFile(path.join(dir, "scorer.json"), JSON.stringify(scorer));
  await writeFile(path.join(dir, "bad.json"), "[1]");
  const replay = await startServer(t, { "POST /v1/hosted-evals/drafts": draftResponse });

  const draft = await runCli([
    "evals", "draft", "--name", "Ticket labels", "--cases", path.join(dir, "cases.jsonl"), "--scorer", path.join(dir, "scorer.json"),
    "--original-model", "openai/gpt-5.4-mini", "--api-url", replay.url, ...token
  ]);
  assert.equal(draft.status, 0, draft.stderr);
  assert.equal(draft.stdout, `${draftResponse.card_text}\nApprove with: npx --yes benchrouter@latest evals approve evd_ticket_labels --card ${cardHash} --yes\n`);
  assert.deepEqual(replay.requests.map((request) => request.body), [
    { name: "Ticket labels", cases_jsonl: cases, scorer, judge_model: null, original_model: "openai/gpt-5.4-mini" }
  ]);

  const badScorer = await runCli(["evals", "draft", "--name", "x", "--cases", path.join(dir, "cases.jsonl"), "--scorer", path.join(dir, "bad.json"), "--api-url", replay.url, ...token]);
  assert.notEqual(badScorer.status, 0);
  assert.match(badScorer.stderr, /must hold a JSON object/);
  const missing = await runCli(["evals", "draft", "--name", "x", "--scorer", path.join(dir, "scorer.json"), "--api-url", replay.url, ...token]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Pass --name, --cases <cases.jsonl> and --scorer <scorer.json>/);
  assert.equal(replay.requests.length, 1);
});

test("groups list reads group IDs in text and replays the API body in JSON", async (t) => {
  const replay = await startServer(t, { "GET /v1/control/groups": groups });
  const args = ["groups", "list", "--api-url", replay.url, ...token];
  const human = await runCli(args);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, [
    "- Support (support, group_id prod_support)",
    "- Store (store, group_id prod_store) [GitHub: example/store]",
    ""
  ].join("\n"));
  const json = await runCli([...args, "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), groups);
  assert.deepEqual(replay.requests.map(({ method, url, authorization }) => ({ method, url, authorization })), [
    { method: "GET", url: "/v1/control/groups", authorization: "Bearer br_ctrl_recorded_fixture" },
    { method: "GET", url: "/v1/control/groups", authorization: "Bearer br_ctrl_recorded_fixture" }
  ]);
});

test("evals draft sends the chosen group and explains the recorded missing-group refusal", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "benchrouter-draft-group-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cases = '{"messages":[{"role":"user","content":"Classify this ticket"}],"reference_output":{"label":"billing"}}\n';
  const scorer = { builtin: "field_match@1", params: { fields: ["label"], expected: "reference" } };
  const casesPath = path.join(dir, "cases.jsonl");
  const scorerPath = path.join(dir, "scorer.json");
  await writeFile(casesPath, cases);
  await writeFile(scorerPath, JSON.stringify(scorer));
  const replay = await startServer(t, { "POST /v1/hosted-evals/drafts": groupRequired }, 400);
  const args = [
    "evals", "draft", "--name", "Ticket labels", "--cases", casesPath,
    "--scorer", scorerPath, "--api-url", replay.url, ...token
  ];
  const missing = await runCli([...args, "--json"]);
  assert.equal(missing.status, 1);
  const { error } = JSON.parse(missing.stderr);
  assert.equal(error.code, "group_required");
  assert.ok(error.message.includes(groupRequired.error.message));
  assert.match(error.message, /--group <name>.*--group-id <id>.*npx --yes benchrouter@latest groups list/);

  const human = await runCli(args);
  assert.equal(human.status, 1);
  assert.match(human.stderr, /--group <name>.*--group-id <id>.*npx --yes benchrouter@latest groups list/);

  // Use the recorded refusal to capture the outgoing bodies without creating drafts.
  await runCli([...args, "--group", "Support desk"]);
  await runCli([...args, "--group-id", "prod_support"]);
  await runCli([...args, "--route", "support/labels", "--parent-version", currentId]);
  const body = { name: "Ticket labels", cases_jsonl: cases, scorer, judge_model: null };
  assert.deepEqual(replay.requests.map((request) => request.body), [
    body,
    body,
    { ...body, group: { name: "Support desk" } },
    { ...body, group_id: "prod_support" },
    { ...body, route: "support/labels", parent_version: currentId }
  ]);

  const conflict = await runCli([...args, "--group", "Support", "--group-id", "prod_support"]);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /Choose either --group <name> or --group-id <id>/);
  for (const group of [["--group", "Support"], ["--group-id", "prod_support"]]) {
    const version = await runCli([...args, "--route", "support/labels", ...group]);
    assert.equal(version.status, 1);
    assert.match(version.stderr, /Omit --group and --group-id when using --route/);
  }
  assert.equal(replay.requests.length, 5);
});

test("evals draft and baseline set help explain the input contracts", async () => {
  const draft = await runCli(["evals", "draft", "--help"]);
  assert.equal(draft.status, 0, draft.stderr);
  for (const field of ["response_format", "reference_output", "scorer_metadata.expected", "json_structure@1", "field_match@1", "judge_compare@1", "--original-model"]) {
    assert.ok(draft.stdout.includes(field), `Missing ${field} from evals draft help`);
  }
  assert.match(draft.stdout, /json_exact@1\s+\{ expected, key_order\?, numbers\? \}/);
  assert.match(draft.stdout, /tool_call_match@1\s+\{ expected, fields\? \}/);
  assert.match(draft.stdout, /scorer_metadata\.expected_tool_calls/);
  const baseline = await runCli(["baseline", "set", "--help"]);
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.match(baseline.stdout, /routes catalog <route-key> --json and use\s+production_policy_evidence\.result_set_id for --result-set/);
  assert.match(baseline.stdout, /frontier command is for repository routes only/);
});

test("baseline set sends reasoning_profile only when given and prints the measurement message", async (t) => {
  const path = "POST /v1/dashboard/routes/app/chat/result-sets/ers_1/set-baseline";
  const set = { ok: true, already_baseline: false, route_key: "app/chat", result_set_id: "ers_1", baseline_model: "vendor/model-a", previous_model: "vendor/model-b" };
  const queued = {
    ok: true,
    outcome: "baseline_measurement_queued",
    message: "BenchRouter is measuring vendor/model-a (effort:low@2); the baseline switches when it finishes.",
    route_key: "app/chat",
    requested_baseline_model: "vendor/model-a",
    requested_reasoning_profile: "effort:low@2",
    result_set_id: "ers_1",
    model_run_id: "mr_1",
    baseline_model: "vendor/model-b",
    best_model: "vendor/model-a"
  };
  const pending = {
    ...queued,
    outcome: "baseline_measurement_pending",
    message: "vendor/model-a (effort:low@2) has no result in this result set. BenchRouter measures it in one new run when this route's open search closes; the baseline switches when that run finishes.",
    result_set_id: null,
    model_run_id: null
  };
  const plain = await startServer(t, { [path]: set });
  const base = ["baseline", "set", "app/chat", "--result-set", "ers_1", "--model", "vendor/model-a", "--yes", ...token];
  const without = await runCli([...base, "--api-url", plain.url]);
  assert.equal(without.status, 0, without.stderr);
  assert.deepEqual(plain.requests.map((r) => r.body), [{ model: "vendor/model-a" }]);
  assert.match(without.stdout, /baseline set to vendor\/model-a/);

  for (const answer of [queued, pending]) {
    const measuring = await startServer(t, { [path]: answer }, 202);
    const withProfile = await runCli([...base, "--reasoning-profile", "effort:low@2", "--api-url", measuring.url]);
    assert.equal(withProfile.status, 0, withProfile.stderr);
    assert.deepEqual(measuring.requests.map((r) => r.body), [{ model: "vendor/model-a", reasoning_profile: "effort:low@2" }]);
    // ROUTE-005: the server's words as sent, then how long the pick holds on a repository route.
    assert.equal(withProfile.stdout, `${answer.message}\nOn a repository route, this pick holds until a commit changes baseline.model or baseline.reasoning in .benchrouter/benchrouter.yml.\n`);
    assert.ok(!withProfile.stdout.includes("will measure"));
  }
});

test("baseline set refuses a malformed --reasoning-profile before any request", async (t) => {
  const replay = await startServer(t, {});
  const base = ["baseline", "set", "app/chat", "--result-set", "ers_1", "--model", "vendor/model-a", "--yes", "--api-url", replay.url, ...token];
  for (const bad of ["effort:low", "effort:low@", "@2", "effort:low@02", "effort:low@-1", "effort:low@1.5", "ef fort@2", "a@b@2"]) {
    const result = await runCli([...base, "--reasoning-profile", bad]);
    assert.equal(result.status, 1, `${bad}: ${result.stderr}`);
    assert.match(result.stderr, /--reasoning-profile must be <key>@<revision>, for example effort:low@2\./);
  }
  assert.equal((await runCli([...base, "--reasoning-profile", "effort:low@0"])).stderr.includes("must be <key>@"), false);
  assert.equal(replay.requests.length, 1);
});

test("evals approve needs --yes in JSON mode, then posts the card hash for the draft", async (t) => {
  const approved = { ok: true, version_id: currentId, route_key: "ticket-labels/main", result_set_id: "erset_1", replayed: false };
  const replay = await startServer(t, { "POST /v1/hosted-evals/drafts/evd_ticket_labels/approve": approved });
  const args = ["evals", "approve", "evd_ticket_labels", "--card", cardHash, "--api-url", replay.url, ...token];
  const plan = `Plan: Approve hosted eval: draft=evd_ticket_labels; ${backgroundTesting}`;
  const prompt = await runCli(args);
  assert.equal(prompt.stdout, `${plan}\n`);

  const refused = await runCli([...args, "--json"]);
  assert.notEqual(refused.status, 0);
  assert.ok(JSON.parse(refused.stderr).error.message.startsWith(`${plan} Nothing was changed.`));
  assert.match(refused.stderr, /rerun with --yes to confirm/);
  assert.equal(replay.requests.length, 0);

  const human = await runCli([...args, "--yes"]);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, [
    `Approved version ${currentId} for ticket-labels/main.`,
    "The search started (result set erset_1).",
    "Next:",
    "  npx --yes benchrouter@latest evals wait ticket-labels/main --timeout 45s",
    "  npx --yes benchrouter@latest evals results ticket-labels/main",
    ""
  ].join("\n"));
  assert.deepEqual(replay.requests.map((request) => request.body), [{ card_hash: cardHash }]);
});

// EVAL-016: approval with no result set never prints "null"; the route's status says why. The
// search status follows the server's EvalSearchStatus; group_id is contract item 2.
test("evals approve says why the search did not start and prints the group ID", async (t) => {
  const approved = { ok: true, version_id: currentId, route_key: "ticket-labels/main", result_set_id: null, replayed: false, group_id: "prod_ticket_labels" };
  const status = {
    ok: true, route_key: "ticket-labels/main", label: "your eval",
    search_status: {
      state: "waiting", eligible: { count: 0, target: 4 }, waiting: { reason: "billing_required", until: null },
      result_set: { id: null, decided_result_set_id: null, stop_reason: null, held_models: 0, reused_models: 0, measured_models: 0, executable_replay: null },
      models: [], next: [], summary: "Waiting (billing required): 0 of 4 eligible"
    }
  };
  const replay = await startServer(t, {
    "POST /v1/hosted-evals/drafts/evd_ticket_labels/approve": approved,
    "GET /v1/hosted-evals/ticket-labels%2Fmain/status": status
  });
  const human = await runCli(["evals", "approve", "evd_ticket_labels", "--card", cardHash, "--yes", "--api-url", replay.url, ...token]);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, [
    `Approved version ${currentId} for ticket-labels/main.`,
    "Group ID: prod_ticket_labels. When the user switches the app to this route, create its API key with: npx --yes benchrouter@latest keys create --group-id prod_ticket_labels",
    "The search did not start yet: Waiting (billing required): 0 of 4 eligible",
    "Next:",
    "  npx --yes benchrouter@latest evals wait ticket-labels/main --timeout 45s",
    "  npx --yes benchrouter@latest evals results ticket-labels/main",
    ""
  ].join("\n"));
  assert.doesNotMatch(human.stdout, /null/);
});

test("evals approve prints the scheduled time only when there is no search summary", async (t) => {
  const waiting = { reason: "scheduled_batch", until: "2026-12-19T19:20:00Z" };
  const summary = "Waiting (scheduled batch, resumes in 4 min): 0 of 4 eligible";
  const status = { search_status: { waiting, summary } };
  const replay = await startServer(t, {
    "POST /v1/hosted-evals/drafts/evd_ticket_labels/approve": {
      ok: true, version_id: currentId, route_key: "ticket-labels/main", result_set_id: null
    },
    "GET /v1/hosted-evals/ticket-labels%2Fmain/status": status
  });
  const approve = () => runCli(["evals", "approve", "evd_ticket_labels", "--card", cardHash, "--yes", "--api-url", replay.url, ...token]);
  const human = await approve();
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout.split("\n")[1], `The search did not start yet: ${summary}`);

  delete status.search_status.summary;
  const fallback = await approve();
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(fallback.stdout.split("\n")[1], "The search did not start yet: scheduled_batch until 2026-12-19 14:20 EST");
});

async function startServer(t, responses, status = 200) {
  const requests = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization ?? null,
        client: request.headers["x-benchrouter-client"] ?? null,
        body: text ? JSON.parse(text) : null
      });
      const body = responses[`${request.method} ${request.url}`];
      if (body === null) {
        response.writeHead(status);
        return response.end();
      }
      response.writeHead(body ? status : 404, { "content-type": "application/json" });
      response.end(JSON.stringify(body ?? { error: { message: `no fixture for ${request.method} ${request.url}`, code: "not_found" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

function runCli(argv) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...argv], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

// Version endpoints follow the deployed hosted-eval contract.
const versionsPath = "GET /v1/hosted-evals/support%2Ftriage/versions";
const version = {
  version_id: currentId, parent_version_id: previousId, is_current: true,
  created_at: "2026-12-18T00:00:00.000Z", created_via: "cli", content_hash: "sha256:abc",
  case_count: 2, template_slug: null, name: "Ticket triage", original_model: "openai/gpt-5.4-mini",
  scorer: { builtin: "field_match@1", params: { field: "label" } }, judge_model: null
};
const pulled = {
  ok: true, route_key: "support/triage", ...version,
  cases: [
    { id: "one", messages: [{ role: "user", content: "Refund" }] },
    { id: "two", messages: [{ role: "user", content: "Login" }], request: { topic: "access" } }
  ]
};
const editable = {
  route: pulled.route_key, parent_version: version.version_id, name: version.name,
  original_model: version.original_model, scorer: version.scorer, judge_model: null, cases: pulled.cases
};

async function evalReplay(t, responses, status) {
  const replay = await startServer(t, responses, status);
  const dir = await mkdtemp(path.join(os.tmpdir(), "hosted-eval-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = (...args) => runCli(["evals", ...args, "--api-url", replay.url, ...token]);
  return { run, requests: replay.requests, dir, file: path.join(dir, "draft file.json") };
}

test("versions encodes pagination, aligns history and preserves raw JSON", async (t) => {
  const page = {
    ok: true, route_key: pulled.route_key, source: "hosted", current_version_id: version.version_id,
    has_more: true, next_cursor: "next page&more",
    versions: [
      version,
      {
        ...version, version_id: previousId, parent_version_id: null, is_current: false, case_count: 1,
        name: "", original_model: "", scorer: { builtin: "", params: {} }, judge_model: null, unreadable: true
      }
    ]
  };
  const { run } = await evalReplay(t, { [versionsPath + "?limit=2&cursor=a%2Fb%2B%3D"]: page });
  const args = ["versions", pulled.route_key, "--limit", "2", "--cursor", "a/b+="];
  const human = await run(...args);
  assert.equal(human.status, 0, human.stderr);
  const [header, first, second, more] = human.stdout.split("\n");
  assert.equal(header, `support/triage · hosted eval; current ${currentId}`);
  assert.ok(first.includes(currentId));
  assert.match(first, /\[current\]\s+2 cases\s+field_match@1\s+judge none\s+original model openai\/gpt-5\.4-mini\s+2026-12-17 19:00 EST\s+via cli/);
  assert.ok(second.includes(previousId));
  assert.match(second, /1 case\s+unreadable\s+judge -\s+original model -/);
  assert.equal(second.indexOf("via"), first.indexOf("via"));
  assert.equal(more, "More: npx --yes benchrouter@latest evals versions support/triage --limit 2 --cursor 'next page&more'");
  assert.deepEqual(JSON.parse((await run(...args, "--json")).stdout), page);
});

test("versions distinguishes non-hosted routes from empty hosted history", async (t) => {
  for (const source of ["repo", "pinned", "databricks", "hosted"]) {
    const { run } = await evalReplay(t, {
      [versionsPath]: { ok: true, route_key: pulled.route_key, source, versions: [], current_version_id: null, has_more: false, next_cursor: null }
    });
    assert.equal((await run("versions", pulled.route_key)).stdout.trim(), source === "hosted"
      ? "support/triage · hosted eval (no approved versions)."
      : `support/triage (${source} route): no hosted eval versions.`);
  }
});

test("invalid history and pull arguments fail before any request", async (t) => {
  const { run, requests } = await evalReplay(t, {});
  for (const [sub, options] of [["versions", ["limit", "cursor"]], ["pull", ["version", "out"]]]) {
    for (const args of [
      [], ["route", "extra"], ["route", "--unknown"],
      ...options.flatMap((key) => {
        const value = { limit: "2", version: "current", cursor: "c", out: "file" }[key];
        return [["route", `--${key}=`], ["route", `--${key}`, value, `--${key}`, value]];
      }),
      ...(sub === "versions"
        ? ["0", "101", "1.5", "0x10", "1e1", "-1"].map((v) => ["route", "--limit", v])
        : ["latest", "evv_", "evv_a/b", "evv_bad", "evv_" + "a".repeat(33),
           "evv_" + "A".repeat(32), "evv_" + "g".repeat(32)].map((v) => ["route", "--version", v]))
    ]) {
      assert.equal((await run(sub, ...args)).status, 1, args.join(" "));
    }
  }
  assert.deepEqual(requests, []);
});

test("pull writes clean draft JSON, accepts explicit versions and reports file status", async (t) => {
  const { run, file, dir } = await evalReplay(t, {
    [versionsPath + "/current"]: pulled,
    [versionsPath + "/" + previousId]: { ...pulled, version_id: previousId, is_current: false }
  });
  const args = ["pull", pulled.route_key];
  assert.equal((await run(...args)).stdout, JSON.stringify(editable, null, 2) + "\n");
  const receipt = await run(...args, "--version", previousId, "--out", file, "--json");
  assert.deepEqual(JSON.parse(receipt.stdout), {
    ok: true, out: file, route_key: pulled.route_key, version_id: previousId, case_count: 2, is_current: false
  });
  assert.deepEqual(JSON.parse(await readFile(file)), { ...editable, parent_version: previousId });
  const failed = await run(...args, "--out", dir, "--json");
  assert.equal(JSON.parse(failed.stderr).error.code, "file_unwritable");
});

test("pull preserves hosted version API errors", async (t) => {
  for (const code of ["not_hosted_eval", "version_not_found"]) {
    const { run } = await evalReplay(t, { [versionsPath + "/current"]: { error: { code, message: code } } }, 404);
    const result = await run("pull", pulled.route_key, "--json");
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).error.code, code);
  }
});

test("pull, edit, draft and approve use the pulled ID and only writable fields", async (t) => {
  const { run, file, requests } = await evalReplay(t, {
    [versionsPath + "/current"]: pulled,
    "POST /v1/hosted-evals/drafts": draftResponse,
    "POST /v1/hosted-evals/drafts/evd_ticket_labels/approve": {
      ok: true, version_id: newId, route_key: pulled.route_key, result_set_id: "erset_1"
    }
  });
  const result = await run("pull", pulled.route_key, "--out", file);
  assert.equal(result.stdout, `Wrote 2 cases (${currentId}) to ${file}. Edit it and run: npx --yes benchrouter@latest evals draft --from '${file}'\n`);
  const text = await readFile(file, "utf8");
  assert.equal(text, JSON.stringify(editable, null, 2) + "\n");
  const draft = JSON.parse(text);
  draft.name = "Edited";
  await writeFile(file, JSON.stringify(draft));
  const card = JSON.parse((await run("draft", "--from", file, "--json")).stdout);
  const approved = await run("approve", card.draft_id, "--card", card.card_hash, "--yes");
  assert.equal(approved.status, 0, approved.stderr);
  assert.deepEqual(requests.slice(1).map((r) => r.body), [{ ...editable, name: "Edited" }, { card_hash: cardHash }]);

  const raw = await run("pull", pulled.route_key, "--json");
  assert.deepEqual(JSON.parse(raw.stdout), pulled);
  await writeFile(file, raw.stdout);
  assert.equal((await run("draft", "--from", file)).status, 0);
  assert.deepEqual(requests.at(-1).body, editable);
});

test("draft overrides replace cases and scorer, support judge alias and switch groups", async (t) => {
  const { run, file, requests, dir } = await evalReplay(t, { "POST /v1/hosted-evals/drafts": draftResponse });
  const scorer = { builtin: "json_structure@1" };
  const cases = JSON.stringify(pulled.cases[0]) + "\n";
  const scorerPath = path.join(dir, "scorer.json");
  const casesPath = path.join(dir, "cases.jsonl");
  await writeFile(scorerPath, JSON.stringify(scorer));
  await writeFile(casesPath, cases);
  const draft = (...args) => run("draft", "--from", file, ...args);
  await writeFile(file, JSON.stringify({ ...editable, cases_jsonl: "ignored", request_id: "old" }));
  const result = await draft("--name", "New", "--cases", casesPath, "--scorer", scorerPath,
    "--judge-model", "vendor/new", "--parent-version", previousId, "--route", "other/route",
    "--original-model", "vendor/base", "--request-id", "new");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(requests[0].body, {
    name: "New", cases_jsonl: cases, scorer, judge_model: "vendor/new", parent_version: previousId,
    route: "other/route", original_model: "vendor/base", request_id: "new"
  });
  const base = { name: "New", scorer, cases_jsonl: cases, request_id: "r" };
  await writeFile(file, JSON.stringify({ ...base, judge: "vendor/judge", group: { name: "Support" } }));
  await draft();
  await draft("--group-id", "g1");
  assert.deepEqual(requests[1].body, { ...base, judge_model: "vendor/judge", group: { name: "Support" } });
  assert.deepEqual(requests[2].body, { ...base, judge_model: "vendor/judge", group_id: "g1" });
});

test("draft rejects unreadable, malformed and conflicting files locally", async (t) => {
  const { run, file, requests } = await evalReplay(t, {});
  const draft = (...args) => run("draft", "--from", file, "--json", ...args);
  assert.equal(JSON.parse((await draft()).stderr).error.code, "file_unreadable");
  for (const input of ["{", "[]", ...[
    { cases_jsonl: "" }, { scorer: [] }, { cases: {} }, { cases: undefined, cases_jsonl: [] }
  ].map((fields) => JSON.stringify({ ...editable, ...fields }))]) {
    await writeFile(file, input);
    assert.equal(JSON.parse((await draft()).stderr).error.code, "invalid_draft_file");
  }
  await writeFile(file, JSON.stringify(editable));
  for (const flag of ["--group", "--group-id"]) {
    assert.match((await draft(flag, "g")).stderr, /Omit --group and --group-id/);
  }
  assert.deepEqual(requests, []);
});

test("pull rejects incomplete versions before writing a file or printing a draft", async (t) => {
  const responses = {};
  const { run, file } = await evalReplay(t, responses);
  const sentinel = "existing local edits\n";
  await writeFile(file, sentinel);
  for (const body of [null, {}, ...[
    { cases: null }, { route_key: " " }, { version_id: "" }, { name: null }, { original_model: 1 },
    { scorer: [] }, { scorer: { builtin: 1, params: {} } }, { scorer: { builtin: "x", params: [] } },
    { judge_model: undefined }, { judge_model: false }, { is_current: "false" },
    { case_count: 2, cases: [null] }, { case_count: 1, cases: [null] },
    { case_count: 2, cases: [{ id: "only" }] }, { case_count: 0, cases: [] }
  ].map((fields) => ({ ...pulled, ...fields }))]) {
    responses[versionsPath + "/current"] = body;
    const result = await run("pull", pulled.route_key, "--out", file, "--json");
    assert.equal(result.status, 1, result.stderr);
    assert.equal(JSON.parse(result.stderr).error.code, "invalid_response");
    assert.equal(result.stdout, "");
    assert.equal(await readFile(file, "utf8"), sentinel);
  }
  const human = await run("pull", pulled.route_key);
  assert.equal(human.status, 1);
  assert.equal(human.stdout, "");
  assert.match(human.stderr, /invalid version data/);
});

test("versions rejects invalid envelopes and rows before rendering", async (t) => {
  const responses = {};
  const { run } = await evalReplay(t, responses);
  const page = {
    route_key: pulled.route_key, source: "hosted", versions: [version],
    current_version_id: currentId, has_more: false, next_cursor: null
  };
  const invalidRows = [
    null, [], {}, { ...version, version_id: 2 }, { ...version, case_count: 1.5 },
    { ...version, case_count: "1" }, { ...version, is_current: "false" },
    { ...version, created_via: undefined }, { ...version, created_via: "" },
    { ...version, created_at: null }, { ...version, unreadable: false },
    { ...version, scorer: null }, { ...version, scorer: { builtin: 1 } },
    { ...version, original_model: null }, { ...version, judge_model: false }
  ];
  for (const body of [
    {}, { ...page, route_key: null }, { ...page, source: 0 }, { ...page, versions: {} },
    { ...page, has_more: true, next_cursor: null }, { ...page, has_more: true, next_cursor: "" },
    { ...page, next_cursor: "unexpected" }, { ...page, current_version_id: 1 },
    ...invalidRows.map((row) => ({ ...page, versions: [version, row] }))
  ]) {
    responses[versionsPath] = body;
    const result = await run("versions", pulled.route_key, "--json");
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).error.code, "invalid_response");
    assert.equal(result.stdout, "");
  }
  const human = await run("versions", pulled.route_key);
  assert.equal(human.status, 1);
  assert.match(human.stderr, /invalid version data/);
  assert.equal(human.stdout, "");
});

test("historical pull records its ID and directs the next draft to use the current parent", async (t) => {
  const { run, file, requests } = await evalReplay(t, {
    [versionsPath + "/" + previousId]: { ...pulled, version_id: previousId, parent_version_id: null, is_current: false },
    "POST /v1/hosted-evals/drafts": draftResponse
  });
  const result = await run("pull", pulled.route_key, "--version", previousId, "--out", file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `Wrote 2 cases (${previousId}, historical) to ${file}. Edit it and run: npx --yes benchrouter@latest evals draft --from '${file}' --parent-version <current-version-id>\n`);
  assert.equal(JSON.parse(await readFile(file)).parent_version, previousId);
  const draft = await run("draft", "--from", file, "--parent-version", currentId);
  assert.equal(draft.status, 0, draft.stderr);
  assert.deepEqual(requests[1].body, { ...editable, parent_version: currentId });
});

test("an explicit judge model resolves conflicting fields in a draft file", async (t) => {
  const { run, file, requests } = await evalReplay(t, { "POST /v1/hosted-evals/drafts": draftResponse });
  await writeFile(file, JSON.stringify({ ...editable, judge: "vendor/legacy" }));
  const args = ["draft", "--from", file, "--json"];
  const rejected = await run(...args);
  assert.equal(rejected.status, 1);
  assert.equal(JSON.parse(rejected.stderr).error.code, "invalid_draft_file");
  assert.equal(requests.length, 0);
  const accepted = await run(...args, "--judge-model", "vendor/override");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.deepEqual(requests[0].body, { ...editable, judge_model: "vendor/override" });
});
