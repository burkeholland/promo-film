"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";

type User = { name?: string | null; login?: string | null };
type Project = {
  id: string;
  title: string;
  kind: "live" | "upload";
  repoOwner: string | null;
  repoName: string | null;
  repoBranch: string | null;
  updatedAt: string;
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Request failed");
  return data as T;
}

export function StudioHome({ user }: { user: User }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<"live" | "upload">("live");

  const load = useCallback(async () => {
    const result = await request<{ projects: Project[] }>("/api/projects");
    setProjects(result.projects);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setCreating(true);
    setError("");
    try {
      const result = await request<{ project: Project }>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.get("title"),
          kind,
          repoOwner: kind === "live" ? form.get("repoOwner") : null,
          repoName: kind === "live" ? form.get("repoName") : null,
          repoBranch: kind === "live" ? form.get("repoBranch") : "uploads",
          repoPath: kind === "live" ? form.get("repoPath") : "",
        }),
      });
      router.push(`/projects/${result.project.id}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="app-shell">
      <header className="site-header">
        <Link className="brand" href="/">
          <span className="brand-mark">PF</span>
          <span>Promo Film Studio</span>
        </Link>
        <nav>
          <span>{user.name ?? user.login}</span>
          <Link href="/settings">Agent keys</Link>
          <Link href="/signout">Sign out</Link>
        </nav>
      </header>

      <div className="home-grid">
        <section>
          <div className="section-heading">
            <div>
              <p className="eyebrow">Review rooms</p>
              <h1>Your projects</h1>
            </div>
          </div>
          {projects.length ? (
            <div className="project-list">
              {projects.map((project) => (
                <Link className="project-card" href={`/projects/${project.id}`} key={project.id}>
                  <span className={`kind kind-${project.kind}`}>
                    {project.kind === "live" ? "Live code" : "MP4"}
                  </span>
                  <h2>{project.title}</h2>
                  <p>
                    {project.repoOwner && project.repoName
                      ? `${project.repoOwner}/${project.repoName} · ${project.repoBranch}`
                      : "Plain video upload"}
                  </p>
                  <small>Updated {new Date(project.updatedAt).toLocaleDateString()}</small>
                </Link>
              ))}
            </div>
          ) : (
            <div className="empty">
              <div className="empty-icon">▶</div>
              <h2>No review rooms yet</h2>
              <p>Link a promo-film repository or start with a plain MP4.</p>
            </div>
          )}
        </section>

        <aside className="create-panel">
          <div className="eyebrow">New project</div>
          <h2>Start a review</h2>
          <div className="segmented">
            <button className={kind === "live" ? "active" : ""} onClick={() => setKind("live")}>
              Live film
            </button>
            <button className={kind === "upload" ? "active" : ""} onClick={() => setKind("upload")}>
              MP4
            </button>
          </div>
          <form onSubmit={create}>
            <label>
              Project name
              <input name="title" placeholder="Copilot automations" required />
            </label>
            {kind === "live" ? (
              <>
                <div className="field-row">
                  <label>
                    Owner
                    <input name="repoOwner" placeholder="github" required />
                  </label>
                  <label>
                    Repository
                    <input name="repoName" placeholder="promo-film" required />
                  </label>
                </div>
                <label>
                  Branch
                  <input name="repoBranch" defaultValue="main" required />
                </label>
                <label>
                  Project folder <small>(optional)</small>
                  <input name="repoPath" placeholder="videos/launch" />
                </label>
              </>
            ) : (
              <p className="helper">
                Create the room now, then upload the milestone MP4 from the review page.
              </p>
            )}
            {error ? <p className="form-error">{error}</p> : null}
            <button className="primary wide" disabled={creating} type="submit">
              {creating ? "Creating…" : "Create project"}
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
