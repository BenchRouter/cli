import { bindingStateLabel, spStepTarget } from './databricks-contract.mjs';
export function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function printLines(lines) {
  for (const line of lines) {
    process.stdout.write(`${line}\n`);
  }
}

export function mutationSummary(action, details) {
  return `${action}: ${details}`;
}

/** The command form the guides use. Every command the CLI prints for a person or agent to run starts with it. */
export const CLI = "npx --yes benchrouter@latest";

/** "npx --yes benchrouter@latest evals wait shop/chat". */
export function cliCommand(rest) {
  return `${CLI} ${rest}`;
}

/**
 * One rule for money: two decimals, and an amount under one cent keeps decimals up to its first
 * nonzero digit (at least four, at most six), so $0.0003 never prints as $0.00. An amount that
 * rounds to zero prints 0.00 with no sign.
 */
function usdDigits(abs) {
  if (abs === 0 || abs >= 0.01) return 2;
  let digits = 4;
  while (digits < 6 && Number(abs.toFixed(digits)) === 0) digits += 1;
  return digits;
}

export function formatUsd(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value ?? "n/a");
  const abs = Math.abs(number);
  const text = abs.toFixed(usdDigits(abs));
  if (Number(text) === 0) return "0.00";
  return number < 0 ? `-${text}` : text;
}

/** "-$0.0003" or "+$5.00"; zero prints "$0.00". */
export function formatSignedUsd(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value ?? "n/a");
  const text = formatUsd(Math.abs(number));
  if (text === "0.00") return "$0.00";
  return `${number < 0 ? "-" : "+"}$${text}`;
}

/** "2026-12-19 08:56 EST": a server time in the reader's local zone, with the zone named. */
export function localMinute(iso) {
  if (typeof iso !== "string" || iso === "") return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hourCycle: "h23", timeZoneName: "short"
  }).formatToParts(new Date(ms));
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")} ${part("timeZoneName")}`;
}

// EVAL-004: as the server's src/shared/graded-quality.ts. A route ranked by a graded metric (a
// mean score or a named primary metric) leads with that metric; its pass count is only the scorer's
// own pass check. A route ranked by pass rate prints as before.
const METRIC_LABELS = {
  accuracy: "accuracy",
  exact_match: "exact match",
  f1: "F1",
  mrr: "MRR",
  ndcg_at_10: "NDCG@10",
  recall_at_1: "Recall@1",
  recall_at_5: "Recall@5",
  recall_at_10: "Recall@10",
  score_mean: "mean score"
};

/** True when the metric that ranks a result is a graded one, not the pass rate. */
export function isGradedMetric(metric) {
  const normalized = typeof metric === "string" ? metric.trim().toLowerCase() : "";
  return normalized !== "" && normalized !== "pass_rate";
}

/** The graded metric a list of models ranks by (the first one a model names), or null. */
export function viewQualityMetric(models) {
  return models.find((model) => isGradedMetric(model?.quality_metric))?.quality_metric ?? null;
}

/** "mean score": a graded metric in words. */
export function metricLabel(metric) {
  const normalized = metric.trim().toLowerCase();
  return METRIC_LABELS[normalized] ?? normalized.replaceAll("_", " ");
}

/** "71% mean score". */
export function gradedScoreText(metric, score) {
  return `${Math.round(score * 100)}% ${metricLabel(metric)}`;
}

/** "scorer pass check 0/4"; null when the counts are not known. */
export function passCheckText(passCount, cases) {
  return Number.isFinite(passCount) && Number.isFinite(cases) ? `scorer pass check ${passCount}/${cases}` : null;
}

/** The graded score and its pass check, or null when the result ranks by pass rate. */
export function gradedResultParts({ metric, score, passCount, cases }) {
  if (!isGradedMetric(metric) || !Number.isFinite(score)) return null;
  return [gradedScoreText(metric, score), passCheckText(passCount, cases)].filter(Boolean);
}

/**
 * EVAL-004: one line that says which number is the quality to report, when a graded metric shows.
 * A route ranked by pass rate needs no legend: its quality is the pass rate.
 */
export function qualityLegend(metrics) {
  const graded = metrics.find((value) => isGradedMetric(value));
  if (!graded) return null;
  return `Quality is the ${metricLabel(graded)} (0-100%); report it as the quality. ` +
    "Scorer pass check is the share of cases the scorer marked pass.";
}

/** MCP-001 / BILL-001: `benchrouter account show`, the account page with the credential's role. */
export function renderAccountShow(body) {
  const account = body.account ?? {};
  const out = [
    `Account: ${account.display_name ?? account.slug ?? "unknown"}${body.account_id ? ` (${body.account_id})` : ""}`,
    ...(body.role ? [`Role: ${body.role}`] : [])
  ];
  // BILL-001: only an owner's read has billing; a member's spend, savings and keys are empty, not the account's.
  if (body.billing) {
    out.push(`Balance: $${formatUsd(body.billing.balance_usd)} (available $${formatUsd(body.billing.available_usd)})`);
    if (body.free_credit?.granted) out.push(`Free credit: $${formatUsd(body.free_credit.amount_usd)}, granted ${localMinute(body.free_credit.granted_at)}`);
    const spend = body.spend ?? {};
    out.push(
      `Spend: $${formatUsd(spend.total_usd)} ($${formatUsd(spend.production_usd)} production, $${formatUsd(spend.evaluation_usd)} evaluation);` +
      ` $${formatUsd(spend.last_30d_usd)} in the last 30 days`
    );
    out.push(`Savings: $${formatUsd(body.savings?.total_usd)}; $${formatUsd(body.savings?.last_30d_usd)} in the last 30 days`);
    if (body.auto_reload) out.push(autoReloadLine(body.auto_reload));
    const keys = Array.isArray(body.api_keys) ? body.api_keys : [];
    out.push(keys.length > 0 ? "API keys:" : "API keys: none");
    for (const key of keys) {
      out.push(
        `  ${key.prefix}…  ${key.name}  ${key.product_label ?? key.product_id ?? "-"}  last used ${localMinute(key.last_used_at)}` +
        `${key.disabled_at ? `  disabled ${localMinute(key.disabled_at)}` : ""}`
      );
    }
    const installations = Array.isArray(body.installations) ? body.installations : [];
    if (installations.length > 0) {
      out.push(`GitHub installations: ${installations.map((entry) => `${entry.owner_login} (${entry.repo_count} repo${entry.repo_count === 1 ? "" : "s"})`).join(", ")}`);
    }
  }
  const groups = Array.isArray(body.visible_groups) ? body.visible_groups : [];
  out.push(groups.length === 0 ? "Visible groups: none" : `Visible groups: ${groups.map((group) => group.repo_full_name ?? group.product_id).join(", ")}`);
  printLines(out);
}

/** BILL-005: the auto-reload state, with a paused reload's last error. */
function autoReloadLine(reload) {
  if (!reload.enabled) return "Auto-reload: off";
  const card = reload.payment_method ? ` on ${reload.payment_method.brand ?? "card"} ending ${reload.payment_method.last4}` : "";
  const parts = [
    `Auto-reload: ${reload.state}; adds $${formatUsd(reload.reload_amount_usd)} (charge $${formatUsd(reload.charge_total_usd)}${card})` +
    ` when the balance falls below $${formatUsd(reload.threshold_usd)}`
  ];
  if (reload.last_error) parts.push(`last error: ${reload.last_error.message}${reload.consecutive_failures > 0 ? ` (${reload.consecutive_failures} failed)` : ""}`);
  if (reload.retry_after) parts.push(`retries after ${localMinute(reload.retry_after)}`);
  return parts.join("; ");
}

/**
 * Billing fields come from GET /v1/dashboard/summary.
 * DashboardSummary.account is `Account { slug, display_name }` — it carries no id.
 * LedgerEntry is { created_at, kind, amount_usd, description }.
 */
export function renderBillingShow(summary) {
  const account = summary.account ?? {};
  const billing = summary.billing ?? {};
  printLines([
    `Account: ${account.display_name ?? account.slug ?? "unknown"}`,
    ...(account.slug && account.display_name ? [`Slug: ${account.slug}`] : []),
    `Balance: $${formatUsd(billing.balance_usd)}`,
    `Available: $${formatUsd(billing.available_usd)}`
  ]);
  const ledger = Array.isArray(summary.recent_ledger) ? summary.recent_ledger.slice(0, 5) : [];
  for (const entry of ledger) {
    const amount = entry.amount_usd == null ? "" : ` ${formatSignedUsd(entry.amount_usd)}`;
    const description = entry.description ? `: ${entry.description}` : "";
    process.stdout.write(`- ${localMinute(entry.created_at)}: ${entry.kind ?? "entry"}${amount}${description}\n`);
  }
}

/** BILL-001: `benchrouter billing activity`, the ledger newest first. */
export function renderBillingActivity(body, { payments }) {
  const entries = Array.isArray(body.entries) ? body.entries : [];
  const out = [`${payments ? "Payments" : "Billing activity"} ${localMinute(body.from)} to ${localMinute(body.to)}:`];
  if (entries.length === 0) out.push("  none");
  for (const entry of entries) {
    out.push(`  ${localMinute(entry.created_at)}  ${entry.kind.padEnd(8)}  ${formatSignedUsd(entry.amount_usd).padStart(11)}  ${entry.description}${entry.route_key ? `  ${entry.route_key}` : ""}`);
  }
  if (body.next_cursor) {
    out.push(`More: ${cliCommand(`billing activity --cursor '${body.next_cursor}' --from ${body.from} --to ${body.to}${payments ? " --payments" : ""}`)}`);
  }
  printLines(out);
}

