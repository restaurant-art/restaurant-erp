# Bill deletion WhatsApp OTP

The bill approval sender is separate from store receipt billing. Configure it
only in the Django backend environment or the Git-ignored
`backend/.env.local-otp` used by the isolated local launcher. Never use a
`VITE_*` variable, frontend source, a committed file or an API response for an
access token.

## Existing account

Use the existing Vestano Retail portfolio `1148726594785745` and WhatsApp
Business Account (messaging account) `1495063105868861`. Do not replace these
with the separate receipt test account. A phone-number ID identifies the
registered sending number, rather than the recipient `+91 9249536161`.
Account status, available funds and template approval must be checked in Meta;
an application setting or the sender's Connected label cannot establish them.
This setup does not require a new account or another payment.

## Backend settings

| Variable | Value/source |
| --- | --- |
| `WHATSAPP_ACCESS_TOKEN` | Meta system-user access token with access to the existing WhatsApp account |
| `WHATSAPP_PHONE_NUMBER_ID` | ID of that account's registered sending phone number |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | `1495063105868861` |
| `WHATSAPP_OTP_TEMPLATE_NAME` | `uvpro_delete_otp`, after approval |
| `WHATSAPP_GRAPH_API_VERSION` | Supported Graph version verified for the Meta app |
| `WHATSAPP_TEMPLATE_LANGUAGE` | `en_US`, matching the approved template |

Nonempty values with these names take precedence over their earlier OTP names:
`META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`,
`META_WHATSAPP_BUSINESS_ACCOUNT_ID`, `META_WHATSAPP_OTP_TEMPLATE_NAME`,
`META_WHATSAPP_API_VERSION` and `META_WHATSAPP_TEMPLATE_LANGUAGE`. Blank canonical
values fall back to their legacy equivalents. Set only one naming scheme when
changing sender accounts, so that credentials from two accounts cannot be mixed.
The receipt token `WHATSAPP_TOKEN` and Embedded Signup's
`META_WHATSAPP_GRAPH_VERSION` are not OTP fallbacks. An absent template has no
default and cannot silently enable delivery.

The local loader permits only these OTP settings and their legacy aliases. It
does not expand `${...}` inside values or import database, AWS, app-secret or
receipt configuration from the file.

Run `python manage.py check_whatsapp_otp --json` in the backend's configured
environment to perform a read-only readiness check. It verifies the account,
sender association, messaging health and the approved Authentication template.
It does not send a message, create a template, change a name or make a payment.
It returns a nonzero exit status when blocked and outputs sanitized identifiers
and numeric Meta error codes, never the token, an OTP or Meta's raw error body.
Check **Available funds** separately in Meta's Billing and payments view; this
Graph preflight does not claim to verify a payment balance.

OTP delivery repeats this preflight, caching successful checks for at most
60 seconds. Missing or mismatched account settings, denied credentials,
disconnected/blocked senders, missing/unapproved templates and unsupported
template components block sending. A messaging health of Limited is surfaced
as a warning; it is not treated as proof that all messaging is blocked.

## Obtain missing credentials

1. In the existing portfolio's Meta Business Settings, open **Users → System
   users**. Select the authorized UVPRO system user, assign the existing WhatsApp
   account and app, and generate an app access token with
   `whatsapp_business_messaging` and `whatsapp_business_management`. Choose the
   expiry appropriate for the deployment and record its rotation date. Complete
   any account login, two-factor verification or access approval yourself.
2. In WhatsApp Manager, select the existing account and open **Account tools →
   Phone numbers**. Select its registered sender and copy its **Phone number
   ID**. Alternatively use that app's WhatsApp API Setup page. Do not copy the
   visible telephone number into the ID setting.
3. Confirm the WABA ID is `1495063105868861` in the selected account's settings
   and that the sender belongs to it. In the app dashboard, select a supported
   Graph API version for that app; set the same version including the `v` prefix
   on the backend.
4. Save the token directly in the backend's secret configuration. Do not send it
   through chat. Restart the API service so it loads the new environment. A
   public deployment needs its own server secret configuration; saving a local
   file only configures localhost.

