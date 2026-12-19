import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { replay, runDatabricksCli as runCli, noSecrets } from './helpers/databricks-replay.mjs';
import { validateDatabricksRead } from '../src/databricks-contract.mjs';
import { localMinute } from '../src/render.mjs';

const fixtureDir = new URL('./fixtures/databricks/', import.meta.url);
const fixture = async (name) => JSON.parse(await readFile(new URL(name, fixtureDir), 'utf8'));
const states = ['connecting', 'verified', 'agent_silent', 'disconnecting', 'disconnected', 'archived'];
const reads = Object.fromEntries(await Promise.all(states.map(async (s) => [s, await fixture(`binding-${s}.json`)])));
const [me, metadata, run] = await Promise.all(['me.json', 'databricks-config.json', 'p2-run.json'].map(fixture));
const m2mMe = await fixture('me-m2m.json');
// Recorded GET /api/2.0/permissions/jobs/:id from the test workspace (agent SP owns the job).
const jobPermissions = await fixture('permissions-jobs-get.json');
const deletedJob = await fixture('job-deleted.json');
const manifest = await readFile(new URL('eval-manifest.yml', fixtureDir), 'utf8');
const host = 'https://fixture.cloud.databricks.com';
const base = '/v1/databricks/bindings';
const bindingPath = `${base}/dbxb_recorded`;
const uc = '/api/2.1/unity-catalog';
const scim = '/api/2.0/preview/scim/v2';
const call = (method, path, body = {}, status = 200, check) => ({ method, path, body, status, check });
const list = (bindings = [reads.verified.binding]) => call('GET', base, { bindings });
const read = (detail = reads.verified) => call('GET', bindingPath, detail);
const jobAcl = () => call('GET', `/api/2.0/permissions/jobs/${reads.verified.binding.agent_job_id}`, structuredClone(jobPermissions));
const admin = (nonAdmin = false) => call('GET', `${scim}/Me`, nonAdmin ? { ...me, groups: [] } : me);
const missing = (path) => call('GET', path, { error_code: 'RESOURCE_DOES_NOT_EXIST' }, 404);
const checkBody = (value) => (r) => assert.deepEqual(r.body, value);
const key = (step) => ({ kind: step.kind, id: step.id });

function normalDisconnect() {
  const detail = structuredClone(reads.disconnected);
  detail.binding.closed_reason = null;
  for (const step of detail.cleanup_pending) step.reason = 'binding_disconnected';
  return detail;
}

