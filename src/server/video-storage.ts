import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { env } from "@/server/env";

export const VIDEO_CHUNK_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;

export interface VideoRange {
  start: number;
  end: number;
}

export interface VideoStorage {
  putChunk(key: string, index: number, bytes: Uint8Array): Promise<void>;
  complete(key: string, chunkCount: number, size: number, mime?: string): Promise<void>;
  clearParts(key: string): Promise<void>;
  discard(key: string): Promise<void>;
  stream(key: string, range?: VideoRange): Promise<ReadableStream<Uint8Array>>;
}

export class VideoStorageError extends Error {
  constructor(message = "Video storage is unavailable") {
    super(message);
  }
}

const keyPattern = /^(cuts|assets)\/([a-z0-9_-]+)$/i;

function parseKey(key: string): { kind: "cuts" | "assets"; id: string } {
  const match = keyPattern.exec(key);
  if (!match) throw new VideoStorageError("Invalid video storage key");
  return { kind: match[1].toLowerCase() as "cuts" | "assets", id: match[2] };
}

function diskPaths(root: string, key: string) {
  const { kind, id } = parseKey(key);
  const name = kind === "cuts" ? id : `assets-${id}`;
  return {
    blob: path.join(root, "blobs", name),
    parts: path.join(root, "parts", name),
  };
}

