import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { HttpError } from "@/server/http";

interface PreviewCapability {
  projectId: string;
  revisionId: string;
  userId: string;
  expiresAt: number;
}

function signature(body: string): Buffer {
  return createHmac("sha256", env().AUTH_SECRET).update(body).digest();
}

export const PREVIEW_TTL_MS = 30 * 60 * 1000;

export function createPreviewCapability(
  input: Omit<PreviewCapability, "expiresAt">,
): { capability: string; expiresAt: number } {
  const payload: PreviewCapability = {
    ...input,
    expiresAt: Date.now() + PREVIEW_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { capability: `${body}.${signature(body).toString("base64url")}`, expiresAt: payload.expiresAt };
}

export function verifyPreviewCapability(value: string): PreviewCapability {
  const [body, rawSignature, extra] = value.split(".");
  if (!body || !rawSignature || extra) throw new HttpError(403, "Preview access expired");
  const expected = signature(body);
  const actual = Buffer.from(rawSignature, "base64url");
  if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) {
    throw new HttpError(403, "Preview access expired");
  }
  let payload: PreviewCapability;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PreviewCapability;
  } catch {
    throw new HttpError(403, "Preview access expired");
  }
  if (
    !payload.projectId ||
    !payload.revisionId ||
    !payload.userId ||
    !Number.isFinite(payload.expiresAt) ||
    payload.expiresAt <= Date.now()
  ) {
    throw new HttpError(403, "Preview access expired");
  }
  return payload;
}
