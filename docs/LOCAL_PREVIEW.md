# Local UVPRO preview

Use **http://localhost:4173/** for the current local preview.

The preview serves this checkout's `frontend/dist` and sends API requests to the
isolated Django backend on `127.0.0.1:8001`. The local database is
`backend/db.sqlite3`, which is ignored by Git. Live AWS data is not used by the
local server.

## Global SKU barcodes and Stock Taking — 26 November 2026

Fresh barcode labels now encode the exact Product Master SKU using CODE128.
All 24 existing Product Master records across the local catalogues now have
five-digit SKUs that are unique across every store. Migration
`0019_global_product_skus` renumbered 17 reused codes and created a durable
global SKU registry. The local test/testt catalogue now uses maida `10022`
and Sugar `10023` as both SKU and barcode, with no EAN selector.

The registry enforces code uniqueness and five-digit format in the database,
and keeps a reserved product identity after removal. Allocations serialize on
one database counter, including simultaneous requests from different stores.
Product Master, batches and purchase-created products reserve their SKU before
saving, using a stable product ID for retries. Creating a product needs a server
connection; the final code is displayed after saving. Manual batch/purchase
codes are checked across all stores. Both inventory synchronization and
production product commands enforce the same registry. Snapshot imports also
reconcile older store-local counters before committing.

Old short codes remain server-preserved scan aliases. Reassigned five-digit
codes are recorded as retired and are not scan aliases: print new labels from
the current Barcode Printing catalogue for those 17 products. Global SKU scans
cannot fall back to a different product's old PLU/EAN or a search suggestion.
Product IDs and saved bill snapshots are preserved.
Purchase labels use the current product SKU with the purchase bill's prices.
Existing print-history snapshots remain exact historical reprints.
Missing, invalid or ambiguous SKUs cannot create new labels; POS Enter also
stops on an ambiguous SKU instead of choosing the first search suggestion.

The initial store-local conversion was backed up in
`backend/private-backups/before-five-digit-skus-20261126T114819Z.sqlite3`.
The complete database immediately before global conversion is backed up in
`backend/private-backups/before-global-product-skus-20261126T121816Z.sqlite3`.
The adjacent verification JSON records each old/new assignment. An independent
comparison verified all 24 global identities, stock, prices, bills, purchases,
history and other business records. Only product-code metadata, affected site
versions, and the new registry/framework schema records changed.

**Inventory → Stock Taking** now opens the existing stock-count screen from
the sidebar. Its `inventory/stock-count` permission and stock adjustment workflow
are retained; no stock count was posted during this change.

Verification: 716 frontend tests, 278 core tests, the production build, matching
model/migration checks, and concurrent two-store allocations passed. Two
websocket-isolation tests were excluded only by a temporary runner because of
the previously confirmed Windows asyncio socket-pair hang; repository test
skips and network settings were unchanged. All test helpers exited.
The localhost backend was restarted and is healthy. The original signed-in
Chrome localhost window had been closed; the remaining in-app preview was at
sign-in, so the final sidebar visual check requires signing in and refreshing.

On 24 November 2026, the older checkout was upgraded to release `83cbbe43`,
including the subsequent receipt-layout and WhatsApp changes from the release
workspace. Mobile RawBT cutting, table notes/add-ons/cancellations, and the mobile
sidebar fix were retained. The previous changes are preserved in commit
`c29a46af` and private local backups.

The local account `restaurant@vestanoretail.com` has Super Admin access. Its
password was preserved. No live account permissions were changed.

On 24 November 2026, the live Super Admin's browser recovery export from
12:44 IST was imported into an isolated local database. The directory now has
2 restaurants and 2 branches, with 30 sales bills, 8 staff directory records,
22 kitchen tickets, and 3 table orders. All 283 exported business-state keys
were checked against the imported database and authenticated local API. Both
branch workspaces were checked in Chrome, showing 22 and 8 sales receipts.
The current frontend and the newer local table ordering, settlement, printing,
and cutting changes were retained.

This is a point-in-time business-data snapshot, not continuous synchronization
with the live site. Future live changes require another import. Browser recovery
exports do not contain live login passwords, authentication sessions, payment
credentials, or messaging connections. Imported staff directory entries do not
create matching local sign-in credentials. The existing localhost Super Admin
account and password remain available.

