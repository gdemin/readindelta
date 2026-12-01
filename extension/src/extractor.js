/**
 * Self-contained page extractor.
 *
 * This function is serialized by chrome.scripting.executeScript(), so it must
 * not reference any module-level bindings.
 */
export function extractPage(maxSnippetLength = 220, stripTracking = true) {
  const MAX_SNIPPET = Math.max(80, Math.min(1000, Number(maxSnippetLength) || 220));
  const TRACKING_PARAMS = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "utm_name",
    "fbclid",
    "gclid",
    "yclid",
    "mc_cid",
    "mc_eid",
    "igshid",
    "ref_src",
    "ref_url",
  ];

  const decodeEntities = (value) => {
    let text = String(value || "");
    for (let pass = 0; pass < 3; pass += 1) {
      if (!text.includes("&")) break;
      const template = document.createElement("template");
      template.innerHTML = text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const decoded = template.content?.textContent || "";
      if (decoded === text) break;
      text = decoded;
    }
    return text;
  };

  const normalizeWhitespace = (value) =>
    String(value || "")
      .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ")
      .replace(/[\u200b\u200c\u200d\u2060\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const norm = (value) => normalizeWhitespace(decodeEntities(value));

  const absolute = (value) => {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      return new URL(raw, document.baseURI).href;
    } catch {
      return "";
    }
  };

  const meta = (...selectors) => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      const value =
        element?.getAttribute("content") || element?.getAttribute("value");
      const cleaned = norm(value);
      if (cleaned) return cleaned;
    }
    return "";
  };

  const cleanPageUrl = (value) => {
    try {
      const url = new URL(value || location.href, location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return location.href;
      }
      if (stripTracking) {
        for (const key of Array.from(url.searchParams.keys())) {
          if (
            TRACKING_PARAMS.includes(key) ||
            key.startsWith("utm_") ||
            key.startsWith("mc_")
          ) {
            url.searchParams.delete(key);
          }
        }
      }
      url.hash = "";
      return url.href;
    } catch {
      return location.href;
    }
  };

  const siteName =
    meta('meta[property="og:site_name"]', 'meta[name="og:site_name"]') ||
    location.hostname.replace(/^www\./, "");

  const stripSiteSuffix = (title) => {
    if (!title || !siteName) return title;
    const escaped = siteName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const cleaned = title
      .replace(new RegExp(`\\s*[|\\-–—:·]\\s*${escaped}\\s*$`, "i"), "")
      .trim();
    return cleaned || title;
  };

  const firstHeading = () => {
    const headings = Array.from(document.querySelectorAll("h1"));
    for (const heading of headings) {
      if (heading.closest("nav, header, footer, aside")) continue;
      const text = norm(heading.innerText);
      if (text.length >= 4) return text;
    }
    return "";
  };

  const rawTitle =
    meta(
      'meta[property="og:title"]',
      'meta[name="og:title"]',
      'meta[name="twitter:title"]',
      'meta[property="twitter:title"]',
    ) ||
    firstHeading() ||
    norm(document.title);

  const title = stripSiteSuffix(rawTitle).slice(0, 300);

  const description = meta(
    'meta[property="og:description"]',
    'meta[name="og:description"]',
    'meta[name="twitter:description"]',
    'meta[property="twitter:description"]',
    'meta[name="description"]',
  );

  const badContainer =
    "nav, footer, aside, header, form, [aria-hidden='true'], [role='navigation'], [role='banner'], [role='contentinfo'], .cookie, .cookies, .newsletter, .subscribe, .advert, .ad, .promo, .sidebar, .comments, #comments";
  const boilerplate =
    /(cookie|subscribe|newsletter|sign in|log in|advertisement|all rights reserved|share this|follow us|enable javascript)/i;

  const paragraphsFrom = (selector) => {
    const nodes = Array.from(document.querySelectorAll(selector)).slice(0, 250);
    const result = [];
    for (const node of nodes) {
      if (node.closest(badContainer)) continue;
      const text = norm(node.innerText);
      if (text.length >= 80 && !boilerplate.test(text)) result.push(text);
    }
    return result;
  };

  let paragraphs = paragraphsFrom(
    "article p, main p, [role='main'] p, .post-content p, .entry-content p, .article-content p, .article-body p, .story-body p, .article-entry p, .article-formatted-body p, .tm-article-presenter__content p, .material-content p, .content p",
  );
  if (!paragraphs.length) paragraphs = paragraphsFrom("p");

  let snippet = "";
  if (paragraphs.length) {
    const parts = [];
    let length = 0;
    for (const paragraph of paragraphs) {
      if (length >= MAX_SNIPPET) break;
      parts.push(paragraph);
      length += paragraph.length + 1;
    }
    snippet = parts.join(" ");
  }
  if (!snippet) snippet = description;
  snippet = norm(snippet);

  if (snippet.length > MAX_SNIPPET) {
    let cut = snippet.slice(0, MAX_SNIPPET);
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > MAX_SNIPPET * 0.6) cut = cut.slice(0, lastSpace);
    snippet = cut.replace(/[.,;:!?–—-]+$/, "").trim() + "…";
  }

  const pickSrcset = (srcset) => {
    if (!srcset) return "";
    let best = "";
    let bestScore = -1;
    for (const part of String(srcset).split(",")) {
      const bits = part.trim().split(/\s+/);
      if (!bits[0]) continue;
      const descriptor = bits[1] || "1x";
      let score = 1;
      if (descriptor.endsWith("w")) {
        score = parseInt(descriptor, 10) || 1;
      } else if (descriptor.endsWith("x")) {
        score = (parseFloat(descriptor) || 1) * 1000;
      }
      if (score > bestScore) {
        bestScore = score;
        best = bits[0];
      }
    }
    return best;
  };

  const seen = new Set();
  const candidates = [];
  const addCandidate = (rawUrl, source, extra = {}) => {
    const url = absolute(rawUrl);
    if (!url || seen.has(url)) return;
    if (/^data:image\/svg/i.test(url)) return;
    if (url.startsWith("blob:")) return;
    seen.add(url);
    candidates.push({ url, source, ...extra });
  };

  const ogImage =
    meta('meta[property="og:image"]', 'meta[name="og:image"]') ||
    meta('meta[property="og:image:url"]', 'meta[name="og:image:url"]');
  const ogSecure = meta(
    'meta[property="og:image:secure_url"]',
    'meta[name="og:image:secure_url"]',
  );
  const ogWidth =
    parseInt(meta('meta[property="og:image:width"]'), 10) || 0;
  const ogHeight =
    parseInt(meta('meta[property="og:image:height"]'), 10) || 0;

  const articleImages = [];
  const otherImages = [];
  const elements = Array.from(document.images || []);
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index];
    const rect = element.getBoundingClientRect();
    const naturalWidth = element.naturalWidth || 0;
    const naturalHeight = element.naturalHeight || 0;
    const attrWidth = parseInt(element.getAttribute("width"), 10) || 0;
    const attrHeight = parseInt(element.getAttribute("height"), 10) || 0;
    const width = Math.max(
      naturalWidth,
      attrWidth,
      Math.round(rect.width) || 0,
    );
    const height = Math.max(
      naturalHeight,
      attrHeight,
      Math.round(rect.height) || 0,
    );

    if (width && height && (width < 200 || height < 100)) continue;

    const hint = norm(
      `${element.getAttribute("class") || ""} ${element.id || ""} ${
        element.getAttribute("alt") || ""
      } ${element.getAttribute("role") || ""}`,
    ).toLowerCase();
    if (
      /(logo|sprite|spacer|pixel|tracker|avatar|icon|emoji|qr|badge|button|payment|banner|advert|promo|sponsored)/.test(
        hint,
      )
    ) {
      continue;
    }
    if (element.closest(badContainer)) continue;

    const srcset = element.getAttribute("data-srcset") || element.getAttribute("srcset");
    const currentSrc = element.currentSrc || "";
    const loadedSrc =
      element.complete && element.naturalWidth > 0 ? element.src : "";
    const lazySrc =
      element.getAttribute("data-src") ||
      element.getAttribute("data-original") ||
      element.getAttribute("data-lazy-src") ||
      element.getAttribute("data-url") ||
      "";
    const isPlaceholder =
      element.complete &&
      element.naturalWidth > 0 &&
      element.naturalWidth <= 2 &&
      element.naturalHeight <= 2;
    const rawUrl =
      (!isPlaceholder && (currentSrc || loadedSrc)) ||
      pickSrcset(srcset) ||
      lazySrc ||
      element.src ||
      currentSrc;

    const inArticle = Boolean(
      element.closest(
        "article, main, [role='main'], .post-content, .entry-content, .article-content, .article-body, .story-body, .article-image, .article-image-container, .article-feature-item, .article-entry, .article-formatted-body, .tm-article-presenter__content, .material-content",
      ),
    );
    const candidate = {
      url: absolute(rawUrl),
      source: inArticle ? "article" : "img",
      width,
      height,
      inArticle,
      order: index,
    };
    if (!candidate.url) continue;

    (inArticle ? articleImages : otherImages).push(candidate);
  }

  for (const candidate of articleImages.slice(0, 20)) addCandidate(candidate.url, candidate.source, candidate);
  for (const candidate of otherImages.slice(0, 20)) addCandidate(candidate.url, candidate.source, candidate);

  // Metadata images are a fallback: sites such as RBC and Habr generate a
  // title card for og:image, while the real article photo is in the body.
  addCandidate(ogSecure || ogImage, "og", {
    width: ogWidth,
    height: ogHeight,
  });
  addCandidate(
    meta('meta[name="twitter:image"]', 'meta[property="twitter:image"]'),
    "twitter",
  );
  const imageSrc = document.querySelector('link[rel="image_src"]');
  if (imageSrc?.href) addCandidate(imageSrc.href, "link");

  const canonical =
    document.querySelector('link[rel="canonical"]')?.href || location.href;

  return {
    url: cleanPageUrl(canonical),
    pageUrl: location.href,
    title: title || siteName || location.hostname,
    snippet: snippet.slice(0, 1000),
    siteName,
    candidates: candidates.slice(0, 40),
  };
}
