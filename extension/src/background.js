import { extractPage } from "./extractor.js";
import { getPlatformOs, getSettings, resolveDelivery } from "./settings.js";
import { pickAndPrepareImage } from "./image.js";
import { sendEmail } from "./native.js";
import { buildShareText, showShareSheet } from "./share.js";

const RECENT_KEY = "recentSends";
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const SHARE_MAX_BYTES = 4 * 1024 * 1024;
let badgeTimer = null;

function isRestrictedUrl(url) {
  if (!url) return true;
  return (
    /^(chrome|edge|about|devtools|view-source|file|chrome-extension|moz-extension|opera):/i.test(
      url,
    ) ||
    /^https:\/\/chromewebstore\.google\.com\//i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore\//i.test(url)
  );
}

function clearBadge() {
  try {
    const result = chrome.action.setBadgeText({ text: "" });
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch {
    // ignore
  }
}

async function setBadge(text, color, clearAfterMs = 0) {
  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
  } catch {
    // Badge is cosmetic; ignore failures.
  }
  if (clearAfterMs > 0) {
    badgeTimer = setTimeout(clearBadge, clearAfterMs);
  }
}

function publicExtract(extraction, url) {
  return {
    url,
    title: extraction.title || "",
    snippet: extraction.snippet || "",
    siteName: extraction.siteName || "",
  };
}

async function getDeliveryMode() {
  const settings = await getSettings();
  const os = await getPlatformOs();
  return { settings, os, mode: resolveDelivery(settings, os) };
}

/**
 * On Android the action click must reach action.onClicked, so the manifest
 * popup is cleared at runtime. The popup stays in place on desktop and is also
 * a fallback when a mobile build does not implement action.setPopup().
 */
async function syncActionMode() {
  try {
    const { mode } = await getDeliveryMode();
    await chrome.action.setPopup({
      popup: mode === "share" ? "" : "src/popup.html",
    });
  } catch {
    // setPopup is not implemented everywhere; the popup handles share mode.
  }
}

async function extractFromTab(tab, settings) {
  let extraction = null;
  try {
    const injected = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPage,
      args: [settings.snippetLength, settings.stripTracking],
    });
    extraction = injected?.[0]?.result || null;
  } catch {
    extraction = null;
  }

  if (!extraction) {
    extraction = {
      url: tab.url || "",
      pageUrl: tab.url || "",
      title: tab.title || "",
      snippet: "",
      siteName: "",
      candidates: [],
    };
  }
  return extraction;
}

const CONTEXT_SELECTION = "readindelta-selection";
const CONTEXT_IMAGE = "readindelta-image";

function setupContextMenus() {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_SELECTION,
        title: "ReadInDelta: отправить выделенное",
        contexts: ["selection"],
      });
      chrome.contextMenus.create({
        id: CONTEXT_IMAGE,
        title: "ReadInDelta: отправить картинку",
        contexts: ["image"],
      });
    });
  } catch {
    // Context menus are optional; ignore failures.
  }
}

async function showToast(tabId, message, isError = false, durationMs = 2600) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (text, error, duration) => {
        const ID = "__readindelta_toast__";
        const old = document.getElementById(ID);
        if (old) old.remove();

        const host = document.createElement("div");
        host.id = ID;
        host.style.cssText =
          "position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;";

        const root = host.attachShadow({ mode: "closed" });
        const box = document.createElement("div");
        box.textContent = text;
        box.style.cssText = [
          "max-width:360px",
          "padding:10px 14px",
          "border-radius:10px",
          `background:${error ? "#b3261e" : "#1f6f43"}`,
          "color:#fff",
          "font:13px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
          "box-shadow:0 6px 24px rgba(0,0,0,.28)",
          "opacity:0",
          "transform:translateY(8px)",
          "transition:opacity .18s ease,transform .18s ease",
          "white-space:pre-wrap",
          "pointer-events:none",
        ].join(";");
        root.appendChild(box);
        document.documentElement.appendChild(host);

        requestAnimationFrame(() => {
          box.style.opacity = "1";
          box.style.transform = "translateY(0)";
        });
        setTimeout(() => {
          box.style.opacity = "0";
          box.style.transform = "translateY(8px)";
          setTimeout(() => host.remove(), 220);
        }, Math.max(800, Number(duration) || 2600));
      },
      args: [
        String(message || "").slice(0, 300),
        Boolean(isError),
        Number(durationMs) || 2600,
      ],
    });
  } catch {
    // Restricted page or the tab was closed; the badge still shows the result.
  }
}