The previous local database, including its demo records, is backed up in
`backend/private-backups/before-live-activation-20261124T073030Z.sqlite3`.
The source export and import verification manifest are in the same Git-ignored
directory as `live-browser-export-20261124.json` and
`live-preview-import-20261124.json`. Null tombstones clear the old demo branch's
browser cache so it cannot repopulate the imported store data.

The separately saved kitchen was subsequently recovered from the older local
`13fe` workspace's `private-backups/production-preview.sqlite3`. It is available
as **Production Lab / Demo Kitchen** on this same localhost preview. That
workspace contains 1 production recipe, 4 current serving recipes (9 saved
versions in total), 1 posted production batch, its stock/audit history and 7
older local sales bills. These records remain attached to their original kitchen;
the 30 imported live bills and their store assignments are preserved. Historical
actors were restored as disabled accounts with unusable passwords. Recovery
evidence is in `backend/private-backups/saved-kitchen-restored-20261124.json`;
the original source and pre-recovery database are also backed up there.

Kitchen Operations now offers an existing saved kitchen or a direct connection
for an imported directory branch. Only a Super Admin can provision the missing
restaurant/branch connection, and setup does not activate stock posting or
rewrite saved bills. The `test / testt` kitchen connection is initialized; its
opening-stock reconciliation remains separate from the recovered kitchen. The
updated recipe, serving, production/output, stock and report tabs are visible,
with a **Create production** action. Saving recipes and drafts is available
before activation; posting stock still requires the existing reconciliation.

Verification for the kitchen recovery/fix: exact recovered database rows,
foreign-key checks, workspace and report APIs, 17 backend tests, 19 frontend
tests, and a production build. Chrome verification covers the restored recipe,
serving list, production reports and the Create production form with the saved
Chicken Biryani recipe selected. Tabs wrap so Reports remains visible on narrow
desktop windows. No production batch or stock movement was posted during this
verification.

After changing frontend source, rebuild before using this static preview.
Refresh any already-open tab to load the new JavaScript. The preview sends
`Cache-Control: no-store`; it does not automatically rebuild source edits.

Verification for this upgrade: production build, 642 frontend tests (full suite
plus the added regression check), and 303 backend tests (one skipped). The
local dashboard was checked in Chrome and shows Operational Reports,
Restaurant POS, ERP POS, and Kitchen Operations.

## Migration audit — 24 November 2026

The follow-up audit compared a consistent snapshot of the active database with
the staged live export, the database before import, and the saved kitchen source.
It also inventoried 59 other local databases/backups to distinguish the saved
kitchen from older demo data and QA/rehearsal databases.

| Area | Verified result |
| --- | --- |
| Live business snapshot | All 283 imported keys preserved: 278 exact matches and 5 lists containing all original rows plus the recovered kitchen rows. No missing or changed source rows. |
| Sales, tables and kitchen tickets | All 30 live bills retained; 7 separately saved kitchen bills retained. Live branch/store assignments unchanged. |
| Purchases, inventory, finance, attendance, customers, roles and settings | Compared every exported business key, including empty lists, drafts, shifts, bill templates and branch settings. |
| Saved kitchen | All 217 original rows across 18 nonempty business tables retained, including recipe versions, production output, stock movements, audit entries and the barcode print job. Historical users remain disabled. |
| Database/schema | Integrity check passed, no broken foreign keys, and no pending Django migrations across 73 tables. |
| Files | No `/media/` or temporary `blob:` references in the imported business state. This does not certify files stored only on the live server. |
| Local APIs | 67 authenticated reads on a disposable copy: 64 successful; the 3 Ajwa WhatsApp reads expose the existing missing-parent issue below. Reads left business state unchanged. |
| Browser/build | Latest built files verified byte-for-byte at localhost. Chrome shows the same test/testt dashboard counts as live: 22 receipts, 16 active kitchen tickets and 2 low-stock items. |

Two additional defects were found and fixed locally:

- Legacy customer master and credit-settlement keys were accepted by the backend
  but excluded from frontend synchronization. They now load on a fresh browser
  and remain scoped to the signed-in branch. No such legacy customer rows were
  present in the provided export; this closes a code gap rather than inventing
  missing customer data.
- WhatsApp activity attempted to sort an unannotated empty query before setup or
  when coexistence was disabled. It now returns an empty result instead of a
  server error, including when an old onboarding has a different account scope.

