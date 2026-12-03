import {
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLI_LOGIN_INFO, cliCallback, cliLoginSchema, sealForCli } from "@/server/cli-login";
import { safeNext } from "@/server/safe-next";

// The same steps publish.mjs takes, so a change on either side breaks this test.
function cliKeys() {
  const pair = generateKeyPairSync("x25519");
  return { pair, publicKey: pair.publicKey.export({ format: "jwk" }).x! };
}

function open(pair: ReturnType<typeof cliKeys>["pair"], state: string, sealed: ReturnType<typeof sealForCli>) {
  const peer = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: sealed.epk }, format: "jwk" });
  const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: peer });
  const key = Buffer.from(hkdfSync("sha256", shared, state, CLI_LOGIN_INFO, 32));
  const body = Buffer.from(sealed.ct, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64url"));
  decipher.setAuthTag(body.subarray(-16));
  return Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]).toString("utf8");
}

describe("CLI sign-in", () => {
  it("seals the key so only the script that asked can open it", () => {
    const { pair, publicKey } = cliKeys();
    const state = randomBytes(24).toString("base64url");
    const sealed = sealForCli("ps_secret_value", publicKey, state);
    expect(sealed.ct).not.toContain("ps_secret_value");
    expect(open(pair, state, sealed)).toBe("ps_secret_value");
    expect(() => open(cliKeys().pair, state, sealed)).toThrow();
    expect(() => open(pair, `${state}x`, sealed)).toThrow();
  });

  it("only calls back to this computer", () => {
    const url = new URL(cliCallback({ port: 50123, state: "abcdefghijklmnop" }, { error: "cancelled" }));
    expect(url.origin).toBe("http://127.0.0.1:50123");
    expect(url.pathname).toBe("/callback");
    expect(url.searchParams.get("state")).toBe("abcdefghijklmnop");
  });

  it("sends sign-in only to paths on this site", () => {
    expect(safeNext("/cli?publicKey=a&device=Burke+PC")).toBe("/cli?publicKey=a&device=Burke+PC");
    for (const bad of ["//evil.com", "/\\evil.com", "/\t/evil.com", "/\n/evil.com", "/..//evil.com", "/%2e%2e//evil.com", "/a/..//evil.com", "https://evil.com", "evil", undefined]) {
      expect(safeNext(bad)).toBe("/");
    }
  });

  it("refuses links it can't trust", () => {
    const good = { publicKey: cliKeys().publicKey, port: "50123", state: "abcdefghijklmnop", device: "Burke-PC" };
    expect(cliLoginSchema.parse(good).port).toBe(50123);
    for (const bad of [
      { port: "80" },
      { port: "70000" },
      { state: "short" },
      { publicKey: "not-a-key" },
      { device: "<script>" },
      { device: "x".repeat(61) },
    ]) {
      expect(cliLoginSchema.safeParse({ ...good, ...bad }).success).toBe(false);
    }
  });
});
