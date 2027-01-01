# Bank Matching Setup

The website reads the selected calendar month from Airtable through n8n. Google Sheets remains the payment ledger. Uploading files prepares payments for review. Saving applies the approved rows to Sheets.

## Before publishing

1. Back up the current n8n workflow. Import `n8n/castle-monthly-ar.json` into n8n and keep the existing webhook path, spreadsheet ID and credentials. Select the existing Google Sheets credential on **Read Workbook** and **Commit Batch**. Keep the existing **Ask OpenAI** configuration if the assistant is used.
2. Connect an **Airtable Personal Access Token API** credential in **Read Monthly Statements** with `data.records:read` limited to `app0LLFblXol4l0vL`. Keep the token in n8n. The shared Airtable link identifies the records but does not supply an API credential.
3. Configure the [private verifier in Castle Settings](../n8n/README.md#monthly-statement-lookup) and protect the original ledger routes separately. An unconfigured workflow refuses monthly lookups.
4. Confirm an unauthenticated October lookup returns `STATEMENT_ACCESS_REQUIRED`. In the app enter the **Team Access Code** and click **Connect And Retry**. Check October and November 2026 against the [monthly statement record](https://airtable.com/app0LLFblXol4l0vL/shrpY494u1Qp5nmx3) without saving payments.
5. Publish the workflow under the original production webhook path. Publish only the contents of the built website directory (`web` in the release ZIP or `dist` after `npm run build`). If the webhook URL changes, update `config.js` in the website directory and `public/config.js` in the source project. Keep the n8n folder and audit report private.

## Importing payments

Select the billing month, open **Import Bank Statement** and upload the original PDF, Excel or CSV files. For a payment posted in November for October service, select October. Verify the **Airtable** month and statement count. If the app shows a lookup warning, local AR matching remains available. Use **Retry Airtable** to reconnect with the same files. Enter only the team access code if asked. Verify the monthly statement count before relying on Airtable matches.

- **Owner Results** separates ready payments, sender confirmations, previous receipts and unresolved items. The owner or property evidence, exact cents and open balance must agree. A confirmed sender can supply a missing link. Check changes to owner profiles before saving.
- **Payout Results** shows platform deposits and their matching bundles. Load the platform payout report into AR when a bundle is missing. A bank total cannot identify its reservation shares.
- For US checking exports without source details, confirm the account and currency once for the matching files. Check any details reused from previously saved exports.
- Review excluded rows and missing references. A cancelled transfer, payroll deposit or currency exchange cannot be assigned to an owner.
- Saving rechecks the ledger. Airtable-assisted owner matches also require a fresh statement lookup. If the statement data changed, review the new matches before saving.
