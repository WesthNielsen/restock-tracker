import assert from "node:assert/strict";
import { test } from "node:test";
import { createNotifier, readWebhook } from "../src/discord.ts";
import { request, retryDelay } from "../src/http.ts";
import type { Fetch } from "../src/http.ts";
import { checkRestock, parseAvailability, PRODUCT_HANDLE } from "../src/monitor.ts";
import { isScheduleDue } from "../src/schedule.ts";
import { createStore } from "../src/store.ts";

function product(available: boolean, variants = [available]): string {
  return JSON.stringify({
    "@type": "Product",
    url: `https://semilac.dk/products/${PRODUCT_HANDLE}`,
    offers: variants.map((value) => ({
      "@type": "Offer",
      availability: `http://schema.org/${value ? "InStock" : "OutOfStock"}`,
    })),
  });
}

test("selects the 10:00 Copenhagen cron in winter, summer, and on DST transition days", () => {
  for (const [date, due] of [
    ["2026-01-10T09:00:00Z", "0 9 * * *"],
    ["2026-07-12T08:00:00Z", "0 8 * * *"],
    ["2026-03-28T09:00:00Z", "0 9 * * *"],
    ["2026-03-29T08:00:00Z", "0 8 * * *"],
    ["2026-10-24T08:00:00Z", "0 8 * * *"],
    ["2026-10-25T09:00:00Z", "0 9 * * *"],
    ["2026-07-12T11:40:00Z", "0 8 * * *"],
    ["2026-01-10T12:40:00Z", "0 9 * * *"],
  ]) {
    for (const cron of ["0 8 * * *", "0 9 * * *"]) {
      assert.equal(isScheduleDue(cron, new Date(date!)), cron === due, `${date}: ${cron}`);
    }
  }
  assert.equal(isScheduleDue(undefined, new Date()), true);
  assert.throws(() => isScheduleDue("0 10 * * *", new Date()), /Unsupported/u);
});

test("reads structured stock offers for the exact product, ignoring unrelated page data", () => {
  assert.equal(parseAvailability([product(false)]), false);
  assert.equal(parseAvailability([product(true, [false, true])]), true);
  assert.equal(parseAvailability([JSON.stringify({ "@type": "FAQPage" }), product(true)]), true);
  const singleOffer = {
    "@type": "Product",
    url: `https://semilac.dk/products/${PRODUCT_HANDLE}`,
    offers: { "@type": "Offer", availability: "https://schema.org/InStock" },
  };
  assert.equal(parseAvailability([JSON.stringify(singleOffer)]), true);
});

test("rejects verification pages, wrong products, missing offers, and unknown stock values", () => {
  const base = { "@type": "Product", url: `https://semilac.dk/products/${PRODUCT_HANDLE}` };
  for (const scripts of [
    [],
    ["<html>Verifying your connection...</html>"],
    [JSON.stringify({ ...base, url: "https://semilac.dk/products/other", offers: [] })],
    [product(false, [])],
    [JSON.stringify(base)],
    [JSON.stringify({ ...base, offers: [null] })],
    [JSON.stringify({ ...base, offers: { "@type": "Offer", availability: "https://schema.org/PreOrder" } })],
    [JSON.stringify({ ...base, offers: { "@type": "Offer", availability: "InStock" } })],
    [product(false), product(true)],
  ]) {
    assert.throws(() => parseAvailability(scripts), /invalid|matching|offers|unsupported/u);
  }
});

test("alerts only on observed sold-out to available transitions and persists only changes", async () => {
  let state: boolean | null = null;
  const messages: string[] = [];
  const saves: boolean[] = [];
  const store = {
    load: async () => state,
    save: async (available: boolean) => { saves.push(available); state = available; },
  };
  for (const available of [true, true, false, false, true, true, false, true]) {
    await checkRestock(store, async (message) => { messages.push(message); }, async () => available);
  }
  assert.equal(messages.length, 2);
  assert.match(messages[0]!, /back in stock/u);
  assert.match(messages[0]!, /https:\/\/semilac.dk\/collections\/el-fil-tilbehor\/products\/nail-drill-65w/u);
  assert.deepEqual(saves, [true, false, true, false, true]);
});

test("does not overwrite state when fetching or delivery fails, and retries the restock later", async () => {
  let state = false;
  let saves = 0;
  const store = {
    load: async () => state,
    save: async (available: boolean) => { state = available; saves++; },
  };
  await assert.rejects(checkRestock(store, async () => {}, async () => { throw new Error("fetch failed"); }), /fetch failed/u);
  await assert.rejects(checkRestock(store, async () => { throw new Error("delivery failed"); }, async () => true), /delivery failed/u);
  assert.equal(saves, 0);
  await checkRestock(store, async () => {}, async () => true);
  assert.equal(saves, 1);
  assert.equal(state, true);
});