function contextErrorMessage(error) {
  switch (error?.code) {
    case "HOST_UNAVAILABLE":
      return "Помощник ReadInDelta не установлен.";
    case "NOT_CONFIGURED":
      return "Заполните настройки доставки в ReadInDelta.";
    case "AUTH":
      return "Почта не приняла логин или пароль.";
    case "CONNECT":
    case "TLS":
      return "Не удалось подключиться к почтовому серверу.";
    case "IMAP_APPEND":
      return "IMAP отклонил сообщение.";
    case "IMAGE":
      return error?.message || "Не удалось получить картинку.";
    case "RESTRICTED_PAGE":
      return "На этой странице нельзя отправить.";
    case "NOT_SHARE":
      return "Включите режим «Системный шит» в настройках.";
    case "INJECT":
      return "На этой странице нельзя показать превью.";
    default:
      return error?.message || String(error);
  }
}

async function sendContext(info, tab) {
  const pageUrl = info.pageUrl || tab?.url || "";
  try {
    if (isRestrictedUrl(pageUrl)) {
      throw Object.assign(new Error("На этой странице нельзя отправить."), {
        code: "RESTRICTED_PAGE",
      });
    }

    await setBadge("…", "#1f6f43");

    if (info.menuItemId === CONTEXT_SELECTION) {
      const selection = String(info.selectionText || "").trim();
      if (!selection) throw new Error("Выделенный текст пуст.");
      await sendEmail({
        kind: "selection",
        selection,
        title: tab?.title || "",
        url: pageUrl,
      });
      await setBadge("✓", "#1f6f43", 3000);
      await showToast(
        tab?.id ?? info.tabId,
        "Выделенный текст отправлен в Delta Chat",
      );
      return;
    }

    if (info.menuItemId === CONTEXT_IMAGE) {
      const srcUrl = String(info.srcUrl || "");
      if (!srcUrl) throw new Error("Не удалось получить URL картинки.");
      const settings = await getSettings();
      const imageResult = await pickAndPrepareImage(
        [{ url: srcUrl, source: "context" }],
        pageUrl,
        {
          ...settings,
          minImageWidth: 1,
          minImageHeight: 1,
          allowAnyAspect: true,
        },
      );
      if (!imageResult.image) {
        throw Object.assign(
          new Error(imageResult.error || "Не удалось получить картинку."),
          { code: "IMAGE" },
        );
      }
      await sendEmail({
        kind: "image",
        title: tab?.title || "",
        url: pageUrl,
        image: imageResult.image,
      });
      await setBadge("✓", "#1f6f43", 3000);
      await showToast(
        tab?.id ?? info.tabId,
        `Картинка отправлена в Delta Chat (${Math.max(
          1,
          Math.round(imageResult.image.bytes / 1024),
        )} КБ)`,
      );
      return;
    }
  } catch (error) {
    await setBadge("!", "#b3261e", 5000);
    await showToast(
      tab?.id ?? info.tabId,
      contextErrorMessage(error),
      true,
    );
  }
}

