import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createIngressServer, targetPortForHost } from "./ingress";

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

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

describe("ingress connections", () => {
  it("closes the upstream request when the client disconnects mid-stream", async () => {
    let upstreamClosed!: () => void;
    const closed = new Promise<void>((resolve) => (upstreamClosed = resolve));
    const upstream = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("retry: 1000\n\n");
      res.on("close", upstreamClosed);
    });
    const upstreamPort = await listen(upstream);
    const ingress = createIngressServer({
      studioOrigin: "http://studio.test",
      previewOrigin: "http://preview.test",
      studioPort: upstreamPort,
      previewPort: upstreamPort,
    });
    const ingressPort = await listen(ingress);
    try {
      await new Promise<void>((resolve, reject) => {
        const client = request(
          { host: "127.0.0.1", port: ingressPort, path: "/v/x/events", headers: { host: "preview.test" } },
          (res) => res.once("data", () => {
            client.destroy();
            resolve();
          }),
        );
        client.on("error", () => undefined);
        client.on("timeout", reject);
        client.end();
      });
      await expect(
        Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error("upstream stayed open")), 3000))]),
      ).resolves.toBeUndefined();
    } finally {
      ingress.close();
      upstream.closeAllConnections();
      upstream.close();
    }
  });
});
