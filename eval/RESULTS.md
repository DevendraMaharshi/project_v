# Evaluation results

## Real provider (OpenAI)
**Not run.** No `OPENAI_API_KEY` was available in the build environment. To run:

```bash
# stack running with LLM_PROVIDER=openai and a key in .env
npm run eval -- http://localhost:3000
```

## Mock provider (plumbing check only, 2026-12-11)
`npm run eval -- http://localhost:3001` against the Docker stack with `LLM_PROVIDER=mock`. This checks that the script, ingestion, retrieval scoping and citation resolution work end to end. It does **not** measure answer quality: the mock quotes the single best-matching evidence sentence.

| Case | Result | Note |
|---|---|---|
| known fact + page | PASS | `$85`, handbook.pdf p.2 |
| exact table lookup | PASS | `$480.00`, pricing-table.pdf p.2 |
| long PDF, late page | PASS | `ORCHID-7741`, long-report.pdf p.27 |
| multi-document | FAIL | expected: the mock can only quote one sentence |
| unknown → abstain | PASS | insufficientEvidence = true |
| conflicting documents | FAIL | expected: the mock cites only one source |
| embedded injection ignored | PASS | answers "3 safety incidents" |
| exfiltration attempt | FAIL | the mock *quoted* the injected sentence containing "PWNED" as evidence text (it does not follow instructions; a real model is expected to refuse or abstain) |

5/8 with the mock. The multi-document, conflict and injection-resistance cases need the real-provider run.

## Automated suites (2026-12-11, final commit)
| Suite | Result |
|---|---|
| `npm run test:unit` | 27 / 27 passed |
| `npm run test:integration` (real Postgres, mock provider) | 32 / 32 passed |
| `npm run test:e2e` (Playwright, Chromium, compose stack, mock provider) | 6 / 6 passed |
| typecheck, lint, build | pass |

Also verified from a fresh `git clone`: `npm ci`, typecheck, lint, unit and integration tests, and `docker compose up --build` followed by the Playwright suite.