async function prepareShare(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const { settings, mode } = await getDeliveryMode();

  if (mode !== "share") {
    throw Object.assign(new Error("Системный шит не включён в настройках."), {
      code: "NOT_SHARE",
    });
  }

  if (isRestrictedUrl(tab.url)) {
    throw Object.assign(
      new Error("На этой странице расширение не может работать. Откройте обычную статью."),
      { code: "RESTRICTED_PAGE" },
    );
  }

  await showToast(tabId, "Собираю превью…", false, 12000);

  const extraction = await extractFromTab(tab, settings);
  const pageUrl = extraction.pageUrl || tab.url || "";
  const url = extraction.url || pageUrl;
  if (!url) {
    throw Object.assign(new Error("Не удалось определить URL страницы."), {
      code: "NO_URL",
    });
  }

  const title = String(extraction.title || tab.title || url).trim();
  const snippet = String(extraction.snippet || "").trim();
  const siteName = String(extraction.siteName || "").trim();

  const imageResult = await pickAndPrepareImage(
    extraction.candidates,
    pageUrl,
    {
      ...settings,
      reencode: true,
      maxSide: Number(settings.shareImageMaxSide) || 1600,
      jpegQuality: 0.82,
    },
  );

  let image = imageResult.image;
  let imageError = imageResult.error || null;
  if (image && Number(image.bytes) > SHARE_MAX_BYTES) {
    imageError = `Картинка слишком большая для системного окна (${Math.max(
      1,
      Math.round(Number(image.bytes) / 1024),
    )} КБ).`;
    image = null;
  }

  const payload = {
    title,
    snippet,
    url,
    siteName,
    text: buildShareText({ title, snippet, url }),
    image: image
      ? {
          mime: image.mime,
          base64: image.base64,
          filename:
            image.filename ||
            (String(image.mime || "").includes("png")
              ? "readindelta.png"
              : "readindelta.jpg"),
          width: image.width,
          height: image.height,
          bytes: image.bytes,
        }
      : null,
    imageError,
  };

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: showShareSheet,
      args: [payload],
    });
  } catch (error) {
    throw Object.assign(
      new Error("Не удалось показать превью на этой странице."),
      { code: "INJECT", cause: error },
    );
  }

  return {
    ok: true,
    shared: true,
    extracted: publicExtract({ ...extraction, title, snippet, siteName }, url),
    thumb: imageResult.thumb,
    image: image
      ? { width: image.width, height: image.height, bytes: image.bytes }
      : null,
    imageError,
  };
}

