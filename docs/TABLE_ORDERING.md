# Mobile table ordering

Open **Tables**, select the table and choose **Take order**. Every item has its
own note field, for example **Tea → Less sugar**. To order the same product with
different instructions, enter the first note and add the product again. Notes
appear in the kitchen display, printed KOT, reception review and customer bill.
The public QR menu also supports separate notes for each item.

## Add-ons and bill references

Reopen an unpaid table bill with **Add on / Review bill**. The original bill/order
number remains visible in the header. Additional kitchen sends are labelled
**Add-on 1**, **Add-on 2**, and so on, on the kitchen display and paper tickets.
Only new quantities go to the kitchen; earlier items are not resent.

**Kitchen sends** shows the immutable contents of each send and allows reprinting
an existing ticket without creating a new add-on. When a table has multiple open
bills, use **Open bill for this table** to select the correct reference before
editing. Separate public QR submissions remain separate bills for staff review.

Instructions already sent to the kitchen are read-only. Cancel the affected
quantity and add a replacement line to change those instructions.

## Cancellation

- Use an item's trash button to cancel a selected quantity, with a reason.
- Use **Cancel full bill** to cancel all remaining items on an unpaid bill.
- These actions are also available when the table is waiting at reception.
- POS reception bills support item and full-bill cancellation before payment.

The bill total updates immediately after a successful save. Kitchen cancellation
alerts include the original bill reference, affected sent quantities, notes and
reason. Unsent quantities do not produce a kitchen cancellation. Staff must
acknowledge kitchen cancellation alerts. Cancellation reasons and amounts remain
in the order audit history and void ledger.

The table becomes available only after its last open bill is paid or cancelled.
Paid bills retain the existing refund workflow. Public QR customers do not gain
permission to cancel another customer's order.

QR edits are saved through the authenticated order API with server-owned selling
prices and a version check. A bill changed on another screen must be reopened
before saving or taking payment. Stable line IDs keep different instructions for
the same product separate during device sync.
