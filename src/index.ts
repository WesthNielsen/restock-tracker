import { createNotifier, readWebhook } from "./discord.ts";
import { checkRestock } from "./monitor.ts";
import { isScheduleDue } from "./schedule.ts";
import { createStore, readStoreConfig } from "./store.ts";

try {
  if (!isScheduleDue(process.env.RESTOCK_SCHEDULE, new Date())) {
    console.log("Restock tracker: skipping the cron that does not match 10:00 Copenhagen time");
  } else {
    await checkRestock(createStore(readStoreConfig()), createNotifier(readWebhook()));
  }
} catch (error) {
  console.error("Restock tracker failed:", error instanceof Error ? error.message : "Unexpected failure");
  process.exitCode = 1;
}
