# Privacy Policy — OTPilot Authenticator

_Last updated: 2026-11-25_

OTPilot Authenticator ("the extension") is a browser extension that generates two-factor
authentication (2FA) one-time codes. This policy explains what data the extension handles
and how.

## What we collect

We — the developer — **do not collect, receive, or transmit any of your data**. There are
no analytics, no tracking, and no telemetry. The extension has no server of its own.

## Data the extension stores

The extension stores the following in your browser's extension storage:

- Your 2FA accounts: issuer/label and the account secret.
- Your preferences (e.g. theme, auto-lock timeout).

If you set a master password, account secrets are encrypted with **Argon2id** key
derivation and **AES-GCM** before being stored. The encrypted vault auto-locks after the
idle period you configure. Without a master password, account secrets are stored without
this encryption.

## Browser sync

By default, the extension keeps your accounts and synced preferences in your browser's
sync storage. If you have turned on sync in your browser (for example, Chrome sync or
Firefox Sync with add-ons), your browser sends this data to its sync service — Google or
Mozilla — so it is available on your other devices. The extension does not control how
that service stores the data; see your browser's privacy policy. With a master password
set, account secrets are already encrypted by the extension before they reach sync
storage.

To keep your accounts on this device only, turn off **Browser Sync** in the extension's
Preferences.

## Optional cloud backup

If you explicitly enable cloud backup, the extension uploads your **encrypted** vault to a
cloud account **you own and authorize** — Dropbox. Cloud backup requires a master
password; the backup is encrypted with it, and the developer cannot read it and never
receives a copy. The extension connects only to Dropbox's official API endpoints, and only
after you opt in. You can disconnect at any time.

## Optional clock sync

If you choose **Sync Clock with Google**, the extension sends a request to
`https://www.google.com/generate_204` and reads only the `Date` header of the response to
correct your device's clock drift, so codes stay accurate. No account data is sent. Like
any web request, it reveals your IP address to Google.

## Web pages you use the extension on

- **Matching accounts.** When you open the extension, it reads the current tab's address
  and title on your device to show the matching accounts first.
- **QR code scanning.** When you start a QR scan, the extension captures the visible part
  of the current tab, reads the QR code in the area you select, and discards the image.
  The image is processed on your device and is never stored or sent anywhere.
- **Autofill.** When you trigger autofill, the extension looks at the page's input fields
  to find the code box and inserts the current code, **only** when the page's host matches
  the saved account.

None of this page information is stored or transmitted to the developer.

## Permissions

The extension requests only the permissions needed for the above functions: storage;
active-tab access and scripting for QR scanning and autofill; identity for cloud-backup
sign-in; and alarms for auto-lock. Clipboard access, the right-click menu, and access to
Dropbox and to `www.google.com` (clock sync) are requested optionally, only when you turn
on the related feature.

## Data sharing

We do not sell, share, or transfer your data to any third party. Data leaves your device
only through features you use: your browser's sync service when Browser Sync is on, the
encrypted backup you choose to upload to your own cloud account, and the clock-sync
request to Google.

## Changes

We may update this policy; the "Last updated" date will change accordingly.

## Contact

Questions: kyvevcwmm@mozmail.com
