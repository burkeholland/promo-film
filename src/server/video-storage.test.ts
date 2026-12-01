import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAzureVideoStorage, VideoStorageError } from "@/server/video-storage";

const CONTAINER = "https://promo.blob.core.windows.net/cuts";
const KEY = "cuts/cut_test";

function tokenResponse() {
  return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), {
    headers: { "content-type": "application/json" },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Azure video storage timeouts", () => {
  beforeEach(() => {
    vi.stubEnv("IDENTITY_ENDPOINT", "http://identity.invalid/token");
    vi.stubEnv("IDENTITY_HEADER", "header");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("keeps streaming a body that takes longer than the header timeout", async () => {
    const chunks = 6;
    let blobSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input).startsWith("http://identity.invalid")) return tokenResponse();
        blobSignal = init?.signal ?? undefined;
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await sleep(30);
            if (blobSignal?.aborted) {
              controller.error(new DOMException("aborted", "AbortError"));
              return;
            }
            if (sent === chunks) return controller.close();
            controller.enqueue(new Uint8Array([sent++]));
          },
        });
        return new Response(body, { status: 200 });
      }),
    );
    const storage = createAzureVideoStorage(CONTAINER, { headerTimeoutMs: 50 });
    const stream = await storage.stream(KEY);
    // Six chunks 30 ms apart take about 180 ms, well past the 50 ms header timeout.
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    expect([...bytes]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(blobSignal?.aborted).toBe(false);
  });

  it("still fails when response headers are slower than the timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input).startsWith("http://identity.invalid")) return tokenResponse();
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      }),
    );
    const storage = createAzureVideoStorage(CONTAINER, { headerTimeoutMs: 50 });
    const started = Date.now();
    await expect(storage.stream(KEY)).rejects.toBeInstanceOf(VideoStorageError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
