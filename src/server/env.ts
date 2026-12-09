import { z } from "zod";

const originSchema = z
  .string()
  .url()
  .transform((value, context) => {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must be a bare http(s) origin",
      });
      return z.NEVER;
    }
    return url.origin.replace(/\/$/, "");
  });

const developmentEnv = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  AUTH_SECRET: z.string().min(24).default("local-development-secret-not-production"),
  PROMO_STUDIO_URL: originSchema.default("http://localhost:3000"),
  PROMO_PREVIEW_URL: originSchema.default("http://127.0.0.1:3001"),
  PROMO_DEV_AUTH: z.enum(["0", "1"]).default("0"),
  PROMO_ADMIN_LOGINS: z.string().default("burkeholland"),
  AUTH_GITHUB_ID: z.string().optional(),
  AUTH_GITHUB_SECRET: z.string().optional(),
  PROMO_GITHUB_WEBHOOK_SECRET: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  DATABASE_SSL: z.enum(["0", "1"]).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(8),
  PGLITE_DATA_DIR: z.string().default(".data/pglite"),
  PROMO_VIDEO_DIR: z.string().default(".data/videos"),
  PROMO_VIDEO_CONTAINER_URL: z.string().optional(),
  PROMO_VIDEO_STORAGE: z.enum(["azure", "disk"]).optional(),
  GITHUB_API_URL: originSchema.default("https://api.github.com"),
  GITHUB_WEB_URL: originSchema.default("https://github.com"),
  /** Studio's GitHub App, which does all repo work. The key is PEM (\n escapes ok) or base64. */
  GITHUB_APP_ID: z.string().regex(/^\d+$/).optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  PROMO_REPO_CACHE_MB: z.coerce.number().int().min(0).max(4096).default(256),
  PROMO_REPO_DISK_CACHE_MB: z.coerce.number().int().min(0).max(65_536).default(512),
  PROMO_REPO_DISK_CACHE_DIR: z.string().optional(),
  PROMO_REVISION_POLL_SECONDS: z.coerce.number().int().min(0).max(86_400).default(60),
  /** Where server renders run: off, a child process here (local), or an Azure Container Apps Job (aca). */
  PROMO_RENDER_RUNNER: z.enum(["off", "local", "aca"]).optional(),
  /** ARM resource ID of the render job, for the aca runner. */
  PROMO_RENDER_JOB_ID: z.string().optional(),
  PROMO_RENDER_WORKERS: z.coerce.number().int().min(1).max(16).optional(),
  /** Render an MP4 of every new version on its own. On by default only with the aca runner. */
  PROMO_AUTO_RENDER: z.enum(["0", "1"]).optional(),
  /** Private blob container holding fonts the render machine needs but the repo can't ship. */
  PROMO_FONTS_CONTAINER_URL: z.string().optional(),
});

export type AppEnv = z.infer<typeof developmentEnv>;

let cached: AppEnv | null = null;
let cacheKey = "";

