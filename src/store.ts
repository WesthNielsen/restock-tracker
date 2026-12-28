import { request } from "./http.ts";
import type { Fetch } from "./http.ts";
import { isRecord, PRODUCT_HANDLE } from "./monitor.ts";
import type { StateStore } from "./monitor.ts";

const STATE_BRANCH = "restock-state";
const STATE_PATH = ".restock-state/stock.json";

export interface StoreConfig {
  repository: string;
  token: string;
  baseSha: string;
}

export function readStoreConfig(env: NodeJS.ProcessEnv = process.env): StoreConfig {
  const repository = env.GITHUB_REPOSITORY?.trim() ?? "";
  const token = env.RESTOCK_GITHUB_TOKEN?.trim() ?? "";
  const baseSha = env.RESTOCK_BASE_SHA?.trim() ?? "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository) ||
    !token || !/^[a-f0-9]{40}$/iu.test(baseSha)) {
    throw new Error("Set GITHUB_REPOSITORY, RESTOCK_GITHUB_TOKEN, and RESTOCK_BASE_SHA");
  }
  return { repository, token, baseSha };
}

export function createStore(config: StoreConfig, fetcher: Fetch = globalThis.fetch): StateStore {
  const apiUrl = `https://api.github.com/repos/${config.repository}`;
  const fileUrl = `${apiUrl}/contents/${STATE_PATH}`;
  let branchExists = false;
  let fileSha: string | undefined;
  let loaded = false;

  async function send(path: string, method: string, body?: object, acceptedStatuses?: number[]) {
    return request(path, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${config.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, "GitHub state", {
      fetch: fetcher,
      retry: method === "GET",
      ...(acceptedStatuses ? { acceptedStatuses } : {}),
    });
  }

  return {
    async load() {
      const branch = await send(`${apiUrl}/git/ref/heads/${STATE_BRANCH}`, "GET", undefined, [404]);
      branchExists = branch.status !== 404;
      fileSha = undefined;
      loaded = true;
      if (!branchExists) return null;
      const response = await send(`${fileUrl}?ref=${STATE_BRANCH}`, "GET", undefined, [404]);
      if (response.status === 404) return null;
      let file: unknown;
      let state: unknown;
      try {
        file = JSON.parse(response.body);
        if (!isRecord(file) || typeof file.sha !== "string" || typeof file.content !== "string" ||
          file.encoding !== "base64") throw new Error("Invalid file");
        state = JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
      } catch {
        throw new Error("GitHub returned invalid restock state data");
      }
      if (!isRecord(state) || state.version !== 1 || state.product !== PRODUCT_HANDLE ||
        typeof state.available !== "boolean") {
        throw new Error("Stored restock state is invalid; refusing to overwrite it");
      }
      fileSha = file.sha;
      return state.available;
    },
    async save(available) {
      if (!loaded) throw new Error("Load restock state before saving");
      if (!branchExists) {
        await send(`${apiUrl}/git/refs`, "POST", {
          ref: `refs/heads/${STATE_BRANCH}`,
          sha: config.baseSha,
        });
        branchExists = true;
      }
      const state = { version: 1, product: PRODUCT_HANDLE, available };
      await send(fileUrl, "PUT", {
        message: `Update EL-Fil - 65W stock: ${available ? "available" : "sold out"}`,
        branch: STATE_BRANCH,
        content: Buffer.from(`${JSON.stringify(state, null, 2)}\n`).toString("base64"),
        ...(fileSha ? { sha: fileSha } : {}),
      });
    },
  };
}