The Backup policy screen now describes the browser export's coverage and the
separate server backup needed for a complete recovery. The production build
passed, with the existing bundle-size warning. All 678 frontend tests passed;
the backend ran 312 tests, with 311 passing and one skipped. Existing business
state was compared again after browser verification and remained unchanged.

The skipped password-rotation check was subsequently made independent of the
selected database backend. The PostgreSQL adapter now uses a shared connection
mixin, so its credential refresh and bounded authentication retry logic can be
tested with a mocked driver boundary on SQLite too. Tests also cover repeated
authentication failures and non-authentication errors. The latest full backend
run passed **315 tests with zero skipped**; its log is
`backend/private-backups/migration-audit-20261124/backend-tests-no-skips.log`.
This verifies the rotation logic locally; a real PostgreSQL connection was not
attempted. Windows Application Control still blocks the installed native driver,
and its policy was not changed. PostgreSQL integration remains configured in CI.

### Findings that still need original source data

- **Ajwa / koolimad has a missing parent store in the live export itself.** Its
  `parentStoreId` is `STORE-1789791147286-9508dce9`, but that parent is absent from
  the exported directory. The normal workspace opens; WhatsApp tenant resolution
  rejects the broken relationship. No original parent record was found in the
  inspected local sources. Restore or explicitly correct the original ownership
  relationship before configuring that branch's WhatsApp connection.
- **Older branch records remain outside the current directory.** The live export
  includes 117 nonempty state groups under 12 older store/branch IDs, including
  four legacy recipes and seven legacy production batches. These were all
  preserved exactly, but are not selectable through the current store menu.
  They already had this condition in the source export; do not reassign them to
  test/testt or Ajwa without verifying their original branch ownership.
- **A browser export cannot establish complete live-server parity.** Live staff
  passwords, pending public/QR order requests, gate registers, barcode settings
  and job history, server audit logs, payment-provider transactions/connections,
  WhatsApp delivery/activity history and uploaded files require a server-level
  backup or another verified source. The available saved kitchen tables have
  been recovered; the corresponding live-server tables have not been certified.
  Printer selections and login/session preferences are device-specific and were
  not imported as shared business data.

Private evidence is under
`backend/private-backups/migration-audit-20261124/`: the pre-audit snapshot,
`data-comparison.json`, `other-databases.json`, `references.json`,
`old-store-records.json`, `api-verification.json`, `served-build.json`, and test
and build logs. No live records, payments, kitchen stock or messages were changed
by the audit. A disconnected local WhatsApp settings row may be created by
viewing its settings, without credentials or sending capability.

Future migrations should capture the code version, complete database and
uploaded files together; rehearse the restore in an isolated database; compare
business rows, ownership links and module-specific tables; then verify key
screens before replacing the local preview. Keep the prior database and the
comparison report alongside the restored copy.

## Void OTP repair (24 November 2026)

The POS and table-order editors now share the server-backed `pos_item_delete`
approval prompt. Removing an item, reducing its quantity, cancelling a saved
table item, or cancelling a full table bill requests approval before changing
the bill. Stale browser copies of an Off setting no longer bypass the server.
The isolated training POS still does not request live codes. Invalid codes,
missing delivery configuration, network errors, and dismissing the approval
leave the bill unchanged. Pending approvals are discarded when leaving the
store, and changed bill snapshots must be reopened before cancellation.
Cancellation KOT printing and stock updates remain after approval.

The test/testt local branch has `posItemDelete.requireOtp` enabled and its
approver saved to the number supplied by the owner. Other branches were not
modified. A full local database snapshot was made before changing this setting.
This is a repair to the app's editor workflow; it does not add transactional
OTP enforcement to every shared-state or public-order mutation API.

**Delivery prerequisite:** the isolated local backend deliberately excludes live
provider credentials. Its action-OTP request currently returns HTTP 503, creates
no challenge, and sends no WhatsApp message. Real delivery still requires a Meta
access token, sender phone-number ID, approved authentication template and API
version on the backend (`META_WHATSAPP_ACCESS_TOKEN`,
`META_WHATSAPP_PHONE_NUMBER_ID`, `META_WHATSAPP_OTP_TEMPLATE_NAME`, and
`META_WHATSAPP_API_VERSION`). The approver's phone number alone cannot enable
WhatsApp delivery. Live sender configuration has not been certified; no live
settings or messages were changed by this repair.