export function env(): AppEnv {
  const key = JSON.stringify({
    NODE_ENV: process.env.NODE_ENV,
    AUTH_SECRET: process.env.AUTH_SECRET,
    PROMO_STUDIO_URL: process.env.PROMO_STUDIO_URL,
    PROMO_PREVIEW_URL: process.env.PROMO_PREVIEW_URL,
    PROMO_DEV_AUTH: process.env.PROMO_DEV_AUTH,
    PROMO_ADMIN_LOGINS: process.env.PROMO_ADMIN_LOGINS,
    AUTH_GITHUB_ID: process.env.AUTH_GITHUB_ID,
    AUTH_GITHUB_SECRET: process.env.AUTH_GITHUB_SECRET,
    PROMO_GITHUB_WEBHOOK_SECRET: process.env.PROMO_GITHUB_WEBHOOK_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_SSL: process.env.DATABASE_SSL,
    DATABASE_POOL_MAX: process.env.DATABASE_POOL_MAX,
    PGLITE_DATA_DIR: process.env.PGLITE_DATA_DIR,
    PROMO_VIDEO_DIR: process.env.PROMO_VIDEO_DIR,
    PROMO_VIDEO_CONTAINER_URL: process.env.PROMO_VIDEO_CONTAINER_URL,
    PROMO_VIDEO_STORAGE: process.env.PROMO_VIDEO_STORAGE,
    GITHUB_API_URL: process.env.GITHUB_API_URL,
    GITHUB_WEB_URL: process.env.GITHUB_WEB_URL,
    GITHUB_APP_ID: process.env.GITHUB_APP_ID,
    GITHUB_APP_PRIVATE_KEY: process.env.GITHUB_APP_PRIVATE_KEY,
    PROMO_REPO_CACHE_MB: process.env.PROMO_REPO_CACHE_MB,
    PROMO_REPO_DISK_CACHE_MB: process.env.PROMO_REPO_DISK_CACHE_MB,
    PROMO_REPO_DISK_CACHE_DIR: process.env.PROMO_REPO_DISK_CACHE_DIR,
    PROMO_REVISION_POLL_SECONDS: process.env.PROMO_REVISION_POLL_SECONDS,
    PROMO_RENDER_RUNNER: process.env.PROMO_RENDER_RUNNER,
    PROMO_RENDER_JOB_ID: process.env.PROMO_RENDER_JOB_ID,
    PROMO_RENDER_WORKERS: process.env.PROMO_RENDER_WORKERS,
    PROMO_AUTO_RENDER: process.env.PROMO_AUTO_RENDER,
    PROMO_FONTS_CONTAINER_URL: process.env.PROMO_FONTS_CONTAINER_URL,
  });
  if (cached && cacheKey === key) return cached;
  const parsed = developmentEnv.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Promo Studio environment: ${detail}`);
  }
  cached = parsed.data;
  cacheKey = key;
  return parsed.data;
}

/** GitHub logins that are always site admins, so the first admin can never be locked out. */
export function adminLogins(environment: AppEnv = env()): string[] {
  return [
    ...new Set(
      environment.PROMO_ADMIN_LOGINS.split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function assertProductionEnvironment(environment: AppEnv = env()): void {
  if (environment.NODE_ENV !== "production") return;
  const missing = [
    ["AUTH_SECRET", environment.AUTH_SECRET],
    ["AUTH_GITHUB_ID", environment.AUTH_GITHUB_ID],
    ["AUTH_GITHUB_SECRET", environment.AUTH_GITHUB_SECRET],
    ["DATABASE_URL", environment.DATABASE_URL],
    [
      "PROMO_VIDEO_CONTAINER_URL",
      environment.PROMO_VIDEO_STORAGE === "disk" ? "disk" : environment.PROMO_VIDEO_CONTAINER_URL,
    ],
  ]
    .filter(([, value]) => !value || value === "local-development-secret-not-production")
    .map(([name]) => name);
  if (missing.length) {
    throw new Error(`Production environment is missing: ${missing.join(", ")}`);
  }
  if (environment.PROMO_DEV_AUTH === "1") {
    throw new Error("PROMO_DEV_AUTH must never be enabled in production");
  }
  const app = new URL(environment.PROMO_STUDIO_URL);
  const preview = new URL(environment.PROMO_PREVIEW_URL);
  if (app.origin === preview.origin || app.hostname === preview.hostname) {
    throw new Error("Production preview must use a different host and origin from the main app");
  }
}

export function devAuthEnabled(environment: AppEnv = env()): boolean {
  return environment.NODE_ENV !== "production" && environment.PROMO_DEV_AUTH === "1";
}

/** Production renders only when a runner is set up; development renders here by default. */
export function renderRunner(environment: AppEnv = env()): "off" | "local" | "aca" {
  const runner =
    environment.PROMO_RENDER_RUNNER ?? (environment.NODE_ENV === "production" ? "off" : "local");
  if (runner === "aca" && !environment.PROMO_RENDER_JOB_ID) return "off";
  // A local render runs repository code next to the app, where it could read the app's secrets.
  if (runner === "local" && environment.NODE_ENV === "production") return "off";
  return runner;
}

/** A local render ties up this machine for close to an hour, so only render machines do it unasked. */
export function autoRender(environment: AppEnv = env()): boolean {
  const runner = renderRunner(environment);
  if (runner === "off") return false;
  return environment.PROMO_AUTO_RENDER ? environment.PROMO_AUTO_RENDER === "1" : runner === "aca";
}
