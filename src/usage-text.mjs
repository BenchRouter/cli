export const BACKGROUND_TESTING_SENTENCE =
  "After the first search, BenchRouter tests new models against this eval in the background and charges them to your balance.";

const ACCOUNT_FLAGS = `  --account-token br_ctrl_...  Defaults to BENCHROUTER_ACCOUNT_TOKEN, then private local config.
  --api-url <url>              Defaults to https://api.benchrouter.com.
  --json                       Print machine-readable JSON.
`;

const WAIT_FLAGS = `  --head <sha>          Wait for this production or PR commit (7 to 40 hex digits).
  --timeout <duration>  Wait up to this long (default 30m, range 1s to 6h).
  --interval <duration> Poll at this interval (default 10s, range 2s to 60s).
  --quiet               Hide progress and interruption messages.
`;

const ADMIN_FLAGS = `  --admin-token bradm_...      Defaults to BENCHROUTER_ADMIN_TOKEN, then private local config.
  --api-url <url>              Defaults to https://api.benchrouter.com.
  --json                       Print machine-readable JSON.
`;

const DATABRICKS_CONNECT_USAGE = `Usage:
  benchrouter databricks connect --host <url> --catalog <catalog> --schema <schema> [options]

Uses your local Databricks OAuth login and BenchRouter account token login.
Supports user (U2M) and service principal (M2M) OAuth logins.
The Databricks login token stays in memory on this machine. PAT logins are refused.
Connect writes the poll key, applies REST grants and heal, and starts the agent job.
It waits for the agent run to succeed, binding verification, and all five expected
setup rows to exist and be done: two volumes, the results table, experiment, and eval job.
Any failed setup row stops Connect. Pending serving endpoints do not block completion.
Pending SP-change grants run before revokes. Refused steps stay pending and warn;
setup continues and exits 0 on success. Re-run benchrouter databricks connect as
that owner or a metastore admin. JSON includes refused steps in pending_steps.
Human output lists each setup item. JSON includes setup_items (kind, target, state).

Options:
  --host <url>                 HTTPS Databricks workspace URL.
  --catalog <catalog>          Existing Unity Catalog catalog.
  --schema <schema>            Existing schema in the catalog.
  --warehouse <id>             Warehouse for agent/eval work. Defaults to the only serverless warehouse.
                              With several warehouses, select one on a TTY or pass this flag.
  --results-group <group>      Account group that can read results.
  --manage-group <group>       Account group that can manage serving objects.
${ACCOUNT_FLAGS}
Exit codes:
  0  Agent run succeeded, binding verified, and all five expected setup rows exist and are done.
  1  Other error, unsupported Databricks auth type, invalid arguments, or verification timeout.
  3  Initial grant or heal refused. The error names the catalog, schema, and known object owners.
  4  workspace_admin_required. Log in as a Databricks workspace admin.
  5  PAT login. Run databricks auth login --host <url>.
`;

const DATABRICKS_EXITS = `Exit codes:
  0  Command completed.
  1  Other error, refused request, invalid manifest, login missing, or disconnect timeout.
  3  Grant refused. The error names the known owners.
  4  workspace_admin_required. Log in as a Databricks workspace admin.
  5  PAT login. Run databricks auth login --host <url>.
`;
const DATABRICKS_STATUS_USAGE = `Usage:
  benchrouter databricks status [--host <url>] [--all] [--json]

Any account member can read matching bindings, setup items, routes, evals, failures and leftovers.
By default, show open bindings and closed bindings with cleanup pending.
JSON always returns {bindings: [<server read>, ...]}.
With an available OAuth login, check the agent job owner and leftovers.
Warn if removing the user who owns the job will stop it. Acknowledge objects that are gone.
Pending grant/revoke steps show instructions, actions and targets in Leftovers.
Status never runs or acknowledges those steps.
A missing Databricks login does not prevent status. Cleanup acknowledgement needs owner/admin.
Options:
  --host <url>                 Filter by HTTPS Databricks workspace URL.
  --all                        Show every matching binding, including closed bindings without leftovers.
${ACCOUNT_FLAGS}
${DATABRICKS_EXITS}`;
const DATABRICKS_EVAL_USAGE = `Usage:
  benchrouter databricks add-eval <route> <folder> [--host <url>] [--json]

Needs a BenchRouter owner/admin and a Databricks workspace-admin OAuth login.
Check the workspace admin, read the folder, and export and validate its manifest.
Then attach the folder, PATCH folder CAN_READ and cases-table SELECT,
then start the recorded agent job. Grant USE CATALOG/USE SCHEMA outside the binding schema.
Print secret-scope READ commands. Supply no secret value.
Options:
  --host <url>                 Select a workspace when several bindings exist.
${ACCOUNT_FLAGS}
${DATABRICKS_EXITS}`;
const DATABRICKS_DISCONNECT_USAGE = `Usage:
  benchrouter databricks disconnect [--host <url>] [--force] [--reclaim] [--results-owner <group>] [--json]

Needs a BenchRouter owner/admin and a Databricks workspace-admin OAuth login.
Start the agent, wait up to three minutes for archive/closure, then delete only its recorded
objects. Preserve ids held by an open binding. Keep the agent SP for account-console cleanup.
Before closure (also with --force), run pending grants then revokes and acknowledge done steps.
Refused steps warn, stay pending and do not stop Disconnect. JSON includes pending_steps.
For a closed binding, resume cleanup without sending another disconnect request.
Without --results-owner, the results table and experiment stay with the agent SP.
Options:
  --host <url>                 Select a workspace. Required with --reclaim.
  --force                      Close now; perform the server's pending cleanup as admin.
  --reclaim                    Fresh proof closes the holding binding without its account role.
                               Delete only the returned endpoints and provider services.
                               Cannot use --force or --results-owner.
  --results-owner <group>      Give the results table and experiment to this group.
${ACCOUNT_FLAGS}
${DATABRICKS_EXITS}`;

