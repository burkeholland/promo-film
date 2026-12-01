"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

type User = { id?: string; name?: string | null; login?: string | null };
type Revision = { id: string; sha: string; branch: string; message: string | null; createdAt: string };
type Cut = { id: string; revisionId: string | null; name: string; mime: string; size: number };
type Project = {
  id: string;
  title: string;
  kind: "live" | "upload";
  repoOwner: string | null;
  repoName: string | null;
  repoBranch: string | null;
  activeRevisionId: string;
  revisions: Revision[];
  cuts: Cut[];
};
type PreviewState = {
  time: number;
  total: number;
  frame: number;
  scene: string;
  sceneTime: number;
  playing: boolean;
  loading: boolean;
  error: string;
};
type Note = {
  id: string;
  body: string;
  cutTime: number;
  frame: number;
  scene: string;
  sceneTime: number;
  status: "open" | "claimed" | "resolved";
  claimedBy: string | null;
  resolution: string | null;
  resolvedCommit: string | null;
  revision: { id: string; sha: string };
  author: { login: string; name: string | null };
};
type Presence = {
  userId: string;
  login: string;
  name: string | null;
  sessionId: string;
  cutTime: number;
};
type CaptionEdit = {
  id: string;
  before: string;
  after: string;
  frame: number;
  author: { login: string; name: string | null };
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Request failed");
  return data as T;
}

function timecode(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
}