/** BILL-001: `benchrouter billing statement`, a period's balances and spend by route. */
export function renderBillingStatement(body) {
  const routes = Array.isArray(body.routes) ? body.routes : [];
  printLines([
    `Statement ${localMinute(body.from)} to ${localMinute(body.to)}`,
    `Opening balance $${formatUsd(body.opening_balance_usd)}; credits $${formatUsd(body.credits_usd)}; debits $${formatUsd(body.debits_usd)}; closing balance $${formatUsd(body.closing_balance_usd)}`,
    `Balance now: $${formatUsd(body.balance_usd)}`,
    ...(routes.length > 0 ? ["Spend by route:"] : []),
    ...routes.map((route) =>
      `  ${route.route_key ?? route.route_id ?? "-"}${route.archived ? " (archived)" : ""}  $${formatUsd(route.total_usd)} ($${formatUsd(route.runtime_usd)} runtime, $${formatUsd(route.eval_usd)} evals)`)
  ]);
}

/** "-$0.0035", "+$25.00": ledger amounts keep sub-cent precision. */
/** `benchrouter public status`, the website's status page. */
export function renderPublicStatus(body) {
  const components = Array.isArray(body.components) ? body.components : [];
  const incidents = Array.isArray(body.incidents) ? body.incidents : [];
  const width = Math.max(0, ...components.map((component) => component.name.length));
  printLines([
    `${body.overall}: ${body.description} (updated ${localMinute(body.updated_at)})`,
    ...components.map((component) => `  ${component.name.padEnd(width)}  ${component.status}  uptime ${metric(component.uptime, (v) => `${(v * 100).toFixed(2)}%`)}`),
    incidents.length === 0 ? "No incidents." : `Incidents: ${incidents.length} (--json lists them)`
  ]);
}

/** `benchrouter public frontier`: the Pareto members; --json lists the near-frontier ones too. */
export function renderPublicFrontier(body) {
  const members = Array.isArray(body.members) ? body.members : [];
  const pareto = members.filter((member) => member.candidate_kind === "pareto");
  const width = Math.max(0, ...pareto.map((member) => member.canonical_id.length));
  printLines([
    `Public frontier, generated ${localMinute(body.generated_at)}: ${pareto.length} Pareto models, ${members.length - pareto.length} near the frontier.`,
    ...pareto.map((member) =>
      `  ${member.canonical_id.padEnd(width)}  ${String(member.tier).padEnd(12)}  score ${metric(member.score_overall, (v) => v.toFixed(1))}` +
      `  cost ${metric(member.benchmark_cost, (v) => `$${v.toFixed(2)}`)}`)
  ]);
}

export function renderBillingTopUp(body) {
  printLines([
    `Checkout total: $${formatUsd(body.checkout_total_usd)} (credit $${formatUsd(body.credit_usd ?? body.amount_usd)}; fee $${formatUsd(body.service_fee_usd)})`,
    `Checkout URL:\n${body.checkout_url}`,
    "Open that URL in a browser to pay. The CLI does not open a browser or automate payment."
  ]);
}

export function renderApiKeysList(keys) {
  if (!Array.isArray(keys) || keys.length === 0) {
    process.stdout.write("No API keys.\n");
    return;
  }
  for (const key of keys) {
    process.stdout.write(`- ${key.id}: ${key.name ?? "unnamed"} (${key.prefix ?? "?"})\n`);
  }
}

/** Revoke returns ApiKeySummary + revoked_at. There is no secret in this body. */
export function renderApiKeyRevoke(body, keyId) {
  const key = body.api_key ?? {};
  printLines([
    `Revoked API key ${key.id ?? keyId}${key.name ? ` (${key.name})` : ""}.`,
    `Prefix: ${key.prefix ?? "unknown"}`,
    `Revoked at: ${key.revoked_at ?? "unknown"}`,
    "Any application still using that key now fails authentication."
  ]);
}

/** GET /v1/admin/keys returns { object: "list", data: [...] } — metadata only. */
export function renderAdminKeysList(body) {
  const keys = Array.isArray(body?.data) ? body.data : [];
  if (keys.length === 0) {
    process.stdout.write("No admin keys.\n");
    return;
  }
  for (const key of keys) {
    const state = key.revoked_at ? `revoked ${localMinute(key.revoked_at)}` : "active";
    const lastUsed = key.last_used_at ? `; last used ${localMinute(key.last_used_at)}` : "; never used";
    process.stdout.write(
      `- ${key.id} (${key.prefix ?? "?"}): ${state}; created ${localMinute(key.created_at)}` +
        `${key.created_by_login ? ` by ${key.created_by_login}` : ""}${lastUsed}\n`
    );
  }
}

export function renderAdminKeyRevoke(body, keyId) {
  process.stdout.write(`Revoked admin key ${body.id ?? keyId}.\n`);
}

/**
 * GET /v1/setup/repos returns { ok, repos, installations, warnings? }.
 * Each repo carries repository_id and installation_id, which `setup create` needs.
 */
export function renderReposList(body) {
  const repos = Array.isArray(body.repos) ? body.repos : [];
  if (repos.length === 0) process.stdout.write("No setup repositories.\n");
  for (const repo of repos) {
    process.stdout.write(
      `- ${repo.repo_full_name}${repo.private ? " (private)" : ""}: ` +
        `repository_id ${repo.repository_id}; installation_id ${repo.installation_id}; ` +
        `default branch ${repo.default_branch ?? "unknown"}\n`
    );
  }
  const installations = Array.isArray(body.installations) ? body.installations : [];
  for (const installation of installations) {
    if (installation.status && installation.status !== "active") {
      process.stdout.write(
        `- installation ${installation.installation_id} (${installation.owner_login}) is ${installation.status}` +
          `${installation.status_reason ? `: ${installation.status_reason}` : ""}\n`
      );
    }
  }
  for (const warning of Array.isArray(body.warnings) ? body.warnings : []) {
    process.stdout.write(`- warning ${warning.code}: ${warning.message}\n`);
  }
  const access = githubAccessLine(body.github_access);
  if (access) process.stdout.write(`${access}\n`);
}

/**
 * AUTH-003: github_access {synced_at, stale_at} from GET /v1/setup/repos, with the sync age the
 * CLI adds. Returns the input unchanged when the server sent no github_access.
 */
export function withGitHubAccessAge(body, now = Date.now()) {
  const access = body?.github_access;
  if (!access || typeof access !== "object") return body;
  const synced = Date.parse(access.synced_at ?? "");
  const age_seconds = Number.isFinite(synced) ? Math.max(0, Math.floor((now - synced) / 1000)) : null;
  return { ...body, github_access: { ...access, age_seconds } };
}

function githubAccessLine(access, now = Date.now()) {
  if (!access || typeof access !== "object") return null;
  const synced = Date.parse(access.synced_at ?? "");
  if (!Number.isFinite(synced)) return "GitHub access: never synced. Run `npx --yes benchrouter@latest repos refresh`.";
  const minutes = Math.max(0, Math.floor((now - synced) / 60000));
  const age = minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const stale = Date.parse(access.stale_at ?? "");
  const staleText = !Number.isFinite(stale) ? ""
    : stale <= now ? `; stale since ${localMinute(access.stale_at)}. Run \`npx --yes benchrouter@latest repos refresh\`.`
      : `; stale at ${localMinute(access.stale_at)}`;
  return `GitHub access: synced ${age} ago (${localMinute(access.synced_at)})${staleText}`;
}

/**
 * GET /v1/setup/diagnostic returns the latest setup session and separate readiness
 * facts (registered, evaluation status, observed serving). Do not collapse them into
 * one "ready" result: evaluation completion is not a serving gate, and observed
 * serving is historical evidence rather than a current health check.
 */
export function renderSetupStatus(body) {
  const diagnostic = body.diagnostic ?? body;
  const readiness = diagnostic.readiness;
  printLines([
    `Status: ${diagnostic.status ?? "unknown"}`,
    ...(diagnostic.route_id ? [`Route: ${diagnostic.route_id}`] : []),
    ...(diagnostic.packet_created_at ? [`Packet created: ${localMinute(diagnostic.packet_created_at)}`] : []),
    ...(diagnostic.imported_at ? [`Imported: ${localMinute(diagnostic.imported_at)}`] : []),
    ...(diagnostic.last_plan_status != null ? [`Last plan status: ${diagnostic.last_plan_status}`] : []),
    ...(diagnostic.last_plan_attempt_at ? [`Last plan attempt: ${localMinute(diagnostic.last_plan_attempt_at)}`] : []),
    ...(diagnostic.last_plan_error ? [`Last plan error: ${diagnostic.last_plan_error}`] : []),
    ...(diagnostic.pr_open_no_report ? ["Open PR has not reported eval results yet."] : []),
    // SETUP-001: the server names the route these facts describe when it knows one.
    typeof readiness?.route_key === "string" && readiness.route_key ? `Readiness of ${readiness.route_key}:` : "Readiness:",
    ...(readiness && typeof readiness === "object"
      ? [
          `- Registered: ${formatReportedBoolean(readiness.registered)}`,
          `- Evaluation: ${readiness.evaluation_status ?? "none recorded"}`,
          `- Observed serving: ${formatReportedBoolean(readiness.observed_serving)}`
        ]
      : ["- Not reported by the server."]),
    "A registered route serves; evaluation completion is not required (SERVE-001).",
    "Observed serving is historical evidence of a successful runtime delivery, not a current health check."
  ]);
}

function formatReportedBoolean(value) {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "unknown";
}

/** Render the locally saved setup session using only the public key prefix. */
export function renderSetupSessionCreate(body) {
  const session = body.setup_session ?? {};
  printLines([
    `Setup session ${session.id ?? "unknown"} for ${session.repo_full_name ?? "unknown repo"}`,
    `Status: ${session.status ?? "unknown"}`,
    ...(session.installation_id != null ? [`Installation: ${session.installation_id}`] : []),
    ...(session.setup_expires_at ? [`Setup code expires: ${localMinute(session.setup_expires_at)}`] : []),
    ...(session.read_expires_at ? [`Read access expires: ${localMinute(session.read_expires_at)}`] : [])
  ]);
  process.stdout.write(`\nSetup key ${body.setup_key_prefix}… saved in private local config for this repository. Init will use it automatically.\n`);
  if (body.linked_group?.message) process.stdout.write(`\n${body.linked_group.message}\n`);
  if (body.command) {
    process.stdout.write("\nRun from the repository root after filling in the placeholders:\n");
    process.stdout.write(`${body.command}\n`);
  }
  if (body.prompt) {
    process.stdout.write("\nThe server also returned an agent prompt. Use --json to read it.\n");
  }
}

