`overview.json` and `results.json` are real `GET /v1/hosted-evals` and
`GET /v1/hosted-evals/timeywimey%2Fvoice-places/results` responses, captured from
api.benchrouter.com on 2026-10-28. `overview.json` keeps only the BenchRouter test routes
`timeywimey/voice-places` and `pinned-smoke/br-b4-smoke`. `results.json` keeps the chain, the
serving model, the incumbent, one too-slow model and one unmeasured model of 110.

The draft and approve responses in `test/hosted-evals.test.mjs` follow the shapes of
`handleCreateHostedDraft` and `handleApproveHostedDraft` in the server's
`src/hosted-evals/http.ts`. No live draft was made, because approval spends from the balance.

`model-low-pass.json` and `case-output-archived.json` are real
`GET /v1/hosted-evals/timeywimey%2Fvoice-places/models/bytedance-seed%2Fseed-2.0-mini` and
`GET .../case-output?model_run_id=emrun_541d6bfe5b684ff6a1187503d7ed5347&case_id=additive_preserves_existing`
responses, captured from api.benchrouter.com on 2026-10-28 (BenchRouter PR #654). The model
fails every case, and its case outputs are archived.

`results-pr-view.json` is a real
`GET /v1/hosted-evals/iphonesize%2Fcomparison-copy/results?view=pr-99` response, captured from
api.benchrouter.com on 2026-11-03 after BenchRouter #775 (view reads, `view_id` and
`quality_tie`). It keeps the chain, the serving model, the incumbent, the models tied at the best
quality, one other measured model and one unmeasured model of 124, and 2 of 74 untested models.

`draft-group-required.json` records the HTTP 400 from
`POST /v1/hosted-evals/drafts` on api.benchrouter.com with both group fields omitted.

`results-gate-reference.json` is a real
`GET /v1/hosted-evals/timeywimey%2Fvoice-places/results` response, captured from
api.benchrouter.com on 2026-12-18. It keeps `gate_reference`, four eligible models, one too-slow
model, the incumbent (the baseline), one model below it and one unmeasured model of 136, and the
first two rows of `search_status.models`. The server did not yet send `results_state`, `eval` and
`selection_rule`; the test adds them in the contract's form.

`results-search-running.json` is a real
`GET /v1/hosted-evals/onboarding-timed-run-2%2Fticket-triage-timed-run-2/results` response,
captured from api.benchrouter.com on 2026-12-18 right after the eval was approved, while the search
ran with no model measured. It keeps every field and the five unmeasured models. Of the 222
`not_tested_yet` entries it keeps the first six queued models (of 119) and up to two models for
each reason a model cannot run on the route (of 103, five reasons). Of the 124
`search_status.models` rows it keeps the five queued models and two others. The server sent
`results_state: "final"` while the search still ran.