export function createDiskVideoStorage(root: string): VideoStorage {
  const base = path.resolve(root);
  return {
    async putChunk(key, index, bytes) {
      if (!Number.isInteger(index) || index < 0 || index > 50 || !bytes.byteLength) {
        throw new VideoStorageError("Invalid upload chunk");
      }
      const { parts } = diskPaths(base, key);
      await mkdir(parts, { recursive: true });
      const temporary = path.join(parts, `${index}.${randomUUID()}.part`);
      const destination = path.join(parts, `${index}.part`);
      await import("node:fs/promises").then(({ writeFile }) => writeFile(temporary, bytes));
      await rename(temporary, destination);
    },
    async complete(key, chunkCount, size) {
      const { blob, parts } = diskPaths(base, key);
      try {
        if ((await stat(blob)).size === size) return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await mkdir(path.dirname(blob), { recursive: true });
      const temporary = `${blob}.${randomUUID()}.uploading`;
      const output = await open(temporary, "wx");
      let written = 0;
      let complete = false;
      try {
        for (let index = 0; index < chunkCount; index++) {
          let chunk: Buffer;
          try {
            chunk = await readFile(path.join(parts, `${index}.part`));
          } catch {
            throw new VideoStorageError("Video upload is incomplete");
          }
          if (written + chunk.byteLength > size) {
            throw new VideoStorageError("Video upload size does not match");
          }
          await output.write(chunk, 0, chunk.byteLength, written);
          written += chunk.byteLength;
        }
        if (written !== size) throw new VideoStorageError("Video upload size does not match");
        await output.sync();
        complete = true;
      } finally {
        await output.close();
        if (!complete) await rm(temporary, { force: true });
      }
      await rename(temporary, blob);
    },
    async clearParts(key) {
      await rm(diskPaths(base, key).parts, { recursive: true, force: true });
    },
    async discard(key) {
      const paths = diskPaths(base, key);
      await rm(paths.blob, { force: true });
      await rm(paths.parts, { recursive: true, force: true });
    },
    async stream(key, range) {
      const stream = createReadStream(diskPaths(base, key).blob, range);
      return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    },
  };
}

interface ManagedIdentityToken {
  access_token: string;
  expires_on?: string | number;
  expires_in?: string | number;
}

export function createAzureVideoStorage(
  containerUrl: string,
  options: { headerTimeoutMs?: number } = {},
): VideoStorage {
  const headerTimeoutMs = options.headerTimeoutMs ?? 60_000;
  let base: URL;
  try {
    base = new URL(containerUrl);
  } catch {
    throw new VideoStorageError("Video storage is not configured");
  }
  if (
    base.protocol !== "https:" ||
    !/\.(?:blob\.core\.windows\.net|blob\.core\.usgovcloudapi\.net|blob\.core\.chinacloudapi\.cn|blob\.core\.cloudapi\.de)$/i.test(
      base.hostname,
    ) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname === "/"
  ) {
    throw new VideoStorageError("Video storage is not configured");
  }
  base.pathname = base.pathname.replace(/\/+$/, "");

  let token: string | null = null;
  let expiresAt = 0;
  let tokenRequest: Promise<string> | null = null;

  async function managedIdentityToken() {
    if (token && expiresAt - Date.now() > 60_000) return token;
    if (tokenRequest) return tokenRequest;
    tokenRequest = (async () => {
      const endpoint =
        process.env.IDENTITY_ENDPOINT ?? "http://169.254.169.254/metadata/identity/oauth2/token";
      const url = new URL(endpoint);
      url.searchParams.set("resource", "https://storage.azure.com/");
      url.searchParams.set(
        "api-version",
        process.env.IDENTITY_ENDPOINT ? "2019-08-01" : "2018-02-01",
      );
      if (process.env.AZURE_CLIENT_ID) {
        url.searchParams.set("client_id", process.env.AZURE_CLIENT_ID);
      }
      const headers = new Headers();
      if (process.env.IDENTITY_ENDPOINT) {
        if (!process.env.IDENTITY_HEADER) throw new VideoStorageError("Managed identity unavailable");
        headers.set("X-IDENTITY-HEADER", process.env.IDENTITY_HEADER);
      } else {
        headers.set("Metadata", "true");
      }
      let response: Response;
      try {
        response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
      } catch {
        throw new VideoStorageError("Managed identity unavailable");
      }
      if (!response.ok) throw new VideoStorageError("Managed identity unavailable");
      const result = (await response.json()) as ManagedIdentityToken;
      if (!result.access_token) throw new VideoStorageError("Managed identity unavailable");
      token = result.access_token;
      expiresAt =
        Number(result.expires_on ?? 0) * 1000 ||
        Date.now() + Number(result.expires_in ?? 300) * 1000;
      return token;
    })().finally(() => {
      tokenRequest = null;
    });
    return tokenRequest;
  }

  function blobUrl(key: string, query?: Record<string, string>) {
    const url = new URL(base);
    url.pathname = `${base.pathname}/${key}`;
    if (query) for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url;
  }

  async function request(
    method: string,
    key: string,
    query?: Record<string, string>,
    body?: BodyInit,
    extra?: Record<string, string>,
  ) {
    parseKey(key);
    const authorization = `Bearer ${await managedIdentityToken().catch(() => {
      throw new VideoStorageError();
    })}`;
    // The timer covers only the wait for response headers. It is cleared before the body is read,
    // so a long recording can stream for as long as the viewer keeps watching.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), headerTimeoutMs);
    try {
      return await fetch(blobUrl(key, query), {
        method,
        headers: {
          Authorization: authorization,
          "x-ms-date": new Date().toUTCString(),
          "x-ms-version": "2023-11-03",
          ...(extra ?? {}),
        },
        body,
        signal: controller.signal,
      });
    } catch {
      throw new VideoStorageError();
    } finally {
      clearTimeout(timer);
    }
  }

  const blockId = (index: number) =>
    Buffer.from(`promo-${String(index).padStart(6, "0")}`).toString("base64");

  return {
    async putChunk(key, index, bytes) {
      const response = await request(
        "PUT",
        key,
        { comp: "block", blockid: blockId(index) },
        Buffer.from(bytes),
        {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(bytes.byteLength),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new VideoStorageError();
      }
    },
    async complete(key, chunkCount, size, mime = "video/mp4") {
      const head = await request("HEAD", key);
      if (head.ok && Number(head.headers.get("content-length")) === size) {
        await head.body?.cancel();
        return;
      }
      await head.body?.cancel();
      if (!head.ok && head.status !== 404) throw new VideoStorageError();
      const blocks = Array.from(
        { length: chunkCount },
        (_, index) => `<Latest>${blockId(index)}</Latest>`,
      ).join("");
      const commit = await request(
        "PUT",
        key,
        { comp: "blocklist" },
        `<BlockList>${blocks}</BlockList>`,
        {
          "Content-Type": "application/xml",
          "x-ms-blob-content-type": mime,
        },
      );
      if (!commit.ok) {
        await commit.body?.cancel();
        throw new VideoStorageError();
      }
    },
    async clearParts() {},
    async discard(key) {
      const response = await request("DELETE", key);
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) throw new VideoStorageError();
    },
    async stream(key, range) {
      const response = await request(
        "GET",
        key,
        undefined,
        undefined,
        range ? { Range: `bytes=${range.start}-${range.end}` } : undefined,
      );
      if (!response.body || (range ? response.status !== 206 : response.status !== 200)) {
        await response.body?.cancel();
        throw new VideoStorageError();
      }
      return response.body;
    },
  };
}

let override: VideoStorage | null = null;
let shared: { key: string; storage: VideoStorage } | null = null;

export function getVideoStorage(): VideoStorage {
  if (override) return override;
  const config = env();
  // One client per configuration, so its managed identity token is reused between requests.
  const azure = config.PROMO_VIDEO_STORAGE !== "disk" && Boolean(config.PROMO_VIDEO_CONTAINER_URL);
  const key = azure
    ? `azure:${config.PROMO_VIDEO_CONTAINER_URL}`
    : `disk:${config.PROMO_VIDEO_STORAGE ?? ""}:${config.PROMO_VIDEO_DIR}`;
  if (shared?.key === key) return shared.storage;
  let storage: VideoStorage;
  if (azure && config.PROMO_VIDEO_CONTAINER_URL) {
    storage = createAzureVideoStorage(config.PROMO_VIDEO_CONTAINER_URL);
  } else if (config.NODE_ENV === "production" && config.PROMO_VIDEO_STORAGE !== "disk") {
    throw new VideoStorageError();
  } else {
    storage = createDiskVideoStorage(config.PROMO_VIDEO_DIR);
  }
  shared = { key, storage };
  return storage;
}

export function setVideoStorageForTests(storage: VideoStorage | null): void {
  override = storage;
}