/** GET /v1/setup/sessions/:id returns { ok, setup_session: row }. */
export function renderSetupSessionShow(body) {
  const session = body.setup_session ?? {};
  printLines([
    `Setup session ${session.id ?? "unknown"}`,
    `Status: ${session.status ?? "unknown"}`,
    ...(session.repo_full_name ? [`Repository: ${session.repo_full_name}`] : []),
    ...(session.route_id ? [`Route: ${session.route_id}${session.route_name ? ` (${session.route_name})` : ""}`] : []),
    ...(session.original_model ? [`Original model: ${session.original_model}`] : []),
    ...(session.installation_id != null ? [`Installation: ${session.installation_id}`] : []),
    ...(session.created_at ? [`Created: ${localMinute(session.created_at)}`] : []),
    ...(session.expires_at ? [`Expires: ${localMinute(session.expires_at)}`] : []),
    ...(session.used_at ? [`Used: ${localMinute(session.used_at)}`] : []),
    ...(session.packet_created_at ? [`Packet created: ${localMinute(session.packet_created_at)}`] : []),
    ...(session.imported_at ? [`Imported: ${localMinute(session.imported_at)}`] : [])
  ]);
}

export function renderGroupsList(groups) {
  if (groups.length === 0) process.stdout.write("No groups.\n");
  for (const group of groups) {
    const repo = group.repo ? ` [GitHub: ${group.repo}]` : "";
    process.stdout.write(`- ${group.name} (${group.slug}, group_id ${group.group_id})${repo}\n`);
  }
}

export function renderRoutesList(routes, archived = []) {
  if (!Array.isArray(routes) || routes.length === 0) process.stdout.write("No active routes.\n");
  for (const route of routes ?? []) {
    process.stdout.write(
      `- ${route.route_key}: best ${route.best_model ?? "unknown"}; baseline ${route.baseline_model ?? "none"}\n`
    );
  }
  for (const route of archived ?? []) {
    process.stdout.write(`- archived ${route.route_key} (${route.id})\n`);
  }
}

/** Route DTO: route_key, name, state, best_model, original_model, baseline_model, repo_full_name. */
export function renderRouteShow(route) {
  const latest = route.latest_eval;
  // EVAL-004: the run summary carries the pass rate and case count, not the pass count.
  const graded = latest ? gradedResultParts({
    metric: latest.quality_metric,
    score: latest.quality_score,
    passCount: Number.isFinite(latest.pass_rate) && Number.isFinite(latest.total_cases) ? Math.round(latest.pass_rate * latest.total_cases) : null,
    cases: latest.total_cases
  }) : null;
  printLines([
    `${route.route_key}${route.name ? ` (${route.name})` : ""}`,
    `State: ${route.state ?? "unknown"}`,
    `Best: ${route.best_model ?? "unknown"}${route.best_model_evidenced === false ? " (the original model; no eval result yet)" : ""}`,
    `Original model: ${route.original_model ?? "unknown"}`,
    `Baseline: ${route.baseline_model ?? "none"}`,
    // ROUTE-005: key@revision, the form baseline.reasoning in the yml and --reasoning-profile take. Absent means as sent.
    ...(route.baseline_reasoning_profile ? [`Baseline reasoning: ${route.baseline_reasoning_profile}`] : []),
    // ROUTE-005: a baseline pick still being measured; the baseline above holds until it applies.
    ...(route.pending_baseline?.message ? [route.pending_baseline.message] : []),
    ...(route.repo_full_name ? [`Repository: ${route.repo_full_name}`] : []),
    ...(latest ? [`Latest eval: ${latest.model ?? "unknown"} ${latest.status ?? "unknown"}${graded ? `; ${graded.join("; ")}` : ""}`] : [])
  ]);
}

export function renderRouteCatalog(body) {
  const catalog = Array.isArray(body.catalog) ? body.catalog : [];
  printLines([
    `${body.route_key}`,
    `Best: ${body.best_model ?? "unknown"}; baseline ${body.baseline_model ?? "none"}`,
    `Catalog models: ${catalog.length}`
  ]);
}

export function renderEvalsList(body) {
  const history = Array.isArray(body.eval_history) ? body.eval_history : [];
  // EVAL-011 / ROUTE-005: one search-status line per context.
  for (const view of Array.isArray(body.view_evidence) ? body.view_evidence : []) {
    if (view && view.search_status) process.stdout.write(`${view.label}: ${view.search_status.summary}\n`);
  }
  if (history.length === 0) {
    process.stdout.write(`${body.route_key}: no eval history.\n`);
    return;
  }
  for (const entry of history) {
    process.stdout.write(
      `- ${entry.id ?? entry.model_run_id ?? "?"}: ${entry.model ?? "unknown"} ${entry.status ?? "unknown"}\n`
    );
  }
}

function metric(value, format) {
  return typeof value === "number" && Number.isFinite(value) ? format(value) : "-";
}

/** ROUTE-005: the server's summary and next-step text, printed as they are, with spend and polling when the read has them. */
function searchLines(payload) {
  const status = payload.search_status;
  if (!status) return ["Search: none (archived route)"];
  const out = [`Search: ${status.summary}${payload.polling ? "; still running" : ""}`];
  if (payload.spend_usd !== undefined) {
    const usd = payload.spend_usd;
    const label = usd === null ? "billing history unavailable" : `$${formatUsd(usd)}`;
    out.push(`Recorded eval spend: ${label}`);
  }
  const next = Array.isArray(status.next) ? status.next : [];
  if (next.length > 0) {
    out.push("Next:");
    for (const step of next) out.push(`  ${step.at ? localMinute(step.at) : "-"}  ${step.text}`);
  }
  return out;
}