export function ProjectWorkspace({
  projectId,
  user,
}: {
  projectId: string;
  user: User;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const sessionId = useMemo(() => crypto.randomUUID(), []);
  const channel = useMemo(() => crypto.randomUUID().replaceAll("-", ""), []);
  const [project, setProject] = useState<Project | null>(null);
  const [revisionId, setRevisionId] = useState("");
  const [preview, setPreview] = useState<{ revisionId: string; url: string } | null>(null);
  // Bumped to ask for a fresh preview capability: before the current one expires, and whenever the
  // iframe mounts again after showing a milestone cut.
  const [previewEpoch, setPreviewEpoch] = useState(0);
  const resumeAt = useRef<{ time: number; playing: boolean } | null>(null);
  const [state, setState] = useState<PreviewState>({
    time: 0,
    total: 0,
    frame: 0,
    scene: "",
    sceneTime: 0,
    playing: false,
    loading: true,
    error: "",
  });
  const [notes, setNotes] = useState<Note[]>([]);
  const [presence, setPresence] = useState<Presence[]>([]);
  const [captions, setCaptions] = useState<CaptionEdit[]>([]);
  const [noteBody, setNoteBody] = useState("");
  const [captionBefore, setCaptionBefore] = useState("");
  const [captionAfter, setCaptionAfter] = useState("");
  const followLatest = useRef(true);
  const stateRef = useRef(state);
  const shownRevision = useRef("");
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [showCut, setShowCut] = useState(false);

  const currentRevision = project?.revisions.find((revision) => revision.id === revisionId);
  const currentCut = project?.cuts.find((cut) => cut.revisionId === revisionId) ?? project?.cuts[0];
  const previewUrl = preview?.revisionId === revisionId ? preview.url : "";

  const loadProject = useCallback(async () => {
    const data = await api<{ project: Project }>(`/api/projects/${projectId}`);
    setProject(data.project);
    setRevisionId((value) =>
      !value || followLatest.current ? data.project.activeRevisionId : value,
    );
  }, [projectId]);

  const loadReview = useCallback(async () => {
    const [noteData, presenceData, captionData] = await Promise.all([
      api<{ notes: Note[] }>(`/api/projects/${projectId}/notes`),
      api<{ presence: Presence[] }>(`/api/projects/${projectId}/presence`),
      api<{ edits: { edit: CaptionEdit }[] }>(`/api/projects/${projectId}/captions`),
    ]);
    setNotes(noteData.notes);
    setPresence(presenceData.presence);
    setCaptions(captionData.edits.map(({ edit }) => edit));
  }, [projectId]);

  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => Promise.all([loadProject(), loadReview()]))
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [loadProject, loadReview]);

  useEffect(() => {
    const timer = setInterval(() => {
      void Promise.all([loadProject(), loadReview()]).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [loadProject, loadReview]);

  useEffect(() => {
    if (!revisionId || project?.kind !== "live") {
      return;
    }
    let active = true;
    let renew: ReturnType<typeof setTimeout> | undefined;
    void api<{ previewUrl: string; expiresAt: string }>(`/api/projects/${projectId}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisionId }),
    })
      .then((result) => {
        if (!active) return;
        // A new capability reloads the frame: carry the playhead over on the same revision.
        if (shownRevision.current === revisionId && stateRef.current.total > 0 && !resumeAt.current) {
          resumeAt.current = { time: stateRef.current.time, playing: stateRef.current.playing };
        }
        shownRevision.current = revisionId;
        setPreview({ revisionId, url: `${result.previewUrl}?channel=${channel}` });
        const wait = Date.parse(result.expiresAt) - Date.now() - 60_000;
        renew = setTimeout(() => setPreviewEpoch((value) => value + 1), Math.max(5_000, wait));
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
      clearTimeout(renew);
    };
  }, [channel, project?.kind, projectId, revisionId, previewEpoch]);

  useEffect(() => {
    function message(event: MessageEvent) {
      if (!event.data || event.data.channel !== channel || event.data.source !== "promo-film-preview") {
        return;
      }
      if (!iframe.current || event.source !== iframe.current.contentWindow) return;
      if (event.data.type === "state" && event.data.state) setState(event.data.state);
      if (event.data.type === "ready" && resumeAt.current && iframe.current.src) {
        const resume = resumeAt.current;
        resumeAt.current = null;
        const origin = new URL(iframe.current.src).origin;
        const target = iframe.current.contentWindow;
        target?.postMessage({ channel, type: "studio:seek", time: resume.time }, origin);
        if (resume.playing) target?.postMessage({ channel, type: "studio:play" }, origin);
      }
    }
    window.addEventListener("message", message);
    return () => window.removeEventListener("message", message);
  }, [channel]);

  useEffect(() => {
    if (!revisionId) return;
    let stopped = false;
    const beat = async () => {
      try {
        const data = await api<{ presence: Presence[] }>(
          `/api/projects/${projectId}/presence`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId, revisionId, cutTime: stateRef.current.time }),
          },
        );
        if (!stopped) setPresence(data.presence);
      } catch {
        // A later heartbeat reports a stable error if the room disappeared.
      }
    };
    void beat();
    const timer = setInterval(beat, 8000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [projectId, revisionId, sessionId]);

  const sendPreview = (type: string, detail: Record<string, unknown> = {}) => {
    if (!previewUrl || !iframe.current?.contentWindow) return;
    const origin = new URL(previewUrl).origin;
    iframe.current.contentWindow.postMessage({ channel, type, ...detail }, origin);
  };

  async function addNote(event: FormEvent) {
    event.preventDefault();
    if (!revisionId || !noteBody.trim()) return;
    setSaving(true);
    setError("");
    try {
      sendPreview("studio:pause");
      await api(`/api/projects/${projectId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revisionId,
          body: noteBody,
          cutTime: state.time,
          frame: state.frame,
          scene: state.scene || "camera",
          sceneTime: state.sceneTime,
        }),
      });
      setNoteBody("");
      await loadReview();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function addCaption(event: FormEvent) {
    event.preventDefault();
    if (!revisionId || !captionAfter.trim()) return;
    setSaving(true);
    setError("");
    try {
      await api(`/api/projects/${projectId}/captions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revisionId,
          before: captionBefore,
          after: captionAfter,
          cutTime: state.time,
          frame: state.frame,
          scene: state.scene || "camera",
          sceneTime: state.sceneTime,
        }),
      });
      setCaptionBefore(captionAfter);
      setCaptionAfter("");
      await loadReview();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function refresh() {
    setSaving(true);
    setError("");
    try {
      const data = await api<{ revision: Revision }>(`/api/projects/${projectId}/revisions`, {
        method: "POST",
      });
      followLatest.current = true;
      await loadProject();
      setRevisionId(data.revision.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React clears currentTarget once the handler yields, so keep the element before any await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setAddingMember(true);
    setError("");
    try {
      await api(`/api/projects/${projectId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: form.get("login"), role: "reviewer" }),
      });
      formElement.reset();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAddingMember(false);
    }
  }

  if (!project) {
    return (
      <main className="app-shell">
        <header className="site-header">
          <Link className="brand" href="/">
            <span className="brand-mark">PF</span>
            Promo Film Studio
          </Link>
        </header>
        <div className="loading-card">{error || "Opening review room…"}</div>
      </main>
    );
  }

  return (
    <main className="workspace">
      <header className="workspace-header">
        <div className="workspace-title">
          <Link className="back" href="/" aria-label="All projects">
            ←
          </Link>
          <div>
            <h1>{project.title}</h1>
            <p>
              {project.repoOwner
                ? `${project.repoOwner}/${project.repoName}`
                : "Plain video project"}
            </p>
          </div>
        </div>
        <div className="workspace-actions">
          <div className="presence-stack" title={`${presence.length} people here`}>
            {presence.map((person) => (
              <span key={`${person.userId}-${person.sessionId}`} title={person.name ?? person.login}>
                {(person.name ?? person.login).slice(0, 1).toUpperCase()}
              </span>
            ))}
          </div>
          <select
            aria-label="Revision"
            value={revisionId}
            onChange={(event) => {
              followLatest.current = event.target.value === project.activeRevisionId;
              setRevisionId(event.target.value);
            }}
          >
            {project.revisions.map((revision) => (
              <option key={revision.id} value={revision.id}>
                {revision.sha.slice(0, 7)} · {revision.message || revision.branch}
              </option>
            ))}
          </select>
          {project.kind === "live" && !showCut ? (
            <button className="secondary" disabled={saving} onClick={refresh}>
              Refresh from GitHub
            </button>
          ) : null}
          <Link className="secondary" href="/signout">
            {user.login}
          </Link>
        </div>
      </header>

      <div className="workspace-grid">
        <section className="viewer-column">
          <div className="viewer">
            {project.kind === "live" && !showCut ? (
              previewUrl ? (
                <iframe
                  ref={iframe}
                  title={`${project.title} live preview`}
                  src={previewUrl}
                  sandbox="allow-scripts allow-same-origin"
                  allow="autoplay; fullscreen"
                />
              ) : (
                <div className="viewer-message">Preparing isolated preview…</div>
              )
            ) : currentCut ? (
              <video
                data-testid="milestone-video"
                controls
                src={`/api/cuts/${currentCut.id}`}
                onTimeUpdate={(event) => {
                  const time = event.currentTarget.currentTime;
                  setState((previous) => ({
                    ...previous,
                    time,
                    frame: Math.floor(time * 30),
                    scene: "video",
                    sceneTime: time,
                  }));
                }}
              />
            ) : (
              <div className="viewer-message">Upload a milestone MP4 to begin.</div>
            )}
            {project.kind === "live" && showCut ? (
              <button
                className="viewer-return"
                onClick={() => {
                  resumeAt.current = { time: stateRef.current.time, playing: false };
                  setShowCut(false);
                  setPreviewEpoch((value) => value + 1);
                }}
              >
                Back to live preview
              </button>
            ) : null}
          </div>

          <div className="review-strip">
            <span className="frame-chip">
              {timecode(state.time)} · frame {state.frame}
            </span>
            <span>{state.scene || "No scene"}</span>
            <span className="muted">Revision {currentRevision?.sha.slice(0, 7)}</span>
            {state.error ? <span className="error-copy">{state.error}</span> : null}
          </div>

          <form className="note-composer" onSubmit={addNote}>
            <label htmlFor="note">Add a note at this frame</label>
            <div className="composer-row">
              <input
                id="note"
                value={noteBody}
                onChange={(event) => setNoteBody(event.target.value)}
                placeholder="What should change here?"
              />
              <button className="primary" disabled={saving || !revisionId} type="submit">
                Pin note
              </button>
            </div>
          </form>

          <section className="caption-panel">
            <div>
              <h2>Caption edit</h2>
              <p>Bound to {timecode(state.time)} on revision {currentRevision?.sha.slice(0, 7)}.</p>
            </div>
            <form onSubmit={addCaption}>
              <input
                aria-label="Current caption"
                value={captionBefore}
                onChange={(event) => setCaptionBefore(event.target.value)}
                placeholder="Current caption"
              />
              <input
                aria-label="Replacement caption"
                value={captionAfter}
                onChange={(event) => setCaptionAfter(event.target.value)}
                placeholder="Replacement caption"
              />
              <button className="secondary" disabled={saving} type="submit">
                Save edit
              </button>
            </form>
          </section>
        </section>

        <aside className="review-sidebar">
          <div className="sidebar-heading">
            <h2>Review notes</h2>
            <span>{notes.filter((note) => note.status !== "resolved").length} open</span>
          </div>
          <div className="notes-list">
            {notes.length ? (
              notes.map((note) => (
                <button
                  className={`review-note ${note.status}`}
                  key={note.id}
                  onClick={() => sendPreview("studio:seek", { time: note.cutTime })}
                >
                  <span className="note-time">{timecode(note.cutTime)}</span>
                  <span className="note-frame">frame {note.frame}</span>
                  <strong>{note.body}</strong>
                  <small>
                    {note.author.name ?? note.author.login} · {note.scene} @{" "}
                    {note.sceneTime.toFixed(2)}s · {note.revision.sha.slice(0, 7)}
                  </small>
                  {note.status === "claimed" ? (
                    <em>Claimed by {note.claimedBy}</em>
                  ) : null}
                  {note.status === "resolved" ? (
                    <em>
                      Resolved · {note.resolvedCommit?.slice(0, 7)} · {note.resolution}
                    </em>
                  ) : null}
                </button>
              ))
            ) : (
              <div className="empty compact">
                <p>No notes yet. Pause the preview and pin the first one.</p>
              </div>
            )}
          </div>

          <div className="sidebar-section">
            <h3>Caption edits</h3>
            {captions.length ? (
              captions.slice(0, 5).map((edit) => (
                <div className="caption-edit" key={edit.id}>
                  <span>frame {edit.frame}</span>
                  <s>{edit.before || "(empty)"}</s>
                  <strong>{edit.after}</strong>
                </div>
              ))
            ) : (
              <p className="muted">None yet.</p>
            )}
          </div>

          <div className="sidebar-section">
            <h3>Milestone cut</h3>
            {currentCut ? (
              <button
                className="cut-card"
                onClick={() => setShowCut(true)}
                data-testid="play-milestone"
              >
                ▶ {currentCut.name} · {(currentCut.size / 1024 / 1024).toFixed(2)} MB
              </button>
            ) : (
              <p className="muted">No MP4 attached to this revision.</p>
            )}
            <form action={`/api/projects/${projectId}/upload`} method="post">
              <label className="upload-link">
                Attach an MP4
                <input
                  hidden
                  type="file"
                  accept="video/mp4"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file || !revisionId) return;
                    setSaving(true);
                    setError("");
                    try {
                      const start = await api<{
                        uploadId: string;
                        chunkCount: number;
                        chunkSize: number;
                      }>(`/api/projects/${projectId}/cuts`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          revisionId,
                          name: file.name,
                          mime: file.type || "video/mp4",
                          size: file.size,
                        }),
                      });
                      for (let part = 0; part < start.chunkCount; part++) {
                        const bytes = file.slice(part * start.chunkSize, (part + 1) * start.chunkSize);
                        const response = await fetch(
                          `/api/projects/${projectId}/cuts/${start.uploadId}/parts/${part}`,
                          {
                            method: "PUT",
                            headers: { "Content-Type": "application/octet-stream" },
                            body: bytes,
                          },
                        );
                        if (!response.ok) {
                          const data = await response.json().catch(() => ({}));
                          throw new Error(data.error ?? "Upload failed");
                        }
                      }
                      await api(`/api/projects/${projectId}/cuts/${start.uploadId}/complete`, {
                        method: "POST",
                      });
                      await loadProject();
                    } catch (reason) {
                      setError(reason instanceof Error ? reason.message : String(reason));
                    } finally {
                      setSaving(false);
                    }
                  }}
                />
              </label>
            </form>
          </div>

          <div className="sidebar-section">
            <h3>Add reviewer</h3>
            <form className="inline-form" onSubmit={addMember}>
              <input name="login" placeholder="GitHub login" required />
              <button disabled={addingMember} type="submit">
                Add
              </button>
            </form>
          </div>
          {error ? <p className="form-error sticky-error">{error}</p> : null}
        </aside>
      </div>
    </main>
  );
}