## Authentication template

In WhatsApp Manager for the same account, open **Message templates → Manage
templates → Create Template**. Create `uvpro_delete_otp`, category
**Authentication**, language **English (US)**, with **Copy code**, security
recommendation and a five-minute expiry notice. Submit for review. Only an
approved Authentication template in this account and language can be used;
`hello_world` is a Utility template and cannot substitute for it.

The supported Authentication component structure is:

```json
{
  "name": "uvpro_delete_otp",
  "category": "AUTHENTICATION",
  "language": "en_US",
  "message_send_ttl_seconds": 300,
  "components": [
    {"type": "BODY", "add_security_recommendation": true},
    {"type": "FOOTER", "code_expiration_minutes": 5},
    {"type": "BUTTONS", "buttons": [
      {"type": "OTP", "otp_type": "COPY_CODE", "text": "Copy Code"}
    ]}
  ]
}
```

The backend generates the six-digit code. Template text does not enforce its
length or expiration; UVPRO must enforce the five-minute lifetime and one-use
approval on the server. A Meta permission error while creating this template
requires resolving that account's permission/restriction in Meta, even if its
sender is connected and funds are available. Do not bypass approval by switching
to another account, a Utility template or an unprotected deletion path.

## Verified account state — 26 November 2026

The existing saved backend token successfully read the requested WABA and its
sender through Graph v27.0. Both `whatsapp_business_management` and
`whatsapp_business_messaging` are granted; no replacement credential is needed
for these checks. The phone-number ID is `1409603522242595`, sending number
`+1 555-811-8839`, associated with WABA `1495063105868861` under portfolio
`1148726594785745`. WABA review is APPROVED and business verification is verified.
The sender is CONNECTED, with LIMITED messaging health and a display-name review
warning. That warning does not establish the cause of template creation denial.

Meta Billing showed **Available funds ₹200.00**, with the 24 November UPI
payment marked **Funded**, for this same messaging account. No payment was
initiated by this implementation.

Submitting the requested Authentication template through the official API
returned HTTP 400, error **10**, subcode **2388185**:

> This WhatsApp Business account does not have permission to create message template

Meta trace ID: `AyBt9tr1b-KyUobYzi3x-ek`. The only returned template is the
approved Utility `hello_world`; `uvpro_delete_otp` is absent. The new read-only
software check returns `configured: true`, `ready: false`,
`errorCode: template_missing`. Sanitized request/response evidence is retained
in the Git-ignored `backend/private-backups/meta-delete-otp-*.json` files.

Rechecked **27 November 2026**: the account and sender states remain the same,
and the template is still absent. Meta's documented Authentication-template
`upsert_message_templates` endpoint also rejected the same requested template
with **10 / 2388185** (trace `AfMXRYZ_lyVsGuk2L6_h7DH`). Evidence:
`backend/private-backups/meta-delete-otp-upsert-20261127.json`. Funds were
visually verified on 26 November; no new payment or chargeable message was made
during the recheck.

The same completed template was also submitted through the signed-in WhatsApp
Manager interface on 27 November: Authentication, English (US), Copy code,
five-minute code expiry and five-minute delivery validity. Meta displayed
**Cannot create message template** with the same account-permission denial.
This confirms the failure also occurs in Meta's own interface, rather than only
in UVPRO's API request. No template was created by that attempt.

Business Support Home for this WABA has an empty **Available for review** activity
list and a disabled **Request review** button. There is no listed violation to
appeal there. The Help panel shows case `2325320804912992` as Completed, with only
a Meta AI handover message and no visible human technical resolution.

