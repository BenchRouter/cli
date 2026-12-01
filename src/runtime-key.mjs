import { realpathSync } from "node:fs";
import path from "node:path";
import { RUNTIME_KEY_PATH } from "./generated-kit.mjs";

export function validateApiKeyEnv(name) {
  if (name === undefined || /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return name;
  throw new Error("--api-key-env must be an environment variable name, such as OPENAI_API_KEY.");
}

export function runtimeKeyPrefix(key, prefix) {
  const max = Math.min(16, key.length - 8);
  if (typeof prefix === "string" && prefix.length <= max && key.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(prefix)) return prefix;
  const sample = key.slice(0, Math.max(0, max));
  return sample && /^[A-Za-z0-9_-]+$/.test(sample) ? sample : "(prefix unavailable)";
}

export function redactRuntimeKeys(message) {
  return message.replace(/br_(?:live|test)_[A-Za-z0-9_-]{9,}/g, (key) => runtimeKeyPrefix(key) + "…");
}

export function runtimeKeyInstructions(prefix, outputDir, apiKeyEnv) {
  const file = realpathSync(outputDir) === realpathSync(process.cwd()) ? RUNTIME_KEY_PATH : path.resolve(outputDir, RUNTIME_KEY_PATH);
  const source = file === RUNTIME_KEY_PATH ? file : "'" + file.replaceAll("'", "'\\''") + "'";
  const name = apiKeyEnv ?? "BENCHROUTER_API_KEY";
  return [
    `Runtime key ${prefix}… saved to ${source}.`,
    ...(apiKeyEnv ? [] : [`${name} is a placeholder. Replace it with the API key variable your app reads.`]),
    "Choose the command for your app's secret store:",
    `  gh secret set ${name} < ${source}`,
    `  vercel env add ${name} production --sensitive < ${source}`,
    `  { printf '%s=' ${name}; cat ${source}; printf '\\n'; } | fly secrets import`,
    "For local testing, run from the app root. Make sure Git ignores .env and remove any existing line for this variable before adding it:",
    `  (git check-ignore -q -- .env && [ ! -L .env ] || { printf '%s\\n' 'Use a Git-ignored .env file in the app root.' >&2; exit 1; }; umask 077; { [ ! -e .env ] || { [ -f .env ] && chmod 600 .env; }; } && { printf '\\n%s=' ${name} && cat && printf '\\n'; } < ${source} >> .env)`,
    "Load .env when you start the app for local testing.",
    "After saving the key where you need it, delete the temporary file:",
    `  rm -- ${source}`
  ].join("\n") + "\n";
}