function assertFacts(text, value) {
  if (value && typeof value === 'object') for (const v of Object.values(value)) assertFacts(text, v);
  // A timestamp prints in local time in text output and as sent in JSON.
  else if (value !== null) assert.ok(text.includes(String(value)) || (typeof value === 'string' && value[10] === 'T' && text.includes(localMinute(value))), `missing fact: ${value}`);
}
function assertIndented(text, value, indent = '    ') {
  if (value !== null) assert.ok(text.includes(`\n${value.split('\n').map((line) => `${indent}${line}`).join('\n')}\n`));
}
for (const state of states) test(`status ${state}: text and JSON show all binding facts (AUTH-006 / DATA-001)`, { timeout: 4900 }, async (t) => {
  const detail = reads[state];
  const server = await replay(t, [list([detail.binding]), read(detail), list([detail.binding]), read(detail)]);
  const json = await runCli(server, ['status', '--host', host, '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  const human = await runCli(server, ['status', '--host', host], { BR_FIXTURE_AUTH: 'child-error' });
  for (const r of [json, human]) { assert.equal(r.status, 0, r.stderr); noSecrets(r); }
  assert.deepEqual(JSON.parse(json.stdout), { bindings: [detail] });
  assertFacts(human.stdout, detail);
  for (const label of ['Last check-in:', 'Agent SP application id:', 'Catalog/schema:', 'Results group:', 'Setup items', 'Exposures', 'Evals', 'Leftovers']) assert.ok(human.stdout.includes(label));
  for (const id of [detail.binding.agent_job_id, detail.binding.eval_job_id]) assert.ok(human.stdout.includes(`${host}/jobs/${id}`));
  for (const step of detail.cleanup_pending) {
    assertIndented(human.stdout, step.instruction);
    assertIndented(human.stdout, step.command);
  }
  for (const e of detail.evals) for (const grant of e.grant_needed?.grants ?? []) {
    assertIndented(human.stdout, grant.fix, '      ');
    assertIndented(human.stdout, grant.command, '      ');
  }
  server.assertDone();
});

test('status parses and renders binding_disconnected leftovers including the current account-admin SP', { timeout: 4900 }, async (t) => {
  const detail = normalDisconnect();
  const server = await replay(t, [list([detail.binding]), read(detail), list([detail.binding]), read(detail)]);
  const json = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  const human = await runCli(server, ['status'], { BR_FIXTURE_AUTH: 'child-error' });
  for (const result of [json, human]) assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(json.stdout), { bindings: [detail] });
  for (const step of detail.cleanup_pending) {
    assert.ok(human.stdout.includes(`  ${step.kind}: ${step.id}\n    Binding ${step.binding_id}; actor ${step.actor}; reason binding_disconnected\n`));
    assertIndented(human.stdout, step.instruction);
    assertIndented(human.stdout, step.command);
  }
  server.assertDone();
});

test('status indents every server instruction and command line without changing its text', { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.disconnected);
  const step = detail.cleanup_pending[0];
  const grant = detail.evals[0].grant_needed.grants[0];
  for (const [item, fields] of [[step, ['instruction', 'command']], [grant, ['fix', 'command']]]) {
    for (const field of fields) item[field] = `${item[field]}\n  ${item[field]}  `;
  }
  const server = await replay(t, [list([detail.binding]), read(detail)]);
  const result = await runCli(server, ['status'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  for (const field of ['instruction', 'command']) assertIndented(result.stdout, step[field]);
  for (const field of ['fix', 'command']) assertIndented(result.stdout, grant[field], '      ');
  server.assertDone();
});

test('status filters hosts without a workspace login', { timeout: 4900 }, async (t) => {
  const another = { ...reads.verified.binding, id: 'dbxb_other', host: 'other.cloud.databricks.com' };
  const server = await replay(t, [list([another, reads.verified.binding]), read()]);
  const result = await runCli(server, ['status', '--host', host, '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.authCalls.map((args) => args.slice(0, 2)), [['auth', 'describe']]);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [reads.verified] });
  noSecrets(result);
  server.assertDone();
});

test('status prints shared host leftovers once after both bindings, keyed by binding, kind and id', { timeout: 4900 }, async (t) => {
  const first = reads.archived;
  const job = first.cleanup_pending.find((step) => step.kind === 'job');
  const scope = first.cleanup_pending.find((step) => step.kind === 'secret_scope');
  const second = { ...first, binding: { ...first.binding, id: 'dbxb_other' }, cleanup_pending: [
    ...first.cleanup_pending,
    { ...job, binding_id: 'dbxb_other' },
    { ...scope, id: job.id, command: null }
  ] };
  const details = [first, second];
  const server = await replay(t, [list(details.map((d) => d.binding)), ...details.map((d) => call('GET', `${base}/${d.binding.id}`, d))]);
  const result = await runCli(server, ['status'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  const heading = `Leftovers on ${first.binding.host}\n`;
  assert.equal(result.stdout.split(heading).length - 1, 1);
  const [bindings, leftovers] = result.stdout.split(heading);
  for (const d of details) assert.ok(bindings.includes(`  Binding: ${d.binding.id};`));
  for (const label of ['Setup items', 'Exposures', 'Evals', 'Routes', 'Setup failure', 'Disconnect failure']) {
    assert.equal(bindings.split(`\n${label}\n`).length - 1, 2);
  }
  assert.ok(!bindings.includes(`  ${job.kind}: ${job.id}\n`));
  for (const step of second.cleanup_pending) {
    const entry = `  ${step.kind}: ${step.id}\n    Binding ${step.binding_id}; actor ${step.actor}; reason ${step.reason}\n`;
    assert.equal(leftovers.split(entry).length - 1, 1, entry);
    assertIndented(result.stdout, step.instruction);
    assertIndented(result.stdout, step.command);
  }
  server.assertDone();
});

test('status groups interleaved hosts and prints a separate leftovers heading for each', { timeout: 4900 }, async (t) => {
  const first = reads.archived;
  const other = { ...first, binding: { ...first.binding, id: 'dbxb_other_host', host: 'other.cloud.databricks.com' } };
  const last = { ...first, binding: { ...first.binding, id: 'dbxb_same_host' } };
  const details = [first, other, last];
  const server = await replay(t, [list(details.map((d) => d.binding)), ...details.map((d) => call('GET', `${base}/${d.binding.id}`, d))]);
  const result = await runCli(server, ['status'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split('Leftovers on ').length - 1, 2);
  const firstHeading = result.stdout.indexOf(`Leftovers on ${first.binding.host}\n`);
  const otherBinding = result.stdout.indexOf(`  Binding: ${other.binding.id};`);
  const otherHeading = result.stdout.indexOf(`Leftovers on ${other.binding.host}\n`);
  assert.ok(result.stdout.indexOf(`  Binding: ${last.binding.id};`) < firstHeading);
  assert.ok(firstHeading < otherBinding && otherBinding < otherHeading);
  for (const section of [result.stdout.slice(firstHeading, otherBinding), result.stdout.slice(otherHeading)]) {
    for (const step of first.cleanup_pending) assert.equal(section.split(`  ${step.kind}: ${step.id}\n`).length - 1, 1);
  }
  server.assertDone();
});

test('status JSON preserves binding order and repeated host leftovers in server reads', { timeout: 4900 }, async (t) => {
  const first = reads.archived;
  const details = [
    first,
    { ...first, binding: { ...first.binding, id: 'dbxb_other_host', host: 'other.cloud.databricks.com' } },
    { ...first, binding: { ...first.binding, id: 'dbxb_same_host' } }
  ];
  const server = await replay(t, [list(details.map((d) => d.binding)), ...details.map((d) => call('GET', `${base}/${d.binding.id}`, d))]);
  const result = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: details });
  server.assertDone();
});

for (const all of [false, true]) for (const json of [false, true]) test(`status selects open and closed-with-leftovers bindings (${all ? '--all' : 'default'}, ${json ? 'JSON' : 'text'})`, { timeout: 4900 }, async (t) => {
  const details = [
    { ...reads.verified, binding: { ...reads.verified.binding, id: 'dbxb_open' }, cleanup_pending: [] },
    { ...reads.archived, binding: { ...reads.archived.binding, id: 'dbxb_leftovers' } },
    { ...reads.archived, binding: { ...reads.archived.binding, id: 'dbxb_archived_clean' }, cleanup_pending: [] },
    { ...reads.disconnected, binding: { ...reads.disconnected.binding, id: 'dbxb_disconnected_clean' }, cleanup_pending: [] }
  ];
  const server = await replay(t, [list(details.map((d) => d.binding)), ...details.map((d) => call('GET', `${base}/${d.binding.id}`, d))]);
  const result = await runCli(server, ['status', '--host', host, ...(all ? ['--all'] : []), ...(json ? ['--json'] : [])], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  const expected = all ? details : details.slice(0, 2);
  if (json) assert.deepEqual(JSON.parse(result.stdout), { bindings: expected });
  else for (const d of details) assert.equal(result.stdout.includes(d.binding.id), expected.includes(d));
  assert.equal(result.authCalls.length, expected.length);
  server.assertDone();
});

test('status clears gone leftovers, keeps refused reads, and never treats absent workspace SP membership as account deletion', { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.disconnected);
  detail.cleanup_pending = detail.cleanup_pending.filter((s) => ['job', 'secret_scope', 'agent_service_principal'].includes(s.kind));
  const done = detail.cleanup_pending.filter((s) => s.kind === 'job').map(key);
  const final = { ...detail, cleanup_pending: detail.cleanup_pending.filter((s) => s.kind !== 'job') };
  const server = await replay(t, [list([detail.binding]), read(detail),
    ...done.map((s) => missing('/api/2.2/jobs/get')),
    call('GET', '/api/2.0/secrets/acls/list', { error_code: 'PERMISSION_DENIED' }, 403),
    call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: final.cleanup_pending }, 200, checkBody({ done })), read(final), jobAcl()]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [final] });
  noSecrets(result);
  server.assertDone();
});

test('status remains readable to members when cleanup acknowledgement is forbidden', { timeout: 4900 }, async (t) => {
  const detail = { ...reads.disconnected, cleanup_pending: [reads.disconnected.cleanup_pending[2]] };
  const server = await replay(t, [list([detail.binding]), read(detail), missing('/api/2.2/jobs/get'), call('POST', `${bindingPath}/cleanup`, { error: { code: 'forbidden' } }, 403), jobAcl()]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [detail] });
  server.assertDone();
});

function evalPreflight(content = manifest, nonAdmin = false) {
  const calls = [list(), read(), admin(nonAdmin)];
  if (nonAdmin) return calls;
  return [...calls,
    call('GET', '/api/2.0/workspace/get-status', { object_id: 999, object_type: 'DIRECTORY' }, 200, (r) => assert.equal(r.query.get('path'), '/Shared/eval')),
    call('GET', '/api/2.0/workspace/export', { content: Buffer.from(content).toString('base64') }, 200, (r) => assert.deepEqual([...r.query], [['path', '/Shared/eval/.benchrouter/benchrouter.yml'], ['format', 'AUTO']]))];
}
function evalPlan({ content = manifest, refused, nonAdmin = false } = {}) {
  const b = reads.verified.binding;
  const calls = evalPreflight(content, nonAdmin);
  if (nonAdmin || content !== manifest) return calls;
  calls.push(call('POST', `${bindingPath}/evals`, { eval: reads.verified.evals[0] }, 200, checkBody({ route_key: 'support/triage', eval_folder: '/Shared/eval' })),
    call('PATCH', '/api/2.0/permissions/directories/999', refused === 'folder' ? { error_code: 'PERMISSION_DENIED' } : {}, refused === 'folder' ? 403 : 200,
      checkBody({ access_control_list: [{ service_principal_name: b.agent_sp_application_id, permission_level: 'CAN_READ' }] })));
  if (refused === 'folder') return [...calls, call('GET', '/api/2.0/permissions/directories/999', { access_control_list: [{ user_name: 'folder-owner', all_permissions: [{ permission_level: 'IS_OWNER' }] }] })];
  calls.push(call('GET', `${uc}/tables/main.evals.cases`, { full_name: 'main.evals.cases', owner: 'table-owner' }));
  for (const [kind, name, grant] of [['catalog', 'main', 'USE_CATALOG'], ['schema', 'main.evals', 'USE_SCHEMA'], ['table', 'main.evals.cases', 'SELECT']]) {
    calls.push(call('PATCH', `${uc}/permissions/${kind}/${name}`, refused === kind ? { error_code: 'PERMISSION_DENIED' } : {}, refused === kind ? 403 : 200,
      checkBody({ changes: [{ principal: b.agent_sp_application_id, add: [grant] }] })));
    if (refused === kind) return [...calls, call('GET', `${uc}/catalogs/main`, { owner: 'catalog-owner' }), call('GET', `${uc}/schemas/main.evals`, { owner: 'schema-owner' })];
  }
  calls.push(call('POST', '/api/2.0/secrets/acls/put', refused === 'secret' ? { error_code: 'PERMISSION_DENIED' } : {}, refused === 'secret' ? 403 : 200,
    checkBody({ scope: 'support-evals', principal: b.agent_sp_application_id, permission: 'READ' })));
  return [...calls, call('GET', '/api/2.2/jobs/get', { job_id: Number(b.agent_job_id) }), call('POST', '/api/2.2/jobs/run-now', { run_id: run.run_id }, 200, checkBody({ job_id: Number(b.agent_job_id) }))];
}
for (const json of [false, true]) test(`add-eval PATCH grants preserve ACLs, apply secret ACLs and run agent (${json ? 'JSON' : 'text'}, AUTH-012 / DATA-001)`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, evalPlan());
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', ...(json ? ['--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  if (json) {
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.secret_acl_applied, ['support-evals']);
    assert.deepEqual(output.secret_acl_commands, []);
    assert.ok(!Object.hasOwn(output.eval, 'grant_needed'));
    assert.deepEqual(output.registration_grant_needed, reads.verified.evals[0].grant_needed);
  } else {
    assert.ok(result.stdout.includes('Secret scope support-evals: READ applied.'));
    assert.ok(!result.stdout.includes(reads.verified.evals[0].grant_needed.title));
    assert.ok(result.stdout.includes('The agent re-checks the grants on its run.'));
  }
  noSecrets(result);
  server.assertDone();
});
for (const code of ['route_eval_in_repo', 'route_eval_hosted', 'route_not_found', 'binding_disconnecting']) test(`add-eval preserves refusal ${code} without a workspace write`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, [...evalPreflight(), call('POST', `${bindingPath}/evals`, { error: { code, message: 'fake-login-token-must-not-leak' } }, 409)]);
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--json']);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).error.code, code);
  assert.ok(!server.requests.some((r) => r.method === 'PATCH'));
  noSecrets(result);
  server.assertDone();
});
for (const status of [400, 403]) for (const json of [false, true]) test(`add-eval refused secret READ falls back to the command (${status}, ${json ? 'JSON' : 'text'})`, { timeout: 4900 }, async (t) => {
  const calls = evalPlan({ refused: 'secret' });
  calls.find((c) => c.path === '/api/2.0/secrets/acls/put').status = status;
  const server = await replay(t, calls);
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', ...(json ? ['--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  const command = `databricks secrets put-acl support-evals ${reads.verified.binding.agent_sp_application_id} READ`;
  if (json) {
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.secret_acl_commands, [command]);
    assert.deepEqual(output.secret_acl_applied, []);
    assert.ok(!Object.hasOwn(output.eval, 'grant_needed'));
    assert.equal(output.agent_started, true);
  } else {
    assert.ok(result.stdout.includes(command));
    assert.ok(!result.stdout.includes('READ applied.'));
    assert.ok(!result.stdout.includes(reads.verified.evals[0].grant_needed.title));
  }
  server.assertDone();
});
for (const refused of ['folder', 'catalog', 'schema', 'table']) test(`add-eval ${refused} grant refusal names owners and exits 3`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, evalPlan({ refused }));
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--json']);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, refused === 'folder' ? /folder-owner/ : /catalog-owner.*schema-owner.*table-owner/);
  noSecrets(result);
  server.assertDone();
});
const invalidManifests = [
  ['route_not_declared', manifest.replace('support/triage', 'other/route')],
  ['route_not_declared', manifest + manifest.slice(manifest.indexOf('  - route_id:'))],
  ['secret_scope_reserved', manifest.replace('support-evals', 'BeNcHrOuTeR-private')],
  ['secret_scope_reserved', manifest.replace('support-evals', 'BENCHROUTER')],
  ['manifest_invalid', 'routes: ['],
  ['manifest_invalid', manifest.replace('main.evals.cases', 'main.cases')],
  ['manifest_invalid', manifest.replace('JUDGE_API_KEY', 'DATABRICKS_TOKEN')],
  ['manifest_invalid', manifest.replace('[JUDGE_API_KEY]', '[JUDGE_API_KEY, JUDGE_API_KEY]')],
  ['manifest_invalid', manifest.replace('support-evals', 'null')],
  ['manifest_invalid', manifest.replace('repository_executable', 'other')],
  ['manifest_invalid', manifest.replace('openai_chat_completions', 'other')]
];
for (const [index, [code, content]] of invalidManifests.entries()) test(`add-eval runner manifest refusal ${index}: ${code} (AUTH-012)`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, evalPlan({ content }));
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--json']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stderr).error.code, code);
  assert.ok(!server.requests.some((r) => r.path.startsWith('/v1/') && r.method === 'POST'));
  noSecrets(result);
  server.assertDone();
});

