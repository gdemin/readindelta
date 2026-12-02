import { getPlatformOs, getSettings, resolveDelivery } from "./settings.js";

const $ = (id) => document.getElementById(id);

let currentTabId = null;
let busy = false;

const ERROR_HINTS = {
  HOST_UNAVAILABLE:
    "Помощник не установлен. Выполните: cd ~/readindelta && ./helper/install.sh",
  HOST_FORBIDDEN:
    "ID расширения изменился. Перезапустите ./helper/install.sh и перезагрузите расширение.",
  HOST_ERROR:
    "Смотрите ~/.local/state/readindelta/host.log. Возможно, помощник не запускается.",
  NOT_CONFIGURED:
    "Заполните SMTP-настройки: хост, порт, логин и пароль приложения.",
  AUTH: "SMTP не принял логин или пароль. Для Gmail нужен пароль приложения, не обычный пароль.",
  CONNECT: "Не удалось подключиться к SMTP. Проверьте host, port и интернет.",
  TLS: "Ошибка TLS при подключении к SMTP. Проверьте режим SSL/STARTTLS и порт.",
  TIMEOUT: "Помощник или SMTP не ответил вовремя. Проверьте соединение.",
  SEND: "SMTP отклонил письмо. Подробности — в логе помощника.",
  HTTP_AUTH: "HTTP-помощник отклонил токен. Скопируйте токен из config.json в настройки.",
  HTTP_UNAVAILABLE:
    "HTTP-помощник не запущен. Запустите его или переключитесь на Native Messaging.",
  RESTRICTED_PAGE:
    "Откройте обычную статью. На chrome://, страницах магазина и системных страницах расширение не работает.",
  NOT_SHARE: "Включите «Системный шит» в настройках расширения.",
  INJECT: "На этой странице нельзя показать превью. Откройте обычную статью.",
  NO_URL: "Не удалось определить адрес страницы.",
  CONFIG: "Проверьте настройки помощника.",
  ERROR: "",
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatAge(ms) {
  const minutes = Math.max(1, Math.round(Number(ms || 0) / 60000));
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  return `${hours} ч назад`;
}

function showState(name) {
  for (const id of [
    "state-loading",
    "state-result",
    "state-error",
    "state-share",
  ]) {
    $(id).hidden = id !== name;
  }
}

function setBusy(value, text = "Отправляю…") {
  busy = value;
  for (const id of ["retry", "again", "error-retry", "share-now"]) {
    const button = $(id);
    if (button) button.disabled = value;
  }
  const shareNow = $("share-now");
  if (shareNow) {
    shareNow.textContent = value ? "Собираю превью…" : "Поделиться…";
  }
  if (value) {
    const status = $("status");
    if (status) {
      status.textContent = text;
      status.classList.remove("error");
    }
  }
}

function openOptions() {
  chrome.runtime.openOptionsPage();
  window.close();
}

function showError(title, message, hint) {
  showState("state-error");
  $("error-title").textContent = title;
  $("error-text").textContent = message || "Неизвестная ошибка.";
  $("error-hint").textContent = hint || "";
}

function bindUrl(anchor, url) {
  const value = String(url || "");
  anchor.textContent = value;
  if (/^https?:\/\//i.test(value)) {
    anchor.href = value;
    anchor.style.display = "";
  } else {
    anchor.removeAttribute("href");
    anchor.style.display = value ? "" : "none";
  }
}

function showResult(extracted, options) {
  showState("state-result");
  const data = extracted || {};
  const title = String(data.title || data.url || "Без заголовка");
  const snippet = String(data.snippet || "");

  $("title").textContent = title;
  $("snippet").textContent = snippet;
  $("snippet").hidden = !snippet;
  bindUrl($("url"), data.url);

  const thumb = $("thumb");
  if (options?.thumb) {
    thumb.src = options.thumb;
    thumb.hidden = false;
  } else {
    thumb.removeAttribute("src");
    thumb.hidden = true;
  }

  const status = $("status");
  status.textContent = options?.statusText || "";
  status.classList.toggle("error", Boolean(options?.statusError));

  const note = $("image-note");
  if (options?.image) {
    note.hidden = false;
    note.textContent = `Картинка ${options.image.width}×${options.image.height}, ${formatBytes(
      options.image.bytes,
    )}`;
  } else if (options?.imageError) {
    note.hidden = false;
    note.textContent = `Без картинки: ${options.imageError}`;
  } else if (options?.showNoImageNote) {
    note.hidden = false;
    note.textContent = "На странице не нашлось подходящей картинки.";
  } else {
    note.hidden = true;
    note.textContent = "";
  }

  $("retry").hidden = !options?.showRetry;
  $("again").hidden = !options?.showAgain;
  $("open-settings").hidden = false;
}

async function ensureTabId() {
  if (currentTabId) return currentTabId;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTabId = tab?.id ?? null;
  } catch {
    currentTabId = null;
  }
  return currentTabId;
}