Verification: 693 frontend tests and 323 backend tests passed, zero skipped;
the production build passed. Mocked delivery tests cover correct/wrong/expired
codes, actor/store/action boundaries, retries and single-use verification.
Actual table-handler tests confirm stock, void ledger, and cancellation KOT
stay untouched before approval. The localhost UI displayed the setup error for
an existing test/testt table bill and retained the original quantities after
the prompt was dismissed. No business cancellation was performed.

### Local OTP sender opt-in

The isolated launcher now supports `backend/.env.local-otp`, using
`config.local_otp.load_local_otp_environment`. Copy the example file and fill
it only after obtaining an authorized sender token, its phone-number ID, a
supported API version, and an approved Authentication template with a Copy code
button. Use the template's exact language code. The file is Git-ignored; keep
tokens out of the frontend and chat.

The loader admits only the five OTP environment keys. It does not expand
environment references or import database, AWS, payment, receipt-connection,
or app-secret settings. The launcher still clears inherited provider values
and ignores general `.env` files. Restart the local backend after configuring
this file. This does not configure the deployed live backend.

On 24 November, the connected Meta login exposed a Test Messaging Account.
The app-generated Manager link used the phone-account ID in a view requiring
the messaging-account ID, producing a misleading access error. Follow-up
inspection of both account lists confirmed full access, a Verified business,
an Approved messaging account, and a connected test number. The account's
Business Support Home showed no reviewable activity issue. This is not evidence
of a separate inaccessible production sender or a missing administrator role.
The `uvpro_void_otp` Authentication / English (US) / Copy code template was prepared,
but Meta rejected creation with “This WhatsApp Business account does not have
permission to create message template.” No OTP template was created, no sender
credential was saved, and no OTP message was sent. A usable business sender and
Meta template eligibility are still required. The receiver's personal WhatsApp
number is not a sender registration.

The app's production onboarding offers “Use a display name with a virtual number
instead.” This is a potential SIM-free business sender, distinct from the test
number. Meta requires business/display-name review before messaging and states
that review can take up to five business days. Normal messaging pricing applies;
virtual-number registration does not itself approve an Authentication template.
After the owner explicitly approved Meta's WhatsApp Business and Cloud API
Hosting terms, production onboarding registered the virtual sender
`+1 555-811-8839` for Vestano Retail on 24 November. Its Cloud API phone-number
ID is `1409603522242595`; its new messaging-account ID is `1495063105868861`.
Business Settings separately identifies its phone/WhatsApp account as
`1549385497035202`; these three identifiers are not interchangeable.
The Manager shows the phone as Connected. Business Settings shows the business
Verified, the messaging account Approved, and the logged-in owner with full
access. These statuses do not establish successful OTP delivery or separately
certify the display-name review.

Creation of `uvpro_void_otp` (Authentication, `en_US`, Copy code, security
recommendation, five-minute code expiry and delivery validity) was initially
attempted in this new business account. Meta rejected creation with “This
WhatsApp Business account does not have permission to create message template.”
The template list still contains only `hello_world`; no OTP template was created.
Business Support Home shows no reviewable activity issue. After the owner
approved the separate Beta Product Testing Terms and Meta AI Terms, the error
and account identifiers were submitted to support triage. Triage identified
"Set up or manage message templates", but did not offer the affected messaging
or phone account in its asset picker. Selecting the known business portfolio
offered no matching issue. That initial triage route did not create a support
case. Developer Support's App Review & Compliance form explicitly
excludes general technical/product support; no unrelated case or public bug
report was filed.

Security Centre labels the WhatsApp use case "Needs more information" while
also stating that the business is verified and should start high-quality
conversations. The business messaging limit is 250. Neither this observation
nor the initial absence of a payment method establishes the cause of the
template creation denial. No messages were sent to manufacture eligibility.

Meta initially displayed “Missing valid payment method” and said business-initiated
messages could not be sent until billing was configured. The billing flow was set
to India, INR and Kolkata time. Its business-details form was prepared using
the existing verified Meta business profile. After the owner explicitly approved
the business accuracy/tax declaration, it was checked and Save was clicked.
Meta displayed the saved business name and opened “Add to balance” for prepaid
messaging funds. The owner paid ₹200 directly through UPI, and the billing UI
confirmed “Available funds” of ₹200. No payment was performed by the agent.
Billing was a separate delivery prerequisite; funding did not resolve the
Authentication-template creation error.