const CONTROL_USAGE = {
  feedback: `Usage:
  benchrouter feedback [--kind question|doc_gap|bug|other] [--route <route-key>] [--command <text>] [--error-code <code>] [--repo owner/repo] [--setup-key br_setup_...] [--json] "<message>"

Report a question, documentation gap, or bug. The message must have 1 to 8000 characters.
Kind defaults to other. Command context is limited to 500 characters.
Repository context defaults to the detected GitHub remote. CLI and kit versions are added when available.
Prefers your account login, then --setup-key, BENCHROUTER_SETUP_KEY, or the saved repository key.
${ACCOUNT_FLAGS}`,
  databricks: `${DATABRICKS_CONNECT_USAGE}\n${DATABRICKS_STATUS_USAGE}\n${DATABRICKS_EVAL_USAGE}\n${DATABRICKS_DISCONNECT_USAGE}`,
  "databricks status": DATABRICKS_STATUS_USAGE,
  "databricks add-eval": DATABRICKS_EVAL_USAGE,
  "databricks disconnect": DATABRICKS_DISCONNECT_USAGE,
  "databricks connect": DATABRICKS_CONNECT_USAGE,
  login: `Usage:
  benchrouter login [--name text] [--expires-in-days 90]

Creates a short-lived authorization request, opens BenchRouter in your browser,
and waits for you to approve one account. The browser never receives the account
token. The CLI saves it atomically in private local config and proves the account.
A coding agent should run \`benchrouter setup\` instead: it does not wait.

Options:
  --name <text>                Token name shown in the browser. Defaults to CLI login.
  --expires-in-days <1..365>  Token lifetime. Defaults to 90.
  --timeout-seconds <1..600>  Browser approval wait. Defaults to 600.
  --no-open                    Print the authorization URL without opening a browser.
  --api-url <url>              Defaults to https://api.benchrouter.com.
  --json                       Print the final non-secret result as JSON.
`,
  account: `Usage:
  benchrouter login
  benchrouter account show
  benchrouter account token save --account-token br_ctrl_...

Options:
${ACCOUNT_FLAGS}`,
  "account show": `Usage:
  benchrouter account show

Shows the account page of the website and your role. An owner also sees the balance,
free credit, spend, savings, auto-reload (with a paused reload's last error),
API key prefixes (never full keys) and GitHub installations. --json adds the
recent ledger, top-up limits and visible groups.

Options:
${ACCOUNT_FLAGS}`,
  "account token": `Usage:
  benchrouter account token save --account-token br_ctrl_...

Saves an already-minted account token. Never prints the secret.
This is a recovery path. Use \`benchrouter login\` for normal browser-assisted sign-in.

Options:
${ACCOUNT_FLAGS}`,
  "account token save": `Usage:
  benchrouter account token save --account-token br_ctrl_...

Options:
${ACCOUNT_FLAGS}`,
  billing: `Usage:
  benchrouter billing show
  benchrouter billing activity [--from <iso>] [--to <iso>] [--payments] [--cursor <cursor>]
  benchrouter billing statement [--from <iso>] [--to <iso>]
  benchrouter billing top-up --amount 25
  benchrouter billing auto-reload setup --threshold <usd> --amount <usd>
  benchrouter billing auto-reload disable

billing show reads billing fields from GET /v1/dashboard/summary.

Options:
${ACCOUNT_FLAGS}  --yes, -y                    Skip confirmation for top-up.
`,
  "billing show": `Usage:
  benchrouter billing show

Reads billing from GET /v1/dashboard/summary (not /v1/billing/summary).

Options:
${ACCOUNT_FLAGS}`,
  "billing activity": `Usage:
  benchrouter billing activity [--from <iso>] [--to <iso>] [--payments] [--cursor <cursor>]

Lists the billing history of the account page, newest first, 50 entries a page:
model calls, eval calls, credit purchases and reloads. The period defaults to the
last 30 days. --payments lists only payments. When there is a next page, the last
line is the command that reads it. Owner only.

Options:
  --from <iso>
  --to <iso>
  --payments
  --cursor <cursor>
${ACCOUNT_FLAGS}`,
  "billing statement": `Usage:
  benchrouter billing statement [--from <iso>] [--to <iso>]

Shows a period's opening and closing balance, credits, debits and the spend of each
route (runtime and evals). The period defaults to the last 30 days. Owner only.

Options:
  --from <iso>
  --to <iso>
${ACCOUNT_FLAGS}`,
  "billing top-up": `Usage:
  benchrouter billing top-up --amount <usd>

Prints a Stripe checkout URL. Does not open a browser or automate payment.

Options:
  --amount <usd>               Top-up credit amount (server-allowed values).
  --yes, -y                    Required with --json; skips the confirmation prompt.
${ACCOUNT_FLAGS}`,
  keys: `Usage:
  benchrouter keys list [--group-id <id>]
  benchrouter keys create --group-id <id> [--name text]
  benchrouter keys disable <key-id>
  benchrouter keys enable <key-id>
  benchrouter keys revoke <key-id>

These manage API keys (br_live_...). A key belongs to one group
(--group-id) and calls every route of that group. A group can have several active
keys at the same time, and each one works. API keys do not expire.

To rotate a key without downtime:
  1. keys create --group-id <id>, and deploy the new key to the application host.
  2. Confirm the application works with it.
  3. keys disable <old-key-id>. Requests with the old key fail; keys enable undoes it.
  4. keys revoke <old-key-id> when nothing uses it. Revoke is immediate and cannot be undone.

create, disable, enable and revoke print their plan and ask for confirmation.
--yes skips the prompt; with --json it is required.

Options:
${ACCOUNT_FLAGS}  --yes, -y                    Skip confirmation for create, disable, enable and revoke.
`,
  "keys list": `Usage:
  benchrouter keys list [--group-id <id>]

Lists non-secret key metadata from GET /v1/dashboard/summary. To identify a key
used by an app, privately compare the start of its stored API key with the
displayed prefix (the prefix field in --json). The list never shows a full key.

Options:
  --group-id <id>              Only the keys of this group.
${ACCOUNT_FLAGS}`,
  "keys create": `Usage:
  benchrouter keys create --group-id <id> [--name text]

The CLI saves the key to .benchrouter/runtime-key with mode 0600 on Unix and adds it
to .benchrouter/.gitignore. Windows does not restrict the file to its owner.
Run the command printed for your secret store.
Delete the file after the import succeeds. The group's other keys keep working.

--json returns key metadata and runtime_key_file, and needs --yes.
--stdout writes only the key for a pipe or redirection. It needs --yes and
refuses a terminal or --json.

Options:
  --group-id <id>        The group ID from groups list.
  --name <text>
  --api-key-env <name>   The app's existing API key variable for the import commands.
  --stdout               Write the key to a pipe or redirected stdout.
  --yes, -y
${ACCOUNT_FLAGS}`,
  "keys revoke": `Usage:
  benchrouter keys revoke <key-id>

Calls POST /v1/dashboard/api-keys/:keyId/revoke and prints non-secret key
metadata. Any application still using that key stops working immediately.

Options:
  --key-id <id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "keys disable": `Usage:
  benchrouter keys disable <key-id>

Calls POST /v1/dashboard/api-keys/:keyId/disable. Requests with the key fail
until you enable it again (KEYS-001).

Options:
  --key-id <id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "keys enable": `Usage:
  benchrouter keys enable <key-id>

Calls POST /v1/dashboard/api-keys/:keyId/enable.

Options:
  --key-id <id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "billing auto-reload": `Usage:
  benchrouter billing auto-reload setup --threshold <usd> --amount <usd>
  benchrouter billing auto-reload disable

Options:
${ACCOUNT_FLAGS}  --yes, -y
`,
  "billing auto-reload setup": `Usage:
  benchrouter billing auto-reload setup --threshold <usd> --amount <usd>

Prints a Stripe checkout URL that saves the card. Automatic reload turns on
after Stripe confirms it (BILL-005). The CLI never opens a browser.

Options:
  --threshold <usd>            Reload when the balance falls below this.
  --amount <usd>               Credit added on each reload.
  --yes, -y
${ACCOUNT_FLAGS}`,
  "billing auto-reload disable": `Usage:
  benchrouter billing auto-reload disable

Options:
  --yes, -y
${ACCOUNT_FLAGS}`,
  blocks: `Usage:
  benchrouter blocks list [--repo owner/repo]
  benchrouter blocks unblock --repo owner/repo [--route <route-key>]
  benchrouter blocks unblock --route <route-key>
  benchrouter blocks unblock --all-blocked

Unblock clears BenchRouter's own breakers (startup_failing,
snapshot_refresh_failing, harness_failing) and re-checks workflow_missing and
installation_revoked against GitHub. Queued evaluations restart through the
normal dispatcher. It creates no evaluation and reruns no model. Only an
account owner can unblock. Use \`evals retry\` to rerun failed evaluations.

Options:
${ACCOUNT_FLAGS}  --yes, -y
`,
  "blocks list": `Usage:
  benchrouter blocks list [--repo owner/repo]

Prints one line per block: kind, scope, since or until, whether Unblock clears
it, and how to clear it.

Options:
  --repo owner/repo
${ACCOUNT_FLAGS}`,
  "blocks unblock": `Usage:
  benchrouter blocks unblock --repo owner/repo [--route <route-key>]
  benchrouter blocks unblock --route <route-key>
  benchrouter blocks unblock --all-blocked

--route limits route blocks to one route; repository blocks always apply.
A repository with nothing blocked is unchanged.

Options:
  --repo owner/repo
  --route <route-key>
  --all-blocked                Every repository the account owns.
  --yes, -y
${ACCOUNT_FLAGS}`,
  repos: `Usage:
  benchrouter repos list
  benchrouter repos refresh

Repository actions use BenchRouter's copy of your GitHub access. It must be less
than 24 hours old; BenchRouter refreshes it by itself after 20 hours. When it is
older, a command fails with repo_access_stale. Run repos refresh, then retry.

Options:
${ACCOUNT_FLAGS}`,
  "repos refresh": `Usage:
  benchrouter repos refresh

Re-reads your GitHub repository access with the GitHub sign-in BenchRouter holds, as
the Setup page's Refresh does, then lists the repositories. Run it after you install
the GitHub App on more repositories, or when a command fails with repo_access_stale:
BenchRouter's copy of your GitHub access is more than 24 hours old (BenchRouter
refreshes it by itself after 20 hours). Then retry the command. init, upgrade and
the repository reads refresh once by themselves before they report it. When GitHub
needs a fresh sign-in, it fails with github_reauth_required: reconnect GitHub on the
BenchRouter website, then run it again.

Options:
${ACCOUNT_FLAGS}`,
  "repos list": `Usage:
  benchrouter repos list

Lists the repositories your GitHub access covers, from BenchRouter's copy of that
access. A repository is listed only while the copy is less than 24 hours old.
The last line gives the copy's age and when it goes stale; --json has
github_access.synced_at, stale_at and age_seconds. repos refresh renews the copy.

Options:
${ACCOUNT_FLAGS}`,
  setup: `Usage:
  npx --yes benchrouter@latest setup
  benchrouter setup status [--repo owner/repo]
  benchrouter setup create [--repo owner/repo] [--intent initial|new_route]
  benchrouter setup session show <session-id>
  benchrouter setup approve <approval-id|approval-link> [--model <model-id>] [--yes]

setup with no subcommand is the start for a coding agent. It never waits for the browser.
Without a login it prints an approval link and exits; show the link to the user, and run
setup again after the user approves. The second run finishes the sign-in. With a login it
prints the guide for the first step. Run it as many times as you need.

create saves a setup key for one repository in private local config.

Options:
  --no-open                    Print the approval link without opening a browser.
${ACCOUNT_FLAGS}  --yes, -y
`,
  guide: `Usage:
  benchrouter guide [start|fast-eval|github-eval|switch|keep-current]

Prints BenchRouter's instructions for a coding agent at one stage. With no stage,
lists the stages. Needs no login.

Options:
  --api-url <url>              Defaults to https://api.benchrouter.com.
`,
  "setup status": `Usage:
  benchrouter setup status [--repo owner/repo]

Options:
  --repo owner/repo
${ACCOUNT_FLAGS}`,
  "setup create": `Usage:
  benchrouter setup create [--repo owner/repo] [--intent initial|new_route]

Saves the setup key in private local config for this repository and prints its
prefix and an init command. Run init from the repository root. The CLI gets the
repository and installation IDs from your synced GitHub access (\`benchrouter repos list\`). When the
repository is missing, open the printed installer. The CLI checks every 5
seconds for up to 10 minutes and continues when access appears.

To add a route to a repository that already has BenchRouter, use
--intent new_route, then rerun init with the new route's
--route, --name and --original-model. init keeps the existing routes. After
\`benchrouter login\`, init needs no setup key.

Options:
  --repo owner/repo            Defaults to the current git remote.
  --intent initial|new_route   Defaults to initial.
  --repository-id <id>         Optional: GitHub repository ID. Pass with --installation-id.
  --installation-id <id>       Optional: GitHub App installation ID (positive integer).
  --yes, -y
${ACCOUNT_FLAGS}`,
  "setup session": `Usage:
  benchrouter setup session show <session-id>

Options:
  --session-id <id>
${ACCOUNT_FLAGS}`,
  "setup session show": `Usage:
  benchrouter setup session show <session-id>

Reads GET /v1/setup/sessions/:id. Never returns the setup code.

Options:
  --session-id <id>
${ACCOUNT_FLAGS}`,
  "setup approve": `Usage:
  benchrouter setup approve <approval-id|approval-link>
  benchrouter setup approve <approval-id|approval-link> --model <model-id> [--yes]

When the setup agent finds that a call site's model is not one BenchRouter can
serve, it gives an approval link (.../setup/authorize?approval=...). Without
--model, this shows that approval: the observed model, the recommended baseline
and the alternatives. With --model, it approves that baseline, as the setup page
does. It needs your linked GitHub account to have write access to the repository.

Options:
  --model <model-id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  groups: `Usage:
  benchrouter groups list [--json]

