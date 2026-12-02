import { describe, expect, it } from "vitest";
import { assertProductionEnvironment, devAuthEnabled, env } from "@/server/env";

describe("production environment boundaries", () => {
  it("refuses development authentication in production", () => {
    const base = env();
    expect(() =>
      assertProductionEnvironment({
        ...base,
        NODE_ENV: "production",
        PROMO_DEV_AUTH: "1",
        AUTH_GITHUB_ID: "client",
        AUTH_GITHUB_SECRET: "secret",
        DATABASE_URL: "postgres://promo@localhost/promo",
        PROMO_VIDEO_CONTAINER_URL:
          "https://example.blob.core.windows.net/promo-cuts",
      }),
    ).toThrow(/never be enabled/i);
  });

  it("requires production dependencies and separate hosts", () => {
    const base = env();
    expect(() =>
      assertProductionEnvironment({
        ...base,
        NODE_ENV: "production",
        PROMO_DEV_AUTH: "0",
        PROMO_STUDIO_URL: "https://studio.example.com",
        PROMO_PREVIEW_URL: "https://studio.example.com/preview",
        AUTH_GITHUB_ID: "client",
        AUTH_GITHUB_SECRET: "secret",
        DATABASE_URL: "postgres://promo@localhost/promo",
        PROMO_VIDEO_CONTAINER_URL:
          "https://example.blob.core.windows.net/promo-cuts",
      }),
    ).toThrow(/different host/i);
    expect(() =>
      assertProductionEnvironment({
        ...base,
        NODE_ENV: "production",
        PROMO_DEV_AUTH: "0",
        PROMO_STUDIO_URL: "https://studio.example.com",
        PROMO_PREVIEW_URL: "https://studio.example.com",
        AUTH_GITHUB_ID: "client",
        AUTH_GITHUB_SECRET: "secret",
        DATABASE_URL: "postgres://promo@localhost/promo",
        PROMO_VIDEO_CONTAINER_URL:
          "https://example.blob.core.windows.net/promo-cuts",
      }),
    ).toThrow(/different host/i);
  });

  it("does not enable development auth without an explicit non-production opt-in", () => {
    const base = env();
    expect(devAuthEnabled({ ...base, NODE_ENV: "development", PROMO_DEV_AUTH: "0" })).toBe(
      false,
    );
    expect(devAuthEnabled({ ...base, NODE_ENV: "production", PROMO_DEV_AUTH: "1" })).toBe(
      false,
    );
  });
});
