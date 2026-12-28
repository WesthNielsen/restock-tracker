import { chromium } from "playwright";
import type { Notify } from "./discord.ts";

export const PRODUCT_URL = "https://semilac.dk/collections/el-fil-tilbehor/products/nail-drill-65w";
export const PRODUCT_HANDLE = "nail-drill-65w";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAvailability(scripts: string[]): boolean {
  const products: Record<string, unknown>[] = [];
  for (const script of scripts) {
    let data: unknown;
    try {
      data = JSON.parse(script);
    } catch {
      throw new Error("Semilac returned invalid structured product JSON");
    }
    if (isRecord(data) && data["@type"] === "Product" &&
      data.url === `https://semilac.dk/products/${PRODUCT_HANDLE}`) {
      products.push(data);
    }
  }
  if (products.length !== 1) {
    throw new Error("Semilac page must contain exactly one matching structured product");
  }
  const product = products[0]!;
  const offers: unknown[] = Array.isArray(product.offers) ? product.offers : [product.offers];
  if (offers.length === 0) throw new Error("Semilac product has no stock offers");
  const availability = offers.map((offer) => {
    if (!isRecord(offer) || offer["@type"] !== "Offer" || typeof offer.availability !== "string" ||
      !/^https?:\/\/schema\.org\/(InStock|OutOfStock)$/u.test(offer.availability)) {
      throw new Error("Semilac product has missing or unsupported stock availability");
    }
    return offer.availability.endsWith("/InStock");
  });
  return availability.some(Boolean);
}

export async function fetchAvailability(): Promise<boolean> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const response = await page.goto(PRODUCT_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (!response?.ok()) {
      throw new Error(`Semilac product page: HTTP ${response?.status() ?? "no response"}`);
    }
    await page.locator('script[type="application/ld+json"]').first().waitFor({
      state: "attached",
      timeout: 15_000,
    });
    return parseAvailability(await page.locator('script[type="application/ld+json"]').allTextContents());
  } finally {
    await browser.close();
  }
}

export interface StateStore {
  load: () => Promise<boolean | null>;
  save: (available: boolean) => Promise<void>;
}

export async function checkRestock(
  store: StateStore,
  notify: Notify,
  getAvailability: () => Promise<boolean> = fetchAvailability,
): Promise<void> {
  const previous = await store.load();
  const available = await getAvailability();
  console.log(`EL-Fil - 65W: ${available ? "in stock" : "sold out"}`);
  if (previous === null) console.log("Establishing initial stock baseline; no restock alert");
  if (previous === false && available) {
    await notify(`Semilac's **EL-Fil - 65W** is back in stock!\n<${PRODUCT_URL}>`);
    console.log("Restock alert sent");
  }
  // Save only after delivery, so a failed notification can be retried.
  if (previous !== available) await store.save(available);
}
