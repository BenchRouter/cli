import { DEFAULT_API_URL, LOGIN_COMMAND, resolveAccountToken, resolveAdminToken } from "./config.mjs";

export class ApiError extends Error {
  constructor(message, { status, code, body, text, requestId, retryAfter } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status ?? null;
    this.code = code ?? null;
    this.body = body ?? null;
    this.text = text ?? "";
    this.requestId = requestId ?? null;
    this.retryAfter = retryAfter ?? null;
  }
}

export function defaultApiUrl(value) {
  return String(value || DEFAULT_API_URL).replace(/\/+$/, "");
}

export function requireAccountCredential(explicitToken, apiUrl) {
  let credential;
  try {
    credential = resolveAccountToken(explicitToken, apiUrl);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Could not read account credentials.");
  }
  if (!credential) {
    throw new Error(
      `Not signed in. Run \`${LOGIN_COMMAND}\`, then rerun this command. (Automation can pass --account-token or set BENCHROUTER_ACCOUNT_TOKEN.)`
    );
  }
  return credential;
}

export function requireAdminCredential(explicitToken) {
  let credential;
  try {
    credential = resolveAdminToken(explicitToken);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Could not read admin credentials.");
  }
  if (!credential) {
    throw new Error(
      "Missing admin token. Pass --admin-token, set BENCHROUTER_ADMIN_TOKEN, or save a bradm_ token in private local config."
    );
  }
  return credential;
}

export async function apiRequest({
  apiUrl,
  token,
  method = "GET",
  path,
  body,
  label,
  timeoutMs = 30000,
  signal,
  retry503 = method === "GET",
  retryTimeout = method === "GET",
  // A read whose answer must be a JSON body: an empty 2xx body is invalid JSON, not {}.
  requireBody = false
}) {
  const headers = {
    accept: "application/json",
    // EVAL-016: a hosted-eval approval records `cli` as its client for this header.
    "x-benchrouter-client": "cli"
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }

  const send = async () => {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(`${apiUrl}${path}`, {
        method,
        headers,
        body: payload,
        signal: signal
          ? AbortSignal.any([signal, timeout])
          : timeout
      });
      return { response, text: await response.text() };
    } catch (error) {
      const timedOut = timeout.aborted && !signal?.aborted;
      const failure = new Error(timedOut
        ? `BenchRouter ${label} request (${method} ${path}) timed out. Retry in a minute.`
        : `BenchRouter ${label} request failed: ${networkMessage(error)}`);
      failure.networkError = true;
      failure.timedOut = timedOut;
      throw failure;
    }
  };

  let timeoutRetried = false;
  const sendWithTimeoutRetry = async () => {
    try {
      return await send();
    } catch (error) {
      if (!retryTimeout || !error.timedOut || timeoutRetried || signal?.aborted) throw error;
      timeoutRetried = true;
      return send();
    }
  };
  let { response, text } = await sendWithTimeoutRetry();
  // Retry one short 503 wait for reads and explicitly opted-in commands (feedback).
  // Other writes are never repeated: they could take effect twice.
  const waitMs = retry503 && response.status === 503 ? parseRetryAfterMs(response.headers.get("retry-after"), { maxMs: 10000 }) : null;
  if (waitMs !== null) {
    await wait(waitMs, signal, label);
    ({ response, text } = await sendWithTimeoutRetry());
  }

  const parsed = parseJson(text);
  if (!response.ok) {
    const message = errorMessage(parsed, text);
    const code = errorCode(parsed);
    throw new ApiError(`BenchRouter ${label} failed (${response.status}): ${message}`, {
      status: response.status,
      requestId: response.headers.get("x-request-id") || response.headers.get("cf-ray"),
      code,
      body: parsed,
      retryAfter: response.headers.get("retry-after"),
      text
    });
  }
  if (parsed === null && (requireBody || text.trim().length > 0)) {
    throw Object.assign(new Error(`BenchRouter ${label} returned invalid JSON.`), { invalidJson: true });
  }
  return parsed ?? {};
}

/** Encode a route key for dashboard paths (preserve "/"). */
export function encodeRouteKey(routeKey) {
  return encodeURI(String(routeKey));
}

export function encodePathSegment(value) {
  return encodeURIComponent(String(value));
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The code and readable message of an error body in either shape the server uses: nested
 * `{ error: { code, message } }` or flat `{ error: "<code>", message }`. Never the raw JSON
 * of a parsed body; raw text only when the body is not JSON.
 */
export function responseError(parsed, text = "") {
  const nested = parsed?.error && typeof parsed.error === "object" ? parsed.error : null;
  const code = errorCode(parsed);
  const message = [nested?.message, parsed?.message].find((value) => typeof value === "string" && value.length > 0)
    ?? (parsed && typeof parsed === "object" ? code ?? "request failed" : text.slice(0, 800) || "request failed");
  return { code, message };
}

function errorMessage(parsed, text) {
  if (parsed && typeof parsed === "object") {
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error.message === "string") return parsed.error.message;
    if (typeof parsed.message === "string") return parsed.message;
  }
  return text.slice(0, 800) || "request failed";
}

function errorCode(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  if (typeof parsed.error === "string") return parsed.error;
  if (parsed.error && typeof parsed.error.code === "string") return parsed.error.code;
  if (typeof parsed.code === "string") return parsed.code;
  return null;
}

/**
 * Retry-After in milliseconds when it asks for at most maxMs milliseconds; null otherwise (absent,
 * malformed or too long). It takes only the two forms HTTP defines: delta-seconds ("3") and an
 * IMF-fixdate ("Sun, 06 Nov 1994 08:49:37 GMT"). Each must print back unchanged, so "+0", "0x0",
 * "1e-6", "01" and "2020-01-01" are refused.
 */
export function parseRetryAfterMs(value, { maxMs = Infinity } = {}) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const seconds = Number.parseInt(text, 10);
  let ms = null;
  if (String(seconds) === text && seconds >= 0) {
    ms = seconds * 1000;
  } else {
    const date = Date.parse(text);
    if (text.length === 29 && Number.isFinite(date) && new Date(date).toUTCString() === text) ms = date - Date.now();
  }
  if (ms === null || ms > maxMs) return null;
  return Math.max(0, ms);
}

/** Sleep for the Retry-After wait; the caller's signal ends it at once. */
function wait(ms, signal, label) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(`BenchRouter ${label} request failed: ${networkMessage(signal.reason)}`));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function networkMessage(error) {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "request timed out";
  }
  return error instanceof Error ? error.message : "request failed";
}