/** EVAL-011 / ROUTE-005: `benchrouter evals status`. */
export function renderEvalsStatus(payload, { all = false } = {}) {
  const status = payload.search_status;
  const out = [`${payload.route_key} · ${payload.label}`, ...searchLines(payload)];
  if (status.waiting) {
    out.push(`Waiting: ${status.waiting.reason}${status.waiting.until ? ` until ${localMinute(status.waiting.until)}` : ""}`);
  }
  const set = status.result_set ?? {};
  const decided = set.decided_result_set_id && set.decided_result_set_id !== set.id ? `; latest decided ${set.decided_result_set_id}` : "";
  const stop = set.stop_reason ? `; search stopped: ${set.stop_reason}${set.held_models > 0 ? ` (${set.held_models} held)` : ""}` : "";
  out.push(`Result set: ${set.id ?? "none"}${decided}${stop}; ${set.measured_models ?? 0} measured, ${set.reused_models ?? 0} reused`);
  const rows = Array.isArray(status.models) ? status.models : [];
  // EVAL-004: a model whose case scores were all 0 or 1 names no metric; the view's metric still ranks it.
  const viewMetric = viewQualityMetric(rows);
  const models = all ? rows : rows.filter((model) =>
    !(model.verdict === "not_comparable" && typeof model.reason === "string" && model.reason.startsWith("Queued in the search:")));
  const queued = rows.length - models.length;
  if (queued > 0) out.push(`${queued} queued for a later search step`);
  if (models.length > 0) {
    out.push("Models:");
    const width = Math.max(...models.map((model) => model.model.length));
    for (const model of models) {
      const shown = model.roles.filter((role) => role !== model.verdict);
      const roles = shown.length > 0 ? ` [${shown.join(", ")}]` : "";
      // A PR view's untested and failed rows carry the reason text in `reason`; production keeps the code "untested".
      const why = model.verdict === "failed" || (model.verdict === "not_comparable" && model.reason !== "untested") ? model.reason : null;
      const verdict = typeof why === "string" && why !== "" ? `${model.verdict}: ${why}` : model.verdict;
      const notes = [
        model.reused ? "reused" : null,
        model.breaker_open_until ? `breaker open until ${localMinute(model.breaker_open_until)}` : null
      ].filter(Boolean);
      const metricName = isGradedMetric(model.quality_metric) ? model.quality_metric : viewMetric;
      const graded = gradedResultParts({ metric: metricName, score: model.score });
      const check = Number.isFinite(model.pass_rate) ? ` (scorer pass check ${Math.round(model.pass_rate * 100)}%)` : "";
      const score = graded ? `${graded[0]}${check}` : `score ${metric(model.score, (v) => v.toFixed(3))}`;
      out.push(
        `  ${model.model.padEnd(width)}  ${score}  cost ${metric(model.cost_usd, (v) => `$${v.toFixed(4)}`)}` +
        `  p95 ${metric(model.p95_ms, (v) => `${Math.round(v)}ms`)}  ${verdict}${roles}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`
      );
      if (typeof model.artifacts_url === "string" && model.artifacts_url !== "") out.push(`    artifacts: ${model.artifacts_url}`);
    }
    const legend = qualityLegend(models.map((model) => isGradedMetric(model.quality_metric) ? model.quality_metric : viewMetric));
    if (legend) out.push(legend);
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

/** "8.4 s" or "640 ms", as the server's gate text writes latency. */
function latencyText(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

// EVAL-004: the outcome labels of the server's src/shared/outcome-display.ts. An unknown code prints as it is.
const OUTCOME_LABELS = {
  baseline_cost_missing: "baseline cost missing",
  baseline_pass_rate_missing: "baseline pass rate missing",
  baseline: "baseline",
  critical_case_failed: "critical case failed",
  eligible: "eligible",
  incomplete: "incomplete",
  last_failed: "last failed",
  low_pass_rate: "below baseline",
  stale: "stale",
  too_expensive: "too expensive",
  too_slow: "too slow",
  untested: "untested"
};

/** "$0.0130/run", as the results table writes cost. */
function runCostText(usd) {
  return `$${usd.toFixed(4)}/run`;
}

/**
 * EVAL-004 / MCP-001: one model's gate result in plain words. A rejection names its limit only
 * when gate_reference carries the server's effective limit; the CLI never computes one.
 */
function gateText(model, gate, originalModel, viewMetric) {
  const code = model.outcome;
  if (typeof code !== "string" || code === "") return "not compared yet";
  const kind = gate?.kind ?? "baseline";
  const baselineModel = gate?.baseline_model ?? null;
  const reference = kind === "floor"
    ? "the baseline floor"
    : baselineModel === null ? "the baseline" : baselineModel === originalModel ? "the baseline (the original model)" : `the baseline (${baselineModel})`;
  switch (code) {
    case "too_slow":
      return Number.isFinite(gate?.effective_latency_limit_ms) && Number.isFinite(model.p95_latency_ms)
        ? `too slow: p95 ${latencyText(model.p95_latency_ms)} against a limit of ${latencyText(gate.effective_latency_limit_ms)}`
        : "too slow";
    case "too_expensive":
      return Number.isFinite(gate?.effective_cost_limit_usd) && Number.isFinite(model.run_cost_usd)
        ? `too expensive: ${runCostText(model.run_cost_usd)} against a limit of ${runCostText(gate.effective_cost_limit_usd)}`
        : "too expensive";
    case "eligible":
      return `eligible${model.eligible_rank ? `, rank ${model.eligible_rank}` : ""}`;
    case "low_pass_rate":
      if (isGradedMetric(model.quality_metric ?? viewMetric) && Number.isFinite(model.quality_score)) {
        return model.quality_score === 0 ? "scored 0 on every case" : `below ${reference}`;
      }
      return model.pass_rate === 0 || model.pass_count === 0 ? "passed no case" : `below ${reference}`;
    case "critical_case_failed":
      return `failed a critical case that ${reference} passed`;
    default:
      return OUTCOME_LABELS[code] ?? code;
  }
}

/** Rows as aligned columns, two spaces apart. */
function tableLines(rows, indent = "  ") {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => indent + row.map((cell, column) => column === row.length - 1 ? cell : cell.padEnd(widths[column])).join("  ").trimEnd());
}

/**
 * EVAL-016: `benchrouter evals results`. One row per measured model under a Quality, Cost and
 * Speed header, the original model and the serving model marked, and each rejection with its limit. The JSON
 * output has every model as the server sent it.
 */
export function renderEvalsResults(body, { all = false } = {}) {
  const models = Array.isArray(body.models) ? body.models : [];
  const measured = models.filter((model) => model.pass_rate !== null);
  // EVAL-011: the search status decides whether the search still runs; results_state can disagree.
  const running = body.search_status ? body.polling === true : body.results_state === "interim";
  const out = [`${body.route_key} · ${body.label}`];
  if (running && measured.length === 0) {
    const pr = typeof body.view_id === "string" && body.view_id.startsWith("pr-") ? ` --pr ${body.view_id.slice(3)}` : "";
    out.push("The search is running. No model is measured yet.", `Run next: ${cliCommand(`evals wait ${body.route_key}${pr} --timeout 45s`)}`);
  }
  if (body.view_id) out.push(`View: ${body.view_id === "production" ? "production" : `${body.view_id} (pull request preview)`}`);
  out.push(...searchLines(body));
  if (running && measured.length > 0) out.push("The search is still running. These are the results so far.");
  const evalInfo = body.eval;
  if (evalInfo && typeof evalInfo.summary === "string" && evalInfo.summary !== "") {
    const cases = Number.isInteger(evalInfo.cases) ? `${evalInfo.cases} ${evalInfo.cases === 1 ? "case" : "cases"}` : null;
    const scorer = typeof evalInfo.scorer === "string" && evalInfo.scorer !== "" ? `scorer ${evalInfo.scorer}` : null;
    const head = [cases, scorer].filter(Boolean).join(", ");
    out.push(`Eval: ${head ? `${head}. ` : ""}${evalInfo.summary}`);
  }
  if (typeof body.selection_rule === "string" && body.selection_rule !== "") out.push(`How the best model is chosen: ${body.selection_rule}`);
  if (body.current_version && body.version !== body.current_version) {
    out.push(`These results measured ${body.version ?? "no version"}; version ${body.current_version} is being measured.`);
  }
  out.push(`Serving: ${body.serving_model ?? "none"}. Original model: ${body.original_model ?? "none"}.`);
  if (body.pending_baseline?.message) out.push(body.pending_baseline.message);
  out.push(`Best available: ${body.best_available ?? "none yet"}`);
  if (body.original_model && body.best_available === body.original_model) out.push("The original model is still the best choice.");
  const chain = Array.isArray(body.chain) ? body.chain : [];
  if (chain.length > 0) out.push(`Chain: ${chain.join(" > ")}`);
  if (body.quality_tie?.message) out.push(body.quality_tie.message);
  if (measured.length > 0) {
    out.push("Models:");
    const rows = [["Model", "Quality", "Cost", "Speed", "Result"]];
    for (const model of measured) {
      const graded = gradedResultParts({
        metric: isGradedMetric(model.quality_metric) ? model.quality_metric : body.quality_metric,
        score: model.quality_score,
        passCount: model.pass_count,
        cases: model.cases
      });
      const quality = graded
        ? graded.join(", ")
        : Number.isFinite(model.pass_count) && Number.isFinite(model.cases)
          ? `${model.pass_count}/${model.cases} passed`
          : `${Math.round(model.pass_rate * 100)}% passed`;
      const notes = [
        model.model === body.original_model ? "original model" : null,
        model.model === body.serving_model ? "serving" : null,
        model.role && model.role !== model.outcome && model.role !== "original" && model.role !== "best" ? model.role : null,
        model.measured_version && model.measured_version !== body.version ? `measured ${model.measured_version}` : null
      ].filter(Boolean);
      rows.push([
        model.model,
        quality,
        metric(model.run_cost_usd, runCostText),
        metric(model.p95_latency_ms, (v) => `p95 ${latencyText(v)}`),
        `${gateText(model, body.gate_reference, body.original_model, body.quality_metric)}${notes.length > 0 ? ` [${notes.join(", ")}]` : ""}`
      ]);
    }
    out.push(...tableLines(rows));
    const legend = qualityLegend(measured.map((model) => isGradedMetric(model.quality_metric) ? model.quality_metric : body.quality_metric));
    if (legend) out.push(legend);
  }
  if (models.length > measured.length) out.push(`${models.length - measured.length} model(s) not measured.`);
  // A PR view says why each unmeasured model has no result (untested_reason); production sends null.
  const explained = models.filter((model) => model.pass_rate === null && typeof model.untested_reason === "string" && model.untested_reason !== "");
  for (const model of explained) out.push(`  ${model.model}: ${model.untested_reason}`);
  out.push(...notTestedLines(body, { all, listQueued: !(running && measured.length === 0) }));
  printLines(out);
}

/**
 * EVAL-011: the models the search has not tested. By default: the next three queued models and
 * two count lines, so a coding agent reads the result, not the catalog. With --all: every queued
 * model, and the models that cannot run on this route grouped by the server's reason, as sent.
 */
function notTestedLines(body, { all, listQueued }) {
  const entries = Array.isArray(body.not_tested_yet) ? body.not_tested_yet : [];
  const queued = entries
    .filter((entry) => Number.isInteger(entry.queued_position))
    .sort((a, b) => a.queued_position - b.queued_position);
  const blocked = entries.filter((entry) => !Number.isInteger(entry.queued_position));
  const out = [];
  if (all) {
    if (queued.length > 0) {
      out.push(`Queued (${queued.length}):`);
      for (const entry of queued) out.push(`  ${entry.model}: ${entry.reason}`);
    }
    if (blocked.length > 0) {
      out.push(`Cannot run on this route (${blocked.length}):`);
      const groups = new Map();
      for (const entry of blocked) {
        const reason = typeof entry.reason === "string" && entry.reason !== "" ? entry.reason : "no reason given";
        groups.set(reason, [...(groups.get(reason) ?? []), entry.model]);
      }
      for (const [reason, names] of groups) {
        out.push(`  ${reason} (${names.length}):`);
        for (const name of names) out.push(`    ${name}`);
      }
    }
    return out;
  }
  const shown = listQueued ? queued.slice(0, 3) : [];
  if (shown.length > 0) {
    out.push("Queued next:");
    for (const entry of shown) out.push(`  ${entry.model}: position ${entry.queued_position}`);
  }
  const rest = queued.length - shown.length;
  if (rest > 0) out.push(`${rest} ${shown.length > 0 ? "more " : ""}queued.`);
  if (blocked.length > 0) {
    out.push(`${blocked.length} catalog ${blocked.length === 1 ? "model cannot" : "models cannot"} run on this route. Run with --all to list them.`);
  }
  return out;
}

/** MCP-001: `benchrouter evals model`, the route model page: result, latest run and its failing cases. */
export function renderEvalsModel(body) {
  const detail = body.detail ?? {};
  const result = detail.result;
  const graded = result
    ? gradedResultParts({ metric: result.quality_metric, score: result.quality_score, passCount: result.pass_count, cases: result.cases })
    : null;
  const out = [
    `${body.route_key} / ${body.model} · ${body.label}`,
    `Context: ${detail.evidence_view?.label ?? "Production"}; role ${detail.role ?? "none"}`,
    result
      ? `Result: ${graded ? graded.join("  ") : `pass ${result.pass_count ?? "-"}/${result.cases ?? "-"} (${metric(result.pass_rate, (v) => v.toFixed(3))})`}` +
        `  cost ${metric(result.actual_cost_usd, (v) => `$${v.toFixed(4)}`)}  p95 ${metric(result.p95_latency_ms, (v) => `${Math.round(v)}ms`)}`
      : "Result: not measured"
  ];
  const latest = detail.latest_eval;
  if (!latest) {
    out.push("No eval run of this model in this context.");
    printLines(out);
    return;
  }
  const cases = Array.isArray(latest.results) ? latest.results : [];
  out.push(`Latest run: ${latest.model_run_id ?? latest.id} ${latest.status ?? "unknown"}, ${localMinute(latest.decided_at ?? latest.created_at)}; ${cases.length} case(s)`);
  if (latest.failure) out.push(`Run failure: ${latest.failure.message ?? latest.failure.code ?? JSON.stringify(latest.failure)}`);
  const failing = cases.filter((row) => row.outcome !== "pass");
  // EVAL-004: on a graded run a failing case failed the scorer's pass check; its score still ranks the model.
  const gradedRun = isGradedMetric(latest.quality_metric);
  if (failing.length > 0) {
    out.push(`${gradedRun ? "Cases that failed the scorer pass check" : "Failing cases"}: ${failing.length}`);
    const width = Math.max(...failing.map((row) => row.case_id.length));
    for (const row of failing) {
      const notes = [row.output_archived ? "output archived" : null, row.output_cut_off ? "output cut off" : null].filter(Boolean);
      const score = gradedRun && Number.isFinite(row.result?.score) ? `score ${Math.round(row.result.score * 100)}%, ` : "";
      out.push(
        `  ${row.case_id.padEnd(width)}  ${(row.critical ? "critical" : "").padEnd(8)}  ${score}${row.outcome}${row.result?.error ? `: ${row.result.error}` : ""}` +
        `${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`
      );
    }
  }
  const earlier = (Array.isArray(detail.eval_history) ? detail.eval_history.length : 0) - 1;
  if (earlier > 0) out.push(`Earlier runs: ${earlier} (--json lists them)`);
  if (cases.length > 0) {
    out.push(`Full output of a case: ${cliCommand(`evals case-output ${body.route_key} --run ${latest.model_run_id} --case <case-id>`)}`);
  }
  if (failing.length > 0) {
    // EVAL-016: a repository route's eval lives in the repository; a hosted eval changes by pull, edit, draft, approve.
    out.push(detail.repo_owner_login
      ? "Think this case is scored wrong? Fix the case or scorer in the repository's eval files and push."
      : `Think this case is scored wrong? Run ${cliCommand(`evals pull ${body.route_key} --out eval.json`)}, edit the case or scorer, ` +
        `then run ${cliCommand("evals draft --from eval.json")} and run the approve command it prints.`);
  }
  printLines(out);
}

function blockText(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

/**
 * MCP-001: `benchrouter evals case-output` prints the model's output as it is. When the server
 * also sends the case's input, the expected answer and the scorer's reason, it prints each one
 * under its own label, so expected and actual sit together.
 */
export function renderCaseOutput(body) {
  const text = String(body.raw_output ?? "");
  const has = (field) => body[field] !== undefined && body[field] !== null;
  if (!["case_input", "expected_output", "scorer_reason"].some(has)) {
    process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    return;
  }
  const out = [];
  if (has("case_input")) out.push("Input:", blockText(body.case_input), "");
  if (has("expected_output")) out.push("Expected:", blockText(body.expected_output), "");
  out.push("Output:", body.raw_output === null || body.raw_output === undefined ? "(none captured)" : (text.endsWith("\n") ? text.slice(0, -1) : text));
  if (has("scorer_reason")) out.push("", `Scorer: ${blockText(body.scorer_reason)}`);
  printLines(out);
}

/** MCP-001: `benchrouter evals overview`, every route of the account and the open drafts. */
export function renderEvalsOverview(body) {
  const out = [`Account: ${body.account?.name ?? "?"} (${body.account?.id ?? "?"})${body.account?.guest ? ", guest" : ""}`];
  const routes = Array.isArray(body.routes) ? body.routes : [];
  out.push(routes.length > 0 ? "Routes:" : "No routes.");
  const width = Math.max(0, ...routes.map((route) => route.route_key.length));
  for (const route of routes) {
    out.push(
      `  ${route.route_key.padEnd(width)}  eval ${route.eval_state}  serving ${route.serving_model}${route.serving_model_evidenced === false ? " (no eval evidence)" : ""}` +
      `  saved $${formatUsd(route.saved_usd)}  (${route.source?.label ?? route.source?.kind ?? "?"})`
    );
  }
  const drafts = Array.isArray(body.open_drafts) ? body.open_drafts : [];
  if (drafts.length > 0) {
    out.push("Open drafts:");
    for (const draft of drafts) {
      out.push(`  ${draft.draft_id}  ${draft.name}  ${draft.route_key ?? "new route"}  created ${localMinute(draft.created_at)}  card ${draft.card_hash}`);
    }
  }
  const merge = body.chatgpt_merge;
  if (merge) {
    out.push(`ChatGPT routes: ${merge.pending} still being added${merge.failed.length > 0 ? `; could not add ${merge.failed.map((row) => `${row.name} (${row.reason})`).join(", ")}` : ""}`);
  }
  printLines(out);
}

export function renderEvalsVersions(body, nextCommand) {
  const { route_key: route, source, versions } = body;
  if (!versions.length) {
    return printLines([source === "hosted"
      ? `${route} · hosted eval (no approved versions).`
      : `${route} (${source} route): no hosted eval versions.`]);
  }
  const rows = versions.map((v) => [
    `${v.version_id}${v.is_current ? " [current]" : ""}`,
    `${v.case_count} ${v.case_count === 1 ? "case" : "cases"}`,
    v.unreadable ? "unreadable" : typeof v.scorer?.builtin === "string" ? v.scorer.builtin : "-",
    `judge ${v.unreadable ? "-" : v.judge_model ?? "none"}`,
    `original model ${v.unreadable ? "-" : v.original_model ?? "none"}`,
    localMinute(v.created_at),
    `via ${v.created_via}`
  ]);
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  printLines([
    `${route} · ${source} eval; current ${body.current_version_id ?? "none"}`,
    ...rows.map((row) => "  " + row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()),
    ...(nextCommand ? [`More: ${nextCommand}`] : [])
  ]);
}

/** EVAL-016: the card the person approves, as the server wrote it. */
export function renderEvalsDraft(body) {
  printLines([
    body.card_text,
    ...(body.replayed ? ["This request id already made this draft."] : []),
    `Approve with: ${cliCommand(`evals approve ${body.draft_id} --card ${body.card_hash} --yes`)}`
  ]);
}

/**
 * EVAL-016: the approval, whether its first search started, and the commands to run next. When the
 * search did not start, `searchStatus` (from `evals status`) says why; null when it could not be read.
 */
export function renderEvalsApprove(body, searchStatus = null) {
  const route = body.route_key;
  const out = [`Approved version ${body.version_id} for ${route}.${body.replayed ? " (already approved)" : ""}`];
  if (typeof body.group_id === "string" && body.group_id !== "") {
    out.push(`Group ID: ${body.group_id}. When the user switches the app to this route, create its API key with: ${cliCommand(`keys create --group-id ${body.group_id}`)}`);
  }
  if (body.result_set_id) {
    out.push(`The search started (result set ${body.result_set_id}).`);
  } else if (searchStatus?.summary || searchStatus?.waiting?.reason) {
    // A wait prints as the server words it (its summary and next steps), else its raw code.
    let reason = searchStatus.summary;
    if (!reason) {
      const { reason: code, until } = searchStatus.waiting;
      reason = until ? `${code} until ${localMinute(until)}` : code;
    }
    out.push(`The search did not start yet: ${reason}`);
    for (const step of Array.isArray(searchStatus.next) ? searchStatus.next : []) out.push(`  ${step.at ? `${localMinute(step.at)}  ` : ""}${step.text}`);
  } else {
    out.push(`The search did not start yet. To see why, run: ${cliCommand(`evals status ${route}`)}`);
  }
  out.push("Next:", `  ${cliCommand(`evals wait ${route} --timeout 45s`)}`, `  ${cliCommand(`evals results ${route}`)}`);
  printLines(out);
}

export function renderEvalsRun(body) {
  process.stdout.write(
    `Queued result set ${body.result_set_id} for ${body.route_key} / ${body.model} (${body.status})\n`
  );
}

/** ROUTE-005: how long a pick holds on a repository route. */
const BASELINE_FILE_NOTE = "On a repository route, this pick holds until a commit changes baseline.model or baseline.reasoning in .benchrouter/benchrouter.yml.";

export function renderBaselineSet(body, reasoningProfile) {
  const setting = reasoningProfile ? ` at ${reasoningProfile}` : "";
  if (body.outcome === "baseline_measurement_queued" || body.outcome === "baseline_measurement_pending") {
    // The server says whether the pick needs a new run; the CLI prints its words as they are.
    process.stdout.write(`${body.message}\n${BASELINE_FILE_NOTE}\n`);
    return;
  }
  if (body.already_baseline) {
    process.stdout.write(
      `${body.route_key}: ${body.baseline_model} is already the baseline${setting} for result set ${body.result_set_id}.\n`
    );
    return;
  }
  if (body.preview === true) {
    process.stdout.write(
      `${body.route_key}: the baseline of this pull request's preview is now ${body.baseline_model}${setting}. The route keeps its baseline until the pull request merges.\n`
    );
    return;
  }
  process.stdout.write(
    `${body.route_key}: baseline set to ${body.baseline_model}${setting} (was ${body.previous_model ?? "none"}) on ${body.result_set_id}.\n${BASELINE_FILE_NOTE}\n`
  );
}

/** ROUTE-004: the model a route serves and its generations. */
export function renderRoutePin(body) {
  const history = Array.isArray(body.history) ? body.history : [];
  printLines([
    `${body.route_key} serves ${body.model}${body.model_available === false ? " (unavailable: re-pin it)" : ""} (${body.route_id})`,
    `Re-pin: ${body.repin_blocked_reason ? `blocked (${body.repin_blocked_reason})` : "allowed"}`,
    ...(history.length > 0 ? ["History:"] : []),
    ...history.map((entry) => `  ${localMinute(entry.pinned_at)} to ${entry.ended_at ? localMinute(entry.ended_at) : "now"}  ${entry.model}`)
  ]);
}

export function renderRouteCreated(body) {
  printLines([
    `Created ${body.route_key} serving ${body.model} (${body.route_id})${body.group_created ? "; created its group" : ""}.`,
    `Point the app at it with a key: ${cliCommand(`keys create --group-id ${body.product?.productId ?? "<group-id>"}`)}`
  ]);
}

export function renderRouteRepinned(body) {
  printLines([`${body.route_key} now serves ${body.model} (was ${body.previous_model}); generation ${body.route_id}.`]);
}

/** ROUTE-006: `benchrouter routes activity`, the route's background eval activity. */
export function renderRouteActivity(body) {
  const a = body.eval_activity;
  const search = body.search_status;
  const searchLine = search
    ? `Production search: ${search.summary}${search.result_set_id ? ` (result set: ${search.result_set_id})` : ""}`
    : "Production search: unavailable";
  if (!a) {
    printLines([`${body.route_key}: no eval activity.`, searchLine]);
    return;
  }
  const tranche = a.current_tranche == null ? "Displayed tranche" : `Displayed tranche ${a.current_tranche}`;
  const out = [
    body.route_key,
    searchLine,
    `${tranche}: ${a.state} (${a.trigger ?? "no trigger"}); coverage ${a.coverage_status ?? "-"}`,
    `Tranche models: ${a.total_models} total; ${a.terminal_models} done (${a.uploaded_models} measured, ${a.reused_models} reused), ` +
      `${a.failed_models} failed, ${a.running_models} running, ${a.queued_models} queued, ${a.pending_models} pending, ${a.skipped_models} skipped`,
    `Activity result set: ${a.result_set_id ?? "none"}; requested ${localMinute(a.requested_at)}, started ${localMinute(a.started_at)}, completed ${localMinute(a.completed_at)}`
  ];
  if (a.github_run_url) out.push(`GitHub run: ${a.github_run_url}`);
  if (a.failure_display) {
    out.push(`${a.failure_display.title}${a.failure_display.runs ? ` (${a.failure_display.runs})` : ""}: ${a.failure_display.summary}`);
  }
  const recovery = a.failure_summary?.recovery;
  if (recovery && recovery.state !== "none") {
    out.push(`Recovery: ${recovery.state}, attempt ${recovery.attempt}${recovery.next_at ? `, next ${localMinute(recovery.next_at)}` : ""}`);
  }
  printLines(out);
}

/** RUN-001 R5: `benchrouter routes startup-failures`. */
export function renderStartupFailures(body) {
  const failures = Array.isArray(body.startup_failures) ? body.startup_failures : [];
  if (failures.length === 0) {
    printLines([`${body.route_key}: no blocked runner startup.`]);
    return;
  }
  const out = [];
  for (const failure of failures) {
    out.push(
      `${failure.context_key} (${failure.purpose}${failure.pr_number ? `, PR #${failure.pr_number}` : ""}): blocked ${localMinute(failure.blocked_at)}; ` +
      `automatic retry ${localMinute(failure.retry_at)}${failure.can_unblock ? `; ${cliCommand(`blocks unblock --route ${body.route_key}`)} clears it` : ""}`
    );
    out.push(`  ${failure.message}`);
    const details = failure.details;
    if (!details) {
      out.push("  No longer current: read the route again.");
      continue;
    }
    if (details.github_run_url) out.push(`  GitHub run: ${details.github_run_url}`);
    if (details.unavailable) out.push("  GitHub's annotations are not readable now.");
    for (const line of details.annotations ?? []) out.push(`  | ${line}`);
    if (details.truncated) out.push("  (annotations cut off)");
  }
  printLines(out);
}

/** SETUP-001: a setup agent's replacement model and the baselines the person may approve. */
export function renderSetupApproval(body) {
  const a = body.approval ?? {};
  const alternatives = Array.isArray(a.alternatives) ? a.alternatives : [];
  const width = Math.max(0, ...alternatives.map((alt) => alt.canonical_id.length));
  printLines([
    `${a.repo_full_name} ${a.route_key}: ${a.status}${a.status === "pending" ? `, expires ${localMinute(a.approval_expires_at)}` : ""}`,
    `Observed model: ${a.observed_model}${a.provider_ref && a.provider_ref !== a.observed_model ? ` (${a.provider_ref})` : ""}; catalog model ${a.canonical_original_model}`,
    `Recommended baseline: ${a.recommended_baseline_model}`,
    ...(a.selected_baseline_model ? [`Approved baseline: ${a.selected_baseline_model}`] : []),
    ...(alternatives.length > 0 ? ["Alternatives:"] : []),
    ...alternatives.map((alt) =>
      `  ${alt.canonical_id.padEnd(width)}  ${alt.relation_type}  ${alt.tier}` +
      `${typeof alt.price_multiple === "number" ? `  ${alt.price_multiple.toFixed(2)}x price` : ""}  ${alt.reason}`),
    ...(a.status === "pending" ? [`Approve with: ${cliCommand(`setup approve ${a.context_id} --model <model-id>`)}`] : [])
  ]);
}

export function renderArchive(body) {
  process.stdout.write(`Archived ${body.route_key} at ${localMinute(body.archived_at)}.\n`);
}

export function renderUnarchive(body) {
  process.stdout.write(`Unarchived ${body.route_key} (${body.route_id}).\n`);
}

export function renderProposalsList(body) {
  const proposals = Array.isArray(body?.proposals) ? body.proposals : [];
  if (proposals.length === 0) {
    process.stdout.write("No catalog proposals.\n");
    return;
  }
  for (const proposal of proposals) {
    process.stdout.write(
      `- ${proposal.id}: ${proposal.kind ?? "-"} ${proposal.resolution ?? "-"}${proposal.canonical_id ? ` ${proposal.canonical_id}` : ""}\n`
    );
  }
}

/** GET /v1/admin/providers returns { object: "list", data: [...] }. Never secrets. */
export function renderProvidersList(body) {
  const data = Array.isArray(body?.data) ? body.data : [];
  if (data.length === 0) {
    process.stdout.write("No providers.\n");
    return;
  }
  for (const provider of data) {
    const disabled = provider.disabled_at ? `; disabled ${provider.disabled_at}` : "";
    process.stdout.write(
      `- ${provider.id}: key ${provider.key_set ? "yes" : "no"}; routable ${provider.routable ? "yes" : "no"}; ` +
        `smoke ${provider.smoke_status ?? "unverified"}${disabled}\n`
    );
  }
}

export function renderProposalDecision(proposalId, body, action) {
  process.stdout.write(
    `Proposal ${proposalId}: ${body.resolution ?? action}${body.already_resolved ? " (already resolved)" : ""}\n`
  );
}

/**
 * PUT .../key returns
 * { provider, action, fingerprint, smoke_status, disabled_at, routable, effective_base_url }.
 * The fingerprint is derived from the secret, so it stays out of human output.
 */
export function renderProviderKeySet(body, provider) {
  printLines([
    `Stored provider key for ${body.provider ?? provider} (${body.action ?? "saved"}).`,
    `Smoke status: ${body.smoke_status ?? "unverified"}; routable ${body.routable ? "yes" : "no"}`,
    ...(body.effective_base_url ? [`Effective base URL: ${body.effective_base_url}`] : []),
    "Run `admin providers smoke` to make it routable."
  ]);
}

/** DELETE .../key returns { provider, deleted }. */
export function renderProviderKeyDelete(body, provider) {
  process.stdout.write(`Deleted provider key for ${body.provider ?? provider}.\n`);
}

/** POST|DELETE .../disable returns { provider, disabled_at, routable? }. */
export function renderProviderDisableState(body, provider, action) {
  if (action === "enable") {
    process.stdout.write(`Cleared the disable override for ${body.provider ?? provider}.\n`);
    return;
  }
  process.stdout.write(
    `Disabled ${body.provider ?? provider} at ${body.disabled_at ?? "now"}; routable ${body.routable ? "yes" : "no"}.\n`
  );
}

/** POST .../smoke returns { status, latency_ms, reason?, http_status? }. */
export function renderProviderSmoke(body, provider) {
  const latency = body.latency_ms == null ? "" : `; ${body.latency_ms}ms`;
  const reason = body.reason ? `; ${body.reason}` : "";
  const httpStatus = body.http_status == null ? "" : `; HTTP ${body.http_status}`;
  process.stdout.write(`Smoke ${body.status ?? "unknown"} for ${provider}${latency}${reason}${httpStatus}\n`);
}

/** GET /v1/admin/catalog returns { object: "list", data: AdminCatalogModelView[] }. */
export function renderAdminCatalogShow(body) {
  const models = Array.isArray(body?.data) ? body.data : [];
  process.stdout.write(`Catalog models: ${models.length}\n`);
  for (const model of models) {
    const targets = Array.isArray(model.targets) ? model.targets : [];
    process.stdout.write(
      `- ${model.canonical_id}: ${model.status ?? "unknown"}; candidate ${model.candidate_standing ?? "?"}; ` +
        `serving ${model.serving_standing ?? "?"}; targets ${targets.length}\n`
    );
  }
}

/** GET /v1/admin/catalog/activity returns { ok: true, activity: [...] }. */
export function renderAdminCatalogActivity(body) {
  const rows = Array.isArray(body?.activity) ? body.activity : [];
  if (rows.length === 0) {
    process.stdout.write("No catalog activity.\n");
    return;
  }
  process.stdout.write(`Catalog activity entries: ${rows.length}\n`);
  for (const row of rows) {
    const publication = row.publication_status ? `; publication ${row.publication_status}` : "";
    process.stdout.write(
      `- ${row.occurred_at}: ${row.action} ${row.subject_type}/${row.subject_key}` +
        ` (${row.canonical_id ?? "-"}); source ${row.source ?? "-"}${publication}\n`
    );
  }
}

/** GET /v1/admin/catalog/observations returns { object: "list", data: [...] }. */
export function renderAdminObservationsList(body) {
  const rows = Array.isArray(body?.data) ? body.data : [];
  if (rows.length === 0) {
    process.stdout.write("No catalog observations.\n");
    return;
  }
  process.stdout.write(`Observations: ${rows.length}\n`);
  for (const row of rows) {
    process.stdout.write(
      `- ${row.id} ${row.observed_at}: ${row.source}${row.source_version ? `@${row.source_version}` : ""}` +
        ` ${row.subject_kind}; canonical ${row.canonical_id ?? "-"}; action ${row.derived_action ?? "none"}` +
        `${row.match_confidence ? `; match ${row.match_confidence}` : ""}\n`
    );
  }
}

/** POST /v1/admin/catalog/observations returns { ok: true, observation }. */
export function renderAdminObservationCreate(body) {
  const observation = body.observation ?? {};
  printLines([
    `Recorded observation ${observation.id ?? "unknown"}.`,
    `Source: ${observation.source ?? "unknown"}${observation.source_version ? `@${observation.source_version}` : ""}`,
    `Subject: ${observation.subject_kind ?? "unknown"}; canonical ${observation.canonical_id ?? "none"}`,
    `Derived action: ${observation.derived_action ?? "none"}`,
    ...(observation.proposal_id ? [`Proposal: ${observation.proposal_id}`] : [])
  ]);
}

/** GET /v1/admin/catalog/mappings returns { ok: true, mappings: [...] }. */
export function renderAdminMappingsList(body) {
  const mappings = Array.isArray(body?.mappings) ? body.mappings : [];
  if (mappings.length === 0) {
    process.stdout.write("No mapping work waiting for a decision.\n");
    return;
  }
  process.stdout.write(`Mappings awaiting a decision: ${mappings.length}\n`);
  for (const mapping of mappings) {
    const candidates = Array.isArray(mapping.candidate_ids) ? mapping.candidate_ids : [];
    process.stdout.write(
      `- ${mapping.source}:${mapping.raw_source_id} (${mapping.observed_at})` +
        `${mapping.match_confidence ? `; match ${mapping.match_confidence}` : ""}` +
        `${candidates.length > 0 ? `; candidates ${candidates.join(", ")}` : ""}` +
        `${mapping.reason ? `; ${mapping.reason}` : ""}\n`
    );
  }
}

/** POST resolve/ignore returns { ok, source, raw_source_id, decision, canonical_id }. */
export function renderAdminMappingDecision(body, { source, rawSourceId }) {
  const canonical = body.canonical_id ? ` -> ${body.canonical_id}` : "";
  process.stdout.write(
    `Mapping ${body.source ?? source}:${body.raw_source_id ?? rawSourceId} ${body.decision ?? "decided"}${canonical}.\n`
  );
}

/** GET /v1/admin/model-id-maps returns { object: "list", data: [{ provider, pairs }] }. */
export function renderAdminModelIdMaps(body) {
  const maps = Array.isArray(body?.data) ? body.data : [];
  if (maps.length === 0) {
    process.stdout.write("No provider model-id maps.\n");
    return;
  }
  for (const entry of maps) {
    const pairs = Array.isArray(entry.pairs) ? entry.pairs : [];
    process.stdout.write(`${entry.provider}: ${pairs.length} pair${pairs.length === 1 ? "" : "s"}\n`);
    for (const pair of pairs) {
      process.stdout.write(`  ${pair.canonical_id} -> ${pair.provider_model_id}\n`);
    }
  }
}

/** POST /v1/admin/catalog/rebuild-snapshot. */
export function renderAdminCatalogRebuild(body) {
  process.stdout.write(
    `Catalog snapshot rebuilt: models=${body.models ?? "?"} targets=${body.targets ?? "?"} version=${body.version ?? "?"}\n`
  );
}

/**
 * POST /v1/admin/catalog/refresh-report returns a CatalogRefreshReport.
 * execution is "report_only" and writes_performed is false.
 */
export function renderAdminCatalogRefreshReport(body) {
  const health = body.source_health ?? {};
  const current = body.current ?? {};
  const discovery = body.discovery ?? {};
  const proposed = body.proposed ?? {};
  printLines([
    `Catalog refresh report ${body.run_id ?? "unknown"} (${body.generated_at ?? "unknown time"})`,
    `Execution: ${body.execution ?? "unknown"}; writes performed: ${body.writes_performed === false ? "no" : "yes"}`,
    `Automation mode: ${body.automation_mode ?? "unknown"}`,
    `OpenRouter: ${health.openrouter?.status ?? "unknown"} (${health.openrouter?.count ?? "?"})`,
    `Artificial Analysis: ${health.artificial_analysis?.status ?? "unknown"} (${health.artificial_analysis?.count ?? "?"})`,
    `Current: ${current.registry_models ?? "?"} models; ${current.routing_targets ?? "?"} targets; ` +
      `${current.pending_proposals ?? "?"} pending proposals`,
    `Discovery: ${discovery.desired_models ?? "?"} desired models`,
    `Expected eval requests: ${body.expected_eval_requests?.count ?? "?"}`
  ]);
  for (const [key, rows] of Object.entries(proposed)) {
    if (Array.isArray(rows) && rows.length > 0) {
      process.stdout.write(`- proposed ${key}: ${rows.length}\n`);
    }
  }
}

/**
 * POST /v1/admin/catalog/drain-outbox returns one bounded drain result. Counts
 * describe completed work and the durable backlog that remains for later runs.
 */
export function renderAdminCatalogDrainOutbox(body) {
  printLines([
    `Catalog work selected: ${body.selected ?? "?"} across ${body.batches ?? "?"} batch(es)`,
    `Published: ${body.published ?? "?"}; scheduled: ${body.scheduled ?? "?"}; no-op: ${body.noop ?? "?"}`,
    `Deferred: ${body.deferred ?? "?"}; failed: ${body.failed ?? "?"}`,
    `Budget exhausted: ${body.budget_exhausted === true ? "yes" : "no"}`,
    `Remaining backlog: ${body.remaining_outbox ?? "?"} outbox event(s); ` +
      `${body.remaining_eval_requests ?? "?"} eval request(s)`
  ]);
}

/**
 * POST .../refresh-preview returns
 * { ok, outcome: { outcome, reason?, route_key, result_set_id }, plan: { result_set_id, models } }.
 */
export function renderEvalsRefreshPreview(body) {
  const outcome = body.outcome ?? {};
  const models = Array.isArray(body.plan?.models) ? body.plan.models : [];
  printLines([
    `${outcome.route_key ?? "unknown route"}: preview ${outcome.outcome ?? "unknown"}` +
      `${outcome.reason ? ` (${outcome.reason})` : ""}`,
    `Result set: ${outcome.result_set_id ?? body.plan?.result_set_id ?? "unknown"}`,
    `Model runs planned: ${models.length}`
  ]);
}

// RUN-001 R5: one line per block, then one line per repository for Unblock.
function blockScope(block) {
  return block?.route_key ? `route ${block.route_key}` : block?.context_key ? `context ${block.context_key}` : "repository";
}

export function renderBlocksList(repos) {
  if (!Array.isArray(repos) || repos.length === 0) {
    process.stdout.write("No repositories.\n");
    return;
  }
  for (const repo of repos) {
    const blocks = Array.isArray(repo.blocks) ? repo.blocks : [];
    if (blocks.length === 0) {
      process.stdout.write(`${repo.repo_full_name}: nothing blocked\n`);
      continue;
    }
    for (const block of blocks) {
      const when = block.until ? `until ${block.until}` : block.since ? `since ${block.since}` : "";
      const mode = block.clearable ? "unblock clears it" : block.recheckable ? "unblock re-checks it" : "external";
      const fields = [repo.repo_full_name, block.kind, blockScope(block), when, `(${mode})`, block.reason ?? "", `How to clear: ${block.how_to_clear ?? ""}`];
      process.stdout.write(`${fields.filter((field) => field.length > 0).join("  ")}\n`);
    }
  }
}

export function renderUnblock(repos) {
  if (!Array.isArray(repos) || repos.length === 0) {
    process.stdout.write("No repository you own matched.\n");
    return;
  }
  for (const repo of repos) {
    const cleared = Array.isArray(repo.cleared) ? repo.cleared : [];
    const still = Array.isArray(repo.still_blocked) ? repo.still_blocked : [];
    const woke = Array.isArray(repo.woke) ? repo.woke : [];
    const refresh = Array.isArray(repo.refresh_contexts) ? repo.refresh_contexts : [];
    const failed = Array.isArray(repo.failed_while_blocked) ? repo.failed_while_blocked : [];
    if (repo.nothing_blocked && cleared.length === 0) {
      process.stdout.write(still.length === 0
        ? `${repo.repo_full_name}: nothing blocked\n`
        : `${repo.repo_full_name}: nothing to clear; still blocked: ${still.map((block) => `${block.kind} (${blockScope(block)})`).join(", ")}\n`);
      continue;
    }
    const parts = [
      cleared.length === 0 ? "cleared nothing" : `cleared ${cleared.map((block) => `${block.kind} (${blockScope(block)}${block.via === "recheck" ? ", GitHub re-check" : ""})`).join(", ")}`,
      woke.length === 0 ? "woke no queued evaluation" : `woke ${woke.map((set) => set.result_set_id).join(", ")}`
    ];
    if (refresh.length > 0) parts.push(`snapshot refresh restarted for ${refresh.join(", ")}`);
    if (still.length > 0) parts.push(`still blocked: ${still.map((block) => `${block.kind} (${blockScope(block)}): ${block.how_to_clear}`).join("; ")}`);
    if (failed.length > 0) parts.push(`failed while blocked: ${failed.map((set) => `${set.result_set_id} (${cliCommand(`evals retry --result-set ${set.result_set_id}`)})`).join(", ")}`);
    process.stdout.write(`${repo.repo_full_name}: ${parts.join("; ")}\n`);
  }
}

export function renderEvalsRetry(body) {
  const source = body.source_result_set_id ? ` (from ${body.source_result_set_id})` : "";
  const lines = {
    created: `${body.route_key}: created ${body.result_set_id} rerunning ${(body.models ?? []).join(", ")}${source}`,
    woken: `${body.route_key}: woke ${body.result_set_id} for the dispatcher`,
    finalizing: `${body.route_key}: ${body.source_result_set_id} is finishing; nothing to retry`,
    nothing_to_retry: `${body.route_key}: nothing to retry${source}`
  };
  process.stdout.write(`${lines[body.outcome] ?? `${body.route_key}: unexpected retry answer`}\n`);
}

export function renderEvalsFullRefresh(body) {
  process.stdout.write(`Queued full refresh ${body.result_set_id} for ${body.route_key} (${body.status}).\n`);
}

export function renderApiKeyState(body, keyId, enabled) {
  const key = body.api_key ?? {};
  process.stdout.write(`${enabled ? "Enabled" : "Disabled"} API key ${key.id ?? keyId}${key.name ? ` (${key.name})` : ""}.\n`);
}

export function renderAutoReloadSetup(body) {
  printLines([
    `Checkout URL:\n${body.checkout_url}`,
    "Open that URL in a browser to save the card. Automatic reload turns on after Stripe confirms it."
  ]);
}

export function renderAutoReloadDisable(body) {
  process.stdout.write(`Automatic reload is ${body.auto_reload?.enabled ? "still on" : "off"} (${body.auto_reload?.state ?? "unknown"}).\n`);
}

export function renderDatabricksConnected(result) {
  process.stdout.write(`Connected Databricks. Binding ${result.binding_id}; agent job ${result.agent_job_id}.\n`);
  if (result.note) process.stdout.write(`${result.note}\n`);
  for (const item of result.setup_items) process.stdout.write(`${item.kind} ${item.target}: ${item.state}\n`);
}

// Keep the text view organized around the admin's tasks. JSON retains the server read.
const dbxValue = (value) => value ?? '(not set)';
const dbxIndentedLines = (text, indent = '    ') => text.split('\n').map((line) => `${indent}${line}`);
function databricksFailureLines(failure, indent = '  ') {
  if (!failure) return [];
  return [
    `${indent}${failure.title}`,
    `${indent}${failure.message}`,
    `${indent}Owner: ${failure.owner}; code: ${failure.code}; failed: ${dbxValue(failure.failed_at)}`
  ];
}
function databricksEvalLines(e) {
  const lines = [
    `  ${e.route_key}: ${e.state}`,
    `    Folder: ${e.eval_folder}`,
    `    Revision: desired ${e.desired_revision}; active ${dbxValue(e.active_revision)}; digest ${dbxValue(e.active_digest)}`,
    `    Eval ${e.id}; binding ${e.binding_id}; updated ${localMinute(e.updated_at)}`
  ];
  if (e.grant_needed) {
    const g = e.grant_needed;
    lines.push(`    ${g.title}`, `    ${g.message}`, `    Owner: ${g.owner}; pending since ${dbxValue(g.since)}`);
    for (const grant of g.grants) {
      lines.push(`    Missing ${grant.kind}: ${grant.missing}`, ...dbxIndentedLines(grant.fix, '      '));
      if (grant.command !== null) lines.push(...dbxIndentedLines(grant.command, '      '));
    }
  }
  return lines;
}
function databricksLeftoverLines(steps, heading = 'Leftovers') {
  const lines = [heading];
  if (!steps.length) lines.push('  None.');
  for (const step of steps) {
    lines.push(`  ${step.kind}: ${step.id}`, `    Binding ${step.binding_id}; actor ${step.actor}; reason ${step.reason}`);
    // Add display indentation to each line without changing the server text.
    lines.push(...dbxIndentedLines(step.instruction));
    if (step.kind === 'grant' || step.kind === 'revoke') {
      const action = step[step.kind];
      lines.push(`    Action: ${action.action}; target: ${spStepTarget(action)}`);
    }
    if (step.command !== null) lines.push(...dbxIndentedLines(step.command));
  }
  return lines;
}
export function renderDatabricksRead(value) {
  if (!value.bindings.length) { process.stdout.write('No Databricks bindings.\n'); return; }
  const hosts = new Map();
  for (const detail of value.bindings) {
    const b = detail.binding;
    const jobLink = (id) => id ? `https://${b.host}/jobs/${id}` : '(not set)';
    const lines = [
      `${b.host} | ${bindingStateLabel[b.state]} (${b.state})`,
      `  Last check-in: ${dbxValue(b.last_poll_at)}; cadence: ${b.cadence_seconds} seconds`,
      `  Agent SP application id: ${b.agent_sp_application_id}`,
      `  Catalog/schema: ${b.catalog}.${b.schema}`,
      `  Results group: ${dbxValue(b.results_group)}; manage group: ${dbxValue(b.manage_group)}`,
      `  Agent job (last runs): ${jobLink(b.agent_job_id)}`,
      `  Eval job (last runs): ${jobLink(b.eval_job_id)}`,
      `  Binding: ${b.id}; account: ${b.account_id}; workspace: ${b.workspace_id}`,
      `  Databricks account: ${dbxValue(b.databricks_account_id)}; warehouse: ${dbxValue(b.warehouse_id)}`,
      `  Secret scope: ${dbxValue(b.secret_scope)}; agent version: ${dbxValue(b.last_agent_version)}`,
      `  Created: ${localMinute(b.created_at)}; updated: ${localMinute(b.updated_at)}`,
      `  Disconnect requested: ${dbxValue(b.disconnect_requested_at)}; closed reason: ${dbxValue(b.closed_reason)}`,
      '', 'Setup items'
    ];
    if (!detail.setup_items.length) lines.push('  None.');
    for (const item of detail.setup_items) {
      lines.push(`  ${item.kind} ${item.target}: ${item.state}`, `    Queued: ${localMinute(item.queued_at)}`,
        ...databricksFailureLines(item.failure, '    '));
    }
    lines.push('', 'Exposures');
    if (!detail.exposures.length) lines.push('  None.');
    for (const e of detail.exposures) {
      lines.push(`  ${e.route_key}: ${e.state}`, `    Endpoint: ${e.endpoint_name}`, `    Provider service: ${e.provider_service_name}`,
        `    Updated: ${localMinute(e.updated_at)}`, ...databricksFailureLines(e.failure, '    '));
    }
    lines.push('', 'Evals');
    if (!detail.evals.length) lines.push('  None.');
    for (const e of detail.evals) lines.push(...databricksEvalLines(e));
    lines.push('', 'Routes');
    if (!detail.routes.length) lines.push('  None.');
    for (const r of detail.routes) lines.push(`  ${r.route_key} (${r.name}): ${r.model}; eval source: ${dbxValue(r.eval_source)}`);
    lines.push('', 'Setup failure', ...(detail.setup_failure ? databricksFailureLines(detail.setup_failure) : ['  None.']));
    lines.push('', 'Disconnect failure', ...(detail.disconnect_failure ? databricksFailureLines(detail.disconnect_failure) : ['  None.']));
    if (!hosts.has(b.host)) hosts.set(b.host, { bindings: [], leftovers: new Map() });
    const group = hosts.get(b.host);
    group.bindings.push(lines.join('\n'));
    for (const step of detail.cleanup_pending) {
      const key = JSON.stringify([step.binding_id, step.kind, step.id]);
      if (!group.leftovers.has(key)) group.leftovers.set(key, step);
    }
  }
  const views = Array.from(hosts, ([host, group]) => [
    ...group.bindings,
    databricksLeftoverLines([...group.leftovers.values()], `Leftovers on ${host}`).join('\n')
  ].join('\n\n'));
  process.stdout.write(`${views.join('\n\n')}\n`);
}
export function renderDatabricksEval(value) {
  const lines = ['Eval registered. Folder and cases-table grants applied.', ...databricksEvalLines(value.eval),
    value.agent_started ? 'The recorded agent job was started.' : 'The recorded agent job is absent. No agent job was started.', value.note,
    ...value.secret_acl_applied.map((scope) => `Secret scope ${scope}: READ applied.`), 'Secret READ grants to run:'];
  lines.push(...(value.secret_acl_commands.length ? value.secret_acl_commands : ['  None.']));
  process.stdout.write(`${lines.join('\n')}\n`);
}
export function renderDatabricksDisconnect(value) {
  const lines = [];
  if (Object.hasOwn(value, 'closed_binding_id')) {
    lines.push(value.closed_binding_id ? `Reclaimed binding ${value.closed_binding_id}.` : 'No open binding to reclaim.');
  } else {
    lines.push(value.disconnect_sent ? `Disconnect sent. Binding is ${value.state}.` : `Binding is already ${value.state}. No disconnect was sent.`);
    if (value.disconnect_sent) lines.push(`Cleanup: ${value.cleanup}; disconnect requested: ${dbxValue(value.disconnect_requested_at)}`);
  }
  for (const e of value.closed_exposures ?? []) lines.push(`Closed exposure: ${e.endpoint_name}; provider service: ${e.provider_service_name}`);
  for (const [label, items] of [['Deleted', value.deleted], ['Already absent', value.absent], ['Skipped (held by an open binding)', value.skipped], ['Left in Databricks', value.remaining]]) {
    lines.push(`${label}:`);
    lines.push(...(items.length ? items.map((s) => `  ${s.kind}: ${s.id}`) : ['  None.']));
  }
  if (value.cleanup_pending) lines.push(...databricksLeftoverLines(value.cleanup_pending));
  process.stdout.write(`${lines.join('\n')}\n`);
}