function cleanupRead(s, present = true) {
  const paths = { job: '/api/2.2/jobs/get', secret_scope: '/api/2.0/secrets/acls/list', serving_endpoint: `/api/2.0/serving-endpoints/${s.id}`, provider_service: `${uc}/model-provider-services/${s.id}`, volume: `${uc}/volumes/${s.id}` };
  return present ? call('GET', paths[s.kind], { id: s.id }, 200, s.kind === 'job' ? (r) => assert.equal(r.query.get('job_id'), s.id) : s.kind === 'secret_scope' ? (r) => assert.equal(r.query.get('scope'), s.id) : undefined) : missing(paths[s.kind]);
}
function cleanupDelete(s, refused = false) {
  if (s.kind === 'job') return call('POST', '/api/2.2/jobs/delete', {}, 200, checkBody({ job_id: Number(s.id) }));
  if (s.kind === 'secret_scope') return call('POST', '/api/2.0/secrets/scopes/delete', {}, 200, checkBody({ scope: s.id }));
  const paths = { serving_endpoint: `/api/2.0/serving-endpoints/${s.id}`, provider_service: `${uc}/model-provider-services/${s.id}`, volume: `${uc}/volumes/${s.id}` };
  return call('DELETE', paths[s.kind], refused ? { error_code: 'PERMISSION_DENIED', message: 'fake-login-token-must-not-leak' } : {}, refused ? 403 : 200);
}
function disconnectPlan({ force = false, immediate = false, protect = false, casefold = false, absent = false, providerRefused = false, providerPending = false, failed = false, resultsOwner = false } = {}) {
  const queued = !force && !immediate;
  const initial = structuredClone(reads.verified);
  const final = structuredClone(reads[queued ? 'archived' : 'disconnected']);
  const b = initial.binding;
  const answer = { ok: true, state: queued ? 'verified' : 'disconnected', disconnect_requested_at: '2026-10-30T10:00:00.000Z', cleanup: queued ? 'queued' : 'none', closed_exposures: queued ? [] : initial.exposures.map(({ endpoint_name, provider_service_name }) => ({ endpoint_name, provider_service_name })) };
  const calls = [list(), read(initial), admin(), call('POST', `${bindingPath}/disconnect`, answer, 200, checkBody({ ...(force ? { force: true } : {}), ...(resultsOwner ? { results_owner: { type: 'group', name: 'results-owners' } } : {}) }))];
  if (queued) {
    calls.push(call('GET', '/api/2.2/jobs/get', { job_id: Number(b.agent_job_id) }), call('POST', '/api/2.2/jobs/run-now', { run_id: run.run_id }, 200, checkBody({ job_id: Number(b.agent_job_id) })));
    const pending = { ...reads.disconnecting, disconnect_failure: failed ? reads.disconnecting.disconnect_failure : null };
    calls.push(read(pending));
    if (failed) return { calls };
  }
  calls.push(read(final));
  const other = { ...reads.verified, binding: { ...b, id: 'dbxb_newer', agent_job_id: '77', eval_job_id: '55', secret_scope: 'new-scope' }, exposures: [] };
  if (casefold) { other.binding.catalog = 'WORKSPACE'; other.binding.schema = 'BR_DESIGN'; other.binding.secret_scope = b.secret_scope.toUpperCase(); }
  const held = new Set(protect ? ['job:55', 'volume:workspace.br_design.benchrouter_artifacts', 'volume:workspace.br_design.benchrouter_results'] : []);
  if (casefold) held.add(`secret_scope:${b.secret_scope}`);
  const done = [];
  const remaining = [];
  const steps = final.cleanup_pending.filter((s) => s.kind !== 'agent_service_principal');
  calls.push(list(protect ? [other.binding, final.binding] : [final.binding]));
  if (protect) calls.push(call('GET', `${base}/dbxb_newer`, other));
  for (const s of steps) {
    if (held.has(`${s.kind}:${s.id}`)) { remaining.push(s); continue; }
    calls.push(cleanupRead(s, !absent));
    if (!absent) {
      calls.push(cleanupDelete(s, providerRefused && s.kind === 'provider_service'));
      if (!(providerRefused && s.kind === 'provider_service')) calls.push(cleanupRead(s, providerPending && s.kind === 'provider_service'));
    }
    if ((providerRefused || providerPending) && s.kind === 'provider_service' && !absent) remaining.push(s);
    else done.push(key(s));
  }
  const after = { ...final, cleanup_pending: [...remaining, final.cleanup_pending.find((s) => s.kind === 'agent_service_principal')] };
  calls.push(call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: after.cleanup_pending }, 200, checkBody({ done })), read(after));
  return { calls, after, done };
}

test('disconnect acknowledges both jobs removed by the agent after the live 400 response and continues cleanup', { timeout: 4900 }, async (t) => {
  const p = disconnectPlan();
  const at = p.calls.findIndex((c) => c.path === base && c.body.bindings[0]?.state === 'archived');
  for (let i = p.calls.length - 1; i > at; i--) {
    if (p.calls[i].path === '/api/2.2/jobs/get' && p.calls[i].status === 200) {
      p.calls.splice(i, 3, call('GET', '/api/2.2/jobs/get', deletedJob, 400, p.calls[i].check));
    }
  }
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.deepEqual(answer.absent, p.done.filter((s) => s.kind === 'job'));
  assert.deepEqual(answer.cleanup_pending, p.after.cleanup_pending);
  assert.ok(!server.requests.some((r) => r.path === '/api/2.2/jobs/delete'));
  assert.ok(server.requests.some((r) => r.path === '/api/2.0/secrets/scopes/delete'));
  server.assertDone();
});

test('disconnect acknowledges a job deleted between its read and cleanup delete', { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true });
  const at = p.calls.findIndex((c) => c.path === '/api/2.2/jobs/delete');
  const job = p.calls[at - 1];
  p.calls.splice(at, 2, call('POST', '/api/2.2/jobs/delete', deletedJob, 400, p.calls[at].check));
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).absent, [{ kind: 'job', id: job.body.id }]);
  assert.deepEqual(JSON.parse(result.stdout).cleanup_pending, p.after.cleanup_pending);
  server.assertDone();
});

for (const [path, method, body] of [
  ['/api/2.2/jobs/get', 'GET', { ...deletedJob, error_code: 'BAD_REQUEST' }],
  ['/api/2.2/jobs/delete', 'POST', { ...deletedJob, error_code: 'BAD_REQUEST' }],
  ['/api/2.0/secrets/acls/list', 'GET', deletedJob],
  ['/api/2.0/secrets/scopes/delete', 'POST', deletedJob]
]) test(`disconnect keeps other 400 errors fatal: ${method} ${path}`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true });
  const at = p.calls.findIndex((c) => c.path === path && c.method === method);
  p.calls.splice(at, p.calls.length, call(method, path, body, 400));
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 1);
  assert.ok(JSON.parse(result.stderr).error.message.includes(`${method} ${path} answered 400 ${body.error_code}.`));
  server.assertDone();
});

