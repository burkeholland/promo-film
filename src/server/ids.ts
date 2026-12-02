import { randomBytes, randomUUID } from "node:crypto";

export function id(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("base64url")}`;
}

export function sessionId(): string {
  return randomUUID();
}

export function newApiToken(): string {
  return `pfs_${randomBytes(32).toString("base64url")}`;
}
