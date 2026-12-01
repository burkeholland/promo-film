import { describe, expect, it } from "vitest";
import { targetPortForHost } from "./ingress";

describe("public host routing", () => {
  const studio = "https://studio.example.com";
  const preview = "https://preview.example.com";

  it("routes each configured hostname to its internal listener", () => {
    expect(targetPortForHost("studio.example.com", studio, preview, 3000, 3001)).toBe(3000);
    expect(targetPortForHost("preview.example.com:443", studio, preview, 3000, 3001)).toBe(3001);
  });

  it("rejects unknown, malformed, or credential-bearing host headers", () => {
    expect(targetPortForHost("other.example.com", studio, preview, 3000, 3001)).toBeNull();
    expect(targetPortForHost("studio.example.com.attacker.test", studio, preview, 3000, 3001)).toBeNull();
    expect(targetPortForHost("user@preview.example.com", studio, preview, 3000, 3001)).toBeNull();
    expect(targetPortForHost(undefined, studio, preview, 3000, 3001)).toBeNull();
  });

  it("answers the health probe on any host but nothing else", () => {
    const studio = "https://studio.example.com";
    const preview = "https://preview.example.com";
    expect(targetPortForHost("10.0.0.4:8080", studio, preview, 3000, 3001, "/api/health")).toBe(3000);
    expect(targetPortForHost(undefined, studio, preview, 3000, 3001, "/api/health?deep=1")).toBe(3000);
    expect(targetPortForHost("10.0.0.4:8080", studio, preview, 3000, 3001, "/api/healthz")).toBeNull();
    expect(targetPortForHost("10.0.0.4:8080", studio, preview, 3000, 3001, "/api/projects")).toBeNull();
  });
});