for (const [name, options] of [
  ['default waits for archive before deleting recorded objects', {}],
  ['default never deletes an id held by a newer open binding (AUTH-012)', { protect: true }],
  ['default protects scope and UC ids with different casing (AUTH-012)', { protect: true, casefold: true }],
  ['force keeps asynchronous deletion pending until a read confirms absence', { force: true, providerPending: true }],
  ['force deletes every workspace-admin cleanup step and status keeps only the agent SP', { force: true }],
  ['force acknowledges missing objects without DELETE', { force: true, absent: true }],
  ['force keeps unmanageable provider service with its server instruction', { force: true, providerRefused: true }],
  ['results-owner sends the exact typed group body', { resultsOwner: true }]
]) test(`disconnect ${name}`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan(options);
  const server = await replay(t, [...p.calls, ...(options.force && !options.absent && !options.providerRefused && !options.providerPending ? [list([p.after.binding]), read(p.after), jobAcl()] : [])]);
  const result = await runCli(server, ['disconnect', ...(options.force ? ['--force'] : []), ...(options.resultsOwner ? ['--results-owner', 'results-owners'] : []), '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).cleanup_pending, p.after.cleanup_pending);
  noSecrets(result);
  assert.equal(server.requests.filter((r) => r.path === base).length, 2, 'one selection list and one inventory list');
  if (options.protect) assert.equal(server.requests.filter((r) => r.path === `${base}/dbxb_newer`).length, 1);
  if (!options.force) {
    const polls = server.requests.filter((r) => r.path === bindingPath);
    assert.ok(polls[2].received_at - polls[1].received_at >= 1950, 'binding polls wait two seconds');
  }
  if (options.protect) {
    const deletes = server.requests.filter((r) => r.method === 'DELETE' || r.path.endsWith('/delete'));
    assert.ok(!deletes.some((r) => r.body?.job_id === 55 || r.path.includes('/volumes/')));
    assert.equal(JSON.parse(result.stdout).skipped.length, options.casefold ? 4 : 3);
  }
  if (options.force && !options.absent && !options.providerRefused && !options.providerPending) {
    const status = await runCli(server, ['status', '--json']);
    assert.equal(status.status, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout).bindings[0].cleanup_pending.map((s) => s.kind), ['agent_service_principal']);
    noSecrets(status);
  }
  assert.ok(!server.requests.some((r) => r.method === 'DELETE' && r.path.includes('/ServicePrincipals')));
  server.assertDone();
});

test('disconnect agent failure stops before admin cleanup', { timeout: 4900 }, async (t) => {
  const server = await replay(t, disconnectPlan({ failed: true }).calls);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /agent could not disconnect/);
  noSecrets(result);
  server.assertDone();
});

test('force does not clean inherited leftovers from a different binding and skips a job already gone', { timeout: 4900 }, async (t) => {
  const final = structuredClone(reads.disconnected);
  final.cleanup_pending = [final.cleanup_pending[2], { ...final.cleanup_pending[4], binding_id: 'dbxb_older' }, final.cleanup_pending.at(-1)];
  const after = { ...final, cleanup_pending: final.cleanup_pending.slice(1) };
  const server = await replay(t, [list(), read(), admin(), call('POST', `${bindingPath}/disconnect`, { ok: true, state: 'disconnected', disconnect_requested_at: '2026-10-30T10:00:00.000Z', cleanup: 'none', closed_exposures: [] }), read(final), list([final.binding]), cleanupRead(final.cleanup_pending[0], false), call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: after.cleanup_pending }, 200, checkBody({ done: [key(final.cleanup_pending[0])] })), read(after)]);
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 0, result.stderr);
  noSecrets(result);
  server.assertDone();
});

function proofToken(marker) {
  return `${Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url')}.${Buffer.from(JSON.stringify({ scope: 'iam.current-user:read', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url')}.${marker}`;
}
test('reclaim mints a fresh narrow proof each time without reading the holding account binding (AUTH-012 / DATA-001)', { timeout: 4900 }, async (t) => {
  const exposure = reads.verified.exposures[0];
  const calls = [];
  for (let i = 0; i < 2; i++) {
    const proof = proofToken(`proof-signature-${i}`);
    calls.push(admin(), call('GET', '/.well-known/databricks-config', metadata), call('POST', '/oidc/v1/token', { access_token: proof }, 200, (r) => {
      assert.equal(r.form.get('scope'), 'iam.current-user:read');
      assert.equal(r.form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:token-exchange');
      assert.ok(r.form.get('subject_token').includes('fake-login-token-must-not-leak'));
    }), call('POST', `${base}/reclaim`, { ok: true, closed_binding_id: 'dbxb_other_account', closed_exposures: [{ endpoint_name: exposure.endpoint_name, provider_service_name: exposure.provider_service_name }] }, 200,
      checkBody({ workspace_url: host, workspace_id: metadata.workspace_id, workspace_proof: proof })));
    for (const s of reads.disconnected.cleanup_pending.slice(0, 2)) calls.push(cleanupRead(s), cleanupDelete(s), cleanupRead(s, false));
  }
  const server = await replay(t, calls);
  for (let i = 0; i < 2; i++) {
    const result = await runCli(server, ['disconnect', '--reclaim', '--host', host, '--json']);
    assert.equal(result.status, 0, result.stderr);
    noSecrets(result);
  }
  const sent = server.requests.filter((r) => r.path.endsWith('/reclaim')).map((r) => r.body.workspace_proof);
  assert.notEqual(sent[0], sent[1]);
  server.assertDone();
});
for (const command of ['add-eval', 'disconnect']) for (const [auth, status] of [['pat', 5], ['child-error', 1]]) test(`${command} ${auth} login credentials never leak (AUTH-006 / AUTH-012 / DATA-001)`, { timeout: 4900 }, async (t) => {
  const prefix = [list(), read()];
  const server = await replay(t, prefix);
  const result = await runCli(server, [command, ...(command === 'add-eval' ? ['support/triage', '/Shared/eval'] : []), '--json'], { BR_FIXTURE_AUTH: auth });
  assert.equal(result.status, status, result.stderr);
  noSecrets(result);
  server.assertDone();
});

test('workspace-admin refusal exits 4 before a Databricks write', { timeout: 4900 }, async (t) => {
  const server = await replay(t, evalPlan({ nonAdmin: true }));
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--json']);
  assert.equal(result.status, 4, result.stderr);
  assert.ok(!server.requests.some((r) => r.path.startsWith('/v1/') && r.method === 'POST'));
  noSecrets(result);
  server.assertDone();
});
for (const command of ['status', 'add-eval', 'disconnect']) test(`${command} help documents JSON and exit codes without a login`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, []);
  const result = await runCli(server, [command, '--help']);
  assert.equal(result.status, 0, result.stderr);
  for (const s of ['--json', 'Exit codes:', '3 ', '4 ', '5 ']) assert.ok(result.stdout.includes(s));
  if (command === 'status') assert.ok(result.stdout.includes('--all'));
  server.assertDone();
});

const clientId = '00000000-0000-4000-8000-000000000099';
function m2mToken() {
  return `${Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url')}.${Buffer.from(JSON.stringify({ scope: 'all-apis', exp: Math.floor(Date.now() / 1000) + 3500, sub: clientId, client_id: clientId })).toString('base64url')}.fake-login-token-must-not-leak-m2m`;
}
function m2mCall(token) {
  return call('POST', '/oidc/v1/token', { access_token: token }, 200, (r) => {
    assert.deepEqual([...r.form], [['grant_type', 'client_credentials'], ['scope', 'all-apis']]);
  });
}
for (const m2m of [false, true]) for (const command of ['add-eval', 'disconnect', 'reclaim']) test(`${command} refuses ${m2m ? 'M2M' : 'U2M'} when Me differs from the login subject`, { timeout: 4900 }, async (t) => {
  const token = m2m ? m2mToken() : null;
  const calls = [
    ...(command === 'reclaim' ? [] : [list(), read()]),
    ...(m2m ? [m2mCall(token)] : []),
    call('GET', `${scim}/Me`, { ...(m2m ? m2mMe : me), userName: 'other-principal' })
  ];
  const server = await replay(t, calls);
  const args = command === 'reclaim' ? ['disconnect', '--reclaim', '--host', host] : [command, ...(command === 'add-eval' ? ['support/triage', '/Shared/eval'] : [])];
  const result = await runCli(server, [...args, '--json'], { BR_FIXTURE_AUTH: m2m ? 'm2m' : '' });
  assert.equal(result.status, 4, result.stderr);
  assert.equal(JSON.parse(result.stderr).error.code, 'workspace_admin_required');
  assert.ok(!server.requests.some((r) => r.method !== 'GET' && r.path !== '/oidc/v1/token'));
  noSecrets(result);
  if (token) assert.ok(!JSON.stringify(result).includes(token));
  server.assertDone();
});

for (const command of ['add-eval', 'disconnect']) test(`${command} completes with M2M without sending its credentials to BenchRouter (AUTH-012 / DATA-001)`, { timeout: 4900 }, async (t) => {
  const p = command === 'add-eval' ? { calls: evalPlan() } : disconnectPlan({ force: true });
  const token = m2mToken();
  const at = p.calls.findIndex((c) => c.path === `${scim}/Me`);
  p.calls.splice(at, 0, m2mCall(token));
  p.calls[at + 1].body = m2mMe;
  const server = await replay(t, p.calls);
  const result = await runCli(server, [command, ...(command === 'add-eval' ? ['support/triage', '/Shared/eval'] : ['--force']), '--json'], { BR_FIXTURE_AUTH: 'm2m' });
  assert.equal(result.status, 0, result.stderr);
  noSecrets(result);
  assert.ok(!(result.stdout + result.stderr).includes(token));
  for (const r of server.requests.filter((r) => r.path.startsWith('/v1/'))) assert.ok(!r.raw.includes(token));
  assert.ok(!result.authCalls.some((args) => args[1] === 'token'));
  server.assertDone();
});

test('status M2M login clears a missing object with no credential disclosure (AUTH-012 / DATA-001)', { timeout: 4900 }, async (t) => {
  const detail = { ...reads.disconnected, cleanup_pending: [reads.disconnected.cleanup_pending[2]] };
  const after = { ...detail, cleanup_pending: [] };
  const token = m2mToken();
  const server = await replay(t, [list([detail.binding]), read(detail), m2mCall(token), missing('/api/2.2/jobs/get'), call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: [] }), read(after)]);
  const result = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'm2m' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [] });
  noSecrets(result);
  assert.ok(!JSON.stringify(result).includes(token));
  server.assertDone();
});