Lists the groups you can access. A group holds GitHub routes and fast routes and
has one API key. Pass its ID as --group-id when drafting a new route.

Options:
${ACCOUNT_FLAGS}`,
  "groups list": `Usage:
  benchrouter groups list [--json]

Lists the groups you can access, including their IDs and linked repositories.

Options:
${ACCOUNT_FLAGS}`,
  routes: `Usage:
  benchrouter routes list [--repo owner/repo]
  benchrouter routes show <route-key>
  benchrouter routes catalog <route-key>
  benchrouter routes activity <route-key>
  benchrouter routes startup-failures <route-key>
  benchrouter routes create --name <text> --model <model-id> (--group <name> [--group-slug <slug>] | --group-id <id>) [--route-slug <slug>]
  benchrouter routes pin <route-key> [--model <model-id>]
  benchrouter routes archive <route-key>
  benchrouter routes unarchive <route-key>

A route key names one route across your account, so these commands need no --repo.

Options:
${ACCOUNT_FLAGS}  --yes, -y
`,
  "routes list": `Usage:
  benchrouter routes list [--repo owner/repo]

Lists the account's routes and archived routes.

Options:
  --repo owner/repo            Only the routes of this repository.
${ACCOUNT_FLAGS}`,
  "routes show": `Usage:
  benchrouter routes show <route-key>