const config = { repository: "owner/repo", token: "test-token", baseSha: "a".repeat(40) };

test("creates persistent state on a dedicated branch for the first observation", async () => {
  const calls: { url: string; method: string; body: Record<string, unknown> | undefined }[] = [];
  const fetcher: Fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response("{}", { status: calls.length === 1 ? 404 : 201 });
  };
  const store = createStore(config, fetcher);
  assert.equal(await store.load(), null);
  await store.save(false);
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "PUT"]);
  assert.deepEqual(calls[1]?.body, { ref: "refs/heads/restock-state", sha: config.baseSha });
  assert.equal(calls[2]?.body?.branch, "restock-state");
  const content = calls[2]?.body?.content;
  assert.equal(typeof content, "string");
  assert.deepEqual(JSON.parse(Buffer.from(String(content), "base64").toString("utf8")),
    { version: 1, product: PRODUCT_HANDLE, available: false });
});

function fileResponse(state: unknown): string {
  return JSON.stringify({
    sha: "b".repeat(40),
    encoding: "base64",
    content: Buffer.from(JSON.stringify(state)).toString("base64"),
  });
}

test("loads existing state and includes its file SHA when updating", async () => {
  let calls = 0;
  let saved: Record<string, unknown> | undefined;
  const fetcher: Fetch = async (input, init) => {
    calls++;
    if (calls === 1) return new Response("{}");
    if (calls === 2) {
      assert.match(String(input), /\?ref=restock-state$/u);
      return new Response(fileResponse({ version: 1, product: PRODUCT_HANDLE, available: false }));
    }
    saved = JSON.parse(String(init?.body));
    return new Response("{}", { status: 200 });
  };
  const store = createStore(config, fetcher);
  assert.equal(await store.load(), false);
  await store.save(true);
  assert.equal(saved?.sha, "b".repeat(40));
  assert.equal(calls, 3);
});

test("rejects corrupt state and API failures instead of treating them as a missing baseline", async () => {
  for (const invalid of [{}, { version: 1, product: "wrong", available: false },
    { version: 1, product: PRODUCT_HANDLE, available: "false" }]) {
    let calls = 0;
    const fetcher: Fetch = async () => new Response(++calls === 1 ? "{}" : fileResponse(invalid));
    await assert.rejects(createStore(config, fetcher).load(), /invalid/u);
  }
  const forbidden: Fetch = async () => new Response("{}", { status: 403 });
  await assert.rejects(createStore(config, forbidden).load(), /HTTP 403/u);
});

test("state persistence failure is surfaced after delivery", async () => {
  let delivered = false;
  await assert.rejects(checkRestock({
    load: async () => false,
    save: async () => { throw new Error("write failed"); },
  }, async () => { delivered = true; }, async () => true), /write failed/u);
  assert.equal(delivered, true);
});

test("validates Discord configuration and waits for delivery with mentions disabled", async () => {
  for (const url of ["", "http://discord.com/api/webhooks/123/token", "https://example.com/api/webhooks/123/token"]) {
    assert.throws(() => readWebhook({ DISCORD_WEBHOOK_URL: url }), /DISCORD_WEBHOOK_URL/u);
  }
  const webhook = "https://discord.com/api/webhooks/123/test-token";
  assert.equal(readWebhook({ DISCORD_WEBHOOK_URL: webhook }), webhook);
  let attempts = 0;
  const pauses: number[] = [];
  const fetcher: Fetch = async (input, init) => {
    assert.equal(new URL(String(input)).searchParams.get("wait"), "true");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      content: "Restocked!", allowed_mentions: { parse: [] }, flags: 4,
    });
    attempts++;
    return new Response("{}", { status: attempts === 1 ? 429 : 200, headers: { "retry-after": "2" } });
  };
  await createNotifier(webhook, fetcher, async (delay) => { pauses.push(delay); })("Restocked!");
  assert.equal(attempts, 2);
  assert.deepEqual(pauses, [2000]);
  await assert.rejects(createNotifier(webhook, async () => new Response("{}", { status: 401 }))("Restocked!"), /HTTP 401/u);
});

test("HTTP requests retry transient failures, fail permanent errors, and redact network errors", async () => {
  assert.equal(retryDelay("60", 0), 60_000);
  assert.equal(retryDelay("3600", 0), 120_000);
  let calls = 0;
  const fetcher: Fetch = async () => new Response("{}", { status: ++calls === 1 ? 503 : 200 });
  await request("https://example.com", {}, "Test", { fetch: fetcher, sleep: async () => {} });
  assert.equal(calls, 2);
  const failed: Fetch = async () => { throw new Error("secret-webhook-token"); };
  await assert.rejects(request("https://example.com", {}, "Discord", { fetch: failed, retry: false }),
    (error: Error) => error.message.includes("Discord: request failed") && !error.message.includes("secret"));
});
