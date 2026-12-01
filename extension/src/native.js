import { getSettings } from "./settings.js";

export const HOST_NAME = "com.readindelta.host";

export class HostError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "HostError";
    this.code = code;
  }
}

function withTimeout(promise, ms, code = "TIMEOUT") {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new HostError(code, "Помощник не ответил вовремя.")),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function mapNativeError(message) {
  const text = String(message || "");
  if (/not found/i.test(text)) {
    return new HostError(
      "HOST_UNAVAILABLE",
      "Native Messaging-помощник не установлен или не найден.",
    );
  }
  if (/forbidden/i.test(text)) {
    return new HostError(
      "HOST_FORBIDDEN",
      "Браузер запретил доступ к помощнику: проверьте allowed_origins.",
    );
  }
  if (/exited|communicat|invalid/i.test(text)) {
    return new HostError(
      "HOST_ERROR",
      "Помощник завершился с ошибкой. Смотрите лог помощника.",
    );
  }
  return new HostError("HOST_ERROR", text || "Ошибка Native Messaging.");
}

function nativeCall(action, payload) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendNativeMessage(
        HOST_NAME,
        { action, ...payload },
        (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            reject(mapNativeError(lastError.message));
            return;
          }
          if (!response) {
            reject(new HostError("HOST_ERROR", "Помощник не вернул ответ."));
            return;
          }
          if (response.ok === false) {
            reject(
              new HostError(
                response.code || "HELPER_ERROR",
                response.error || "Помощник вернул ошибку.",
              ),
            );
            return;
          }
          resolve(response);
        },
      );
    } catch (error) {
      reject(new HostError("HOST_ERROR", error?.message || String(error)));
    }
  });
}

async function httpCall(action, payload, settings, timeoutMs) {
  const url = String(settings.httpUrl || "").trim();
  if (!url) {
    throw new HostError("CONFIG", "Не задан URL HTTP-помощника.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    const headers = { "Content-Type": "application/json" };
    const token = String(settings.httpToken || "").trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ action, ...payload }),
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new HostError("TIMEOUT", "HTTP-помощник не ответил вовремя.");
    }
    throw new HostError(
      "HTTP_UNAVAILABLE",
      `HTTP-помощник недоступен: ${error?.message || error}`,
    );
  } finally {
    clearTimeout(timer);
  }

  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // Keep data null; the status code below explains the failure.
  }

  if (response.status === 401) {
    throw new HostError("HTTP_AUTH", "HTTP-помощник отклонил токен.");
  }
  if (!response.ok) {
    throw new HostError(
      `HTTP_${response.status}`,
      data?.error || `HTTP-помощник вернул ${response.status}.`,
    );
  }
  if (!data) {
    throw new HostError("HTTP_ERROR", "HTTP-помощник вернул пустой ответ.");
  }
  if (data.ok === false) {
    throw new HostError(
      data.code || "HELPER_ERROR",
      data.error || "Помощник вернул ошибку.",
    );
  }
  return data;
}

async function call(action, payload = {}, timeoutMs = 45000) {
  const settings = await getSettings();
  if (settings.transport === "http") {
    return httpCall(action, payload, settings, timeoutMs);
  }
  return withTimeout(nativeCall(action, payload), timeoutMs);
}

export function ping() {
  return call("ping", {}, 8000);
}

export function getConfig() {
  return call("getConfig", {}, 8000);
}

export function setConfig(config) {
  return call("setConfig", { config }, 8000);
}

export function sendEmail(payload) {
  return call("send", payload, 60000);
}

export function testEmail() {
  return call("test", {}, 60000);
}
