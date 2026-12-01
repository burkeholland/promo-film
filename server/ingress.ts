import { createServer, request as proxyRequest, type Server } from "node:http";

function hostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  try {
    const url = new URL(`http://${hostHeader}`);
    return url.username || url.password ? null : url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function targetPortForHost(
  hostHeader: string | undefined,
  studioOrigin: string,
  previewOrigin: string,
  studioPort: number,
  previewPort: number,
  requestUrl?: string,
): number | null {
  // Container probes call the replica by IP, so the health check answers on any host. It returns
  // only liveness, never session data.
  if (requestUrl && (requestUrl === "/api/health" || requestUrl.startsWith("/api/health?"))) {
    return studioPort;
  }
  const host = hostname(hostHeader);
  if (!host) return null;
  if (host === new URL(studioOrigin).hostname.toLowerCase()) return studioPort;
  if (host === new URL(previewOrigin).hostname.toLowerCase()) return previewPort;
  return null;
}

export function createIngressServer(options: {
  studioOrigin: string;
  previewOrigin: string;
  studioPort: number;
  previewPort: number;
}): Server {
  return createServer((incoming, outgoing) => {
    const port = targetPortForHost(
      incoming.headers.host,
      options.studioOrigin,
      options.previewOrigin,
      options.studioPort,
      options.previewPort,
      incoming.url,
    );
    if (port === null) {
      outgoing.writeHead(421, { "content-type": "text/plain; charset=utf-8" });
      outgoing.end("Unknown host");
      return;
    }

    const upstream = proxyRequest(
      {
        host: "127.0.0.1",
        port,
        method: incoming.method,
        path: incoming.url,
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.on("error", () => outgoing.destroy());
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => {
      if (outgoing.headersSent) {
        outgoing.destroy();
        return;
      }
      outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      outgoing.end("Service unavailable");
    });
    // A browser that leaves (a seek, a closed tab, a dropped event stream) must free the upstream
    // socket, and an aborted upload must not reach the app as a complete body.
    incoming.on("aborted", () => upstream.destroy());
    incoming.on("error", () => upstream.destroy());
    outgoing.on("close", () => {
      if (!outgoing.writableFinished) upstream.destroy();
    });
    incoming.pipe(upstream);
  });
}
