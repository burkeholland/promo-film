import { spawn } from "node:child_process";
import path from "node:path";
import { azureToken } from "@/server/azure-identity";
import { env, renderRunner } from "@/server/env";
import { HttpError } from "@/server/http";

interface Launch {
  renderId: string;
  token: string;
}

interface JobContainer {
  name: string;
  image: string;
  env?: Array<{ name: string; value?: string; secretRef?: string }>;
  [key: string]: unknown;
}

const ARM = "https://management.azure.com";
const JOB_API = "2024-03-01";

/**
 * Starts a machine for a render. The machine gets only the render's one-time token: it runs the
 * project's own scripts, so it never sees the database or the app's secrets.
 */
export async function launchRender(launch: Launch): Promise<void> {
  const runner = renderRunner();
  const workerEnv = {
    STUDIO_URL: env().PROMO_STUDIO_URL,
    RENDER_ID: launch.renderId,
    RENDER_TOKEN: launch.token,
    ...(env().PROMO_RENDER_WORKERS ? { RENDER_WORKERS: String(env().PROMO_RENDER_WORKERS) } : {}),
  };
  if (runner === "local") return launchLocal(workerEnv);
  if (runner === "aca") return launchJob(workerEnv);
  throw new HttpError(503, "Rendering isn't set up on this server");
}

// What a local render needs from this machine: paths, temp and the browser. Never app secrets.
const LOCAL_ENV = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|LANG|LC_ALL|XDG_\w+|PROMO_FILM_BROWSER)$/i;

function launchLocal(workerEnv: Record<string, string>) {
  const script = path.join(process.cwd(), "worker", "render.mjs");
  const machineEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => LOCAL_ENV.test(name))),
  };
  const child = spawn(process.execPath, [script], {
    env: { ...machineEnv, ...workerEnv },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const prefix = `[render ${workerEnv.RENDER_ID}]`;
  child.stdout.on("data", (chunk: Buffer) => process.stdout.write(`${prefix} ${chunk}`));
  child.stderr.on("data", (chunk: Buffer) => process.stderr.write(`${prefix} ${chunk}`));
  child.on("error", (error) => console.error(prefix, error));
  child.unref();
}

async function launchJob(workerEnv: Record<string, string>) {
  const jobId = env().PROMO_RENDER_JOB_ID!.replace(/\/+$/, "");
  const token = await azureToken(`${ARM}/`);
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const jobResponse = await fetch(`${ARM}${jobId}?api-version=${JOB_API}`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!jobResponse.ok) {
    console.error("[render] job lookup failed", jobResponse.status, await jobResponse.text().catch(() => ""));
    throw new HttpError(503, "Couldn't reach the render machine");
  }
  const job = (await jobResponse.json()) as {
    properties?: { template?: { containers?: JobContainer[] } };
  };
  const containers = job.properties?.template?.containers;
  if (!containers?.length) throw new HttpError(503, "The render machine isn't set up");
  const extra = Object.entries(workerEnv).map(([name, value]) => ({ name, value }));
  const start = await fetch(`${ARM}${jobId}/start?api-version=${JOB_API}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      containers: containers.map((container) => ({
        ...container,
        env: [
          ...(container.env ?? []).filter((entry) => !(entry.name in workerEnv)),
          ...extra,
        ],
      })),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!start.ok) {
    console.error("[render] job start failed", start.status, await start.text().catch(() => ""));
    throw new HttpError(503, "Couldn't start a render machine");
  }
  await start.body?.cancel();
}
