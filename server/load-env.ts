// Loads .env files in Next's own order (.env.development.local, .env.local, .env.development,
// .env) before any other module reads process.env. Values already set in the shell win.
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => {}, error: console.error });
