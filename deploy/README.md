# Azure Container Apps deployment

Promo Film Studio is a separate service. Do not deploy it into Markdoc's process or change
Markdoc's database. The Studio uses its own PostgreSQL database and login on the existing
PostgreSQL host, plus a separate Blob Storage container for milestone MP4s.

## Required topology

Deploy one Container App in the existing Container Apps environment. The image runs the Studio on
port 3000, the isolated preview on port 3001, and a small host router on port 8080. Set the
Container App ingress target port to 8080 and bind both `studio.example.com` and
`preview.example.com` to that app with valid TLS certificates. The router selects the internal
service from the request's host header; unknown hosts are rejected.

The preview host must differ from the main app host; a different port on one host is not the
production isolation boundary. Do not put an authentication proxy, shared cookie domain, or
credentials in front of the preview host.

The app needs `DATABASE_URL`, `AUTH_SECRET`, `PROMO_STUDIO_URL`, `PROMO_PREVIEW_URL`, and
`PROMO_VIDEO_CONTAINER_URL`. It also needs the GitHub OAuth client ID and secret, the first
admins in `PROMO_ADMIN_LOGINS`, and a managed identity that can read and write blobs in the configured
container. The preview process reads project and revision data from the same database, so it
shares the app's auth secret and database.

OAuth callback URLs come from `PROMO_STUDIO_URL`: the app sets `AUTH_URL` to `<PROMO_STUDIO_URL>/api/auth` unless it is already set, because the custom server sees requests on its internal port. Register `https://<studio host>/api/auth/callback/github` as the GitHub OAuth app's callback URL.

## Before deploying

1. Build and test the image locally. Push it to the approved private registry and pin deployments
   to its digest, not a mutable tag.
2. Provision a dedicated database, least-privilege database role, and credentials for Promo
   Studio on the existing PostgreSQL VM. Do not reuse Markdoc's database or application role.
3. Create a private Blob Storage container, enable managed identity on both apps, and grant the
   identity only the required data-plane access to that container.
4. Create a GitHub OAuth app with the callback URL
   `https://studio.example.com/api/auth/callback/github`. Anyone with a GitHub account can sign
   in. They see only projects they're invited to. Admins (the logins in `PROMO_ADMIN_LOGINS`,
   default `burkeholland`) choose who can create projects on the People screen at `/admin`.
   Sign-in asks for no scopes, so Studio never holds anyone's GitHub token.
