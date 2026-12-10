# Vesty AI assistant

Vesty supports general chat and read-only questions about saved branch data. It uses the selected provider’s Responses API from Django; browser requests contain only the question and conversation history. The API key never enters shared business state or browser storage.

## Server configuration

Set `VESTY_PROVIDER=groq` and `GROQ_API_KEY` in the backend environment. Create a key at https://console.groq.com/keys. Set `VESTY_MODEL=openai/gpt-oss-20b` (the Groq default). Restart the API after configuring it. Free Groq accounts have usage limits. Never paste credentials into chat or commit them.

To use OpenAI instead, set `VESTY_PROVIDER=openai`, `OPENAI_API_KEY`, and `VESTY_MODEL=gpt-6.1-terra`. Provider credentials are never reused across services.

Without a key, chat displays an explicit connection/setup message. General AI answers and real provider calls cannot be verified until a valid key and API billing are configured.

## Data and permissions

- Every request authenticates the user and validates branch access on the server.
- The model can only invoke allowlisted, read-only record retrieval and report lookup. It cannot submit SQL, arbitrary URLs, mutate data, or choose another branch.
- Custom roles with granular page permissions are conservatively denied the affected broad dataset, rather than exposing other pages' records. Administrators have all datasets. Built-in roles get their relevant datasets.
- Customer balances include full and split credit sales, posted settlements, credit refunds, wallet movements and saved limits. Customer aliases and duplicate transaction IDs are handled.
- All 74 report descriptions can be searched by authorized administrators, with buttons opening the existing report pages. Vesty loads the existing permission-checked report screen and copies its calculated table into chat. The snapshot includes its actual period, row count and totals, with an Open full report button. It does not ask the model to recreate accounting formulas. Up to 30 rows per table are shown in chat; use the full report for remaining rows and exports. Ledger Report asks the user to choose a ledger account. Production reports retain their single-business-date basis; a requested range uses its end date and is labeled accordingly. Gate reports identify that the data is a loaded page.
- Record pages have 40 rows and bounded payloads. Answers must disclose incomplete coverage and should ask for narrower periods when needed. Production stock is read from the production ledger; legacy stock is also available.
- Only saved server records are available, not unsynced local changes. No cross-branch comparison is supplied by the chat tools.
- Business records required for an answer are sent to the configured provider. OpenAI requests use `store: false`; Groq does not support that parameter. Review the selected provider’s retention policy. Apply your organization's provider data policy.
- The All reports button lists permitted reports directly without consuming provider quota. Named report lookups preserve requested dates. Report snapshots are held in browser memory, not sent to the AI provider.
- Conversations are held in browser memory only, reset on branch/account change, and can be cleared. There is no web browsing tool.

## Verification

`python manage.py test apps.core.tests.test_vesty` covers authentication, tenant isolation, permissions, pagination, credit calculations, provider errors and report links using a mocked provider. Run `pnpm build` in frontend. With configured credentials, verify a general question, a sales period, a stock search, a customer credit balance and report lookup against the corresponding screens. Never post test sales just to test chat.
