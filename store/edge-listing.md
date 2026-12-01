# Microsoft Edge Add-ons listing: copy/paste sheet

What Partner Center asks for, in the order it asks. The Chrome sheet (`store/listing.md`) is the source for most
answers; this sheet lists only what Edge needs on top of it, or does differently.

**The package is the Chrome zip:** `dist/<name>-<version>.zip` from `npm run package`, unchanged. Edge runs MV3
Chrome extensions as they are, including `sidePanel` and `offscreen`.

**Today, Edge users install from the Chrome Web Store**, which Edge allows. An Edge Add-ons listing helps on
company-managed machines that block the Chrome Web Store, and it makes the extension show up in Edge's own store
search.

**IDs:** Product ID `03e73b00-774c-45c9-9dfc-eb7e44b243f5`, Store ID `0RDCKD4DRDQK`, CRX ID
`dlgpppfibeokeppbbnhpkfeicgkffnfb`. First submitted with 0.10.1 on 2026-11-28.

**0.10.2 is on hold for Edge** until 0.10.1 is approved; uploading it now would restart the review.

**Partner Center's firewall rejects some text.** The save then fails with "Something went wrong", and the browser's
network log shows a 403 "Access Denied" page from Akamai on the save request. What we know from 0.10.1:
- The full scripting justification was refused, though each of its sentences saved alone. Rewording "Nothing else is
  read from that page." to "Nothing else on that page is read." let everything save. Our guess: "Select … from" in
  one field looks like SQL.
- `<all_urls>` was changed to `all_urls` as a precaution. It wasn't tested on its own, and changing it alone didn't
  help. The same goes for `>` in the certification notes.

The "Sign in required / session expired" dialog seen before that is a separate problem, not explained: the page shows
it only for a 401, never for this 403. If it comes back, check the status of the failing request first.

---

## 0. Account (one time)

1. Register at https://partner.microsoft.com/dashboard/microsoftedge/public/login with a **personal Microsoft account**
   (MSA).
   - Work and school accounts aren't accepted.
   - There's **no registration fee**.
2. Choose an **Individual** account.
   - Verification only checks that the publisher display name is free.
   - Company accounts take days to weeks, and the account type can't be changed later.
3. Publisher display name: `Wagih Elbedeawi`, the same as on the other stores.

## 1. Packages

Upload `dist/video-and-screenshot-uploader-for-clickup-<version>.zip`. The name, short description (the manifest
`description`) and version come from the manifest.

## 2. Availability

- **Visibility:** Public.
- **Markets:** all markets (the default).

## 3. Properties

- **Category:** Productivity.
- **Privacy policy URL:** https://clickup-uploader.macawshub.com/privacy-policy.html (required because the extension
  handles the ClickUp token and sends anonymous usage counts).
- **Website:** https://clickup-uploader.macawshub.com/
- **Support contact:** mailto:wagih.elbedeawi+clickupvideo-chrome-ext@gmail.com
- **Mature content:** no.

## 4. Privacy

- **Single purpose:** paste the "Single purpose" text from `store/listing.md` → Privacy practices tab.
- **Permission justifications:** one per permission. Paste the table from `store/listing.md` → Privacy practices tab:
  `sidePanel`, `storage`, `offscreen`, `scripting`, and one "Host permission" box for both hosts (`<all_urls>` and
  `https://api.clickup.com/*`). In that box, write the first host as `all_urls (all sites):`, without angle brackets. End the scripting text with "Nothing else on that page is
  read." (see the firewall note at the top).
- **Remote code:** No. Use the same answer as the Chrome sheet, including the MediaPipe WebAssembly note.
- **Data usage:** the same boxes as the Chrome sheet. That's authentication information, website content and user
  activity (the anonymous usage counts), with the same wording.
  - Edge's policy (1.5.1–1.5.3) asks that collected data be aggregated and anonymised. It also requires an
    in-extension opt-out that stops collection immediately.
  - Settings → "Share anonymous usage counts" does exactly that, and also deletes counts not yet sent.
  - The data goes to no third party: the stats Worker is our own, on Cloudflare.
- **Certification:** the same three boxes as the Chrome sheet.

## 5. Store listing (English)

- **Description:** at least 250 characters. Use the Chrome description from `store/listing.md` with these edits:
  - "straight from Chrome's side panel" → "straight from Edge's side panel"
  - "Needs you signed in to ClickUp in this browser" stays as it is.
  - Leave out "Installs in Edge, Brave, Opera…" if you add it to the Chrome text later.
- **Extension logo:** `store/images/store-logo-300.png` (300×300; regenerate with `npm run render store-logo-300`).
- **Small promotional tile:** `store/images/promo-small-440x280.png`
- **Large promotional tile:** `store/images/promo-marquee-1400x560.png`
- **Screenshots** (1280×800, up to 6): `store/images/screenshot-{1..5}-*.png`, with the same captions as the AMO sheet.
- **YouTube video URL:** https://youtu.be/IYCYp5thhZE. Partner Center wants **ads turned off** on that video; check
  it in YouTube Studio first.
- **Search terms** (up to 7, 30 characters each, 21 words in total): `ClickUp` · `screen recorder` · `screenshot` ·
  `annotate screenshot` · `bug report` · `Loom alternative` · `ClickUp Brain`

## 6. Publish: notes for certification

```
No credentials needed: use your own free ClickUp account.
1. Sign up free at https://clickup.com, then open https://app.clickup.com/settings/apps and click Generate to get a personal API token.
2. Click the toolbar icon to open the side panel, click the gear (Settings), paste the token, Save.
3. Pick Workspace, Space and List, then enter a title.
4. Screenshot → Visible tab: draw or blur, then Attach.
5. Record clip: pick a screen, window or tab, wait for the 3-second countdown, try Pause/Resume, then press Stop.
6. Click "Create task & upload".
Optional: the Clips and Brain² tabs need you signed in to app.clickup.com in this browser; they use ClickUp's own web-app API.

Source: https://github.com/ElBedeawi/Clickup-Chrome-Extension. Plain ES modules, no build step; the same package as on
the Chrome Web Store. The only minified code is Google MediaPipe in vendor/mediapipe/ (unmodified, Apache-2.0,
sources and SHA-256 in vendor/mediapipe/VENDOR.json), used only for the optional camera background blur.

Network: ClickUp's own hosts (*.clickup.com, *.clickup-eu.com) for everything the user does, plus our own stats
Worker (one exact host, stats.macawslabs.com) that receives an anonymous count of installs and of which features were used: no ID,
no URLs, no ClickUp data. On by default, off in Settings → "Share anonymous usage counts".
```

Certification can take up to 7 business days.

## After it's live

- **Review link.** Copy the listing URL from Partner Center → the extension's Overview page (it should be
  https://microsoftedge.microsoft.com/addons/detail/dlgpppfibeokeppbbnhpkfeicgkffnfb). Put the reviews page
  into `REVIEW_URLS.edge` in `lib/rate-prompt.js`. Edge users' "rate it" card then sends them there; until it's
  set, they go to the Chrome Web Store.
- **Links.** Add the Edge Add-ons link to `README.md` and `docs/index.html`, next to the Chrome and Firefox ones,
  and record the item ID here.
- **Updates.** Upload the same zip as the Chrome Web Store release in Partner Center; Edge policy allows updates only
  through Partner Center.