test('reclaim refuses a replayed proof without echoing a reflected credential (AUTH-012 / DATA-001)', { timeout: 4900 }, async (t) => {
  const proof = proofToken('proof-signature-reflected');
  const server = await replay(t, [admin(), call('GET', '/.well-known/databricks-config', metadata), call('POST', '/oidc/v1/token', { access_token: proof }), call('POST', `${base}/reclaim`, { error: { code: 'workspace_proof_replayed', message: proof } }, 403)]);
  const result = await runCli(server, ['disconnect', '--reclaim', '--host', host, '--json']);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).error.code, 'workspace_proof_replayed');
  noSecrets(result);
  server.assertDone();
});

for (const auth of ['pat', 'unsupported']) test(`status ${auth} login does not prevent showing leftovers`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, [list([reads.disconnected.binding]), read(reads.disconnected)]);
  const result = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: auth });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [reads.disconnected] });
  noSecrets(result);
  server.assertDone();
});

test('add-eval in the binding schema needs SELECT without new namespace grants, and accepts --json before positionals', { timeout: 4900 }, async (t) => {
  const content = manifest.replace('main.evals.cases', 'workspace.br_design.cases');
  const calls = evalPlan();
  const exp = calls.find((c) => c.path === '/api/2.0/workspace/export');
  exp.body.content = Buffer.from(content).toString('base64');
  const at = calls.findIndex((c) => c.path === `${uc}/tables/main.evals.cases`);
  calls[at].path = `${uc}/tables/workspace.br_design.cases`;
  calls.splice(at + 1, 3, call('PATCH', `${uc}/permissions/table/workspace.br_design.cases`, {}, 200,
    checkBody({ changes: [{ principal: reads.verified.binding.agent_sp_application_id, add: ['SELECT'] }] })));
  const server = await replay(t, calls);
  const result = await runCli(server, ['add-eval', '--json', 'support/triage', '/Shared/eval']);
  assert.equal(result.status, 0, result.stderr);
  noSecrets(result);
  server.assertDone();
});

for (const force of [false, true]) test(`disconnect cleanup none skips agent startup (${force ? 'forced' : 'immediate close'})`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force, immediate: true });
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', ...(force ? ['--force'] : []), '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).cleanup, 'none');
  assert.equal(server.requests[4].path, bindingPath, 'read the binding immediately after Disconnect, without an agent job lookup');
  assert.ok(!server.requests.some((r) => r.path.endsWith('/run-now')), 'revoked poll keys must not be used by a new agent run');
  noSecrets(result);
  server.assertDone();
});

test('remote Databricks error codes cannot reflect a credential into JSON errors (AUTH-012 / DATA-001)', { timeout: 4900 }, async (t) => {
  const p = evalPlan();
  let token;
  p.splice(3, p.length, call('GET', '/api/2.0/workspace/get-status', () => ({ error_code: token, message: token }), 500,
    (r) => { token = r.headers.authorization.slice('Bearer '.length); }));
  const server = await replay(t, p);
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--json']);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).error.code, 'databricks_request_failed');
  assert.equal(JSON.parse(result.stderr).error.message, 'Databricks request failed: GET /api/2.0/workspace/get-status answered 500. [redacted]');
  noSecrets(result);
  server.assertDone();
});

for (const count of [0, 2]) test(`status JSON has the same bindings envelope for ${count} matches`, { timeout: 4900 }, async (t) => {
  const details = count ? [reads.verified, { ...reads.connecting, binding: { ...reads.connecting.binding, id: 'dbxb_other', host: 'other.cloud.databricks.com' } }] : [];
  const server = await replay(t, [list(details.map((d) => d.binding)), ...details.map((d) => call('GET', `${base}/${d.binding.id}`, d))]);
  const result = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: details });
  server.assertDone();
});

test('status shows pending and failed setup items with failure title, message and owner', { timeout: 4900 }, async (t) => {
  const setup = await fixture('binding-read.json');
  const detail = structuredClone(reads.connecting);
  detail.setup_items = structuredClone(setup.setup_items);
  detail.setup_items[0].state = 'pending';
  Object.assign(detail.setup_items[2], { state: 'failed', failure: setup.failure });
  const calls = [list([detail.binding]), read(detail)];
  const server = await replay(t, [...calls, ...calls]);
  const human = await runCli(server, ['status'], { BR_FIXTURE_AUTH: 'child-error' });
  const json = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(human.status, 0, human.stderr);
  assert.equal(json.status, 0, json.stderr);
  assertFacts(human.stdout, detail);
  assert.ok(human.stdout.includes(`Owner: ${setup.failure.owner}`));
  assert.deepEqual(JSON.parse(json.stdout), { bindings: [detail] });
  server.assertDone();
});

test('status validates setup_items with the shared contract parser before workspace calls', { timeout: 4900 }, async (t) => {
  const detail = { ...reads.verified, setup_items: [{ ...reads.verified.setup_items[0], state: 'failed', failure: { owner: 'admin' } }] };
  const server = await replay(t, [list(), read(detail)]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid Databricks setup_items/);
  assert.deepEqual(result.authCalls, []);
  server.assertDone();
});

for (const json of [false, true]) test(`status warns about a user-owned agent job without altering server reads (${json ? 'JSON' : 'text'})`, { timeout: 4900 }, async (t) => {
  const acl = jobAcl();
  // The recorded shape with a user, not the agent SP, as the direct owner.
  const [owner, ...inherited] = acl.body.access_control_list;
  acl.body.access_control_list = [{ user_name: 'fixture-admin@example.com', all_permissions: owner.all_permissions }, ...inherited];
  const server = await replay(t, [list(), read(), acl]);
  const result = await runCli(server, ['status', ...(json ? ['--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /fixture-admin@example.com.*restrict_workspace_admins.*job stops when that user is removed/);
  assert.ok(result.stderr.includes(`${host}/jobs/${reads.verified.binding.agent_job_id}`));
  if (json) assert.deepEqual(JSON.parse(result.stdout), { bindings: [reads.verified] });
  else assertFacts(result.stdout, reads.verified);
  server.assertDone();
});

for (const permission of ['sp-owner', 'denied', 'missing']) test(`status job ACL ${permission} does not warn or prevent the read`, { timeout: 4900 }, async (t) => {
  const acl = permission === 'sp-owner' ? jobAcl() : call('GET', jobAcl().path, { error_code: permission === 'denied' ? 'PERMISSION_DENIED' : 'RESOURCE_DOES_NOT_EXIST' }, permission === 'denied' ? 403 : 404);
  const server = await replay(t, [list(), read(), acl]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [reads.verified] });
  server.assertDone();
});

test('disconnect deletes binding_disconnected jobs and keeps the current account-admin SP pending', { timeout: 4900 }, async (t) => {
  const detail = normalDisconnect();
  const steps = [2, 3, 4, 5, 6, 0, 1].map((i) => detail.cleanup_pending[i]);
  const sp = detail.cleanup_pending.find((s) => s.kind === 'agent_service_principal');
  assert.equal(sp.id, detail.binding.agent_sp_application_id);
  assert.equal(sp.actor, 'account_admin');
  const after = { ...detail, cleanup_pending: [sp] };
  const done = steps.map(key);
  const server = await replay(t, [list([detail.binding]), read(detail), admin(), list([detail.binding]),
    ...steps.flatMap((s) => [cleanupRead(s), cleanupDelete(s), cleanupRead(s, false)]),
    call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: [sp] }, 200, checkBody({ done })), read(after)]);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.disconnect_sent, false);
  assert.deepEqual(answer.deleted, done);
  assert.deepEqual(answer.cleanup_pending, [sp]);
  assert.ok(!server.requests.some((r) => r.path.endsWith('/disconnect') || r.path.endsWith('/run-now') || r.path.includes('/scim/v2/ServicePrincipals')));
  server.assertDone();
});

for (const state of ['archived', 'disconnected']) for (const force of [false, true]) test(`disconnect resumes ${state} cleanup without a disconnect request or run-now (${force ? 'force JSON' : 'text'})`, { timeout: 4900 }, async (t) => {
  const detail = reads[state];
  const steps = [2, 3, 4, 5, 6, 0, 1].map((i) => detail.cleanup_pending[i]);
  const after = { ...detail, cleanup_pending: detail.cleanup_pending.filter((s) => s.kind === 'agent_service_principal') };
  const done = steps.map(key);
  const server = await replay(t, [list([detail.binding]), read(detail), admin(), list([detail.binding]),
    ...steps.flatMap((s) => [cleanupRead(s), cleanupDelete(s), cleanupRead(s, false)]),
    call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: after.cleanup_pending }, 200, checkBody({ done })), read(after)]);
  const result = await runCli(server, ['disconnect', ...(force ? ['--force', '--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!server.requests.some((r) => r.path.endsWith('/disconnect') || r.path.endsWith('/run-now')));
  if (force) {
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.disconnect_sent, false);
    for (const invented of ['ok', 'cleanup', 'closed_exposures']) assert.ok(!Object.hasOwn(answer, invented));
    assert.deepEqual(answer.deleted, done);
    assert.deepEqual(answer.cleanup_pending, after.cleanup_pending);
  } else {
    assert.ok(result.stdout.includes(`Binding is already ${state}. No disconnect was sent.`));
    for (const s of steps) assert.ok(result.stdout.includes(`${s.kind}: ${s.id}`));
    assert.ok(result.stdout.includes(after.cleanup_pending[0].instruction));
  }
  server.assertDone();
});

test('disconnect text reports deleted, absent, skipped and remaining objects with exact server instructions', { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true, protect: true, providerRefused: true });
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--force']);
  assert.equal(result.status, 0, result.stderr);
  for (const text of ['Disconnect sent.', 'Deleted:', 'Already absent:', 'Skipped (held by an open binding):', 'Left in Databricks:']) assert.ok(result.stdout.includes(text));
  for (const s of p.after.cleanup_pending) {
    assertIndented(result.stdout, s.instruction);
    assertIndented(result.stdout, s.command);
  }
  server.assertDone();
});

