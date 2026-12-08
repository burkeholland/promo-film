// Next application routes use request-local Node globals. Custom servers must initialize those
// globals before importing application modules.
import "next/dist/server/node-environment.js";
import "./load-env";
import nextEnv from "@next/env";
import next from "next";
import { createServer } from "node:http";
import { parse } from "node:url";
import { assertProductionEnvironment, env } from "@/server/env";
import { appConfigured } from "@/server/github-app";
import { retireStoredGitHubTokens } from "@/server/github-tokens";
import { createIngressServer } from "./ingress";
import { createPreviewServer } from "./preview-server";
import { startRevisionPoll } from "./revision-poll";

const config = env();
assertProductionEnvironment(config);
if (config.NODE_ENV === "production" && !appConfigured()) {
  console.warn("[github] GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY aren't set, so Studio can't read any repo");
}

const dev = config.NODE_ENV !== "production";
if (dev) {
  process.env.__NEXT_DEV_SERVER = "1";
  // load-env took Next's snapshot of the environment first; keep this flag when Next reloads .env.
  nextEnv.updateInitialEnv({ __NEXT_DEV_SERVER: "1" });
}
const host = process.env.PROMO_STUDIO_HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const previewHost = process.env.PROMO_PREVIEW_HOST ?? "127.0.0.1";
const previewPort = Number(process.env.PREVIEW_PORT ?? 3001);
const gatewayHost = process.env.PROMO_GATEWAY_HOST ?? host;
const gatewayPort = Number(process.env.GATEWAY_PORT ?? port + 2);
const app = next({ dev, hostname: host, port, conf: {} });
const handle = app.getRequestHandler();

await app.prepare();

const mainServer = createServer((request, response) => {
  const parsed = parse(request.url ?? "/", true);
  handle(request, response, parsed).catch((error) => {
    console.error("[app] request failed", error);
    if (!response.headersSent) response.writeHead(500);
    response.end("Unexpected error");
  });
});
const previewServer = createPreviewServer();
const ingressServer = createIngressServer({
  studioOrigin: config.PROMO_STUDIO_URL,
  previewOrigin: config.PROMO_PREVIEW_URL,
  studioPort: port,
  previewPort,
});

await Promise.all([
  new Promise<void>((resolve, reject) => {
    mainServer.once("error", reject);
    mainServer.listen(port, host, () => resolve());
  }),
  new Promise<void>((resolve, reject) => {
    previewServer.once("error", reject);
    previewServer.listen(previewPort, previewHost, () => resolve());
  }),
  new Promise<void>((resolve, reject) => {
    ingressServer.once("error", reject);
    ingressServer.listen(gatewayPort, gatewayHost, () => resolve());
  }),
]);

console.log(`Promo Film Studio: ${config.PROMO_STUDIO_URL}`);
console.log(`Isolated preview origin: ${config.PROMO_PREVIEW_URL}`);
console.log(`Host router listening on ${gatewayHost}:${gatewayPort}`);
const stopRevisionPoll = startRevisionPoll(config.PROMO_REVISION_POLL_SECONDS);
retireStoredGitHubTokens().catch((error) =>
  console.warn("[github] couldn't clear stored tokens", (error as Error).message),
);

async function shutdown(signal: string) {
  console.log(`Stopping Promo Film Studio (${signal})`);
  stopRevisionPoll();
  await Promise.all([
    new Promise<void>((resolve) => mainServer.close(() => resolve())),
    new Promise<void>((resolve) => previewServer.close(() => resolve())),
    new Promise<void>((resolve) => ingressServer.close(() => resolve())),
  ]);
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
