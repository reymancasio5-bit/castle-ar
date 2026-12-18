# Castle Monthly AR on n8n

[Import Castle Monthly AR](castle-monthly-ar.json) to run the web app against Google Sheets. No deployed Apps Script or additional Node server is required for this connection. The optional [Castle AR sheet maintenance workflow](castle-sheet-maintenance.json) covers the sheet-only tools.

## Connect and test

1. Make a test copy of the workbook. In n8n use **Import from File** and select `castle-monthly-ar.json`. Leave it unpublished until the account and sheet are correct. See [n8n workflow import](https://docs.n8n.io/workflows/export-import/).
2. In **Castle Settings** set `spreadsheetId` to the test copy's ID. The generated file defaults to the existing Castle workbook. The ID is the part of the Sheets URL between `/d/` and `/edit`. Only this server setting chooses the spreadsheet.
3. Select the same **Google Sheets OAuth2 API** credential in **Read Workbook** and **Commit Batch**. Use an account with edit access. Enable the Google Sheets API in the credential's Google Cloud project if you manage the OAuth app. The [HTTP Request nodes](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/) use predefined credentials.
4. For Castle Assistant, reports, and AI bank column mapping, select the **OpenAI** credential in **Ask OpenAI**. Set the model and daily question limit in **Castle Settings** if needed. Defaults are `gpt-4.1-mini`, 40 questions per UTC day and six per minute. Keep the credential in n8n. Only an assistant request can reach this node. A proposed change still needs review and a separate save.
5. The JavaScript Code nodes use the built-in `crypto` module. [n8n Cloud provides it](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.code/). For self-hosted n8n, allow `crypto` with `NODE_FUNCTION_ALLOW_BUILTIN=crypto` on the JavaScript task runner and restart it. See [n8n module configuration](https://docs.n8n.io/hosting/configuration/configuration-examples/modules-in-code-node/).
6. Check access controls before publishing. The original app has no login. Anyone who can reach this webhook can read or modify records and use the shared AI allowance. The default accepts cross-origin requests. Limit access at your proxy or network as appropriate and set **Allowed Origins (CORS)** to the web app origin. CORS alone cannot authenticate users. Keep private keys and tokens out of `public/config.js`. Successful and failed execution data saving is off in the supplied workflows. Manual tests may still show financial data in the editor.
7. Publish the workflow with the test workbook. Copy the **Production URL** of **Castle Webhook**. Use that URL for `window.CASTLE_CONFIG.n8nWebhookUrl` in [public/config.js](../public/config.js). Retain the default `/webhook/` path or a reverse proxy prefix ending in `/webhook/<path>`. Use HTTPS outside localhost. The `/webhook-test/` URL is for individual test executions only. The app makes repeated requests.
8. Run `npm run dev` and open the local app without `?preview=1`. Confirm the month tabs, bank data, managers, owner links, follow-ups, listings and totals on the **test copy**. Save an edit, reload and confirm it in Sheets. Test one split deposit, a later allocation of remaining credit, and a duplicate import. Verify only the allocated amounts reduce AR. Test Castle Assistant with a read-only question.

## Cut over

After testing, stop writes from the previous deployment, update **Castle Settings** to the production workbook ID and republish. Check the production URL in `public/config.js`, rebuild with `npm run build` and publish `dist/` through the existing site deployment. Reload all open tabs. The app prefers the n8n URL whenever present, including when n8n returns an error. Retire the old public Apps Script web app once the change is confirmed. The two backends use separate write locks. Do not leave both accepting writes.

To roll back, pause the n8n webhook, deploy the updated [Code.gs](../apps-script/Code.gs) with the original Apps Script setup, clear the n8n URL and republish the app. Verify saved receipts before retrying interrupted imports.

## What changes in Sheets

- Importing a bank statement still opens review. Saving an owner payment repeats its full original transaction in column F for every matched or selected property. Columns D and I hold each allocation. A deposit of 1,000.00 split into 600.00 and 400.00 lowers AR by 1,000.00. A partial split of 600.00 and 250.00 leaves 150.00 unallocated. A later allocation of that 150.00 still shows 1,000.00 in F. There is no historical backfill.
- The first save or paid assistant request creates the hidden **_Castle n8n** tab and a named range beginning with `castle_ar_`. Keep both intact. This tab stores the last 800 request IDs, payload hashes, times, operation types and AI usage counters. It excludes prompts, answers and bank files. The workflow records a receipt and all spreadsheet changes in one [atomic batch](https://developers.google.com/workspace/sheets/api/guides/batchupdate). Two concurrent plans use the same next [named range ID](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#addnamedrangerequest) to prevent duplicate commits. Direct manual edits to Sheets do not take this lock.
- The web app posts form-encoded JSON in `payload` and receives JSON. A read uses `{"action":"read"}`. A save uses the original request ID, revision and changes. If confirmation is lost, the app checks the same ID using `{"action":"status","requestId":"…"}` for up to seven minutes. It never automatically repeats a lost write. A confirmed save with a failed refresh should be checked in Sheets before further edits.
- Assistant requests return directly and show a waiting state during tool calls. A slow multi-round answer may outlast a proxy or [n8n Cloud's webhook timeout](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/common-issues/). A lost answer cannot apply a proposal. Fresh assistant requests count against the shared limit.

## Optional sheet maintenance

Import `castle-sheet-maintenance.json` separately. Set its **Castle Settings** workbook ID and connect the same Google Sheets credential to **Read Workbook** and **Apply Maintenance**. This workflow has no public endpoint.

- Publishing enables **Check A2 Selectors** every five minutes. It applies A2 selections by complete property blocks on monthly and Bundle Matching tabs with selector space. Where row visibility changes, this can clear a standard filter and reset manual row hiding. Leave it unpublished if you keep the immediate bound `onEdit` handler or manage visibility manually.
- Run **Format Monthly Sheets** manually to reformat recognized monthly financial blocks. Set `month` in **Castle Settings** to `'2026-10'` for October 2026 only. An empty value selects all monthly financial tabs. Bundle Matching tabs are excluded. Run maintenance while others are not editing.

## Maintenance for developers

`npm run workflow` rebuilds both JSON files from the shared rules in `apps-script/Code.gs` and the adapters in this directory. Rebuild and reimport after changing backend rules. The exported workflows are self-contained. `npm test` checks the generated files against their sources, runs their Code nodes with synthetic Sheets and OpenAI data, and covers the browser transport. `npm run build` produces the web app separately.