Options:
${ACCOUNT_FLAGS}`,
  "routes catalog": `Usage:
  benchrouter routes catalog <route-key>

Options:
${ACCOUNT_FLAGS}`,
  "routes activity": `Usage:
  benchrouter routes activity <route-key>

Shows activity and model counts for the displayed tranche. The production search
status is reported separately and can refer to a different result set.

Options:
${ACCOUNT_FLAGS}`,
  "routes startup-failures": `Usage:
  benchrouter routes startup-failures <route-key>

Lists the route's blocked runner startups (the GitHub worker did not start), each
with its message, its automatic retry time, and GitHub's annotations of the run.

Options:
${ACCOUNT_FLAGS}`,
  public: `Usage:
  benchrouter public status
  benchrouter public frontier

The website's public pages. They need no credential.
`,
  "public status": `Usage:
  benchrouter public status

Shows BenchRouter's service status: each component's status and uptime, and any
incident. Needs no credential.

Options:
  --api-url <url>
  --json
`,
  "public frontier": `Usage:
  benchrouter public frontier

Lists the public Pareto frontier of catalog models with each one's tier, benchmark
score and cost. --json also lists the models near the frontier. Needs no credential.

Options:
  --api-url <url>
  --json
`,
  "routes create": `Usage:
  benchrouter routes create --name <text> --model <model-id> --group <name> [--group-slug <slug>] [--route-slug <slug>]
  benchrouter routes create --name <text> --model <model-id> --group-id <id> [--route-slug <slug>]

Creates a pinned route: it serves one catalog model and has no eval. --group puts
it in a new group (creating one needs the account owner); --group-id puts
it in an existing group (use the group named after your repository). Pass exactly one of --group or --group-id.
--group-slug requires --group. Slugs default to the names. A route key that exists
already is refused (route_key_taken). It spends nothing.

