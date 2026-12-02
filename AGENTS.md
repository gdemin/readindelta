# AGENTS.md

ReadInDelta is a Chromium MV3 extension plus a local Python helper. The extension
extracts a page title, snippet and image, then hands them to the helper. The
helper delivers a plain-text email with a JPEG attachment through **IMAP APPEND**
(recommended for self-send) or SMTP. Delta Chat shows the message in a chat named
by the fixed subject `ReadInDelta`.

On Android (Titanium Browser) the same extension shows an in-page preview sheet
and hands the text and image to the system share sheet instead of the helper.
There is one codebase, one manifest and one extension ID; the delivery channel
is resolved at runtime.

User-facing setup, configuration, and troubleshooting live in
[README.md](README.md). This file is the maintenance guide.

## Repository layout

| Path | Responsibility |
|---|---|
| `extension/manifest.json` | MV3 manifest, fixed extension `key`, permissions |
| `extension/src/background.js` | Page capture, delivery mode, context menus, toast, badge, duplicate guard, share flow |
| `extension/src/extractor.js` | Self-contained DOM extractor injected with `chrome.scripting` |
| `extension/src/image.js` | Image download, validation, data-URL support, share re-encode |
| `extension/src/share.js` | Self-contained in-page share sheet, Web Share payload, text builder |
| `extension/src/native.js` | Native Messaging / HTTP RPC client |
| `extension/src/popup.*` | Toolbar popup: preview + status; share fallback on Android |
| `extension/src/options.*` | Delivery mode, SMTP/IMAP delivery and preview settings |
| `helper/readindelta_host.py` | MIME build, IMAP APPEND, SMTP, ImageMagick, native/HTTP server |
| `helper/install.sh` | Installs helper and Native Messaging manifests for Chrome/Chromium/Yandex |
| `helper/test_host.py` | Unit tests for text, MIME, config, SMTP, IMAP append |
| `extension/test/` | Fixtures, browser harnesses, Node tests |

## Verify

Run all checks before committing. Every command must exit 0.

```bash
cd helper
python3 -m unittest -v test_host.py

cd ..
python3 -m py_compile helper/readindelta_host.py helper/test_host.py
bash -n helper/install.sh
python3 -m json.tool extension/manifest.json >/dev/null

for f in extension/src/*.js; do
  node --experimental-default-type=module --check "$f"
done

node --experimental-default-type=module --test extension/test/share.test.mjs
```

For extractor/image changes, also serve the fixtures and open the harnesses:

```bash
cd extension
python3 -m http.server 18080
```

- `http://127.0.0.1:18080/test/harness.html?page=fixtures/article-og.html&max=1000`
- `http://127.0.0.1:18080/test/image-harness.html?page=fixtures/lazy.html`
- `http://127.0.0.1:18080/test/share-harness.html` — share sheet; on desktop
  Linux `navigator.share` is absent, so it shows the copy fallback. Open the same
  page in Titanium on the phone to test the system sheet.
- `fixtures/entities.html` covers HTML entities and non-breaking spaces.

## Install and run locally

```bash
cd ~/Документы/opensource/readindelta
./helper/install.sh
```

The installer writes `~/.local/share/readindelta/readindelta_host.py`, creates
`~/.config/readindelta/config.json`, and writes Native Messaging manifests for
Chrome, Chromium, and Yandex Browser.

Load the unpacked extension from:

```
~/Документы/opensource/readindelta/extension
```

The extension ID is fixed by `extension/manifest.json`'s `key`
(`jageabjbkffconjdlmpkglopbjghcbin`). Keep that key; Native Messaging manifests
list the matching `allowed_origins`. If the ID ever changes, run
`./helper/install.sh --extension-id <id>`.

The helper config is outside the repository. Edit it through the extension
options page or `~/.config/readindelta/config.json`; use
`helper/config.example.json` only as a placeholder template.

## Invariants

- **IMAP APPEND is the recommended self-send path.** It writes directly to
  `INBOX`, which Delta Chat watches. mail.ru routes self-sent SMTP to
  `INBOX/ToMyself`, where Delta Chat cannot see it, so keep IMAP APPEND as the
  recommended self-send path. The shipped default remains SMTP for compatibility
  with ordinary senders.
- **Every outgoing message carries `Chat-Version: 1.0`.** This suppresses Delta
  Chat's `Subject – text` prefix while keeping the fixed subject and chat name.
- **Image priority is article first.** Candidates are ordered: article/page
  `<img>` elements, then `og:image` / `twitter:image` as a fallback. RBC, Habr
  and similar sites generate a title card for `og:image`; that card must not win
  when a real article photo exists.
- **Snippet is built from multiple article paragraphs** up to
  `snippetLength` (max 1000). If the article is shorter, the snippet is shorter;
  do not pad it.
- **Text is normalised in both layers.** `extractor.js` decodes HTML entities and
  replaces non-breaking/Unicode spaces; `readindelta_host.py` repeats that with
  `html.unescape` and `clean_text`/`clean_selection`. Selection line breaks are
  preserved.
- **Context menu feedback is an in-page toast.** Selection and image actions
  show a Shadow-DOM toast that fades out after ~2.5 s, plus the action badge.
  `chrome.notifications` is intentionally not used.
- **One extension, two delivery channels.** `delivery: auto | helper | share` is
  resolved by `resolveDelivery()`; Android `auto` means `share`, desktop `auto`
  keeps `native`/`http`. Do not fork `extractor.js`, `image.js`, `settings.js` or
  the options page for mobile.
