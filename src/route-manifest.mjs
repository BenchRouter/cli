import { readFileSync } from "node:fs";
import path from "node:path";
import { LineCounter, parse as parseYaml, parseDocument, visit } from "yaml";

export const ROUTE_MANIFEST_RELATIVE_PATH = ".benchrouter/benchrouter.yml";

class ManifestFieldError extends Error {
  constructor(fieldPath, requirement) {
    super(`${fieldPath} ${requirement}`);
    this.fieldPath = fieldPath;
  }
}

export function readRouteManifest(root) {
  const manifestPath = path.join(root, ROUTE_MANIFEST_RELATIVE_PATH);
  let source;
  try {
    source = readFileSync(manifestPath, "utf8");
  } catch (error) {
    // A read error names the path, never file content.
    throw new Error(`${ROUTE_MANIFEST_RELATIVE_PATH} is not valid YAML: ${error instanceof Error ? error.message : "read failed"}`);
  }
  const { doc, problem } = parseYamlDocument(source);
  if (problem) throw new Error(`${ROUTE_MANIFEST_RELATIVE_PATH} is not valid YAML: ${problem}`);
  return normalizeRouteManifest(doc.toJS());
}

/**
 * Every string in routes[].eval_pack.case_refs with its field, read without the strict checks,
 * so doctor names a missing case file even when another field of the manifest is invalid.
 * Returns [] when the file is unreadable or has no routes list.
 */
export function rawCaseRefs(root) {
  let parsed;
  try {
    parsed = parseYaml(readFileSync(path.join(root, ROUTE_MANIFEST_RELATIVE_PATH), "utf8"));
  } catch {
    return [];
  }
  const routes = Array.isArray(parsed?.routes) ? parsed.routes : [];
  return routes.flatMap((route, index) => {
    const refs = route?.eval_pack?.case_refs;
    if (!Array.isArray(refs)) return [];
    const routeId = typeof route.route_id === "string" && route.route_id.trim() ? route.route_id.trim() : `routes[${index}]`;
    return refs.flatMap((ref, refIndex) => typeof ref === "string" && ref.trim()
      ? [{ routeId, field: `eval_pack.case_refs[${refIndex}]`, ref: ref.trim() }]
      : []);
  });
}

/**
 * Parses YAML and names its first problem only by the parser's error code and the line and
 * column. Parser messages quote the file (a bad version, an alias name, source lines), and the
 * file may hold secrets, so no parser text is ever printed. An alias with no anchor is not a parse
 * error, but turning the document into data throws with the alias name, so it is reported here.
 */
export function parseYamlDocument(source, options = {}) {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, { ...options, lineCounter });
  const at = (position) => (position ? ` at line ${position.line}, column ${position.col}` : "");
  const error = doc.errors[0];
  if (error) return { doc, problem: `${error.code ?? "PARSE_ERROR"}${at(error.linePos?.[0])}` };
  let problem = null;
  visit(doc, {
    Alias(_, node) {
      if (node.resolve(doc)) return undefined;
      problem = `UNRESOLVED_ALIAS${at(Array.isArray(node.range) ? lineCounter.linePos(node.range[0]) : null)}`;
      return visit.BREAK;
    }
  });
  return { doc, problem };
}