Options:
  --name <text>
  --model <model-id>
  --group <name>
  --group-slug <slug>
  --group-id <id>
  --route-slug <slug>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "routes pin": `Usage:
  benchrouter routes pin <route-key>
  benchrouter routes pin <route-key> --model <model-id> [--yes]

Without --model, shows the model the route serves, its earlier models, and whether it
can be re-pinned. With --model, re-pins it to that catalog model. Only a route with no
repository and no eval can be re-pinned, by an owner or admin. The re-pin is refused
when the route changed after this command read it (route_changed).

Options:
  --model <model-id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "routes archive": `Usage:
  benchrouter routes archive <route-key>

Options:
  --yes, -y
${ACCOUNT_FLAGS}`,
  "routes unarchive": `Usage:
  benchrouter routes unarchive <route-key>

Takes the same route key as archive. When several archived routes share the key,
pass the archived route's id from \`benchrouter routes list\`.

Options:
  --yes, -y
${ACCOUNT_FLAGS}`,
  evals: `Usage:
  benchrouter evals list <route-key>
  benchrouter evals status <route-key> [--pr <number>] [--all] [--wait]
  benchrouter evals wait <route-key> [--pr <number>] [--head <sha>] [--timeout <duration>] [--interval <duration>] [--all] [--quiet] [--json]
  benchrouter evals results <route-key> [--pr <number>] [--all]
  benchrouter evals model <route-key> <model-id> [--pr <number>]
  benchrouter evals case-output <route-key> --run <model-run-id> --case <case-id>
  benchrouter evals overview
  benchrouter evals versions <route-key> [--limit <n>] [--cursor <c>] [--json]
  benchrouter evals pull <route-key> [--version <evv_...|current>] [--out <file>] [--json]
  benchrouter evals draft --from <file> [options]
  benchrouter evals draft --name <text> --cases <cases.jsonl> --scorer <scorer.json> --group <name>
  benchrouter evals draft ... --group-id <id>
  benchrouter evals approve <draft-id> --card <card-hash> [--yes]
  benchrouter evals run <route-key> --model <model-id>
  benchrouter evals run <route-key> --full-refresh
  benchrouter evals retry --result-set <id> | --route <route-key>
  benchrouter evals harness-retry <route-key> [--model <model-id>]
  benchrouter evals refresh-preview <route-key> <result-set-id> [--model <model-id>]

A route key names one route across your account, so these commands need no --repo.

Options:
${ACCOUNT_FLAGS}  --yes, -y
`,
  "evals refresh-preview": `Usage:
  benchrouter evals refresh-preview <route-key> <result-set-id> [--model <model-id>]

Refreshes an open-PR preview result set. The result set must be a PR preview.
Omit --model to refresh every model the preview frontier needs.

