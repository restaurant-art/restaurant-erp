# Android bill printing and automatic cutting

On the Android device, open **Settings → Billing printer connection** and choose
**Android / RawBT**. Set the paper size to **80mm** for the Essae PR-55, leave
**Feed paper and partially cut after each bill** enabled, and select **Use RawBT**.
In RawBT itself, select the real network printer as the default printer and save
its IP address and port (for example, `192.168.1.50:9100`).

Choose **Test bill**, then **Send bill to RawBT**. After payment, **Print bill**
uses the same route; **Reprint bill** in order history also includes the cutter
command. The final Send button is deliberate: Android requires a user gesture
to open another application after the receipt has finished preparing.

Each copy contains the complete receipt image, four lines of paper feed, and an
ESC/POS partial-cut command (`1B 64 04 1D 56 01`). The receipt is rendered at
576 dots for 80mm paper or 384 dots for 58mm paper, preserving the displayed
amounts, logo and Unicode text. The PR-55 has a partial cutter, so a small paper
tab can remain attached.

The Android browser's ordinary system print dialog cannot embed an ESC/POS
cutter command. **Use system print** remains available for unsupported or very
long receipts, and follows the Android print service's own cutting settings.
UVPro never automatically retries a job after handing it to RawBT, because
RawBT does not return a printer acknowledgement to the website.

RawBT's licence and free-version notice are unchanged. Its notice placement
relative to the requested cut must be checked on the installed RawBT version.
Installing the UVPro PWA alone does not add native LAN printing without RawBT.

Verification covers raster widths, alpha and monochrome conversion, long
receipts, cut position at the end of each copy, disconnected routes and duplicate
print prevention. On-device acceptance should confirm the receipt is complete,
the paper feeds beyond the footer, and exactly one partial cut happens per copy.

References: [RawBT developer handoff example](https://github.com/402d/rawbt.402d.ru/blob/master/app2/index.php),
[ESC/POS cutting commands](https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/gs_cv.html),
[Essae PR-55 specifications](https://www.essae.com/peripherals/).
