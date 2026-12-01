# AGENTS.md

ReadInDelta is a Chromium MV3 extension plus a local Python helper. The extension
extracts a page title, snippet and image, then hands them to the helper. The
helper delivers a plain-text email with a JPEG attachment through **IMAP APPEND**
(recommended for self-send) or SMTP. Delta Chat shows the message in a chat named
by the fixed subject `ReadInDelta`.

User-facing setup, configuration, and troubleshooting live in
[README.md](README.md). This file is the maintenance guide.

## Repository layout

| Path | Responsibility |
|---|---|
| `extension/manifest.json` | MV3 manifest, fixed extension `key`, permissions |
| `extension/src/background.js` | Page capture, context menus, in-page toast, badge, duplicate guard |
| `extension/src/extractor.js` | Self-contained DOM extractor injected with `chrome.scripting` |
| `extension/src/image.js` | Image download, validation, data-URL support, compression input |
| `extension/src/native.js` | Native Messaging / HTTP RPC client |
| `extension/src/popup.*` | Toolbar popup: preview + status |
| `extension/src/options.*` | SMTP/IMAP delivery and preview settings |
| `helper/readindelta_host.py` | MIME build, IMAP APPEND, SMTP, ImageMagick, native/HTTP server |
| `helper/install.sh` | Installs helper and Native Messaging manifests for Chrome/Chromium/Yandex |
| `helper/test_host.py` | Unit tests for text, MIME, config, SMTP, IMAP append |
| `extension/test/` | Fixture pages and browser harnesses |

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
```

For extractor/image changes, also serve the fixtures and open the harnesses:

```bash
cd extension
python3 -m http.server 18080
```

- `http://127.0.0.1:18080/test/harness.html?page=fixtures/article-og.html&max=1000`
- `http://127.0.0.1:18080/test/image-harness.html?page=fixtures/lazy.html`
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
- **Injected functions are self-contained.** `extractPage` and the toast passed
  to `chrome.scripting.executeScript` must not reference module imports or outer
  variables.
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

### Helper changes

1. Edit `helper/readindelta_host.py`.
2. Run `python3 -m unittest -v test_host.py`.
3. Run `./helper/install.sh` so `~/.local/share/readindelta/` gets the new copy.
4. Confirm `{"action":"ping"}` returns the new `VERSION` and `configured: true`.

Done when the installed helper, not only the source file, is updated.

## Versioning and publishing

- Bump `extension/manifest.json` `version` and `helper/readindelta_host.py`
  `VERSION` when behaviour changes; reinstall the helper after helper changes.
- Commit identity is `Gregory Demin <3617375+gdemin@users.noreply.github.com>`
  (GitHub noreply address).
- Push to `origin main`; repository: <https://github.com/gdemin/readindelta>.
- License: MIT (`LICENSE`).

## Manual QA checklist

- Options page: “Помощник доступен”, delivery is IMAP APPEND, folder `INBOX`.
- Toolbar click on an article: chat `ReadInDelta` gets title, snippet, image.
- RBC/Habr article: real article photo, not the generated og card.
- Context menu on selected text: full selection + URL; toast; line breaks kept.
- Context menu on an image: that exact image + caption; toast.
- Page without images: text-only email.
- Wrong password / stopped helper: badge `!` and red toast.
- Chrome/Chromium; Yandex uses HTTP fallback if Native Messaging is unavailable.