Options:
  --result-set <id>
  --model <id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "evals list": `Usage:
  benchrouter evals list <route-key>

Options:
${ACCOUNT_FLAGS}`,
  "evals wait": `Usage:
  benchrouter evals wait <route-key> [--pr <number>] [--head <sha>] [--timeout <duration>] [--interval <duration>] [--all] [--quiet] [--json]

Wait for a production or PR eval decision. Use --head to exclude older results.
Older servers cannot verify commits. Their PR previews can show an older result
or omit the reason a first PR search stopped. Use seconds or units such as 1h30m.
Agents with short command limits should run this in the background or set a shorter --timeout.

Exit codes:
  0  Settled, including a clean first PR awaiting workflow setup. Also 0 when the
     search is still running at --timeout, waits for a scheduled batch, or retries
     after the deadline: the last line then starts with "Still running:" and gives
     the command to run again. --json has "wait": {"done": false, ...}.
  1  Blocked, invalid arguments or request failure.
  130  Interrupted (SIGINT).
  143  Terminated (SIGTERM).

Options:
  --pr <number>         Select an open PR preview.
  --all                 Include queued models.
${WAIT_FLAGS}${ACCOUNT_FLAGS}`,
  "evals status": `Usage:
  benchrouter evals status <route-key> [--pr <number>] [--all] [--wait]

Says whether the eval search of the route's production context (or of an open PR's
preview with --pr) is searching, done, waiting or owed a broad search, what happens
next and when, and each model's score, cost, p95 latency and verdict. For production
it also gives the route's eval spend and says "still running" while the search runs.
By default, models queued for a later search step appear as a count. With --all,
show their rows too.
JSON includes all model rows and the server state and waiting reason.
With --wait, use the same behavior and exit codes as benchrouter evals wait.

Options:
  --pr <number>
  --all
  --wait                Wait for a decision. The following four flags require --wait.
${WAIT_FLAGS}${ACCOUNT_FLAGS}`,
  "evals results": `Usage:
  benchrouter evals results <route-key> [--pr <number>] [--all]

Shows the route's eval results: the view read, the search status, the best available
model, the best-available chain down to the original model, a note when several models tie on
quality, and each measured model's quality, run cost, p95 latency and verdict. Quality is
the pass rate, or the mean score for a graded scorer; a legend line says which. --pr
reads an open PR's preview: its own search and results, so you can judge candidate cases
before merging. Without --pr it reads the route page's default view, which is the first
PR's preview while production has no results. While the search runs and no model is
measured yet, the first lines say so and give the wait command. Of the models not tested
yet it shows the next three in the queue and counts the rest. --all lists every queued
model and every catalog model that cannot run on this route, grouped by reason. --json
returns every model and view_id.

Options:
  --pr <number>
  --all                 List every queued model and every model that cannot run on this route.
${ACCOUNT_FLAGS}`,
  "evals model": `Usage:
  benchrouter evals model <route-key> <model-id> [--pr <number>]

Shows one model on a route, as the route's model page does: its result (pass rate,
cost, p95 latency), its latest run and that run's failing cases with the scorer's
reason. --pr reads an open PR's preview context. --json returns every run and
every case result.

Options:
  --pr <number>
${ACCOUNT_FLAGS}`,
  "evals case-output": `Usage:
  benchrouter evals case-output <route-key> --run <model-run-id> --case <case-id>

Prints one case's full model output as it is. An output older than 30 days is
archived and still readable here until 90 days after it was made.

Options:
  --run <model-run-id>
  --case <case-id>
${ACCOUNT_FLAGS}`,
  "evals overview": `Usage:
  benchrouter evals overview

Lists every route of the account as the dashboard lists it (repository routes and
hosted evals), with each route's eval state, and the hosted-eval drafts that wait
for approval.

Options:
${ACCOUNT_FLAGS}`,
  "evals versions": `Usage:
  benchrouter evals versions <route-key> [--limit <n>] [--cursor <c>] [--json]

Lists approved hosted eval versions and marks the current version.

Options:
  --limit <n>          Return 1 to 100 versions per page.
  --cursor <c>         Continue from the previous page.
${ACCOUNT_FLAGS}`,
  "evals pull": `Usage:
  benchrouter evals pull <route-key> [--version <evv_...|current>] [--out <file>] [--json]

Prints editable draft JSON. With --json alone, prints the full version response.
The file records the pulled version as its parent. For a historical version,
use the current version ID from evals versions as the parent when drafting.

Options:
  --version <id>       Select an ID from evals versions. Defaults to current.
  --out <file>         Write draft JSON to this file. With --json, print a receipt.
${ACCOUNT_FLAGS}`,
  "evals draft": `Usage:
  benchrouter evals draft --from <file> [options]
  benchrouter evals draft --name <text> --cases <cases.jsonl> --scorer <scorer.json> [options]

Drafts a hosted eval and prints its approval card and cost estimate.
For a new route, use --group <name> to create a group (up to 80 characters),
or --group-id <id> to use an existing group (see groups list). For a repository,
use the group named after it.

To change the eval of an existing route:
  benchrouter evals pull <route-key> --out eval.json
  (edit the cases or scorer in eval.json)
  benchrouter evals draft --from eval.json
  benchrouter evals approve <draft-id> --card <card-hash> --yes
The file records its route and parent version. Flags override file fields; for
example, --cases replaces all cases with a JSONL file. Use group flags only for new routes.

Cases file (one JSON object per line, up to 250 cases):
  {"id":"ticket-1","input":{"messages":[{"role":"user","content":"Label this ticket"}],"response_format":{"type":"json_object"}},"reference_output":{"label":"billing"}}
  id                   Unique case ID. Omit to let the server generate it.
  messages or input    Use a nonempty messages array or put the full request
                       body in input. To request JSON from Chat Completions,
                       set input.response_format.type to json_object or json_schema.
  reference_output     Optional reference answer as text or a JSON value.
  scorer_metadata      Optional scorer metadata object.
  request              Optional app input shown to the scorer. Defaults to
                       input or an object containing messages.
  critical             Set to true to mark a critical case.
  endpoint             /v1/chat/completions (default), /v1/messages, or /v1/responses.
  headers              Optional object with anthropic-version and anthropic-beta.

Scorer file ({ "builtin": "<id>", "params": { ... } }):
  json_structure@1     { schema } validates the JSON output against the schema.
  field_match@1        { fields, expected } compares selected JSON fields.
                       Use field names or { path: [keys or indexes], enum?,
                       normalize? }. Normalize accepts trim, lowercase, and
                       collapse_whitespace boolean flags.
                       Use expected: "reference" for reference_output or
                       expected: "metadata" for scorer_metadata.expected.
  json_exact@1         { expected, key_order?, numbers? } compares the full JSON value.
                       Use expected: "reference" for reference_output or
                       expected: "metadata" for scorer_metadata.expected.
                       key_order is a boolean. true (default) requires the same key order.
                       numbers is "numeric" (default) or "exact" (same number text).
  tool_call_match@1    { expected, fields? } compares native tool calls in reply order.
                       Use expected: "reference" for a reply in reference_output
                       or "metadata" for scorer_metadata.expected_tool_calls,
                       an array of { name, arguments }.
                       Omit fields to compare all arguments. Each field is
                       { path: [keys or indexes], normalize? } and uses the
                       same normalize flags as field_match@1.
                       Put tools and any tool_choice inside input.
  judge_compare@1      { judge_model, criteria? } compares the answer with
                       reference_output. Pass the same model to --judge-model.

Options:
  --from <file>        Editable draft JSON or the full evals pull response.
  --name <text>
  --cases <file>
  --scorer <file>
  --judge-model <id>
  --original-model <id>  Catalog model your app uses today (for example
                       openai/gpt-5.4-mini). With --route, use the existing
                       route's original model. For a new route with no app yet,
                       omit this flag to get a proposed starting model.
  --group <name>
  --group-id <id>
  --route <route-key>    Taken from the --from file; use it only without --from.
  --parent-version <version>  Taken from the --from file. Pass it only after a
                       historical pull: the current version ID from evals versions.
  --request-id <text>   a repeat with the same id returns the same draft
${ACCOUNT_FLAGS}`,
  "evals approve": `Usage:
  benchrouter evals approve <draft-id> --card <card-hash> [--yes]

Approves a draft with the card hash that evals draft printed. Approval stores the
eval version, creates the route on the first approval and starts the first search.
${BACKGROUND_TESTING_SENTENCE}

Options:
  --card <hash>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "evals run": `Usage:
  benchrouter evals run <route-key> --model <model-id>
  benchrouter evals run <route-key> --full-refresh

--full-refresh runs every model of the route again with fresh cases. It spends
eval credits.

