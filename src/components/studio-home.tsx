"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, CircleHelp, Clapperboard, Film, GitBranch, MessageSquare, Plus, Video } from "lucide-react";
import { AgentSetup } from "@/components/agent-setup";
import { ago, api, Dialog, ErrorBanner, message, ToastProvider, TopBar, useToast, type User } from "@/components/ui";

type Suggestion = {
  repoOwner: string;
  repoName: string;
  repoBranch: string;
  repoPath: string;
  title: string;
};

type Project = {
  id: string;
  title: string;
  kind: "live" | "upload";
  repoOwner: string | null;
  repoName: string | null;
  repoBranch: string | null;
  repoPath: string | null;
  openNotes: number;
  updatedAt: string;
};

export function StudioHome({ user }: { user: User }) {
  return (
    <ToastProvider>
      <Home user={user} />
    </ToastProvider>
  );
}

function Home({ user }: { user: User }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [creating, setCreating] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const toast = useToast();
  const canCreate = user.siteRole === "creator" || user.siteRole === "admin";

  useEffect(() => {
    const note = sessionStorage.getItem("studio-toast");
    if (!note) return;
    sessionStorage.removeItem("studio-toast");
    toast(note);
  }, [toast]);

  const load = useCallback(async () => {
    const result = await api<{ projects: Project[] }>("/api/projects");
    setProjects(result.projects);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((reason) => setLoadError(message(reason)));
  }, [load]);

  return (
    <>
      <TopBar user={user}>
        <Link className="btn btn-ghost hide-sm" href="/start">
          <CircleHelp aria-hidden="true" /> Get started
        </Link>
        <button className="btn btn-ghost hide-sm" onClick={() => setConnecting(true)}>
          <Bot aria-hidden="true" /> Connect agent
        </button>
      </TopBar>
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="wordmark">Projects</h1>
            <p>
              {projects === null
                ? "Loading…"
                : projects.length === 1
                  ? "1 project"
                  : `${projects.length} projects`}
            </p>
          </div>
          {canCreate ? (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New project
            </button>
          ) : null}
        </div>

        {loadError ? (
          <ErrorBanner>Couldn&apos;t load your projects. {loadError}</ErrorBanner>
        ) : projects === null ? (
          <div className="card-grid" role="status" aria-busy="true" aria-label="Loading projects">
            {[0, 1, 2].map((index) => (
              <div className="skeleton card" key={index} />
            ))}
          </div>
        ) : projects.length ? (
          <div className="card-grid">
            {projects.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        ) : canCreate ? (
          <div className="empty">
            <span className="empty-icon" aria-hidden="true">
              <Clapperboard />
            </span>
            <h2 className="wordmark">No projects yet</h2>
            <p>Link a promo-film repo to review it live, frame by frame. Or start with an MP4.</p>
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New project
            </button>
            <Link className="empty-link" href="/start">
              New here? Get started
            </Link>
          </div>
        ) : (
          <div className="empty">
            <span className="empty-icon" aria-hidden="true">
              <Clapperboard />
            </span>
            <h2 className="wordmark">Nothing shared with you yet</h2>
            <p>Ask a project owner to invite you. Projects you&apos;re invited to show up here.</p>
            <Link className="empty-link" href="/start">
              New here? Get started
            </Link>
          </div>
        )}
      </main>
      <Dialog open={creating} onClose={() => setCreating(false)} title="New project">
        <CreateProject />
      </Dialog>
      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Connect an AI agent"
        description="Your agent can read notes, see the exact frame, and resolve notes with a commit."
        wide
      >
        <AgentSetup />
      </Dialog>
    </>
  );
}

function ProjectCard({ project }: { project: Project }) {
  const where =
    project.repoOwner && project.repoName
      ? `${project.repoOwner}/${project.repoName}${project.repoPath ? `/${project.repoPath}` : ""}`
      : "MP4 uploads";
  return (
    <Link className="project-card" href={`/projects/${project.id}`}>
      <div className="card-top">
        <span className={`pill${project.kind === "live" ? " pill-accent" : ""}`}>
          {project.kind === "live" ? <Film aria-hidden="true" /> : <Video aria-hidden="true" />}
          {project.kind === "live" ? "Live film" : "Video"}
        </span>
        {project.openNotes ? (
          <span className="pill pill-warning">
            <MessageSquare aria-hidden="true" />
            {project.openNotes} open
          </span>
        ) : null}
      </div>
      <h2>{project.title}</h2>
      <span className="mono">{where}</span>
      <div className="card-meta">
        {project.repoBranch && project.kind === "live" ? (
          <span>
            <GitBranch aria-hidden="true" />
            {project.repoBranch}
          </span>
        ) : null}
        <span>Updated {ago(project.updatedAt)}</span>
      </div>
    </Link>
  );
}

function CreateProject() {
  const router = useRouter();
  const [kind, setKind] = useState<"live" | "upload">("live");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [picked, setPicked] = useState<Suggestion | null>(null);

  useEffect(() => {
    let live = true;
    api<{ suggestions: Suggestion[] }>("/api/projects/suggestions")
      .then((result) => live && setSuggestions(result.suggestions))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const keyOf = (s: Suggestion) => `${s.repoOwner}/${s.repoName}@${s.repoBranch}:${s.repoPath}`;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setCreating(true);
    setError("");
    try {
      const result = await api<{ project: Project }>("/api/projects", {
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
      setError(message(reason));
      setCreating(false);
    }
  }

  return (
    <form className="dialog-body" style={{ padding: 0 }} onSubmit={create}>
      <div className="segmented" role="group" aria-label="Project type">
        <button type="button" aria-pressed={kind === "live"} onClick={() => setKind("live")}>
          Live film from GitHub
        </button>
        <button type="button" aria-pressed={kind === "upload"} onClick={() => setKind("upload")}>
          MP4 only
        </button>
      </div>
      {kind === "live" && suggestions.length ? (
        <label className="field">
          <span>Pick a folder</span>
          <select
            className="select"
            value={picked ? keyOf(picked) : ""}
            onChange={(event) =>
              setPicked(suggestions.find((s) => keyOf(s) === event.target.value) ?? null)
            }
          >
            <option value="">Or type the details below</option>
            {suggestions.map((s) => (
              <option key={keyOf(s)} value={keyOf(s)}>
                {s.repoPath || "Top folder"} · {s.repoOwner}/{s.repoName}
                {s.repoBranch === "main" ? "" : ` (${s.repoBranch})`}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="field-stack" key={picked ? keyOf(picked) : "blank"}>
      <label className="field">
        <span>Project name</span>
        <input
          className="input"
          name="title"
          placeholder="Copilot automations"
          required
          data-autofocus
          maxLength={120}
          defaultValue={picked?.title}
        />
      </label>
      {kind === "live" ? (
        <>
          <div className="field-row">
            <label className="field">
              <span>Owner</span>
              <input className="input" name="repoOwner" placeholder="github" required autoComplete="off" defaultValue={picked?.repoOwner} />
            </label>
            <label className="field">
              <span>Repository</span>
              <input className="input" name="repoName" placeholder="promo-film" required autoComplete="off" defaultValue={picked?.repoName} />
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              <span>Branch</span>
              <input className="input" name="repoBranch" defaultValue={picked?.repoBranch ?? "main"} required autoComplete="off" />
            </label>
            <label className="field">
              <span>
                Folder <small>optional</small>
              </span>
              <input className="input" name="repoPath" placeholder="videos/launch" autoComplete="off" defaultValue={picked?.repoPath} />
            </label>
          </div>
          <p className="hint">The folder must hold the project&apos;s film/edit.mjs.</p>
        </>
      ) : (
        <p className="hint">You&apos;ll upload the MP4 from the review page.</p>
      )}
      </div>
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      <div className="dialog-foot">
        <button className="btn btn-primary" disabled={creating} type="submit">
          {creating ? "Creating…" : "Create project"}
        </button>
      </div>
    </form>
  );
}