The owner also approved permanent API-token setup for this sender and storage
in the ignored local backend configuration. Meta initially required two-factor
authentication. The owner completed 2FA in Meta Accounts Centre and the subsequent
SMS verification for token generation. Meta then generated the permanent token,
which was saved through the local editor to the ignored backend configuration.

The local OTP configuration now contains the registered sender phone-number ID,
the access token, `en_US`, and verified supported API version `v27.0`. The approved
template name remains blank, so the configuration guard still blocks sends.
A read-only loader check confirmed the expected sender, language and API version,
a nonempty single-line token, and incomplete send configuration without exposing
the token. The file remains Git-ignored. The backend was not restarted. No OTP,
bill deletion, or live UVPRO configuration change occurred.

Authorized read-only Graph API checks succeeded with the configured token and
confirmed that messaging account
`1495063105868861` is Active, its business is verified, and the account, business
and app have messaging health `AVAILABLE`. Its messaging limit remains
`TIER_250`. Sender `1409603522242595` reports `name_status` as
`AVAILABLE_WITHOUT_REVIEW`, but its messaging health is `LIMITED` with an
explanation that the display name has not yet been approved. This discrepancy
does not establish the cause of the Authentication-template creation denial.
The complete template list contains only the approved `hello_world` utility
template; no approved Authentication template exists. Sanitized evidence, without
credentials or a full API response, is saved in the ignored
`backend/private-backups/meta-otp-readiness-20261124.json`.

After completed 2FA, token setup and verified funding, creation of `uvpro_void_otp`
with the same Authentication/Copy-code settings was retried through Meta's normal
UI. Meta still rejected it with “This WhatsApp Business account does not have
permission to create message template.” No OTP template or message was created.
The remaining template blocker is this Meta rejection, rather than missing
local sender credentials or unconfirmed funding; the separate `LIMITED` sender
health noted above also remains unresolved.

