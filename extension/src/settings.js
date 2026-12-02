export const DEFAULTS = {
  delivery: "auto",
  transport: "native",
  httpUrl: "http://127.0.0.1:8765/rpc",
  httpToken: "",
  snippetLength: 220,
  minImageWidth: 400,
  minImageHeight: 200,
  stripTracking: true,
  shareImageMaxSide: 1600,
};

export const DELIVERY_MODES = ["auto", "helper", "share"];

export async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

export async function setSettings(partial) {
  await chrome.storage.local.set(partial);
}

export function normalizeDelivery(value) {
  return DELIVERY_MODES.includes(value) ? value : "auto";
}

/**
 * Resolve the effective delivery channel.
 *
 * "auto" means: Android gets the system share sheet, everything else keeps
 * the existing helper (Native Messaging or HTTP) behaviour.
 */
export function resolveDelivery(settings, os) {
  const mode = normalizeDelivery(settings?.delivery);
  const transport = settings?.transport === "http" ? "http" : "native";

  if (mode === "share") return "share";
  if (mode === "helper") return transport;
  return String(os || "").toLowerCase() === "android" ? "share" : transport;
}

export async function getPlatformOs() {
  const userAgent = String(globalThis.navigator?.userAgent || "");
  if (/Android/i.test(userAgent)) return "android";

  try {
    const info = await chrome.runtime.getPlatformInfo();
    return String(info?.os || "").toLowerCase();
  } catch {
    return "";
  }
}
