import {
  createCipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import type { Actor } from "@/server/http";
import { createToken } from "@/server/tokens";

/**
 * `node publish.mjs` signs in like `gh auth login`: it listens on a loopback port, opens this
 * studio, and the person clicks Allow. The new key goes back sealed to a one-time X25519 key that
 * only the script holds, so the key never shows on screen, in a URL anyone can use, or in history.
 */
export const cliLoginSchema = z.object({
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "publicKey must be an X25519 key"),
  port: z.coerce.number().int().min(1024).max(65535),
  state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, "state is invalid"),
  device: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[\p{L}\p{N} ._-]+$/u, "device name is invalid"),
});

export type CliLogin = z.infer<typeof cliLoginSchema>;

export const CLI_LOGIN_INFO = "promo-studio-cli-login";

export function cliCallback(input: Pick<CliLogin, "port" | "state">, values: Record<string, string>) {
  const url = new URL(`http://127.0.0.1:${input.port}/callback`);
  url.searchParams.set("state", input.state);
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  return url.toString();
}

export function sealForCli(secret: string, publicKey: string, state: string) {
  const peer = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: publicKey }, format: "jwk" });
  const own = generateKeyPairSync("x25519");
  const shared = diffieHellman({ privateKey: own.privateKey, publicKey: peer });
  const key = Buffer.from(hkdfSync("sha256", shared, state, CLI_LOGIN_INFO, 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const sealed = Buffer.concat([cipher.update(secret, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    epk: own.publicKey.export({ format: "jwk" }).x!,
    iv: iv.toString("base64url"),
    ct: sealed.toString("base64url"),
  };
}

export async function approveCliLogin(actor: Actor, input: CliLogin) {
  const token = await createToken(actor, {
    name: `Publish on ${input.device}`,
    scope: "full",
    projectIds: null,
    expiresInDays: 90,
  });
  return { redirect: cliCallback(input, sealForCli(token.token, input.publicKey, input.state)) };
}
