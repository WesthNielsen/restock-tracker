import { fetchAvailability, PRODUCT_URL } from "./monitor.ts";

try {
  console.log(`EL-Fil - 65W: ${await fetchAvailability() ? "in stock" : "sold out"}\n${PRODUCT_URL}`);
} catch (error) {
  console.error("Stock check failed:", error instanceof Error ? error.message : "Unexpected failure");
  process.exitCode = 1;
}