- **Android uses `action.onClicked`, not the popup.** `syncActionMode()` clears
  the manifest popup in share mode. The popup remains a fallback and renders a
  "Поделиться" state when a mobile build does not implement `setPopup()`.
- **Share mode never calls the helper.** `prepareShare()` extracts the page,
  re-encodes the image and injects `showShareSheet`; it skips `sendEmail`, the
  duplicate guard and `recentSends`.
- **Share images are re-encoded in the browser.** `encodeShareImage()` uses
  `OffscreenCanvas` to produce a JPEG with `shareImageMaxSide` (default 1600) and
  a hard 4 MB cap. Desktop still lets the helper compress with ImageMagick.
- **The share sheet is self-contained and avoids `innerHTML`.** `showShareSheet`
  builds nodes with `createElement`/`textContent`, so it is safe on pages with
  Trusted Types and does not reference module bindings.
- **Injected functions are self-contained.** `extractPage`, `showShareSheet` and
  the toast passed to `chrome.scripting.executeScript` must not reference module
  imports or outer variables.
- **Context images bypass the article thresholds.** They use
  `minImageWidth: 1`, `minImageHeight: 1`, `allowAnyAspect: true`; `data:image/`
  URLs are supported. `blob:` URLs need a page-side fallback and are not handled
  yet.
- **The repo contains placeholders only.** Real passwords, tokens, configs and
  logs live under `~/.config/readindelta` and `~/.local/state/readindelta`.
  `helper/config.example.json` keeps `app-password` /
  `generated-automatically` style placeholders.
- **Classic email only for now.** Chatmail relays reject unencrypted mail; PGP /
  PGP-MIME is a future extension of the helper.

## Change recipes

### Delivery or mail settings

Update together:

1. `default_config`, `normalize_config`, `validate_config`, `merge_config`,
   `public_config`.
2. `build_message` / `build_text`, and `handle()` if a new action is needed.
3. `extension/src/options.html`, `options.js`, `native.js` if the payload shape
   changes.
4. `helper/test_host.py`, `helper/config.example.json`, `README.md`.

Done when the unit tests pass and the options-page test email reaches the
`ReadInDelta` chat.

### Extraction or image selection

1. Edit `extension/src/extractor.js` or `image.js`.
2. Add/adjust a fixture in `extension/test/fixtures/`.
3. Verify with the harnesses and a real page.

Done when the title, snippet (up to the configured length), entities/NBSP, and
the first article image (not an og title card) are correct.

### Context menu or popup UI

1. Change `background.js` / `popup.*` / `options.*`.
2. Reload the unpacked extension.
3. Test the toolbar popup, selection context menu, image context menu, toast,
   and error path (bad password or stopped helper).

Done when the toast appears and fades, the badge changes, and the message lands
in `ReadInDelta`.

### Mobile share or delivery mode

1. `settings.js`: `DEFAULTS.delivery`, `resolveDelivery()`, `getPlatformOs()`.
2. `background.js`: `syncActionMode()`, `prepareShare()`,
   `chrome.action.onClicked`.
3. `share.js`: payload/sheet and fallbacks; `image.js`: `encodeShareImage()`.
4. `popup.*`: `state-share` fallback; `options.*`: `send-mode` selector.
5. `extension/test/share.test.mjs`, `extension/test/share-harness.html`,
   `README.md`, `AGENTS.md`.

Done when an Android article shows the bottom sheet, Delta Chat receives the
text and compressed image in the composer, and the desktop still delivers
through the helper.

### Helper changes

1. Edit `helper/readindelta_host.py`.
2. Run `python3 -m unittest -v test_host.py`.
3. Run `./helper/install.sh` so `~/.local/share/readindelta/` gets the new copy.
4. Confirm `{"action":"ping"}` returns the new `VERSION` and `configured: true`.

Done when the installed helper, not only the source file, is updated.

## Versioning and publishing

- Bump `extension/manifest.json` `version` when extension behaviour changes and
  `helper/readindelta_host.py` `VERSION` when helper behaviour changes; bump
  both only when both change. Reinstall the helper after helper changes.
- Commit identity is `Gregory Demin <3617375+gdemin@users.noreply.github.com>`
  (GitHub noreply address).
- Push to `origin main`; repository: <https://github.com/gdemin/readindelta>.
- License: MIT (`LICENSE`).

## Manual QA checklist

- Options page: “Помощник доступен”, delivery is IMAP APPEND, folder `INBOX`.
- Options page on Android: send mode resolves to “Системный шит Android”,
  helper sections are hidden.
- Toolbar click on an article: chat `ReadInDelta` gets title, snippet, image.
- Android/Titanium: tap the icon on an https article, the bottom sheet appears,
  “Поделиться” opens the system sheet, Delta Chat receives text + image in the
  composer.
- Android/Titanium on an `http://` page: the sheet shows the copy fallback.
- Android popup fallback (when `setPopup()` is unavailable): the popup shows
  “Поделиться” and closes after the sheet is injected.
- RBC/Habr article: real article photo, not the generated og card.
- Context menu on selected text: full selection + URL; toast; line breaks kept.
- Context menu on an image: that exact image + caption; toast.
- Page without images: text-only email.
- Wrong password / stopped helper: badge `!` and red toast.
- Chrome/Chromium; Yandex uses HTTP fallback if Native Messaging is unavailable.
