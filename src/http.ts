export type Fetch = typeof globalThis.fetch;
export type Sleep = (milliseconds: number) => Promise<void>;
export const sleep: Sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export function retryDelay(value: string | null, attempt: number): number {
  const seconds = value === null ? NaN : Number(value);
  const requested = Number.isFinite(seconds)
    ? seconds * 1000
    : value === null ? NaN : Date.parse(value) - Date.now();
  return Math.min(120_000, Math.max(1000, Number.isFinite(requested) ? requested : 1000 * 2 ** attempt));
}

export async function request(
  url: string,
  init: RequestInit,
  label: string,
  options: {
    fetch?: Fetch;
    sleep?: Sleep;
    retry?: boolean;
    acceptedStatuses?: number[];
  } = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const pause = options.sleep ?? sleep;
  const attempts = options.retry === false ? 1 : 3;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response: Response;
    let body: string;
    try {
      response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 1024 * 1024) throw new Error("Response exceeds 1 MiB");
          chunks.push(chunk);
        }
      }
      body = Buffer.concat(chunks).toString("utf8");
    } catch {
      if (attempt + 1 < attempts) {
        await pause(retryDelay(null, attempt));
        continue;
      }
      // Fetch errors may contain credentials from webhook URLs.
      throw new Error(`${label}: request failed, timed out, or exceeded the 1 MiB limit`);
    }
    if (response.ok || options.acceptedStatuses?.includes(response.status)) {
      return { status: response.status, headers: response.headers, body };
    }
    if ((response.status === 429 || response.status >= 500) && attempt + 1 < attempts) {
      await pause(retryDelay(response.headers.get("retry-after"), attempt));
      continue;
    }
    throw new Error(`${label}: HTTP ${response.status}`);
  }
  throw new Error(`${label}: retries exhausted`);
}
