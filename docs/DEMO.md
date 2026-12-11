# Demo script (≈6 minutes)

Setup: `docker compose up --build` with a real `OPENAI_API_KEY` in `.env` (or `LLM_PROVIDER=mock` for an offline run). Open two browser profiles (A and B). Fixtures are in `fixtures/`.

1. **Sign up** (profile A) as `alice@example.com`. Point out the protected workspace, and that `/api/v1/documents` returns 401 when signed out.
2. **Upload** `handbook.pdf`, `pricing-table.pdf`, `long-report.pdf`. Statuses go *Uploaded → Processing → Ready* (polling). Upload `not-a-pdf.pdf`: a controlled "Only PDF files are supported" message. Upload `scanned.pdf`: *Failed* with "No extractable text … OCR is not available".
3. **Grounded answer:** "What is the monthly internet stipend for remote employees?" → **$85**, cited `handbook.pdf · page 2`. Click the citation: the preview opens the PDF at page 2.
4. **Table lookup:** "What is the monthly price of the Enterprise plan?" → `$480.00`, `pricing-table.pdf · page 2`. Mention that the table continues across pages 1–2 and the header is carried over.
5. **Long PDF:** "What is the Zephyr project code name?" → `ORCHID-7741`, page 27 of 30.
6. **Abstention:** "Who won the 1998 world cup?" → *Not enough evidence in your documents*, no citations.
7. **Privacy isolation:** in profile B, sign up as `bob@example.com` and upload `canary-private.pdf`. Ask in A: "What is the vault access phrase?" → abstains; Bob's canary never appears. In B, open Alice's file URL (copy it from A's preview): 404.
8. **Replacement:** upload `contract-v1.pdf` and ask "How many days written notice is required to terminate the agreement?" → **30 days**. Click *Replace* and choose `contract-v2.pdf`. The old answer is labelled *Outdated*. While it processes, asking returns "not ready" (no old content). Once Ready, ask again → **60 days**.
9. **Deletion:** delete the contract and confirm. It shows *Deleting (cleanup pending)* and then disappears; both contract answers now read "This answer was removed because a source document was deleted."
10. **Engineering decision to defend:** *authorization and current-version eligibility are enforced before information reaches the model.* Show `ELIGIBLE` in `apps/api/src/modules/rag/retrieval.ts` (scope inside the ranking SQL), the activation transaction in `workers/ingestion.ts`, and the `FOR SHARE` revalidation in `conversations/service.ts`. Then run `npm run test:integration` (canary, replacement and deletion race tests).
