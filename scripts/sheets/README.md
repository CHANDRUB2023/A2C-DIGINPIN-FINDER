# Strict district spreadsheet DIGIPIN automation

This module is independent of the existing site layout and generic flat-file upload. It supports the three-header district workbook (venue through fire station): exactly 29 DIGIPIN groups, detected by header meaning and adjacency rather than fixed column letters. A changed, ambiguous or incomplete header fails closed. No blank source group, existing code/formula, orphan row, unmatched ID, incomplete API response or conflicting source pincode is silently ignored.

## Before enabling live export

1. Merge/deploy the reviewed branch. Keep the existing `GOOGLE_MAPS_API_KEY` server-side; enable Google Places API (New) and confirm quota/billing. The strict route fetches one Place Details result per unique ID per run/batch, not per cell; retry may call again. `displayName` and `businessStatus` require Pro fields. No real Google API calls are needed for dry runs or tests.
2. Review your Google Maps Platform terms and applicable licence for persistent spreadsheet exports and the use of derived DIGIPIN codes. See [Places API policies](https://developers.google.com/maps/documentation/places/web-service/policies) and [Place Details documentation](https://developers.google.com/maps/documentation/places/web-service/place-details). Do not assume that an API key permits an exported or derived permanent dataset. Only set `DIGIPIN_AUTOMATION_EXPORT_ALLOWED=true` if your use is authorized. Otherwise use separately licensed/user-verified coordinates; this route remains disabled.
3. In the Vercel server environment, configure `DIGIPIN_AUTOMATION_TOKEN` to a private random secret of 32 or more characters. Set the same value only in your local terminal environment or Apps Script **Script Properties**. Never put it in a sheet, source control, frontend code, `NEXT_PUBLIC_*` variables, URLs, logs or chat. Redeploy after setting environment variables.
4. `DIGIPIN_AUTOMATION_URL` is your deployed HTTPS origin followed by `/api/spreadsheet/resolve`. This is not the older `/api/bulk` text-search endpoint. The strict service never falls back to text search, pincode centroid or other providers. It checks ID, specific place type, current business status, India country component, finite coordinates and each source name + pincode (or independent address evidence). It outputs only verified codes in the workbook's existing `XXXX-XXXX-XX` formatting. A provider's mapped point is not proof of the actual doorway or survey-grade accuracy; ambiguous or mismatched locations remain blank for review.

## Local Excel workflow

Requires Python 3 and Node.js. No new package required. Keep the original workbook; the runner writes a new copy and a separate audit. The Excel writer changes only verified blank target cell XML, preserving unrelated ZIP parts, formulas, formatting and other tabs. It refuses malformed mappings, formula targets, unexpectedly nonblank cells, mismatched response IDs and changed source files. Run a dry run first (zero Google calls):

```powershell
python scripts/sheets/excel.py "C:\Data\Districts.xlsx" --sheet Ramanathapuram --audit "C:\Data\Ramanathapuram_Dry_Run.csv"
```

Review the counts before enabling a paid API run. Set the above endpoint and token in your environment securely. First limited pilot:

```powershell
python scripts/sheets/excel.py "C:\Data\Districts.xlsx" --sheet Ramanathapuram --apply --output "C:\Data\Ramanathapuram_DigiPIN.xlsx" --checkpoint "C:\Data\Ramanathapuram_Checkpoint.json" --audit "C:\Data\Ramanathapuram_Audit.csv" --max-batches 1
```

Inspect the audit, then run the **same command without `--max-batches 1`** to resume. Checkpoints are signed with the automation token and bound to the original workbook bytes. A completed output is written only when every target has a final status (manual-review, missing and failed cells remain blank). Retrying a rate-limited ID is expected; successful IDs are not repeatedly queried for each occurrence. Never reuse an output or audit path for a different input. Keep checkpoint and audit files private. If the result is no longer authorized for persistent storage, delete it in line with your data-use obligations.

## Google Sheets workflow

1. Open your Google Sheet, choose **Extensions → Apps Script**. Add `core.js` as a script file named `DigiSheetCore.gs`; add `google-apps-script.gs` as `DigiSheetAutomation.gs`. Use the V8 runtime. These two files are shared with the Excel header/validation logic. Do not paste the Node CLI or Python script into Apps Script.
2. In Project Settings → Script Properties set `DIGIPIN_AUTOMATION_URL` and `DIGIPIN_AUTOMATION_TOKEN`, with the secret accessible only to authorized script editors. Save and reload the spreadsheet. Authorize the requested Spreadsheet and UrlFetch permissions for this workflow.
3. Select a district tab. **DIGIPIN → Dry-run selected district** to validate all 29 groups and see reconciled counts. This sends nothing to Google Places. Select **Create protected working copy** to duplicate the district tab and create an audit tab. The original is never edited.
4. Choose **Process / resume working copy** to run bounded batches. After reviewing the first results you may choose **Enable automatic resume** to create a five-minute trigger. It stops automatically when no pending/retry entries remain. Do not edit/sort the working copy while batch processing runs: source/cell fingerprints are checked before writes but Google Sheets has no transaction that prevents a simultaneous human edit.
5. Review the audit status for every target. Use **Finish completed run** to release the run when all entries have a final status; the working copy and audit remain. You can then select another district.

## Audit meanings

| Status | Meaning |
|---|---|
| PENDING / RETRY_PENDING | Not yet resolved; resume required |
| VERIFIED (Excel checkpoint only) | Strict response accepted; not yet written to output |
| APPLIED | Code written into a blank output cell |
| MISSING_LOCATION | Source group is empty; no guessed code |
| EXISTING_UNVALIDATED / EXISTING_INVALID / EXISTING_FORMULA | Preserved as supplied; never overwritten |
| REVIEW_REQUIRED | Identity, address, country, source fingerprint or coordinate check failed; manual review |
| NOT_FOUND / FAILED | Place ID unavailable or bounded retries/configuration failed; no guessed code |

The audit count equals the number of detected record rows × 29. Existing codes are not independently certified. Any nonempty row with no venue name is reported as an orphan, not ignored. Empty records and unavailable facilities are distinguished from failures. Blank Excel rows are excluded from record count. Source sheet IDs and cell references stay attached to each request and response; incomplete or mismatched batches cannot write codes.

## Tests (offline, no API calls)

Use Node 24 or another version that supports native TypeScript type stripping:

```bash
node --test scripts/sheets/check-core.cjs scripts/sheets/check-strict-place.mjs
python -m unittest discover -s scripts/sheets -p 'test_*.py'
```

These tests cover deduplication, 67×29 reconciliation, moved columns, missing headers, existing formulas, missing groups, source changes, invalid/mismatched API responses, wrong or moved Place IDs, closed locations, missing coordinates, pincode conflicts, retries and India Post grid boundaries. Use a dry run on every new workbook template and a small live pilot before any full run. The Apps Script must be configured and tested in the actual Google account before relying on automatic resume.
