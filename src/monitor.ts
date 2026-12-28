import { request } from "./http.ts";
import type { Fetch } from "./http.ts";
import type { Notify } from "./discord.ts";

export const PRODUCT_URL = "https://semilac.dk/collections/el-fil-tilbehor/products/nail-drill-65w";
export const PRODUCT_API_URL = "https://semilac.dk/products/nail-drill-65w.js";
export const PRODUCT_HANDLE = "nail-drill-65w";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAvailability(body: string): boolean {
  let product: unknown;
  try {
    product = JSON.parse(body);
  } catch {
    throw new Error("Semilac returned invalid product JSON");
  }
  if (!isRecord(product) || product.handle !== PRODUCT_HANDLE ||
    typeof product.available !== "boolean" ||
    !Array.isArray(product.variants) || product.variants.length === 0 ||
    !product.variants.every((variant: unknown) => isRecord(variant) && typeof variant.available === "boolean")) {
    throw new Error("Semilac product format changed or returned the wrong product");
  }
  if (product.available !== product.variants.some((variant: Record<string, unknown>) => variant.available === true)) {
    throw new Error("Semilac returned inconsistent product availability");
  }
  return product.available;
}

export async function fetchAvailability(fetcher: Fetch = globalThis.fetch): Promise<boolean> {
  const response = await request(PRODUCT_API_URL, {
    headers: { Accept: "application/json", "Cache-Control": "no-cache" },
  }, "Semilac", { fetch: fetcher });
  return parseAvailability(response.body);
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
