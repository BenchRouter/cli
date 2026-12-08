# Graded-route fixture provenance

Captured from api.benchrouter.com on 2026-12-08, after BenchRouter PR #1051 added
`quality_metric` and `pending_baseline` to the reads. The route ranks by `score_mean`. Its
winner, `deepseek/deepseek-v4.1-flash`, has a 0.707 mean over 4 cases and 0/4 on the scorer's
strict pass check.

The route belongs to a customer, so the repository is renamed `example-org/shop` and the route
`shop/grouping`. Model names, scores, costs and latencies are as served. All other identifiers
are replaced with placeholders, one placeholder for each distinct value: commit SHAs (`sha-1`),
case versions (`sha256:version-1`), `erset_`/`emrun_`/`call_`/`rstart_` ids (`erset_example_1`),
GitHub Actions run ids (`runs/1`), case ids (`case-1`..`case-4`), product, repository and owner
ids.

- `status.json`: `GET /v1/repo/status`, reduced to the one route; the production decision keeps
  four of its models.
- `frontier.json`: `GET /v1/repo/:route/frontier`; the production decision keeps four of its models.
- `explain.json`: `GET /v1/repo/:route/models/deepseek%2Fdeepseek-v4.1-flash`, as served.
- `evals-status.json`: `GET /v1/hosted-evals/:route/status`, four of 35 models.
  `amazon/nova-lite-v1` names no metric of its own (its case scores were all 0).
- `evals-results.json`: `GET /v1/hosted-evals/:route/results`, four of 35 models and one of the
  untested models.
- `evals-model.json`: `GET /v1/hosted-evals/:route/models/deepseek%2Fdeepseek-v4.1-flash`. Case
  `raw_output` values and the earlier runs' case rows are dropped.
- `summary-graded-route.json`: one BenchRouter test route of `GET /v1/dashboard/summary`, renamed
  `translate/comparison-translate` in the repository `example-org/translate`. Its latest eval ranks by `score_mean`: 0.887 mean, pass
  rate 0.2 over 15 cases.
- `pending-baseline.json`: no route had a pending baseline pick at capture time. These two
  objects are the output of the server's own `pendingBaseline()` in
  `src/dashboard/pending-baseline.ts` (BenchRouter commit `2e2982af7`), run with Node for a
  `benchrouter.yml` pick that waits and a pick set in BenchRouter that is measuring. The tests
  add them to the recorded reads above.