Meta Direct Support initially created case
[28841885205507761](https://business.facebook.com/direct-support/case-detail/28841885205507761/?force_full_site=0&business_id=1148726594785745),
"WABA cannot create Authentication OTP template: permission error". Its
Dev: Account & WABA / Account Activity Issues route recognized the
correct messaging account and sender phone-number ID. The Message Templates
category offered only template-limit increases, so the account-capability route
was used. Although the chat displayed a human-support handoff, a later check
found the case **Closed** after an automated reply at 17:43 on 24 November 2026.
That reply suggested display-name approval as a possible cause without
identifying the exact missing template permission. The case explicitly cannot
be reopened. No resolution or template approval was confirmed.

A fresh read-only API check also returned `new_name_status=NONE`; no new
display-name review is pending. Meta's documentation requires an approved
display name before a virtual 555 sender can send messages. In the normal
Phone numbers > Profile > Edit display name form, entering the existing name
`Vestano Retail` leaves Submit disabled. No replacement name was submitted.
This establishes an unresolved sending prerequisite, but does not prove that
name approval is the cause of Authentication-template creation being denied.

A follow-up case
[30523737570562225](https://business.facebook.com/direct-support/case-detail/30523737570562225/?force_full_site=0&business_id=1148726594785745),
"555 sender needs display-name review; OTP template creation denied", was
created at 18:01 on 24 November 2026 through Dev: Phone Number & Registration.
It requests review of the existing correct name (no rename), identifies the
closed prior case, and asks for the exact unmet Authentication-template
requirement and manual technical review. Meta subsequently routed it to
Dev: Onboarding. The optional AI-assistant supplemental terms were declined,
and the chat displayed a human-support handoff. A subsequent status check
found this case **Closed** as well: two Meta AI Agent replies at 18:04 on
24 November 2026 said no relevant information was found and directed the user
to the Developer Community Forum or a solution provider. The page explicitly
says the case cannot be reopened. No human resolution was confirmed; the
handoff message must not be treated as an active human review.

The same status check re-read Graph API v27.0: sender name status is still
`AVAILABLE_WITHOUT_REVIEW`, new-name status is `NONE`, messaging health is
`LIMITED`, and the complete template list still contains only `hello_world`
(approved Utility, `en_US`). The local OTP-template setting remains blank.
OTP delivery remains inactive; no message was sent and no bill was changed.

On 26 November 2026, another Graph health check returned HTTP 200 with the
same unapproved-name warning and `LIMITED` sender health. The credential-free
response was saved in the ignored
`backend/private-backups/meta-sender-health-response-20261126.json` and shown
to the owner. At approximately 10:00 IST, the owner-requested retry of
`uvpro_void_otp` through WhatsApp Manager (Authentication, English US,
Copy code, security recommendation, 5-minute expiry and delivery validity)
was again rejected with the account permission error. No template was created.
Messaging limits still shows 250; its history contains only the initial
250-limit assignment on 17 November. Neither that history nor the error
identifies the exact unmet Authentication-template eligibility requirement.

A fresh name review was prepared using the verified legal name
`Vestano Retail Private Limited`. Submission was blocked by automatic approval
review because changing the public sender name was not specifically approved.
The owner's explicit name-change approval is pending. The current name remains
`Vestano Retail`; no new name review, OTP send, local configuration change or
backend restart has occurred. Do not treat a name change as a guaranteed fix
for the separate template permission denial.

Both local loader tests pass, including rejection of unrelated service settings
and preserving literal secret values. Existing OTP-delivery checks remain
mocked until the external setup is complete.
# WhatsApp deletion approval update — 27 November 2026

The current localhost build includes backend-enforced WhatsApp OTP approval for
table/QR/sales bills, older order routes, kitchen cancellation and active/held
POS drafts. Six-digit codes expire after five minutes, have limited attempts,
and authorize one exact actor/store/bill/item mutation. Unverified or exhausted
challenges cannot become grants. Draft hold/resume and checkout cleanup retain
their bill identities. Saved Product Master unit conversions are recognized
without trusting cart-supplied conversion factors.

Migration `0020_scoped_void_approvals` is applied locally. All 370 business-state
records were unchanged after migration; an ignored database backup was retained.
All six existing POS draft snapshots pass the new guard unchanged. The updated
API and preview serve successfully at `http://localhost:4173/`.

The backend's ignored `.env.local-otp` now uses the requested canonical
`WHATSAPP_*` variables with the existing sender and token. Administrator OTP
settings include a read-only connection check. 729 frontend tests and 332 core
backend tests passed; two known Windows websocket socket-pair tests were excluded.
The production frontend build and migration consistency checks passed. No
production deployment was performed.

**OTP delivery is not active:** Meta still denies creating the Authentication
template `uvpro_delete_otp` with error 10 / 2388185 on WABA `1495063105868861`.
Funds of ₹200 were verified in Meta Billing on 26 November. The token has both
required WhatsApp scopes, and the sender belongs to the requested account.
No new payment or chargeable OTP test was made. See `docs/WHATSAPP_OTP.md` for
the account evidence, credential/template instructions and deployment checklist.

After the owner's explicit approval, Meta Direct Support accepted technical case
[40395279390086299](https://business.facebook.com/direct-support/case-detail/40395279390086299/?force_full_site=0&business_id=1148726594785745)
on 27 November. Its observed status is **Open**, under **Dev: Account & WABA /
Account Activity Issues**, linked to the existing Vestano Retail WABA and
sender. This supersedes the earlier pending-submission status. The case requests
human review of error 10 / 2388185; submission does not establish restriction
removal or successful OTP delivery to `+919249536161`.

Later the same morning, case `40395279390086299` was closed with two **Meta AI
Agent** replies repeating previously completed checks. It cannot be reopened.
The owner-approved sender-name change to **Vestano Retail Private Limited** was
submitted in WhatsApp Manager, which showed **In review** and disabled Edit;
approval is not confirmed. Human-review follow-up
[29316613881332467](https://business.facebook.com/direct-support/case-detail/29316613881332467/?force_full_site=0&business_id=1148726594785745)
was accepted for the affected messaging account `1495063105868861` under Phone
Number & Registration Issues, with an observed Open status and handoff notice.
A fresh Authentication-template create attempt at 10:15 IST still returned
10 / 2388185 (`AJAEvb3wslwedzkGKMAukdI`). OTP delivery remains blocked by Meta;
bill protection and the configured receiver remain in place.

Reloading the follow-up case then showed **Closed**, recategorized to **Dev:
Onboarding**, with two **Meta AI Agent** replies at 10:16 recommending waiting
for name review and repeating previously completed checks. It cannot be
reopened. No human resolution is confirmed. A 10:35 read-only Graph recheck
still found the sender LIMITED and `uvpro_delete_otp` absent; both name fields
remain AVAILABLE_WITHOUT_REVIEW despite Manager's In review row. The submitted
name review is pending, and OTP must not be described as active.

The owner's human-support request was followed through the separate Business
Support Home contact intake on 27 November. Selecting the correct owning
portfolio routed the request to an advertising restriction action; that action
was not performed. The official developer bug-report form accepted the UVPRO
app and WhatsApp Business API / Message Templates category but left Next
disabled. Neither route established human contact. The account's Meta AI
assistant requires additional business-assistant terms; only a generic request
for a human contact route was sent, without account identifiers or diagnostic
details. Permission to use that AI gate for the escalation is pending. No new
case, message template, payment or OTP delivery is confirmed by these attempts.

## Open counter shifts report — 27 November 2026

The dashboard's Open counter shifts card now opens a dedicated active-shift
report instead of Cashier closing. Both use the same branch-scoped shift list;
closed shifts and records explicitly belonging to another store are excluded.
The report starts with All dates so an unclosed shift from an earlier day is
visible, and shows shift ID, cashier, opening time, opening cash and status.
Cashier/date/search filters and the existing report exports are available.

Verified in localhost for test / testt: the dashboard count of 1 opens one
active row for user1, with opening cash of ₹10,000.00. No shifts or bills were
changed. All 732 frontend tests and the production build passed. The rebuilt
preview is available at `http://localhost:4173/`; this is not a live deployment.

Windows Application Control blocked the installed native Rollup parser during
this build. The matching official `@rollup/wasm-node` 4.62.2 package was downloaded
from npm, verified against its SHA-512 registry integrity, and kept in the ignored
`frontend/node_modules/.uvpro-build-wasm/` directory. Its local `register.mjs`
maps Rollup imports to the official portable implementation. From `frontend`,
the successful commands were:

```powershell
node --import ./node_modules/.uvpro-build-wasm/register.mjs --test src/lib/*.test.js
node --import ./node_modules/.uvpro-build-wasm/register.mjs node_modules/vite/bin/vite.js build
```

No dependency manifest, lockfile or Windows security setting was changed.

## Business Overview dashboard — 27 November 2026

Dashboard navigation now contains **Operational reports** and **Business Overview**.
Business Overview uses its own responsive UVPRO layout with today's gross sales,
refunds, net sales, bill count, average bill, a seven-day net-sales chart,
stock alerts, and wholesale activity. The branch's sales, refund and Product
Master data supply these values. Refunds of earlier wholesale bills are
recognized when they retain a bill reference.

Users with Finance access also see the configured bank balance, today's cash
sales after cash refunds, and posted petty-cash journal movement. These values
have distinct periods and are labelled accordingly; missing bank or petty cash
configuration appears as “Not set up” or “No entries” instead of a fabricated
balance. A total fund balance is marked unverified until cash and petty cash
opening balances can be reconciled. Dashboard-only users do not load the Finance
records for this view.

The dashboard also shows posted supplier-invoice totals for today, the current
month and the current Indian financial year; purchases as a percentage of net
sales for those same periods; and monthly and financial-year sales targets saved
for the branch. The comparison is a spending ratio, not cost of goods sold.
Purchase cards open the GST Purchase Register for the matching dates; comparison
and target cards open the purchase register or Daily MIS Report. Cash sales open
a Cash Sales & Refunds report that includes split cash payments and cash
refunds. Wholesale activity opens a Wholesale Sales & Returns report, including
refunds tied to earlier wholesale bills. The dashboard and purchase register
use the same posted-invoice grouping and exclude drafts and cancelled invoices.

Verified visually in the signed-in localhost test / testt branch at normal and
narrow browser widths. The linked Daily MIS Report opened for today and the
GST Purchase Register opened for the current month with matching date filters.
The update is available from `http://localhost:4173/` after a refresh; it has
not been deployed to the live site.