export function normalizeRouteManifest(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${ROUTE_MANIFEST_RELATIVE_PATH} must contain a YAML object.`);
  }
  if (!Array.isArray(parsed.routes) || parsed.routes.length === 0) {
    throw new Error(`${ROUTE_MANIFEST_RELATIVE_PATH} must declare at least one route.`);
  }
  return {
    product: normalizeProduct(parsed.product),
    routes: parsed.routes.map(normalizeRoute)
  };
}

function normalizeProduct(product) {
  const value = objectValue(product, `${ROUTE_MANIFEST_RELATIVE_PATH}.product`);
  return {
    slug: requiredString(value.slug, `${ROUTE_MANIFEST_RELATIVE_PATH}.product.slug`),
    repo: requiredString(value.repo, `${ROUTE_MANIFEST_RELATIVE_PATH}.product.repo`),
    defaultBranch: requiredString(value.default_branch, `${ROUTE_MANIFEST_RELATIVE_PATH}.product.default_branch`)
  };
}

function normalizeRoute(route, index) {
  const prefix = `${ROUTE_MANIFEST_RELATIVE_PATH}.routes[${index}]`;
  const value = objectValue(route, prefix);
  const callSite = objectValue(value.call_site, `${prefix}.call_site`);
  // ROUTE-005: the baseline lives in `baseline:`. The old `seed:` block fails with the fix.
  if (value.seed !== undefined) {
    const old = value.seed && typeof value.seed === "object" ? value.seed.baseline_model ?? value.seed.incumbent_model : undefined;
    const model = typeof old === "string" && old.trim() !== "" ? old.trim() : "<model-id>";
    throw new Error(`${prefix}.seed.baseline_model moved to baseline.model. Replace "seed: {baseline_model: ${model}}" with "baseline: {model: ${model}}".`);
  }
  const baseline = objectValue(value.baseline, `${prefix}.baseline`);
  const evalPack = objectValue(value.eval_pack, `${prefix}.eval_pack`);
  const metadata = value.metadata && typeof value.metadata === "object" && !Array.isArray(value.metadata)
    ? value.metadata
    : {};
  if (!Array.isArray(value.code_refs) || value.code_refs.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
    throw new Error(`${prefix}.code_refs must be an array of paths.`);
  }
  if (!Array.isArray(evalPack.case_refs) || evalPack.case_refs.length === 0) {
    throw new Error(`${prefix}.eval_pack.case_refs must include at least one path.`);
  }
  const caseRefs = evalPack.case_refs.map((entry, caseIndex) => requiredString(entry, `${prefix}.eval_pack.case_refs[${caseIndex}]`));
  const evalMode = evalPack.mode === "repository_executable" ? "repository_executable" : "isolated_replay";
  // The signed runtime reads this copy of the call site's family.
  if (evalMode === "repository_executable") {
    requiredExecutableApiFamily(evalPack.api_family, `${prefix}.eval_pack.api_family`);
  }
  const inputRefs = evalMode === "repository_executable"
    ? requiredStringList(evalPack.input_refs, `${prefix}.eval_pack.input_refs`)
    : [];
  const acceptanceRefs = evalMode === "repository_executable"
    ? requiredStringList(evalPack.acceptance_refs, `${prefix}.eval_pack.acceptance_refs`)
    : [];
  return {
    routeId: requiredString(value.route_id, `${prefix}.route_id`),
    slug: requiredString(value.id, `${prefix}.id`),
    name: requiredString(value.name, `${prefix}.name`),
    codeRefs: value.code_refs.map((entry) => entry.trim()),
    callSiteBaseUrlEnv: requiredString(callSite.base_url_env, `${prefix}.call_site.base_url_env`),
    // EVAL-012: the protocol the call site speaks; it chooses the base URL value.
    callSiteApiFamily: optionalString(callSite.api_family),
    providerId: optionalString(callSite.provider_id),
    providerRef: optionalString(callSite.provider_ref),
    baselineModel: requiredString(baseline.model, `${prefix}.baseline.model`),
    baselineReasoning: optionalReasoningProfile(baseline.reasoning, `${prefix}.baseline.reasoning`),
    evalArchetype: optionalString(metadata.eval_archetype),
    evalMode,
    configPath: optionalString(evalPack.config_path),
    // EVAL-012: an executable pack has no scorer (its runtime reads result_path); isolated replay may declare one.
    scorerPath: evalMode === "repository_executable" || evalPack.scorer === undefined ? "" : requiredString(evalPack.scorer, `${prefix}.eval_pack.scorer`),
    casesPath: caseRefs[0],
    caseRefs,
    workflowPath: requiredString(evalPack.workflow, `${prefix}.eval_pack.workflow`),
    resultSchema: requiredString(evalPack.result_schema, `${prefix}.eval_pack.result_schema`),
    repositoryExecutableRefs: evalMode === "repository_executable"
      ? Array.from(new Set([
          // EVAL-012: the lockfile is relative to working_directory (the repository root when absent).
          path.posix.normalize(path.posix.join(
            typeof evalPack.working_directory === "string" && evalPack.working_directory !== "" ? evalPack.working_directory : ".",
            // Validated as present, then used exactly as written, as init sends it.
            requiredString(evalPack.lockfile, `${prefix}.eval_pack.lockfile`) && evalPack.lockfile
          )),
          ...caseRefs,
          ...inputRefs,
          ...acceptanceRefs
        ]))
      : []
  };
}

function requiredExecutableApiFamily(value, label) {
  if (value !== "openai_chat_completions" && value !== "anthropic_messages" && value !== "openai_responses") {
    throw new Error(`${label} must be openai_chat_completions, anthropic_messages, or openai_responses.`);
  }
  return value;
}

function requiredStringList(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must include at least one path.`);
  }
  return value.map((entry, index) => requiredString(entry, `${label}[${index}]`));
}

function objectValue(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ManifestFieldError(label, "must be an object.");
  }
  return value;
}

function requiredString(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ManifestFieldError(label, "is required.");
  }
  return value.trim();
}

/**
 * ROUTE-005: `baseline.reasoning` is a setting written as key@revision, the form `baseline set
 * --reasoning-profile` takes (for example effort:low@2). Omitted means the model as sent.
 */
function optionalReasoningProfile(value, label) {
  if (value === undefined || value === null) return null;
  const text = typeof value === "string" ? value.trim() : "";
  const at = text.lastIndexOf("@");
  const key = at > 0 ? text.slice(0, at) : "";
  const revision = at > 0 ? text.slice(at + 1) : "";
  const keyOk = key !== "" && [...key].every((char) => char !== "@" && char.trim() !== "");
  // The same rule as `baseline set --reasoning-profile`: a plain non-negative integer, no leading zero.
  const revisionOk = revision !== "" && [...revision].every((char) => char >= "0" && char <= "9")
    && Number.isSafeInteger(Number(revision)) && String(Number(revision)) === revision;
  if (!keyOk || !revisionOk) {
    throw new ManifestFieldError(label, "must be a setting written as key@revision, for example effort:low@2. Omit it for the model as sent.");
  }
  return text;
}

function optionalString(value) {
  return typeof value === "string" ? value.trim() : "";
}
