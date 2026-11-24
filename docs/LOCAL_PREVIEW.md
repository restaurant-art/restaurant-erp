# Local UVPRO preview

Use **http://localhost:4173/** for the current local preview.

The preview serves this checkout's `frontend/dist` and sends API requests to the
isolated Django backend on `127.0.0.1:8001`. The local database is
`backend/db.sqlite3`, which is ignored by Git. Live AWS data is not used by the
local server.

On 24 November 2026, the older checkout was upgraded to release `83cbbe43`,
including the subsequent receipt-layout and WhatsApp changes from the release
workspace. Mobile RawBT cutting, table notes/add-ons/cancellations, and the mobile
sidebar fix were retained. The previous changes are preserved in commit
`c29a46af` and private local backups.

The local account `restaurant@vestanoretail.com` has Super Admin access. Its
password was preserved. No live account permissions were changed.

The current database still contains the previous local/demo records. A live
Super Admin export is required to import the live stores and bills. The visible
live Restaurant Admin session cannot export all stores. Do not describe this
local database as synchronized with production until the import is completed
and its store/bill counts are checked.

After changing frontend source, rebuild before using this static preview.
Refresh any already-open tab to load the new JavaScript. The preview sends
`Cache-Control: no-store`; it does not automatically rebuild source edits.

Verification for this upgrade: production build, 642 frontend tests (full suite
plus the added regression check), and 303 backend tests (one skipped). The
local dashboard was checked in Chrome and shows Operational Reports,
Restaurant POS, ERP POS, and Kitchen Operations.