test('add-eval reports an absent agent job without claiming it was started', { timeout: 4900 }, async (t) => {
  const calls = evalPlan();
  calls.splice(-2, 2, missing('/api/2.2/jobs/get'));
  const server = await replay(t, calls);
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('Eval registered. Folder and cases-table grants applied.'));
  assert.ok(result.stdout.includes('No agent job was started.'));
  server.assertDone();
});

const persisted = await fixture('sp-change.json');
// Replay this rotation under the binding's current SP, with the other SP retired.
for (const item of persisted.cleanup_pending) {
  item[item.kind].principal.name = item.kind === 'grant' ? reads.verified.binding.agent_sp_application_id
    : persisted.sp_change.grant[0].principal.name;
}
// An earlier closed binding rotated in the opposite direction on this host/account.
const earlierSteps = structuredClone([persisted.cleanup_pending[0], persisted.cleanup_pending.at(-1)]);
for (const item of earlierSteps) {
  item.binding_id = 'dbxb_older';
  item[item.kind].principal.name = item.kind === 'grant' ? persisted.sp_change.grant[0].principal.name
    : reads.verified.binding.agent_sp_application_id;
}
for (const [content, reason] of [
  ['routes: [', 'eval manifest is invalid'],
  [manifest.replace('support/triage', 'other/route'), 'route_key is no longer declared exactly once in the eval manifest'],
  [manifest.replace('support-evals', 'benchrouter-private'), 'eval manifest is invalid']
]) test(`disconnect continues with grant and revoke pending for ${reason}${content.includes('benchrouter-private') ? ' (reserved scope)' : ''}`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true });
  const grant = persisted.cleanup_pending.find((s) => s.kind === 'grant' && s.grant.action === 'manifest_table_grant');
  const revoke = { ...grant, kind: 'revoke', id: 'manifest-revoke', revoke: { ...grant.grant, action: 'manifest_table_revoke', principal: { type: 'service_principal', name: persisted.sp_change.grant[0].principal.name }, only_if: 'exists' } };
  delete revoke.grant;
  p.calls[1].body.cleanup_pending = [revoke, grant];
  const changes = [grant, revoke].flatMap((item) => [
    call('GET', '/api/2.0/workspace/get-status', { object_id: 999 }, 200, (r) => assert.equal(r.query.get('path'), item[item.kind].eval_folder)),
    call('GET', '/api/2.0/workspace/export', { content: Buffer.from(content).toString('base64') })
  ]);
  for (const c of p.calls) if (c.path === bindingPath && c.body.binding && ['archived', 'disconnected'].includes(c.body.binding.state)) {
    c.body.cleanup_pending = [...c.body.cleanup_pending, grant, revoke];
  }
  p.calls.splice(3, 0, ...changes);
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.disconnect_sent, true);
  assert.deepEqual(answer.pending_steps, [grant, revoke].map((item) => ({ kind: item.kind, id: item.id, action: item[item.kind].action, object: item[item.kind].object, target: `${item[item.kind].eval_folder}#${item[item.kind].route_key}`, reason })));
  for (const item of [grant, revoke]) assert.ok(result.stderr.includes(`Warning: Pending ${item.kind} ${item.id}:`));
  assert.equal(answer.cleanup_pending.filter((s) => ['grant', 'revoke'].includes(s.kind)).length, 2);
  assert.ok(server.requests.filter((r) => r.path.endsWith('/cleanup')).every((r) => r.body.done.every((s) => !['grant', 'revoke'].includes(s.kind))));
  server.assertDone();
});

for (const json of [false, true]) test(`status shows current and earlier closed binding grants and revokes without running or acknowledging steps (${json ? 'JSON' : 'text'})`, { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.verified);
  detail.cleanup_pending = structuredClone([...persisted.cleanup_pending, ...earlierSteps]);
  // rotate_key can fail while an exposure remains exposed.
  detail.exposures[0].state = 'exposed';
  detail.exposures[0].failure = (await fixture('binding-read.json')).failure;
  const server = await replay(t, [list(), read(detail), jobAcl()]);
  const result = await runCli(server, ['status', ...(json ? ['--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  if (json) assert.deepEqual(JSON.parse(result.stdout), { bindings: [detail] });
  else {
    assert.ok(result.stdout.includes('Leftovers'));
    assert.ok(result.stdout.includes(detail.exposures[0].failure.title));
    assert.ok(result.stdout.includes(detail.exposures[0].failure.message));
    for (const item of detail.cleanup_pending) {
      const step = item[item.kind];
      const target = step.full_name ?? step.endpoint_name ?? step.path ?? `${step.eval_folder}#${step.route_key}`;
      assert.ok(result.stdout.includes(item.instruction));
      assert.ok(result.stdout.includes(`Action: ${step.action}; target: ${target}`));
    }
  }
  assert.ok(server.requests.every((r) => r.method === 'GET'));
  noSecrets(result);
  server.assertDone();
});

for (const force of [false, true]) for (const refused of [false, true]) test(`disconnect runs only this binding's grants then revokes before closure (${force ? 'force' : 'default'}, ${refused ? 'refused' : 'done'})`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force, immediate: true });
  const grant = persisted.cleanup_pending[0];
  const revoke = persisted.cleanup_pending.at(-1);
  const inherited = structuredClone(earlierSteps);
  p.calls[1].body.cleanup_pending = [revoke, ...inherited, grant];
  for (const c of p.calls) if (c.path === bindingPath && c.body.binding && ['archived', 'disconnected'].includes(c.body.binding.state)) {
    c.body.cleanup_pending = [...c.body.cleanup_pending, ...inherited];
  }
  const changes = [];
  for (const item of [grant, revoke]) {
    const step = item[item.kind];
    changes.push(call('GET', `${uc}/model-provider-services/${step.full_name}`, { owner: 'service-owner' }),
      call('PATCH', `${uc}/permissions/model_provider_service/${step.full_name}`, refused ? { error_code: 'PERMISSION_DENIED' } : {}, refused ? 403 : 200,
        checkBody({ changes: [{ principal: step.principal.name, [item.kind === 'grant' ? 'add' : 'remove']: step.privileges }] })));
    if (refused) changes.push(call('GET', `${uc}/catalogs/workspace`, { owner: 'catalog-owner' }), call('GET', `${uc}/schemas/workspace.br_design`, { owner: 'schema-owner' }));
  }
  if (refused) {
    for (const c of p.calls) if (c.path === bindingPath && c.body.binding && ['archived', 'disconnected'].includes(c.body.binding.state)) {
      c.body.cleanup_pending = [...c.body.cleanup_pending, grant, revoke];
    }
  } else changes.push(call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: inherited }, 200,
    checkBody({ done: [key(grant), key(revoke)] })));
  p.calls.splice(3, 0, ...changes);
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', ...(force ? ['--force'] : []), '--json']);
  assert.equal(result.status, 0, result.stderr);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.disconnect_sent, true);
  assert.equal(answer.pending_steps.length, refused ? 2 : 0);
  assert.deepEqual(answer.cleanup_pending.filter((s) => s.binding_id === 'dbxb_older'), inherited);
  if (refused) {
    assert.equal(answer.cleanup_pending.filter((s) => ['grant', 'revoke'].includes(s.kind)).length, 4);
    assert.equal(result.stderr.split('\n').filter((l) => l.includes('Owner: service-owner')).length, 2);
    assert.ok(result.stderr.includes('Re-run npx --yes benchrouter@latest databricks connect as that owner or a metastore admin'));
  }
  noSecrets(result);
  server.assertDone();
});

for (const binding_id of ['dbxb_recorded', 'dbxb_older']) test(`binding reads reject malformed persisted grant steps from ${binding_id} before workspace authentication`, { timeout: 4900 }, async (t) => {
  const detail = { ...reads.verified, cleanup_pending: [{ ...persisted.cleanup_pending[0], binding_id, command: 'unexpected' }] };
  const server = await replay(t, [list(), read(detail)]);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /invalid cleanup steps/);
  assert.deepEqual(result.authCalls, []);
  server.assertDone();
});

