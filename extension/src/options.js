import {
  getSettings,
  setSettings,
  getPlatformOs,
  resolveDelivery,
  normalizeDelivery,
} from "./settings.js";
import { ping, getConfig, setConfig, testEmail } from "./native.js";

const $ = (id) => document.getElementById(id);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

let savedHasPassword = false;
let savedImapHasPassword = false;
let mailBusy = false;
let platformOs = "";

function currentResolvedMode() {
  return resolveDelivery(
    {
      delivery: $("send-mode").value,
      transport: $("transport").value,
    },
    platformOs,
  );
}

function updateModeUI() {
  const mode = currentResolvedMode();
  const isShare = mode === "share";

  $("helper-settings").hidden = isShare;
  $("share-hint").hidden = !isShare;
  $("share-image-field").hidden = !isShare;
  $("helper-diagnostics").hidden = isShare;

  const label =
    mode === "share"
      ? "системный шит"
      : mode === "http"
        ? "HTTP-помощник"
        : "Native Messaging";
  $("send-mode-note").textContent = `На этом устройстве: ${label}.`;
}

function setStatus(id, text, kind = "muted") {
  const element = $(id);
  element.textContent = text || "";
  element.className = `status ${kind}`;
}

function updateTransportUI() {
  const isHttp = $("transport").value === "http";
  $("http-fields").hidden = !isHttp;
}

function updateDeliveryUI() {
  const isImap = $("delivery").value === "imap";
  $("imap-fields").hidden = !isImap;
  $("smtp-fields").hidden = isImap;
}

function collectTransport() {
  return {
    transport: $("transport").value,
    httpUrl: $("http-url").value.trim(),
    httpToken: $("http-token").value.trim(),
  };
}

async function saveTransport() {
  await setSettings(collectTransport());
}

function friendlyHostError(error) {
  switch (error?.code) {
    case "HOST_UNAVAILABLE":
      return "Native Messaging-помощник не найден. Установите его командой из блока «Диагностика» или переключитесь на HTTP и вставьте токен из config.json.";
    case "HOST_FORBIDDEN":
      return "Браузер запретил доступ к помощнику. Перезапустите install.sh: ID расширения изменился.";
    case "HTTP_UNAVAILABLE":
      return "HTTP-помощник не запущен. Запустите его или переключитесь на Native Messaging.";
    case "HTTP_AUTH":
      return "HTTP-помощник отклонил токен. Скопируйте токен из config.json.";
    case "TIMEOUT":
      return "Помощник не ответил вовремя.";
    default:
      return error?.message || String(error);
  }
}

async function loadSettingsUI() {
  const settings = await getSettings();
  platformOs = await getPlatformOs();
  $("send-mode").value = normalizeDelivery(settings.delivery);
  $("transport").value = settings.transport;
  $("http-url").value = settings.httpUrl;
  $("http-token").value = settings.httpToken;
  $("snippet-length").value = settings.snippetLength;
  $("min-image-width").value = settings.minImageWidth;
  $("min-image-height").value = settings.minImageHeight;
  $("share-image-max-side").value = settings.shareImageMaxSide;
  $("strip-tracking").checked = Boolean(settings.stripTracking);
  updateTransportUI();
  updateModeUI();
}

function fillMailForm(config) {
  const smtp = config?.smtp || {};
  const imap = config?.imap || {};
  const email = config?.email || {};
  const http = config?.http || {};

  if (http.token && !$("http-token").value) {
    $("http-token").value = http.token;
  }

  $("delivery").value = config?.delivery === "imap" ? "imap" : "smtp";

  $("smtp-host").value = smtp.host || "";
  $("smtp-port").value = smtp.port || 587;
  $("smtp-security").value = smtp.security || "starttls";
  $("smtp-user").value = smtp.username || "";
  $("smtp-pass").value = "";
  $("smtp-pass").placeholder = smtp.hasPassword
    ? "Сохранён — оставьте пустым, чтобы не менять"
    : "Пароль приложения / SMTP";
  savedHasPassword = Boolean(smtp.hasPassword);

  $("imap-host").value = imap.host || "";
  $("imap-port").value = imap.port || 993;
  $("imap-security").value = imap.security || "ssl";
  $("imap-user").value = imap.username || "";
  $("imap-folder").value = imap.folder || "INBOX";
  $("imap-pass").value = "";
  $("imap-pass").placeholder = imap.hasPassword
    ? "Сохранён — оставьте пустым, чтобы не менять"
    : "Пароль приложения / IMAP";
  savedImapHasPassword = Boolean(imap.hasPassword);

  $("email-from").value = email.from || "";
  $("email-from-name").value = email.from_name || "";
  $("email-to").value = email.to || email.from || "";
  $("email-subject").value = email.subject || "ReadInDelta";
  updateDeliveryUI();
}