async function captureAndSend(tabId, options = {}) {
  const force = Boolean(options.force);
  const { settings, mode } = await getDeliveryMode();

  if (mode === "share") {
    try {
      return await prepareShare(tabId);
    } catch (error) {
      return {
        ok: false,
        code: error?.code || "ERROR",
        error: error?.message || String(error),
      };
    }
  }

  const tab = await chrome.tabs.get(tabId);

  if (isRestrictedUrl(tab.url)) {
    throw Object.assign(
      new Error("На этой странице расширение не может работать. Откройте обычную статью."),
      { code: "RESTRICTED_PAGE" },
    );
  }

  const extraction = await extractFromTab(tab, settings);

  const pageUrl = extraction.pageUrl || tab.url || "";
  const url = extraction.url || pageUrl;
  if (!url) {
    throw Object.assign(new Error("Не удалось определить URL страницы."), {
      code: "NO_URL",
    });
  }

  const title = String(extraction.title || tab.title || url).trim();
  const snippet = String(extraction.snippet || "").trim();
  const siteName = String(extraction.siteName || "").trim();
  const publicData = publicExtract({ ...extraction, title, snippet, siteName }, url);

  const stored = await chrome.storage.local.get({ [RECENT_KEY]: [] });
  const recent = Array.isArray(stored[RECENT_KEY]) ? stored[RECENT_KEY] : [];
  const duplicate = recent.find(
    (item) =>
      item &&
      item.url === url &&
      Date.now() - Number(item.ts || 0) < DUPLICATE_WINDOW_MS,
  );

  if (duplicate && !force) {
    return {
      ok: false,
      code: "DUPLICATE",
      error: "Эта страница уже отправлялась недавно.",
      extracted: publicData,
      duplicateAgeMs: Date.now() - Number(duplicate.ts || 0),
      thumb: null,
      image: null,
    };
  }

  await setBadge("…", "#1f6f43");

  const imageResult = await pickAndPrepareImage(
    extraction.candidates,
    pageUrl,
    settings,
  );

  try {
    const response = await sendEmail({
      title,
      snippet,
      url,
      siteName,
      image: imageResult.image,
    });

    const updated = [
      { url, ts: Date.now(), title },
      ...recent.filter((item) => item && item.url !== url),
    ].slice(0, 30);
    await chrome.storage.local.set({ [RECENT_KEY]: updated });

    const sentBytes = Number(response.attachmentBytes) || null;
    const result = {
      ok: true,
      messageId: response.messageId || null,
      extracted: publicData,
      thumb: imageResult.thumb,
      image:
        imageResult.image && sentBytes
          ? {
              width: imageResult.image.width,
              height: imageResult.image.height,
              bytes: sentBytes,
            }
          : null,
      imageError: response.warning || imageResult.error || null,
    };
    try {
      await chrome.storage.session.set({ lastResult: result });
    } catch {
      // session storage is a convenience only
    }
    await setBadge("✓", "#1f6f43", 3000);
    return result;
  } catch (error) {
    await setBadge("!", "#b3261e", 5000);
    return {
      ok: false,
      code: error?.code || "ERROR",
      error: error?.message || String(error),
      extracted: publicData,
      thumb: imageResult.thumb,
      image: imageResult.image
        ? {
            width: imageResult.image.width,
            height: imageResult.image.height,
            bytes: imageResult.image.bytes,
          }
        : null,
      imageError: imageResult.error || null,
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id && sender.id !== chrome.runtime.id) return false;

  if (message?.type === "shareTab" && Number.isInteger(message.tabId)) {
    prepareShare(message.tabId)
      .then(sendResponse)
      .catch((error) =>
        sendResponse({
          ok: false,
          code: error?.code || "ERROR",
          error: error?.message || String(error),
        }),
      );
    return true;
  }

  if (message?.type === "captureAndSend" && Number.isInteger(message.tabId)) {
    captureAndSend(message.tabId, { force: Boolean(message.force) })
      .then(sendResponse)
      .catch((error) =>
        sendResponse({
          ok: false,
          code: error?.code || "ERROR",
          error: error?.message || String(error),
        }),
      );
    return true;
  }

  if (message?.type === "getLastResult") {
    if (!chrome.storage.session) {
      sendResponse({ ok: false, result: null });
      return true;
    }
    chrome.storage.session
      .get({ lastResult: null })
      .then((data) => sendResponse({ ok: true, result: data.lastResult }))
      .catch(() => sendResponse({ ok: false, result: null }));
    return true;
  }

  return false;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (
    info.menuItemId === CONTEXT_SELECTION ||
    info.menuItemId === CONTEXT_IMAGE
  ) {
    sendContext(info, tab);
  }
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab || !Number.isInteger(tab.id)) return;
  prepareShare(tab.id).catch((error) => {
    setBadge("!", "#b3261e", 5000);
    showToast(tab.id, contextErrorMessage(error), true).catch(() => {});
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.delivery || changes.transport)) {
    syncActionMode();
  }
});

chrome.runtime.onInstalled.addListener((details) => {
  clearBadge();
  setupContextMenus();
  syncActionMode();
  if (details.reason === "install") {
    try {
      const result = chrome.runtime.openOptionsPage();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // ignore
    }
  }
});

chrome.runtime.onStartup.addListener(() => {
  clearBadge();
  setupContextMenus();
  syncActionMode();
});

// Keep action.onClicked reachable on Android even before the first event
// listeners run after a browser restart.
syncActionMode();