for (const command of ['status', 'disconnect']) for (const kind of ['grant', 'revoke']) {
  for (const type of ['user', 'group', 'service_principal']) test(`${command} refuses unsafe cleanup ${kind} for ${type} before workspace authentication`, { timeout: 4900 }, async (t) => {
    const detail = structuredClone(reads.verified);
    const item = structuredClone(persisted.cleanup_pending.find((s) => s.kind === kind));
    item[kind].principal = { type, name: type === 'service_principal'
      ? kind === 'grant' ? persisted.sp_change.grant[0].principal.name : detail.binding.agent_sp_application_id : item[kind].principal.name };
    detail.cleanup_pending = [persisted.cleanup_pending[0], item];
    const server = await replay(t, [list(), read(detail)]);
    const result = await runCli(server, [command, '--json']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /invalid cleanup steps.*contract error.*principal must be/);
    assert.deepEqual(result.authCalls, []);
    assert.ok(server.requests.every((r) => r.method === 'GET' && r.path.startsWith(base)));
    server.assertDone();
  });
}

// These are DTO-derived variants of the recorded binding shapes, not live responses.
const dtoVariants = [
  ['cleanup actors, kinds and reasons', (d) => {
    const kinds = ['agent_service_principal', 'secret_scope', 'serving_endpoint', 'provider_service', 'job', 'volume'];
    d.cleanup_pending = kinds.flatMap((kind) => ['agent_sp_replaced', 'binding_force_closed', 'binding_disconnected'].flatMap((reason) =>
      ['account_admin', 'workspace_admin'].map((actor) => ({ kind, reason, actor, id: `${kind}-${reason}-${actor}`, binding_id: d.binding.id, command: null, instruction: 'Follow the server instruction.' }))));
  }],
  ['grant and revoke string fields', (d) => {
    d.cleanup_pending = structuredClone(persisted.cleanup_pending);
    for (const item of d.cleanup_pending) {
      if ('eval_folder' in item[item.kind]) Object.assign(item[item.kind], { eval_folder: '/', route_key: '' });
      if ('path' in item[item.kind]) item[item.kind].path = '/';
    }
  }],
  ['nullable setup failure independent of state', (d) => {
    const item = d.setup_items[0];
    d.setup_items = ['pending', 'done', 'failed'].flatMap((state) => [null, reads.verified.exposures[0].failure].map((failure) => ({ ...item, state, failure })));
  }],
  ['string fields and duplicate arrays without extra restrictions', (d) => {
    d.setup_items[0].target = '';
    d.setup_items[0].queued_at = 'server-time';
    d.setup_items.push(d.setup_items[0]);
    d.exposures[0].failure = { code: '', title: '', message: '', owner: 'unknown', failed_at: 'server-time' };
    const item = { kind: 'volume', id: '', binding_id: '', instruction: '', reason: 'binding_disconnected', actor: 'account_admin', command: '' };
    d.cleanup_pending = [item, item];
  }]
];
for (const [name, mutate] of dtoVariants) test(`status replays DTO ${name}`, { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.verified);
  mutate(detail);
  const server = await replay(t, [list(), read(detail), list(), read(detail)]);
  for (const json of [true, false]) {
    const result = await runCli(server, ['status', ...(json ? ['--json'] : [])], { BR_FIXTURE_AUTH: 'child-error' });
    assert.equal(result.status, 0, result.stderr);
    if (json) assert.deepEqual(JSON.parse(result.stdout), { bindings: [detail] });
    else {
      assert.ok(result.stdout.includes('Leftovers'));
      for (const item of detail.cleanup_pending) assert.ok(result.stdout.includes(item.instruction));
      for (const item of detail.setup_items) assert.ok(result.stdout.includes(`${item.kind} ${item.target}: ${item.state}`));
    }
  }
  server.assertDone();
});

for (const [name, mutate] of [
  ['binding state', (d) => { d.binding.state = 'disconnecting'; }],
  ['closed reason', (d) => { d.binding.closed_reason = 'reclaimed'; }],
  ['exposure state', (d) => { d.exposures[0].state = 'failed'; }],
  ['exposure failure owner', (d) => { d.exposures[0].failure.owner = 'agent'; }],
  ['exposure failure shape', (d) => { delete d.exposures[0].failure.message; }],
  ['eval state', (d) => { d.evals[0].state = 'pending'; }],
  ['grant-needed owner', (d) => { d.evals[0].grant_needed.owner = 'unknown'; }],
  ['grant-needed shape', (d) => { d.evals[0].grant_needed.grants = {}; }],
  ['grant-needed kind', (d) => { d.evals[0].grant_needed.grants[0].kind = 'catalog_use'; }],
  ['grant-needed command', (d) => { d.evals[0].grant_needed.grants[0].command = 7; }],
  ['grant-needed fix', (d) => { delete d.evals[0].grant_needed.grants[0].fix; }],
  ['route eval source', (d) => { d.routes[0].eval_source = 'github'; }],
  ['disconnect failure owner', (d) => { d.disconnect_failure = { ...d.exposures[0].failure, owner: 'agent' }; }],
  ['setup failure owner', (d) => { d.setup_failure = { ...d.exposures[0].failure, owner: 'agent' }; }],
  ['cleanup actor', (d) => { d.cleanup_pending = [{ ...reads.disconnected.cleanup_pending[0], actor: 'agent' }]; }],
  ['cleanup kind', (d) => { d.cleanup_pending = [{ ...reads.disconnected.cleanup_pending[0], kind: 'table' }]; }],
  ['cleanup reason', (d) => { d.cleanup_pending = [{ ...reads.disconnected.cleanup_pending[0], reason: 'disconnected' }]; }]
]) test(`binding read rejects non-DTO ${name} before workspace auth`, { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.verified);
  mutate(detail);
  const server = await replay(t, [list(), read(detail)]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /invalid/);
  assert.deepEqual(result.authCalls, []);
  server.assertDone();
});

for (const [state, label] of [['connecting', 'Connecting'], ['verified', 'Connected'], ['agent_silent', 'Agent silent'], ['disconnected', 'Disconnected'], ['archived', 'Disconnected']]) test(`status uses DTO binding label ${label} for ${state}`, { timeout: 4900 }, async (t) => {
  const detail = reads[state];
  const server = await replay(t, [list([detail.binding]), read(detail)]);
  const result = await runCli(server, ['status', '--all'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(` | ${label} (${state})`));
  server.assertDone();
});

for (const [name, mutate] of [
  ['string disconnect timestamp', (answer) => { answer.disconnect_requested_at = 'server-time'; }],
  ['queued cleanup with closed exposures', (answer) => { answer.closed_exposures = reads.verified.exposures.map(({ endpoint_name, provider_service_name }) => ({ endpoint_name, provider_service_name })); }]
]) test(`disconnect replays DTO ${name}`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: name !== 'queued cleanup with closed exposures' });
  mutate(p.calls.find((r) => r.path.endsWith('/disconnect')).body);
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', ...(name === 'string disconnect timestamp' ? ['--force'] : []), '--json']);
  assert.equal(result.status, 0, result.stderr);
  server.assertDone();
});

for (const closed_binding_id of [undefined, 7, null, 'dbxb_recorded']) test(`reclaim checks DTO closed binding id ${String(closed_binding_id)}`, { timeout: 4900 }, async (t) => {
  const server = await replay(t, [admin(), call('GET', '/.well-known/databricks-config', metadata),
    call('POST', '/oidc/v1/token', { access_token: proofToken() }),
    call('POST', `${base}/reclaim`, { ok: true, closed_binding_id, closed_exposures: [] })]);
  const result = await runCli(server, ['disconnect', '--reclaim', '--host', host, '--json']);
  assert.equal(result.status, closed_binding_id === undefined || closed_binding_id === 7 ? 1 : 0, result.stderr);
  if (result.status) assert.match(result.stderr, /invalid reclaim response/);
  server.assertDone();
});

test('status keeps a DTO account-admin object instruction without workspace inspection or acknowledgement', { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.verified);
  detail.cleanup_pending = [{ ...reads.disconnected.cleanup_pending.find((s) => s.kind === 'volume'), actor: 'account_admin' }];
  const server = await replay(t, [list(), read(detail), jobAcl()]);
  const result = await runCli(server, ['status', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [detail] });
  server.assertDone();
});

for (const closed_reason of ['connecting_expired', 'workspace_admin_reclaimed', 'forced', null]) test(`status accepts DTO closed reason ${String(closed_reason)} and all read enums`, { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.verified);
  detail.binding.closed_reason = closed_reason;
  detail.exposures = ['exposing', 'exposed', 'retiring'].flatMap((state) => [null, detail.exposures[0].failure].map((failure) => ({ ...reads.verified.exposures[0], state, failure })));
  detail.routes = ['databricks', 'repo', 'hosted', null].map((eval_source) => ({ ...detail.routes[0], eval_source }));
  const grant = detail.evals[0].grant_needed.grants[0];
  detail.evals[0].grant_needed.grants = ['folder_read', 'table_select', 'secret_scope_read', 'secret_key_missing', 'volume_read'].map((kind) => ({ ...grant, kind, command: null }));
  detail.evals.push({ ...detail.evals[0], state: 'detached', grant_needed: null });
  const server = await replay(t, [list(), read(detail)]);
  const result = await runCli(server, ['status', '--json'], { BR_FIXTURE_AUTH: 'child-error' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { bindings: [detail] });
  server.assertDone();
});

for (const state of ['connecting', 'verified', 'agent_silent', 'disconnected', 'archived']) test(`disconnect accepts DTO response state ${state}`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true });
  p.calls.find((r) => r.path.endsWith('/disconnect')).body.state = state;
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 0, result.stderr);
  server.assertDone();
});