Options:
  --model <id>
  --full-refresh
  --yes, -y
${ACCOUNT_FLAGS}`,
  "evals retry": `Usage:
  benchrouter evals retry --result-set <id>
  benchrouter evals retry --route <route-key>

Reruns the failed models of one production evaluation in a new result set, or
wakes it when it is still open. --route uses the route's newest production
evaluation. Retry never clears a block; a blocked route is refused, so run
\`blocks unblock\` first. Retry a PR preview with \`evals refresh-preview\`.

Options:
  --result-set <id>
  --route <route-key>
  --yes, -y
${ACCOUNT_FLAGS}`,
  "evals harness-retry": `Usage:
  benchrouter evals harness-retry <route-key> [--model <model-id>]

Runs one model against all of the route's tests while the evaluator is paused
(EVAL-015). An accepted upload clears the block. The model defaults to the
route's best, then its baseline. It spends eval credits. Account owners only.

Options:
  --model <id>
  --yes, -y
${ACCOUNT_FLAGS}`,
  baseline: `Usage:
  benchrouter baseline set <route-key> --result-set <id> --model <model-id> [--reasoning-profile <key@revision>]

The baseline sets the price ceiling for the models BenchRouter tests and the gates
a model must pass (score, critical cases, cost, latency). It starts as the original
model, the model the app used at setup, which never changes.

For a repository route, change the baseline in .benchrouter/benchrouter.yml:
baseline.model, and optionally baseline.reasoning (same <key@revision> form as
--reasoning-profile). A PR tests it; the merge applies it. Use baseline set for a
route with no repository, or to pick a model from an existing result. On a
repository route, baseline set wins until a commit changes either field.

A pick waits until the route's open search closes. A model at a setting that
already has a result in the result set applies with no new run. A setting with
no result there (the default, the model as sent, often has none for a model the
search tested at a reasoning setting) gets one new run first. The reply says which.

Run npx --yes benchrouter@latest routes catalog <route-key> --json and use
production_policy_evidence.result_set_id for --result-set.
The frontier command is for repository routes only.

Options:
  --result-set <id>
  --model <id>
  --reasoning-profile <key@revision>  Setting to use, for example effort:low@2. Default: the model as sent.
  --yes, -y
${ACCOUNT_FLAGS}`,
  "baseline set": `Usage:
  benchrouter baseline set <route-key> --result-set <id> --model <model-id> [--reasoning-profile <key@revision>]

The baseline sets the price ceiling for the models BenchRouter tests and the gates
a model must pass (score, critical cases, cost, latency). It starts as the original
model, the model the app used at setup, which never changes.

For a repository route, change the baseline in .benchrouter/benchrouter.yml:
baseline.model, and optionally baseline.reasoning (same <key@revision> form as
--reasoning-profile). A PR tests it; the merge applies it. Use baseline set for a
route with no repository, or to pick a model from an existing result. On a
repository route, baseline set wins until a commit changes either field.

A pick waits until the route's open search closes. A model at a setting that
already has a result in the result set applies with no new run. A setting with
no result there (the default, the model as sent, often has none for a model the
search tested at a reasoning setting) gets one new run first. The reply says which.

Run npx --yes benchrouter@latest routes catalog <route-key> --json and use
production_policy_evidence.result_set_id for --result-set.
The frontier command is for repository routes only.

Options:
  --result-set <id>
  --model <id>
  --reasoning-profile <key@revision>  Setting to use, for example effort:low@2. Default: the model as sent.
  --yes, -y
${ACCOUNT_FLAGS}`,
  proposals: `Usage:
  benchrouter proposals list
  benchrouter proposals approve <proposal-id> [--yes]
  benchrouter proposals reject <proposal-id> [--yes]

Requires a bradm_ admin bearer.

Options:
${ADMIN_FLAGS}  --yes, -y
`,
  "proposals list": `Usage:
  benchrouter proposals list

Options:
${ADMIN_FLAGS}`,
  "proposals approve": `Usage:
  benchrouter proposals approve <proposal-id> [--yes]

Options:
  --yes, -y
${ADMIN_FLAGS}`,
  "proposals reject": `Usage:
  benchrouter proposals reject <proposal-id> [--yes]

Options:
  --yes, -y
${ADMIN_FLAGS}`,
  admin: `Usage:
  benchrouter admin providers list|key set|key delete|smoke|disable|enable
  benchrouter admin catalog show|activity|model-maps|refresh-report|drain-outbox|rebuild
  benchrouter admin catalog observations [add]|mappings [list|resolve|ignore]
  benchrouter admin keys list|revoke
  benchrouter admin token save --admin-token bradm_...

admin keys list and revoke accept a bradm_ bearer. Minting an admin key
requires a browser GitHub admin session; a bradm_ bearer cannot mint.
Provider enable maps to DELETE /v1/admin/providers/:provider/disable.

Options:
${ADMIN_FLAGS}  --yes, -y
`,
  "admin providers": `Usage:
  benchrouter admin providers list
  benchrouter admin providers key set <provider> --api-key <secret> [--base-url <url>] [--yes]
  benchrouter admin providers key delete <provider> [--yes]
  benchrouter admin providers smoke|disable|enable <provider> [--yes]

Options:
${ADMIN_FLAGS}  --yes, -y
`,
  "admin catalog": `Usage:
  benchrouter admin catalog show|activity|model-maps|rebuild
  benchrouter admin catalog refresh-report
  benchrouter admin catalog drain-outbox [--limit 1..25] [--yes]
  benchrouter admin catalog observations [--source <s>] [--canonical-id <id>] [--limit <n>]
  benchrouter admin catalog observations add --source <s> --subject-kind <k> [--payload-json '{}']
  benchrouter admin catalog mappings [list]
  benchrouter admin catalog mappings resolve --source <s> --raw-source-id <id> --canonical-id <id>
  benchrouter admin catalog mappings ignore --source <s> --raw-source-id <id>

refresh-report is POST /v1/admin/catalog/refresh-report. It is report-only:
the server fetches upstream state and performs no writes.

drain-outbox publishes a bounded amount of durable catalog work. It requires a
bradm_ admin bearer and confirmation. The default and maximum limit are 25.

Options:
${ADMIN_FLAGS}  --yes, -y
`,
  "admin catalog drain-outbox": `Usage:
  benchrouter admin catalog drain-outbox [--limit 1..25] [--yes] [--json]

Publishes a bounded amount of durable catalog outbox work. The response reports
completed work, failures, budget exhaustion, and the remaining backlog. Repeat
the command when work remains. It never accepts a br_ctrl_ account token.

Options:
  --limit <n>                 Integer from 1 to 25. Defaults to 25.
  --yes, -y                   Required with --json; skips confirmation.
${ADMIN_FLAGS}`,
  "admin catalog observations": `Usage:
  benchrouter admin catalog observations [--source <s>] [--subject-kind <k>] [--canonical-id <id>] [--raw-source-id <id>] [--proposal-id <id>] [--limit <n>]
  benchrouter admin catalog observations add --source lab_notice|manual_admin --subject-kind model|target|provider|proposal [options]

add records a manual notice. It never changes routing, provider rank, or target
availability by itself. The server stamps the acting admin into the payload.

Options for add:
  --source lab_notice|manual_admin              Required.
  --subject-kind model|target|provider|proposal Required.
  --derived-action <action>                     Defaults to none on the server.
  --match-confidence high|low|unmatched
  --canonical-id <id>
  --source-version <text>
  --raw-source-id <id>
  --payload-json '{"key":"value"}'              Must parse to a JSON object.
  --yes, -y
${ADMIN_FLAGS}`,
  "admin catalog mappings": `Usage:
  benchrouter admin catalog mappings [list]
  benchrouter admin catalog mappings resolve --source <s> --raw-source-id <id> --canonical-id <id>
  benchrouter admin catalog mappings ignore --source <s> --raw-source-id <id>

list reads GET /v1/admin/catalog/mappings: upstream identities that still need a
decision. resolve requires an exact current OpenRouter model id.

Options:
  --source <s>
  --raw-source-id <id>
  --canonical-id <id>
  --yes, -y
${ADMIN_FLAGS}`,
  "admin keys": `Usage:
  benchrouter admin keys list
  benchrouter admin keys revoke <key-id> [--yes]

list reads GET /v1/admin/keys; revoke calls DELETE /v1/admin/keys/:id. Both
accept a bradm_ bearer and print non-secret metadata only.

Minting (POST /v1/admin/keys) requires a browser GitHub admin session. A bradm_
bearer receives admin_session_required, so the CLI does not offer a mint command.

Options:
  --yes, -y
${ADMIN_FLAGS}`,
  "admin token": `Usage:
  benchrouter admin token save --admin-token bradm_...

Saves an already-minted admin token. Never prints the secret.

Options:
${ADMIN_FLAGS}`,
  "admin token save": `Usage:
  benchrouter admin token save --admin-token bradm_...

Options:
${ADMIN_FLAGS}`
};

