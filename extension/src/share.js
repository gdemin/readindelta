/**
 * Mobile share delivery.
 *
 * `showShareSheet` is passed to chrome.scripting.executeScript(), so it must
 * stay self-contained: no imports, no module-level bindings, no chrome.* APIs.
 */

export function buildShareText({ title, snippet, url } = {}) {
  return [title, snippet, url]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join("\n\n");
}

export function showShareSheet(payload) {
  const HOST_ID = "__readindelta_share__";
  const old = document.getElementById(HOST_ID);
  if (old) {
    if (typeof old.__readindeltaClose === "function") {
      old.__readindeltaClose();
    } else {
      old.remove();
    }
  }

  // The background shows a "collecting" toast before extraction; the sheet
  // replaces it, so remove it instead of stacking two overlays.
  const toast = document.getElementById("__readindelta_toast__");
  if (toast) toast.remove();

  const data = payload && typeof payload === "object" ? payload : {};
  const image = data.image && data.image.base64 ? data.image : null;
  const title = String(data.title || data.url || "Без заголовка").trim();
  const snippet = String(data.snippet || "").trim();
  const url = String(data.url || "").trim();
  const text =
    String(data.text || "").trim() ||
    [title, snippet, url].filter(Boolean).join("\n\n");

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });

  const el = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value != null) node.textContent = value;
    return node;
  };

  const style = document.createElement("style");
  style.textContent = `
    * { box-sizing: border-box; }
    .scrim {
      position: fixed; inset: 0; z-index: 0;
      background: rgba(0, 0, 0, 0.42);
      animation: fade 0.18s ease-out;
    }
    .sheet {
      --bg: #ffffff; --text: #18201b; --muted: #607066;
      --border: #dbe3dc; --accent: #1f6f43; --accent-text: #ffffff;
      --danger: #b3261e;
      position: fixed; left: 0; right: 0; bottom: 0; z-index: 1;
      max-height: 88vh; overflow-y: auto; overscroll-behavior: contain;
      padding: 10px 16px calc(16px + env(safe-area-inset-bottom, 0px));
      border-radius: 18px 18px 0 0;
      background: var(--bg); color: var(--text);
      box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.3);
      font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      animation: rise 0.2s ease-out;
    }
    @media (prefers-color-scheme: dark) {
      .sheet {
        --bg: #1a201c; --text: #edf3ee; --muted: #9baaa0;
        --border: #2d3730; --accent: #86cfa5; --accent-text: #0e1511;
        --danger: #ffb4ab;
      }
    }
    @keyframes fade { from { opacity: 0; } }
    @keyframes rise {
      from { transform: translateY(24px); opacity: 0.6; }
    }
    .grab {
      width: 38px; height: 4px; border-radius: 2px;
      background: var(--border); margin: 0 auto 10px;
    }
    .head {
      display: flex; align-items: center; justify-content: space-between;
      gap: 12px; margin-bottom: 10px;
    }
    .brand { font-weight: 700; font-size: 15px; letter-spacing: 0.1px; }
    .close {
      border: 0; background: transparent; color: var(--muted);
      font: inherit; font-size: 24px; line-height: 1;
      padding: 2px 8px; border-radius: 8px; cursor: pointer;
    }
    .body { display: flex; gap: 12px; }
    .thumb {
      width: 96px; height: 96px; flex: 0 0 auto;
      object-fit: cover; border-radius: 10px;
      background: var(--border);
    }
    .meta { min-width: 0; }
    .title {
      margin: 0 0 4px; font-size: 15px; font-weight: 650;
      line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 3;
      -webkit-box-orient: vertical; overflow: hidden;
    }
    .snippet {
      margin: 0 0 4px; color: var(--muted); font-size: 12.5px;
      display: -webkit-box; -webkit-line-clamp: 3;
      -webkit-box-orient: vertical; overflow: hidden;
    }
    .snippet[hidden] { display: none; }
    .url {
      color: var(--accent); font-size: 12px;
      word-break: break-all; text-decoration: none;
    }
    .note { margin: 10px 0 0; color: var(--muted); font-size: 12px; }
    .note.error { color: var(--danger); }
    .hint { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
    .actions {
      display: flex; flex-direction: column; gap: 8px; margin-top: 14px;
    }
    button {
      width: 100%; font: inherit; font-weight: 650;
      border-radius: 12px; padding: 13px 16px;
      border: 1px solid transparent; cursor: pointer;
    }
    .primary { background: var(--accent); color: var(--accent-text); }
    .primary:disabled { opacity: 0.55; cursor: default; }
    .secondary {
      background: transparent; border-color: var(--border); color: var(--text);
    }
  `;
  root.appendChild(style);

  const scrim = el("div", "scrim");
  const sheet = el("div", "sheet");
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "ReadInDelta");

  const grab = el("div", "grab");

  const head = el("div", "head");
  head.appendChild(el("span", "brand", "ReadInDelta"));
  const closeButton = el("button", "close", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Закрыть");
  head.appendChild(closeButton);

  const body = el("div", "body");
  const thumb = el("img", "thumb");
  thumb.alt = "";
  thumb.hidden = true;
  if (image) {
    const mime = String(image.mime || "image/jpeg");
    thumb.src = `data:${mime};base64,${String(image.base64)}`;
    thumb.hidden = false;
    thumb.addEventListener("error", () => {
      thumb.hidden = true;
    });
  }

  const meta = el("div", "meta");
  const titleNode = el("p", "title", title);
  const snippetNode = el("p", "snippet", snippet);
  snippetNode.hidden = !snippet;
  const urlNode = el("a", "url", url);
  if (/^https?:\/\//i.test(url)) {
    urlNode.href = url;
    urlNode.target = "_blank";
    urlNode.rel = "noreferrer";
  } else {
    urlNode.hidden = !url;
  }
  meta.appendChild(titleNode);
  meta.appendChild(snippetNode);
  meta.appendChild(urlNode);

  body.appendChild(thumb);
  body.appendChild(meta);

  const note = el("p", "note");
  if (image) {
    const size =
      image.width && image.height ? `${image.width}×${image.height} · ` : "";
    const kb = Math.max(1, Math.round(Number(image.bytes || 0) / 1024));
    note.textContent = `${size}${kb} КБ`;
  } else if (data.imageError) {
    note.textContent = `Без картинки: ${data.imageError}`;
    note.classList.add("error");
  } else {
    note.textContent = "Без картинки";
  }

  const hint = el("p", "hint");

  const actions = el("div", "actions");
  const shareButton = el("button", "primary", "Поделиться…");
  shareButton.type = "button";
  const copyButton = el("button", "secondary", "Скопировать текст");
  copyButton.type = "button";
  actions.appendChild(shareButton);
  actions.appendChild(copyButton);

  sheet.appendChild(grab);
  sheet.appendChild(head);
  sheet.appendChild(body);
  sheet.appendChild(note);
  sheet.appendChild(hint);
  sheet.appendChild(actions);
  root.appendChild(scrim);
  root.appendChild(sheet);

  const rootElement = document.documentElement;
  const previousOverflow = rootElement.style.overflow;
  rootElement.style.overflow = "hidden";

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    rootElement.style.overflow = previousOverflow;
    document.removeEventListener("keydown", onKeyDown, true);
    host.remove();
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  host.__readindeltaClose = close;

  const canShare = typeof navigator.share === "function";
  if (canShare) {
    hint.textContent = image
      ? "Дальше выберите Delta Chat и чат — текст и картинка попадут в сообщение."
      : "Дальше выберите Delta Chat и чат — текст попадёт в сообщение.";
  } else {
    hint.textContent =
      "Системное окно «Поделиться» недоступно в этом браузере (или на http-странице). Скопируйте текст и вставьте в Delta Chat.";
    shareButton.hidden = true;
  }

  let file = null;
  if (image) {
    try {
      const binary = atob(String(image.base64));
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      const mime = String(image.mime || "image/jpeg");
      const filename = String(
        image.filename || (mime === "image/png" ? "readindelta.png" : "readindelta.jpg"),
      );
      file = new File([bytes], filename, { type: mime });
    } catch {
      file = null;
    }
  }

  const doShare = async () => {
    if (!canShare) return;
    shareButton.disabled = true;
    try {
      let withFiles = false;
      if (file && typeof navigator.canShare === "function") {
        try {
          withFiles = navigator.canShare({ files: [file] });
        } catch {
          withFiles = false;
        }
      }

      if (file && !withFiles) {
        note.textContent =
          "Системное окно не принимает картинку — уйдёт только текст.";
        note.classList.add("error");
      }

      if (withFiles) {
        await navigator.share({ files: [file], title, text });
      } else {
        await navigator.share({ title, text });
      }
      close();
    } catch (error) {
      if (error && error.name === "AbortError") {
        close();
        return;
      }
      note.textContent = `Не удалось открыть системное окно: ${
        error?.message || error
      }`;
      note.classList.add("error");
      shareButton.disabled = false;
    }
  };

  const doCopy = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("clipboard unavailable");
      }
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
      document.body.appendChild(area);
      area.focus();
      area.select();
      try {
        document.execCommand("copy");
      } catch {
        // Best effort; the note below still tells the user what to do.
      }
      area.remove();
    }
    note.textContent = "Текст скопирован.";
    note.classList.remove("error");
    copyButton.textContent = "Скопировано";
    setTimeout(() => {
      copyButton.textContent = "Скопировать текст";
    }, 1600);
  };

  scrim.addEventListener("click", close);
  closeButton.addEventListener("click", close);
  shareButton.addEventListener("click", doShare);
  copyButton.addEventListener("click", doCopy);
  document.addEventListener("keydown", onKeyDown, true);

  document.documentElement.appendChild(host);
  if (canShare) shareButton.focus({ preventScroll: true });
}