for (const [name, fields] of [
  ['state', { state: 'disconnecting' }], ['cleanup', { cleanup: 'failed' }],
  ['timestamp', { disconnect_requested_at: 42 }], ['ok', { ok: false }],
  ['closed exposures', { closed_exposures: [{ endpoint_name: 'endpoint' }] }]
]) test(`disconnect rejects non-DTO response ${name} before cleanup`, { timeout: 4900 }, async (t) => {
  const p = disconnectPlan({ force: true });
  const at = p.calls.findIndex((r) => r.path.endsWith('/disconnect'));
  Object.assign(p.calls[at].body, fields);
  const server = await replay(t, p.calls.slice(0, at + 1));
  const result = await runCli(server, ['disconnect', '--force', '--json']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /invalid/);
  server.assertDone();
});

test('disconnect preserves a DTO account-admin object even when it is in the recorded inventory', { timeout: 4900 }, async (t) => {
  const detail = structuredClone(reads.disconnected);
  detail.cleanup_pending = detail.cleanup_pending.filter((s) => s.kind === 'volume');
  for (const s of detail.cleanup_pending) s.actor = 'account_admin';
  const otherObjects = reads.disconnected.cleanup_pending.filter((s) => ['job', 'secret_scope'].includes(s.kind));
  const done = otherObjects.map(key);
  const server = await replay(t, [list([detail.binding]), read(detail), admin(), list([detail.binding]),
    ...otherObjects.flatMap((s) => [cleanupRead(s), cleanupDelete(s), cleanupRead(s, false)]),
    call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: detail.cleanup_pending }, 200, checkBody({ done })), read(detail)]);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).remaining, detail.cleanup_pending.map(key));
  server.assertDone();
});

// AUTH-012: a normal Disconnect archives first, then the server lists revokes of the agent SP.
const disconnectRevoke = (id, fields) => ({
  kind: 'revoke', id: `${reads.disconnected.binding.agent_sp_application_id}|${id}`, binding_id: 'dbxb_recorded', reason: 'binding_disconnected', actor: 'workspace_admin', command: null,
  instruction: `Revoke the agent service principal on ${id}.`,
  revoke: { principal: { type: 'service_principal', name: reads.disconnected.binding.agent_sp_application_id }, only_if: 'exists', ...fields }
});
const catalogRevoke = () => disconnectRevoke('catalog|workspace', { object: 'catalog', action: 'revoke', securable: 'catalog', full_name: 'workspace', privileges: ['USE_CATALOG'] });
const schemaRevoke = () => disconnectRevoke('schema|workspace.br_design', { object: 'schema', action: 'revoke', securable: 'schema', full_name: 'workspace.br_design', privileges: ['USE_SCHEMA'] });
const revokeCalls = (refusedSchema) => {
  const sp = reads.disconnected.binding.agent_sp_application_id;
  const patch = (securable, name, privilege, status = 200) => call('PATCH', `${uc}/permissions/${securable}/${name}`, status === 200 ? {} : { error_code: 'PERMISSION_DENIED', message: 'fake-login-token-must-not-leak' }, status, checkBody({ changes: [{ principal: sp, remove: [privilege] }] }));
  return [
    call('GET', `${uc}/catalogs/workspace`, { owner: 'catalog-owner' }), patch('catalog', 'workspace', 'USE_CATALOG'),
    call('GET', `${uc}/schemas/workspace.br_design`, { owner: 'schema-owner' }),
    ...(refusedSchema ? [patch('schema', 'workspace.br_design', 'USE_SCHEMA', 403), call('GET', `${uc}/catalogs/workspace`, { owner: 'catalog-owner' }), call('GET', `${uc}/schemas/workspace.br_design`, { owner: 'schema-owner' })]
      : [patch('schema', 'workspace.br_design', 'USE_SCHEMA')])
  ];
};

test('normal disconnect runs the revokes the archive adds, keeps a refused one pending with its owner and exits 0', { timeout: 4900 }, async (t) => {
  const p = disconnectPlan();
  const final = p.calls.find((c) => c.method === 'GET' && c.path === bindingPath && c.body.binding.state === 'archived').body;
  final.cleanup_pending.unshift(catalogRevoke(), schemaRevoke());
  const at = p.calls.indexOf(p.calls.find((c) => c.body === final)) + 1;
  p.calls.splice(at, 0, ...revokeCalls(true), call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: [] }, 200, checkBody({ done: [key(catalogRevoke())] })));
  // The planned leftovers walk skips grant and revoke steps, so only the final re-read sees them.
  const tail = p.calls.at(-1);
  tail.body = { ...tail.body, cleanup_pending: [schemaRevoke(), ...tail.body.cleanup_pending] };
  const server = await replay(t, p.calls);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.pending_steps, [{ kind: 'revoke', id: schemaRevoke().id, action: 'revoke', object: 'schema', target: 'workspace.br_design', owner: 'schema-owner' }]);
  assert.match(result.stderr, /Pending revoke.*schema-owner/);
  noSecrets(result);
  server.assertDone();
});

test('disconnect resumed on an already closed binding runs its pending revokes without a disconnect call', { timeout: 4900 }, async (t) => {
  const closedDetail = structuredClone(reads.disconnected);
  const b = closedDetail.binding;
  Object.assign(b, { eval_job_id: null, agent_job_id: null, secret_scope: null });
  closedDetail.exposures = [];
  const volumes = ['benchrouter_artifacts', 'benchrouter_results'].map((n) => ({ kind: 'volume', id: `${b.catalog}.${b.schema}.${n}` }));
  closedDetail.cleanup_pending = [catalogRevoke(), ...volumes.map((v) => ({ ...v, binding_id: b.id, reason: 'binding_disconnected', actor: 'workspace_admin', command: null, instruction: 'Delete the volume.' }))];
  const after = { ...closedDetail, cleanup_pending: [] };
  const server = await replay(t, [
    list([b]), read(closedDetail), admin(),
    revokeCalls(false)[0], revokeCalls(false)[1], call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: closedDetail.cleanup_pending.slice(1) }, 200, checkBody({ done: [key(catalogRevoke())] })),
    list([b]), ...volumes.map((v) => cleanupRead(v, false)),
    call('POST', `${bindingPath}/cleanup`, { ok: true, cleanup_pending: [] }, 200, checkBody({ done: volumes })), read(after)
  ]);
  const result = await runCli(server, ['disconnect', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!server.requests.some((r) => r.path.endsWith('/disconnect')));
  assert.deepEqual(JSON.parse(result.stdout).pending_steps, []);
  noSecrets(result);
  server.assertDone();
});

// Recorded from production on 2026-11-03 after the group provider service change (BenchRouter #756):
// provider_service setup items, one failed. Identities are replaced and the lists are trimmed.
const liveProviderService = await fixture('binding-live-provider-service.json');
test('status reads a live binding with provider_service setup items, one failed (text and JSON)', { timeout: 4900 }, async (t) => {
  // No agent job id, so status makes no job ACL request: the replay holds only recorded answers.
  const detail = { ...liveProviderService, binding: { ...liveProviderService.binding, agent_job_id: null } };
  const server = await replay(t, [list([detail.binding]), call('GET', `${base}/${detail.binding.id}`, detail), list([detail.binding]), call('GET', `${base}/${detail.binding.id}`, detail)]);
  const json = await runCli(server, ['status', '--host', host, '--json']);
  const human = await runCli(server, ['status', '--host', host]);
  for (const r of [json, human]) { assert.equal(r.status, 0, r.stderr); noSecrets(r); }
  assert.deepEqual(JSON.parse(json.stdout), { bindings: [detail] });
  const failed = detail.setup_items.find((i) => i.kind === 'provider_service' && i.state === 'failed');
  assert.ok(human.stdout.includes(failed.target) && human.stdout.includes(failed.failure.title));
  server.assertDone();
});
test('add-eval reads a live binding with provider_service setup items before it needs the workspace admin', { timeout: 4900 }, async (t) => {
  const detail = liveProviderService;
  const server = await replay(t, [list([detail.binding]), call('GET', `${base}/${detail.binding.id}`, detail), admin(true)]);
  const result = await runCli(server, ['add-eval', 'support/triage', '/Shared/eval', '--host', host, '--json']);
  assert.equal(result.status, 4, result.stderr);
  assert.equal(JSON.parse(result.stderr).error.code, 'workspace_admin_required');
  server.assertDone();
});
test('binding read accepts a provider_service_unmanageable leftover and still refuses unknown reasons and kinds', { timeout: 4900 }, () => {
  const leftover = { kind: 'provider_service', id: 'workspace.benchrouter.brg_spice_mx', binding_id: liveProviderService.binding.id, reason: 'provider_service_unmanageable', actor: 'workspace_admin', command: null, instruction: 'A metastore admin can drop the orphaned service.' };
  assert.ok(validateDatabricksRead({ ...liveProviderService, cleanup_pending: [...liveProviderService.cleanup_pending, leftover] }));
  assert.throws(() => validateDatabricksRead({ ...liveProviderService, cleanup_pending: [{ ...leftover, reason: 'unknown_reason' }] }), /invalid cleanup steps/);
  assert.throws(() => validateDatabricksRead({ ...liveProviderService, setup_items: [{ ...liveProviderService.setup_items[0], kind: 'unknown_kind' }] }), /invalid Databricks setup_items/);
});