5. Create a public GitHub App for repo access with Metadata: read and Contents: read and write
   (write is only for removing a deleted project's folder), webhook off, and Setup URL
   `https://studio.example.com/new` with "Redirect on update" on. Generate a private key. Each
   person who makes videos installs it on their own video repo (New project and `publish.mjs`
   link them there, and the Setup URL brings them back). Reviewers never install it. Studio still
   checks each person's own access: they need read access on GitHub to open a private repo and
   write access to remove a folder.
6. Add secrets through Azure Container Apps secret references or the approved secret store.
   Never commit credentials or put them in a shell command, image, or deployment parameter file.
7. Configure the Container App with `NODE_ENV=production`, `PROMO_DEV_AUTH=0`,
   `PROMO_STUDIO_HOST=127.0.0.1`, `PROMO_PREVIEW_HOST=127.0.0.1`,
   `PROMO_GATEWAY_HOST=0.0.0.0`, `PORT=3000`, `PREVIEW_PORT=3001`, and `GATEWAY_PORT=8080`.
   Only the router listens on all interfaces; it forwards to the other two on loopback.
   Set the public URLs to the actual HTTPS origins.
8. Set ingress target port 8080 and bind both custom domains to the app. Use HTTP readiness and
   startup probes on port 8080, path `/api/health`: the router answers that path on any host
   (the probe uses the replica's IP) and it returns 503 while the database is unreachable. Use a
   TCP liveness probe on port 8080 so a short database outage does not restart the container. The
   image also has a matching Docker `HEALTHCHECK`. Verify `/api/health` on Studio, sign in as an admin,
   and verify a project preview from a browser. Confirm the preview request has no cookies or
   authorization header, and confirm the Studio session cookie is not sent to the preview hostname.
9. Roll out first to a non-production environment. Keep the prior image digest available for
   rollback. Database migrations run automatically at application startup; review the migration
   SQL and take a database backup before the first production rollout.

`assertProductionEnvironment` rejects local auth, missing production settings, and a preview URL
that shares the Studio hostname. `PROMO_VIDEO_CONTAINER_URL` must be the HTTPS URL of the
container (not the storage account root). Organization membership is rechecked at least once per
minute for active accounts; losing all allowed memberships denies access and revokes that user's
agent keys. No Azure resources are created or changed by this repository's local test or build
commands.

## Revisions, recordings and caching

- **New commits.** Add a GitHub webhook for `push` events to
  `https://studio.example.com/api/github/webhook` with the secret in
  `PROMO_GITHUB_WEBHOOK_SECRET`. Repository and branch names are matched without regard to case.
  As a backstop, the server polls GitHub every `PROMO_REVISION_POLL_SECONDS` (default 60, `0`
  turns it off) for live projects that someone has open, and records a revision only when the
  branch's commit changed.
- **Files from the repository** are fetched as raw bytes for the pinned commit, so images, fonts
  and audio arrive intact. GitHub holds every source file, recordings included; files over
  95 MB are committed through Git LFS, resolved through the LFS batch API and streamed with byte
  ranges. Small commit files are cached in memory up to `PROMO_REPO_CACHE_MB` (default 256);
  files of 8 MB or more are kept on local disk up to `PROMO_REPO_DISK_CACHE_MB` (default 512)
  and read by range from there. All are served to the browser as immutable. The disk cache lives
  in the temp folder (or `PROMO_REPO_DISK_CACHE_DIR`), which counts against the replica's
  ephemeral storage (1 GiB at 0.25 vCPU, 2 GiB at 0.5, 4 GiB at 1), and the studio's server and
  preview processes may each keep one, so keep it well inside that.
- **The only files the studio stores** are milestone MP4s. The old recording upload route
  (`/api/projects/<id>/assets`) answers 410 and tells the caller to update `publish.mjs`.
- **Storage.** `PROMO_VIDEO_STORAGE=azure` (the default when `PROMO_VIDEO_CONTAINER_URL` is set)
  uses Blob Storage with the managed identity; `disk` keeps files under `PROMO_VIDEO_DIR` and is
  for local checks only, since a Container App's disk is not durable.
- `GITHUB_API_URL` and `GITHUB_WEB_URL` point at GitHub Enterprise or a test double; leave them
  unset for github.com.

## Server renders

**Render MP4** runs the project's own `render.mjs`, `compose.mjs` and `captions.mjs` for the
current commit on a separate machine, then adds the MP4 and its `.srt` as a version. Only one
render runs per project at a time; a render that stops checking in for five minutes is failed so
the next one can start.

- **The machine** is a manually triggered Container Apps job built from the Dockerfile's
  `render` stage (`az acr build --target render`): Node 22, Chromium, ffmpeg and fontconfig.
  Give it 4 vCPU, 8 GiB, a replica timeout of 14400 seconds and no retries, and its own identity
  with AcrPull only, used only to pull the image (identity lifecycle `None`, so the container
  can't get tokens for it). Studio's identity needs **Container Apps Jobs Operator** on the job.
  Set `PROMO_RENDER_RUNNER=aca` and `PROMO_RENDER_JOB_ID` to the job's resource ID.
  `PROMO_RENDER_WORKERS` sets how many browsers render each scene. At 4 vCPU a render takes about
  half a minute per second of video, so a two-minute film takes about an hour.
- **The machine runs repository code**, so it gets no app secrets: Studio passes it a one-time
  token that can only fetch that commit's files and fonts and report that render. The project's
  scripts can read that token, so it's limited to the one render and cleared when it ends. It's
  also a plain value in the job execution, so anyone who can read the job's executions in Azure
  can see it until the render ends.
- **Fonts.** The kit is measured against Windows fonts, which can't go in this public repository
  or the image. Put them in a private blob container and set `PROMO_FONTS_CONTAINER_URL`;
  Studio's identity needs Storage Blob Data Reader on it. The machine installs them at the start
  of each render, and `deploy/render-fonts.conf` makes symbols fall back to Segoe UI Symbol and
  Emoji before the Linux fonts, as Edge does on Windows.
- `PROMO_RENDER_RUNNER=local` runs renders on the Studio machine itself, for development only:
  repository code there could read the app's secrets, so production treats it as `off`. It's
  the default outside production; `off`, the production default, hides the Render item.

## Local checks

The image can be run locally in production mode with a local PostgreSQL:

```powershell
docker compose up --build
curl http://localhost:8080/api/health
```

This uses the same image, command, health probe and host router as Azure: Studio answers at
`http://localhost:8080` and the isolated preview at `http://127.0.0.1:8080`. Sign-in needs a real
GitHub OAuth app (set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET` in your shell first, with the
callback `http://localhost:8080/api/auth/callback/github`). The compose credentials are for this
machine only and must never be copied into an Azure environment. `docker compose down` stops the
services and keeps the data; `docker compose down --volumes` discards it.

For development with local sign-in, skip Docker: copy `.env.example` to `.env`, leave
`DATABASE_URL` blank to use local PGlite, then run `npm run dev` and open
`http://localhost:3000`. Database migrations apply automatically on first use, under a
PostgreSQL advisory lock so several replicas starting at once do not race.