async function refreshHost() {
  $("extension-id").textContent = chrome.runtime.id;
  $("helper-version").textContent = "—";
  $("config-path").textContent = "—";

  if (currentResolvedMode() === "share") {
    setStatus("host-status", "Режим Share: помощник не используется.", "muted");
    return;
  }

  setStatus("host-status", "Проверяю помощника…", "muted");

  try {
    const info = await ping();
    $("helper-version").textContent = info.version || "—";
    $("config-path").textContent = info.configPath || "—";

    if (!info.hasConfig || !info.configured) {
      setStatus(
        "host-status",
        "Помощник найден, но доставка ещё не настроена.",
        "muted",
      );
    } else {
      setStatus("host-status", "Помощник доступен.", "ok");
    }

    const response = await getConfig();
    fillMailForm(response.config);
  } catch (error) {
    setStatus("host-status", friendlyHostError(error), "error");
  }
}

function collectMail() {
  const delivery = $("delivery").value === "imap" ? "imap" : "smtp";

  const smtpPassword = $("smtp-pass").value;
  const smtp = {
    host: $("smtp-host").value.trim(),
    port: Number($("smtp-port").value) || 0,
    security: $("smtp-security").value,
    username: $("smtp-user").value.trim(),
  };
  if (smtpPassword) smtp.password = smtpPassword;

  const imapPassword = $("imap-pass").value;
  const imap = {
    host: $("imap-host").value.trim(),
    port: Number($("imap-port").value) || 0,
    security: $("imap-security").value,
    username: $("imap-user").value.trim(),
    folder: $("imap-folder").value.trim() || "INBOX",
  };
  if (imapPassword) imap.password = imapPassword;

  return {
    delivery,
    smtp,
    imap,
    email: {
      from: $("email-from").value.trim(),
      from_name: $("email-from-name").value.trim(),
      to: $("email-to").value.trim() || $("email-from").value.trim(),
      subject: $("email-subject").value.trim() || "ReadInDelta",
    },
  };
}

function validateMail(config) {
  if (!EMAIL_RE.test(config.email.from)) {
    throw new Error("Укажите корректный адрес отправителя (From).");
  }
  if (!EMAIL_RE.test(config.email.to)) {
    throw new Error("Укажите корректный адрес получателя (To).");
  }
  if (!config.email.subject) throw new Error("Укажите тему письма.");

  if (config.delivery === "imap") {
    if (!config.imap.host) throw new Error("Укажите IMAP host.");
    if (
      !Number.isInteger(config.imap.port) ||
      config.imap.port < 1 ||
      config.imap.port > 65535
    ) {
      throw new Error("Порт IMAP должен быть от 1 до 65535.");
    }
    if (!["ssl", "starttls"].includes(config.imap.security)) {
      throw new Error("Выберите SSL или STARTTLS для IMAP.");
    }
    if (!config.imap.username) throw new Error("Укажите IMAP логин.");
    if (!config.imap.password && !savedImapHasPassword) {
      throw new Error("Укажите пароль IMAP.");
    }
    if (!config.imap.folder) throw new Error("Укажите папку IMAP.");
    return;
  }

  if (!config.smtp.host) throw new Error("Укажите SMTP host.");
  if (
    !Number.isInteger(config.smtp.port) ||
    config.smtp.port < 1 ||
    config.smtp.port > 65535
  ) {
    throw new Error("Порт SMTP должен быть от 1 до 65535.");
  }
  if (!["ssl", "starttls"].includes(config.smtp.security)) {
    throw new Error("Выберите SSL или STARTTLS.");
  }
  if (config.smtp.username && !config.smtp.password && !savedHasPassword) {
    throw new Error("Укажите пароль SMTP (для Gmail — пароль приложения).");
  }
}

