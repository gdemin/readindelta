import test from "node:test";
import assert from "node:assert/strict";

import { buildShareText } from "../src/share.js";
import { normalizeDelivery, resolveDelivery } from "../src/settings.js";

test("buildShareText joins non-empty parts with blank lines", () => {
  assert.equal(
    buildShareText({
      title: " Заголовок ",
      snippet: "Сниппет",
      url: "https://example.com/a",
    }),
    "Заголовок\n\nСниппет\n\nhttps://example.com/a",
  );
  assert.equal(
    buildShareText({ title: "Заголовок", snippet: "  ", url: "" }),
    "Заголовок",
  );
  assert.equal(buildShareText({}), "");
});

test("normalizeDelivery falls back to auto", () => {
  assert.equal(normalizeDelivery("share"), "share");
  assert.equal(normalizeDelivery("helper"), "helper");
  assert.equal(normalizeDelivery("nonsense"), "auto");
  assert.equal(normalizeDelivery(undefined), "auto");
});

test("auto uses share on Android and the helper elsewhere", () => {
  assert.equal(
    resolveDelivery({ delivery: "auto", transport: "native" }, "android"),
    "share",
  );
  assert.equal(
    resolveDelivery({ delivery: "auto", transport: "native" }, "linux"),
    "native",
  );
  assert.equal(
    resolveDelivery({ delivery: "auto", transport: "http" }, "linux"),
    "http",
  );
  assert.equal(
    resolveDelivery({ delivery: "auto", transport: "http" }, "android"),
    "share",
  );
});

test("explicit helper and share modes win over the platform", () => {
  assert.equal(
    resolveDelivery({ delivery: "helper", transport: "http" }, "android"),
    "http",
  );
  assert.equal(
    resolveDelivery({ delivery: "share", transport: "native" }, "linux"),
    "share",
  );
});