async function getMode() {
  try {
    const settings = await getSettings();
    const os = await getPlatformOs();
    return resolveDelivery(settings, os);
  } catch {
    return null;
  }
}

async function run(force = false) {
  if (busy) return;

  const tabId = await ensureTabId();
  if (!tabId) {
    showError(
      "Нет активной вкладки",
      "Не удалось определить текущую страницу.",
      "Откройте статью и попробуйте снова.",
    );
    return;
  }

  if (!force) {
    showState("state-loading");
  } else {
    setBusy(true);
  }

  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: "captureAndSend",
      tabId,
      force,
    });
  } catch (error) {
    showError(
      "Расширение не ответило",
      error?.message || String(error),
      "Перезагрузите расширение на странице chrome://extensions.",
    );
    return;
  } finally {
    setBusy(false);
  }

  if (!response) {
    showError(
      "Пустой ответ",
      "Фоновая часть расширения не вернула результат.",
      "Перезагрузите расширение и попробуйте снова.",
    );
    return;
  }

  if (response.ok) {
    if (response.shared) {
      window.close();
      return;
    }
    showResult(response.extracted, {
      thumb: response.thumb,
      image: response.image,
      statusText: "Доставлено в Delta Chat",
      showNoImageNote: true,
    });
    return;
  }

  if (response.code === "DUPLICATE") {
    showResult(response.extracted, {
      thumb: response.thumb,
      image: null,
      statusText: `Уже отправляли ${formatAge(response.duplicateAgeMs)}`,
      statusError: false,
      showAgain: true,
    });
    $("status").textContent = `Уже отправляли ${formatAge(
      response.duplicateAgeMs,
    )}. Можно отправить ещё раз.`;
    return;
  }

  showError(
    "Не получилось отправить",
    response.error || "Неизвестная ошибка.",
    ERROR_HINTS[response.code] || "",
  );
  $("error-retry").hidden = false;
}

$("settings").addEventListener("click", openOptions);
$("open-settings").addEventListener("click", openOptions);
$("error-settings").addEventListener("click", openOptions);
$("share-settings").addEventListener("click", openOptions);

$("thumb").addEventListener("error", () => {
  $("thumb").hidden = true;
});

$("retry").addEventListener("click", () => run(false));
$("error-retry").addEventListener("click", () => run(false));
$("again").addEventListener("click", () => run(true));

$("share-now").addEventListener("click", async () => {
  if (busy) return;

  const tabId = await ensureTabId();
  if (!tabId) {
    showError(
      "Нет активной вкладки",
      "Не удалось определить текущую страницу.",
      "Откройте статью и попробуйте снова.",
    );
    return;
  }

  setBusy(true, "Собираю превью…");
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: "shareTab", tabId });
  } catch (error) {
    setBusy(false);
    showError(
      "Расширение не ответило",
      error?.message || String(error),
      "Перезагрузите расширение и попробуйте снова.",
    );
    return;
  }
  setBusy(false);

  if (response?.ok) {
    // The preview sheet is already injected into the page; closing the popup
    // reveals it and avoids the popup stealing focus from the share sheet.
    window.close();
    return;
  }

  showError(
    "Не получилось поделиться",
    response?.error || "Неизвестная ошибка.",
    ERROR_HINTS[response?.code] || "",
  );
  $("error-retry").hidden = false;
});

async function init() {
  const mode = await getMode();
  if (mode === "share") {
    await ensureTabId();
    showState("state-share");
    return;
  }
  run(false);
}

init();
