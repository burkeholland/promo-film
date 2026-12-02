#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPromoStudioServer, createStudioClient } from "./tools";

const baseUrl = (process.env.PROMO_STUDIO_URL ?? "http://localhost:3000").replace(/\/$/, "");
const token = process.env.PROMO_STUDIO_TOKEN;
if (!token) {
  console.error(`PROMO_STUDIO_TOKEN is required. Create a key at ${baseUrl}/settings.`);
  process.exit(1);
}

const server = createPromoStudioServer(createStudioClient(baseUrl, token));
await server.connect(new StdioServerTransport());