export function controlUsageText(commandName) {
  return CONTROL_USAGE[commandName] ?? null;
}

/**
 * Resolve `--help` to the most specific usage entry the positional path names,
 * so `admin providers key set --help` and `keys revoke k_1 --help` both work.
 * Returns null when the path names no control-plane command.
 */
export function resolveControlUsageName(positional) {
  const parts = positional.filter((value) => typeof value === "string");
  for (let end = parts.length; end > 0; end -= 1) {
    const name = parts.slice(0, end).join(" ");
    if (CONTROL_USAGE[name]) return name;
  }
  return null;
}

export function topLevelControlUsageLines() {
  return `  benchrouter guide [stage]                 (instructions for a coding agent)
  benchrouter login [--name text] [--expires-in-days 90]
  benchrouter feedback [--kind question|doc_gap|bug|other] [--json] "<message>"
  benchrouter account show|token save [--json]
  benchrouter billing show|activity|statement [--json]
  benchrouter billing top-up --amount <usd> [--yes]
  benchrouter billing auto-reload setup|disable [--yes]
  benchrouter keys list|create|disable|enable|revoke [--json]
  benchrouter repos list|refresh [--json]   (refresh fixes repo_access_stale)
  benchrouter groups list [--json]
  benchrouter setup                         (sign in and print the first guide; never waits)
  benchrouter setup status|create|session show|approve [--json]
  benchrouter routes list [--repo owner/repo] [--json]
  benchrouter routes show|catalog|activity|startup-failures|create|pin|archive|unarchive [--json]
  benchrouter evals list|status|wait|results|model|case-output|overview|versions|pull|draft|approve|run|retry|harness-retry|refresh-preview [--json]
  benchrouter evals status|wait|results|model <route-key> ... --pr <number>   (an open PR's preview)
  benchrouter blocks list|unblock [--json]
  benchrouter public status|frontier [--json]
  benchrouter baseline set <route-key> --result-set <id> --model <id> [--reasoning-profile <key@revision>] [--yes]
  benchrouter databricks connect --host <url> --catalog <catalog> --schema <schema> [--json]
  benchrouter databricks status [--host <url>] [--all] [--json]
  benchrouter databricks add-eval <route> <folder> [--host <url>] [--json]
  benchrouter databricks disconnect [--host <url>] [--force] [--reclaim] [--results-owner <group>] [--json]`;
}

/** BenchRouter-internal commands. They need a bradm_ admin token, so default help leaves them out. */
export function internalControlUsageLines() {
  return `  benchrouter proposals list|approve|reject [--json]
  benchrouter admin providers|catalog|keys|token [--json]`;
}
