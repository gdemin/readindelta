const MAX_FETCH_BYTES = 12 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 7000;

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isDataImageUrl(value) {
  return /^data:image\//i.test(String(value || ""));
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, Math.min(i + chunk, bytes.length)),
    );
  }
  return btoa(binary);
}

async function fetchOnce(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageBlob(url, pageUrl) {
  if (!isHttpUrl(url) && !isDataImageUrl(url)) {
    throw new Error("Неподдерживаемый URL картинки.");
  }

  const attempts = [];
  if (isHttpUrl(pageUrl)) {
    attempts.push({
      credentials: "omit",
      redirect: "follow",
      referrer: pageUrl,
      referrerPolicy: "no-referrer-when-downgrade",
    });
  }
  attempts.push({ credentials: "omit", redirect: "follow" });
  if (isHttpUrl(pageUrl)) {
    attempts.push({
      credentials: "include",
      redirect: "follow",
      referrer: pageUrl,
      referrerPolicy: "no-referrer-when-downgrade",
    });
  }

  let lastError = null;
  for (const options of attempts) {
    try {
      const response = await fetchOnce(url, options, FETCH_TIMEOUT_MS);
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status}`);
        // Hotlink protection often answers 401/403; try the next variant.
        if (response.status === 401 || response.status === 403) continue;
        throw lastError;
      }

      const contentLength = Number(response.headers.get("content-length") || 0);
      if (contentLength && contentLength > MAX_FETCH_BYTES) {
        throw new Error("Картинка слишком большая.");
      }

      const blob = await response.blob();
      if (!blob.size) throw new Error("Пустая картинка.");
      if (blob.size > MAX_FETCH_BYTES) throw new Error("Картинка слишком большая.");

      const type = String(blob.type || "").toLowerCase();
      if (type === "image/svg+xml") throw new Error("SVG не подходит.");
      if (type && !type.startsWith("image/")) {
        throw new Error(`Сервер вернул ${type}, а не картинку.`);
      }
      return blob;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Не удалось скачать картинку.");
}

async function decodeBitmap(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(blob);
  }
}

function guessMime(url) {
  const path = String(url || "").split(/[?#]/)[0].toLowerCase();
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".avif")) return "image/avif";
  if (path.endsWith(".bmp")) return "image/bmp";
  if (path.endsWith(".tif") || path.endsWith(".tiff")) return "image/tiff";
  return "image/jpeg";
}

/**
 * Re-encode a bitmap for Web Share: mobile share targets should not receive a
 * 12 MB original. OffscreenCanvas keeps this inside the service worker.
 */
async function encodeShareImage(bitmap, options = {}) {
  if (typeof OffscreenCanvas !== "function") return null;

  const maxSide = Math.max(320, Math.min(4096, Number(options.maxSide) || 1600));
  const quality = Math.max(0.4, Math.min(0.95, Number(options.quality) || 0.82));
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return null;

    // JPEG has no alpha; paint white so transparent PNGs do not turn black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await Promise.race([
      canvas.convertToBlob({
        type: "image/jpeg",
        quality,
      }),
      // A stuck encoder must not block the share sheet; fall back to the
      // original image instead.
      new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (!blob || !blob.size) return null;

    return {
      mime: "image/jpeg",
      base64: await blobToBase64(blob),
      width,
      height,
      bytes: blob.size,
      filename: "readindelta.jpg",
    };
  } catch {
    return null;
  }
}

export async function pickAndPrepareImage(candidates, pageUrl, settings) {
  const list = Array.isArray(candidates) ? candidates : [];
  const minWidth = Math.max(1, Number(settings?.minImageWidth) || 400);
  const minHeight = Math.max(1, Number(settings?.minImageHeight) || 200);
  const seen = new Set();
  let lastError = null;

  for (const candidate of list) {
    const url = String(candidate?.url || "");
    if (!url || seen.has(url)) continue;
    seen.add(url);

    try {
      const blob = await fetchImageBlob(url, pageUrl);
      const bitmap = await decodeBitmap(blob);
      try {
        if (bitmap.width < minWidth || bitmap.height < minHeight) {
          lastError = new Error(
            `Картинка ${bitmap.width}×${bitmap.height} меньше ${minWidth}×${minHeight}.`,
          );
          continue;
        }
        const ratio = bitmap.width / bitmap.height;
        if (!settings?.allowAnyAspect && (ratio < 0.2 || ratio > 6)) {
          lastError = new Error("Слишком необычные пропорции картинки.");
          continue;
        }

        let image = {
          mime: blob.type || guessMime(url),
          base64: "",
          width: bitmap.width,
          height: bitmap.height,
          bytes: blob.size,
        };

        if (settings?.reencode) {
          const encoded = await encodeShareImage(bitmap, {
            maxSide: settings.maxSide,
            quality: settings.jpegQuality,
          });
          if (encoded) {
            image = encoded;
          } else {
            image.base64 = await blobToBase64(blob);
          }
        } else {
          image.base64 = await blobToBase64(blob);
        }

        return {
          image,
          thumb: url,
          originalUrl: url,
          source: candidate.source || "img",
        };
      } finally {
        if (typeof bitmap.close === "function") bitmap.close();
      }
    } catch (error) {
      lastError = error;
    }
  }

  return {
    image: null,
    thumb: null,
    originalUrl: null,
    error: lastError?.message || "Подходящей картинки не нашлось.",
  };
}
