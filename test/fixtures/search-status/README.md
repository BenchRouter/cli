`catalog-owed.json` is the `route_key` and `view_evidence[].{id,label,search_status}` of a real
`GET /v1/dashboard/routes/:key/catalog` response, captured from the BenchRouter server's
`test/replay-search-status.test.ts` run on local D1 (2026-10-27, feat/eval-search-status).

`hosted-status-no-eval.json` is a real `GET /v1/hosted-evals/:route/status` response for the
`pinned-smoke/br-b4-smoke` test route, captured from api.benchrouter.com on 2026-10-28 after
BenchRouter PR #650 replaced the `search` field with `search_status`.

`catalog-pr-queued.json` contains the PR search status from a real local D1 catalog
response in `test/replay-pr-preview-join.test.ts`. The route key is anonymized.
It contains one planned run and six models queued for later search steps.

The wait tests adapt the recorded responses above to the hosted status contract
in the server's `test/hosted-evals-status-pr.test.ts`. These are derived fixtures.
`wait-production.json` uses the hosted envelope with a completed search.
`wait-preview.json` uses two rows from the queued PR and the hosted PR fields.
The route, result set IDs and repeated-letter commit hashes are test values.
