// Reads .env from the folder the server starts in, before any other module looks at process.env.
// Values already set in the shell win, so tests and the container are unaffected.
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");