A new technical escalation was submitted on **27 November 2026**, after the
owner explicitly approved Meta's Beta/AI terms and sending the support request.
Meta Direct Support created case
[40395279390086299](https://business.facebook.com/direct-support/case-detail/40395279390086299/?force_full_site=0&business_id=1148726594785745),
with status **Open**, question type **Dev: Account & WABA**, and request type
**Account Activity Issues**. The case visibly identifies WABA
`1495063105868861` and sender `15558118839`, and includes the exact permission
error, trace, app ID and requested Authentication-template configuration.
The advertising AI intake had routed the issue to Conversions API; the
successful submission used Direct Support's WhatsApp technical category instead.
No further terms prompt appeared on that submission route. The submitted text
and case reference are retained in the Git-ignored
`backend/private-backups/meta-template-support-draft-20261127.txt`.
Subsequent support check on 27 November found two replies signed **Meta AI
Agent**, both at 10:08, repeating verification/scope/GET checks that had already
been completed. Meta changed the topic to **Dev: Message Templates** and closed
the case. **Switch to comment** returned: “This question has been closed and
cannot be reopened.” Neither reply identified the actual capability flag or
confirmed a restriction removal.

The previously owner-approved public name **Vestano Retail Private Limited**
was then submitted for sender `1409603522242595` through WhatsApp Manager.
The sender row visibly changed to **In review** and Edit became disabled.
The API still returned `AVAILABLE_WITHOUT_REVIEW` and LIMITED after submission;
therefore the UI establishes submission, not name approval. Meta's
[555-number documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/#555-business-phone-numbers)
requires an approved display name before these numbers can send. This sending
requirement is distinct from the account's template-create permission error.

A follow-up requesting human account review was accepted as
[case 29316613881332467](https://business.facebook.com/direct-support/case-detail/29316613881332467/?force_full_site=0&business_id=1148726594785745),
under **Dev: Phone Number & Registration Issues / Change Display Name (non
Official Business Account)**. It identifies affected messaging account
`1495063105868861`, the same sender, the prior closed case, and the new In review
name status. It initially showed **Open** and a human-support handoff notice.
After reload, Meta had changed its topic to **Dev: Onboarding** and closed it
with two replies signed **Meta AI Agent**, at **10:16 IST**. Those replies
recommend checking the already-verified account and waiting for display-name
review. The page says this question cannot be reopened. Despite the handoff
notice, no human technical review or account-side change is confirmed. Do not
describe either case as currently open or resolved.

After the name submission, the exact requested Authentication template was
retried once at **10:15 IST, 27 November**. Meta still returned HTTP 400,
**10 / 2388185**, with trace `AJAEvb3wslwedzkGKMAukdI`. Updated sanitized evidence
is retained in `backend/private-backups/meta-delete-otp-template-20261127.json`.
Restriction removal, Authentication-template approval and real delivery remain
unconfirmed; no payment or OTP message was made during this follow-up. A final
read-only Graph check at **10:35 IST** still found LIMITED sender messaging,
both name fields `AVAILABLE_WITHOUT_REVIEW`, and no `uvpro_delete_otp`. The
Manager's In review state remains the evidence for the name submission; it is
not an approval or a confirmed explanation of error 10 / 2388185.

The remaining external step is to resolve this existing WABA's template-create
restriction with Meta Business Support, giving the account ID, error/subcode and
trace above, then create and obtain approval for `uvpro_delete_otp`. A new
payment, changing the receiving phone number, or renaming an environment
variable does not remove this server-side refusal. Template review and approval
are controlled by Meta. No chargeable OTP was sent, and delivery/verification
have **not** been established on the real phone.

## Local rollout and deployment

Localhost's ignored OTP configuration now uses the six canonical settings
above, preserves the existing token and specifies `uvpro_delete_otp`. The
receiver for **test / testt** remains `+919249536161`, with bill-item void OTP
enabled. The receiver is a branch setting, not the sender phone-number ID.

1. Apply Django migration `core.0020_scoped_void_approvals` to the target
   database after backup. It adds verified-at, effect-used-at and target digest
   fields; old consumed challenges cannot become deletion approvals.
2. Configure the backend environment/secret store and restart its API workers.
   The isolated localhost launcher loads `backend/.env.local-otp` explicitly;
   ordinary `manage.py` commands need these values in their process environment.
3. Build the frontend from this checkout. In **Settings → OTP & access controls**,
   administrators can use **Check connection** without sending a message.
4. Run `python manage.py check_whatsapp_otp --json`. A nonzero result means the
   sender/template is not ready; inspect its sanitized diagnostic rather than
   disabling the guard.
5. After Meta permits and approves the template, use an authorized, disposable
   billing test to request an OTP to the configured approver. Verify arrival,
   enter it in UVPRO, and confirm only that requested change succeeds once.
   Test expiry, incorrect codes and replay before enabling use in production.

This work configures localhost only. It does not deploy production or copy its
sender credentials into the browser. Kitchen stock cancellation and final bill
saving remain separate, idempotent HTTP steps; interruption between them needs
the bill update to be retried. Each protected mutation and its grant use are
transactional, but the two HTTP steps are not one distributed transaction.

## Implemented protection

The server generates a secure six-digit code, stores an HMAC digest, expires it
after five minutes and limits verification to five attempts. Resend cooldown is
60 seconds, with per-actor request limits. Verification is single use, and a
separate verified timestamp prevents expired, superseded or exhausted challenges
from becoming approvals. The approval binds to the actor, branch, bill and exact
before/after line quantities. The grant is consumed transactionally with the
authorized mutation. Provider failures leave the bill unchanged and return a
sanitized reason; logs contain no OTP or credential values.

Server enforcement covers table bills, sales ledger bills, authoritative QR
orders, older relational order routes, kitchen cancellation effects, and saved
active/held POS drafts. Holding/resuming moves a draft atomically. Normal
checkout may clear a saved draft only after the exact sale has reached the
server. Unit regrouping uses saved Product Master conversion definitions,
including separate batch identities, so adding a piece that completes a box
does not falsely count as deleting an item. Cart-supplied conversion factors
cannot authorize a reduction.

Key source files:

- `backend/apps/core/training_otp.py`, `whatsapp_otp_provider.py`, `otp_status.py`
  and `management/commands/check_whatsapp_otp.py`: delivery, status and checking.
- `backend/apps/core/void_security.py`, `draft_void_security.py`, `draft_units.py`
  and `production_void_security.py`: scoped mutation authorization.
- `backend/apps/core/cloud_views.py`, `views.py`, `production_views.py`,
  `models.py`, `urls.py` and migration `0020_scoped_void_approvals.py`: API guards
  and persisted approval state.
- `backend/config/whatsapp_otp.py`, `local_otp.py`, the OTP environment examples
  and focused tests: backend-only configuration and verification.
- `frontend/src/main.jsx`, `lib/cloud.js`, `lib/production-api.js`,
  `lib/void-approval.js`, `lib/pos-drafts.js` and OTP settings components: approval
  popup, stable draft identity, acknowledged saves and administrator status.

The local database was backed up before migration. All **370** business-state
records remained byte-for-byte unchanged after migration, and SQLite integrity
checks passed. Database backup and checksum evidence are Git-ignored under
`backend/private-backups/`.

## Validation — 27 November 2026

- **729 frontend tests passed**, including delayed approval, exact target
  binding, draft holding/resuming and acknowledged bill saves.
- **332 backend core tests passed**. Two existing Windows asyncio websocket
  socket-pair checks were excluded by a private runner; repository tests were
  not skipped or disabled. Separate configuration/provider/status checks passed.
- Frontend production build succeeded; Django migration consistency checks and
  diff whitespace checks passed.
- Local API health and current preview build returned HTTP 200. Anonymous OTP
  diagnostics returned HTTP 401. All six existing saved POS draft snapshots
  were accepted unchanged by the new guard.
- The backend access token was checked against every frontend build asset and
  was absent. The credential file remains Git-ignored.
- Meta calls used for readiness and template creation did not send a WhatsApp
  message. Real phone delivery and verification remain untested while Meta
  refuses template creation.

Official references: [Meta template management API](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/)
[Authentication templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/authentication-templates/authentication-templates)
and [system-user tokens](https://developers.facebook.com/docs/business-management-apis/system-users/install-apps-and-generate-tokens).
