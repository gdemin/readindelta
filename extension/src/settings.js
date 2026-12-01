export const DEFAULTS = {
  transport: "native",
  httpUrl: "http://127.0.0.1:8765/rpc",
  httpToken: "",
  snippetLength: 220,
  minImageWidth: 400,
  minImageHeight: 200,
  stripTracking: true,
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

export async function setSettings(partial) {
  await chrome.storage.local.set(partial);
}