function setMailBusy(value) {
  mailBusy = value;
  $("save-mail").disabled = value;
  $("test-mail").disabled = value;
}

async function saveMail({ silent = false } = {}) {
  const config = collectMail();
  try {
    validateMail(config);
    await setConfig(config);
    if (config.smtp.password) savedHasPassword = true;
    if (config.imap.password) savedImapHasPassword = true;
    $("smtp-pass").value = "";
    $("smtp-pass").placeholder = savedHasPassword
      ? "Сохранён — оставьте пустым, чтобы не менять"
      : "Пароль приложения / SMTP";
    $("imap-pass").value = "";
    $("imap-pass").placeholder = savedImapHasPassword
      ? "Сохранён — оставьте пустым, чтобы не менять"
      : "Пароль приложения / IMAP";
    if (!silent) setStatus("mail-status", "Настройки доставки сохранены.", "ok");
    try {
      const info = await ping();
      if (info.configured) {
        setStatus("host-status", "Помощник доступен.", "ok");
      }
    } catch {
      // A save succeeded; the helper status is secondary.
    }
    return true;
  } catch (error) {
    setStatus("mail-status", error?.message || String(error), "error");
    return false;
  }
}

async function testMail() {
  if (mailBusy) return;
  setMailBusy(true);
  try {
    const saved = await saveMail({ silent: true });
    if (!saved) return;
    setStatus("mail-status", "Отправляю тестовое письмо…", "muted");
    await testEmail();
    setStatus(
      "mail-status",
      "Тестовое письмо доставлено. В Delta Chat должен появиться чат ReadInDelta (или Saved Messages при SMTP).",
      "ok",
    );
  } catch (error) {
    setStatus(
      "mail-status",
      `Ошибка: ${friendlyHostError(error)}`,
      "error",
    );
  } finally {
    setMailBusy(false);
  }
}

async function savePreview() {
  const snippetLength = Number($("snippet-length").value);
  const minImageWidth = Number($("min-image-width").value);
  const minImageHeight = Number($("min-image-height").value);
  const shareImageMaxSide = Number($("share-image-max-side").value);

  if (!Number.isFinite(snippetLength) || snippetLength < 80 || snippetLength > 1000) {
    setStatus("preview-status", "Длина сниппета: от 80 до 1000.", "error");
    return;
  }
  if (!Number.isFinite(minImageWidth) || minImageWidth < 100) {
    setStatus("preview-status", "Минимальная ширина: не меньше 100.", "error");
    return;
  }
  if (!Number.isFinite(minImageHeight) || minImageHeight < 100) {
    setStatus("preview-status", "Минимальная высота: не меньше 100.", "error");
    return;
  }
  if (
    !Number.isFinite(shareImageMaxSide) ||
    shareImageMaxSide < 320 ||
    shareImageMaxSide > 4096
  ) {
    setStatus("preview-status", "Макс. сторона картинки: от 320 до 4096.", "error");
    return;
  }

  await setSettings({
    snippetLength: Math.round(snippetLength),
    minImageWidth: Math.round(minImageWidth),
    minImageHeight: Math.round(minImageHeight),
    shareImageMaxSide: Math.round(shareImageMaxSide),
    stripTracking: $("strip-tracking").checked,
  });
  setStatus("preview-status", "Настройки превью сохранены.", "ok");
}

$("transport").addEventListener("change", async () => {
  updateTransportUI();
  updateModeUI();
  await saveTransport();
  await refreshHost();
});

$("send-mode").addEventListener("change", async () => {
  updateModeUI();
  await setSettings({ delivery: $("send-mode").value });
  if (currentResolvedMode() === "share") {
    setStatus("host-status", "Режим Share: помощник не используется.", "muted");
  } else {
    await refreshHost();
  }
});

$("delivery").addEventListener("change", updateDeliveryUI);

$("check-host").addEventListener("click", async () => {
  await saveTransport();
  await refreshHost();
});

$("save-mail").addEventListener("click", () => saveMail());
$("test-mail").addEventListener("click", () => testMail());
$("save-preview").addEventListener("click", () => savePreview());

loadSettingsUI()
  .then(refreshHost)
  .catch((error) =>
    setStatus("host-status", `Ошибка настроек: ${error.message}`, "error"),
  );
