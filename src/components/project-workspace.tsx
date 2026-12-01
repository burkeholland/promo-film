"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ArrowLeft,
  Bot,
  CircleCheck,
  Clapperboard,
  FilmIcon,
  Loader,
  MessageSquare,
  Play,
  RefreshCw,
  TriangleAlert,
  Upload,
  UserPlus,
} from "lucide-react";
import { AgentSetup } from "@/components/agent-setup";
import {
  AccountMenu,
  ago,
  api,
  Avatar,
  Dialog,
  message,
  timecode,
  ToastProvider,
  useToast,
  type User,
} from "@/components/ui";

type Revision = {
  id: string;
  sha: string;
  branch: string;
  message: string | null;
  createdAt: string;
};
type Cut = {
  id: string;
  revisionId: string | null;
  name: string;
  mime: string;
  size: number;
};
type Project = {
  id: string;
  title: string;
  kind: "live" | "upload";
  repoOwner: string | null;
  repoName: string | null;
  repoBranch: string | null;
  repoPath: string | null;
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
  createdAt: string;
  revision: { id: string; sha: string };
  author: { login: string; name: string | null };
};
type Presence = {
  userId: string;
  login: string;
  name: string | null;
  image: string | null;
  sessionId: string;
  cutTime: number;
  seenAt: string;
};
type CaptionEdit = {
  id: string;
  before: string;
  after: string;
  cutTime: number;
  frame: number;
  scene: string;
  createdAt: string;
  author: { login: string; name: string | null };
};
type Member = {
  id: string;
  login: string;
  name: string | null;
  image: string | null;
  role: string;
};
type Tab = "notes" | "cuts" | "people";

const FPS = 30;

/** The player's own error text can include capability URLs; reviewers only need the reason. */
function readableError(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\/v\/[^\s/]+\/\S*/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,:])/g, "$1")
    .trim();
}

function where(project: Project) {
  if (!project.repoOwner || !project.repoName) return "MP4 uploads";
  return `${project.repoOwner}/${project.repoName} · ${project.repoBranch}${project.repoPath ? `/${project.repoPath}` : ""}`;
}

const megabytes = (size: number) =>
  size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / 1024 / 1024).toFixed(1)} MB`;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function ProjectWorkspace(props: { projectId: string; user: User }) {
  return (
    <ToastProvider>
      <Workspace {...props} />
    </ToastProvider>
  );
}

function Workspace({ projectId, user }: { projectId: string; user: User }) {
  const toast = useToast();
  const iframe = useRef<HTMLIFrameElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sessionId = useMemo(() => crypto.randomUUID(), []);
  const channel = useMemo(() => crypto.randomUUID().replaceAll("-", ""), []);
  const [project, setProject] = useState<Project | null>(null);
  const [loadError, setLoadError] = useState("");
  const [revisionId, setRevisionId] = useState("");
  const [preview, setPreview] = useState<{
    revisionId: string;
    url: string;
  } | null>(null);
  const [previewError, setPreviewError] = useState("");
  // Bumped to ask for a fresh preview capability: before the current one expires, on Retry, and
  // whenever the iframe mounts again after showing a milestone cut.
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
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [presence, setPresence] = useState<Presence[]>([]);
  const [captions, setCaptions] = useState<CaptionEdit[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [mode, setMode] = useState<"note" | "caption">("note");
  const [noteBody, setNoteBody] = useState("");
  const [captionBefore, setCaptionBefore] = useState("");
  const [captionAfter, setCaptionAfter] = useState("");
  const [tab, setTab] = useState<Tab>("notes");
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [activeNote, setActiveNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [addingMember, setAddingMember] = useState(false);
  const [upload, setUpload] = useState<{
    name: string;
    progress: number;
  } | null>(null);
  const [cutId, setCutId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const followLatest = useRef(true);
  const stateRef = useRef(state);
  const shownRevision = useRef("");
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const currentRevision = project?.revisions.find(
    (revision) => revision.id === revisionId,
  );
  const shownCut = cutId
    ? project?.cuts.find((cut) => cut.id === cutId)
    : undefined;
  const uploadCut =
    project?.kind === "upload"
      ? (project.cuts.find((cut) => cut.revisionId === revisionId) ??
        project.cuts[0])
      : undefined;
  const playingCut = shownCut ?? uploadCut;
  const live = project?.kind === "live" && !shownCut;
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
      api<{ edits: { edit: CaptionEdit; author: CaptionEdit["author"] }[] }>(
        `/api/projects/${projectId}/captions`,
      ),
    ]);
    setNotes(noteData.notes);
    setPresence(presenceData.presence);
    setCaptions(
      captionData.edits.map(({ edit, author }) => ({ ...edit, author })),
    );
  }, [projectId]);

  const loadMembers = useCallback(async () => {
    const data = await api<{ members: Member[] }>(
      `/api/projects/${projectId}/members`,
    );
    setMembers(data.members);
  }, [projectId]);

  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => Promise.all([loadProject(), loadReview(), loadMembers()]))
      .catch((reason) => {
        if (active) setLoadError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [loadProject, loadReview, loadMembers]);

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
    void api<{ previewUrl: string; expiresAt: string }>(
      `/api/projects/${projectId}/preview`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revisionId }),
      },
    )
      .then((result) => {
        if (!active) return;
        setPreviewError("");
        // A new capability reloads the frame: carry the playhead over on the same revision.
        if (
          shownRevision.current === revisionId &&
          stateRef.current.total > 0 &&
          !resumeAt.current
        ) {
          resumeAt.current = {
            time: stateRef.current.time,
            playing: stateRef.current.playing,
          };
        }
        shownRevision.current = revisionId;
        setPreview({
          revisionId,
          url: `${result.previewUrl}?channel=${channel}`,
        });
        const wait = Date.parse(result.expiresAt) - Date.now() - 60_000;
        renew = setTimeout(
          () => setPreviewEpoch((value) => value + 1),
          Math.max(5_000, wait),
        );
      })
      .catch((reason) => {
        if (active) setPreviewError(message(reason));
      });
    return () => {
      active = false;
      clearTimeout(renew);
    };
  }, [channel, project?.kind, projectId, revisionId, previewEpoch]);

  const focusComposer = useCallback(() => {
    setMode("note");
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (
        !event.data ||
        event.data.channel !== channel ||
        event.data.source !== "promo-film-preview"
      ) {
        return;
      }
      if (!iframe.current || event.source !== iframe.current.contentWindow)
        return;
      if (
        (event.data.type === "state" || event.data.type === "note") &&
        event.data.state
      ) {
        setState(event.data.state);
      }
      if (event.data.type === "note") focusComposer();
      if (
        event.data.type === "ready" &&
        resumeAt.current &&
        iframe.current.src
      ) {
        const resume = resumeAt.current;
        resumeAt.current = null;
        const origin = new URL(iframe.current.src).origin;
        const target = iframe.current.contentWindow;
        target?.postMessage(
          { channel, type: "studio:seek", time: resume.time },
          origin,
        );
        if (resume.playing)
          target?.postMessage({ channel, type: "studio:play" }, origin);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channel, focusComposer]);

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
            body: JSON.stringify({
              sessionId,
              revisionId,
              cutTime: stateRef.current.time,
            }),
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

  const sendPreview = useCallback(
    (type: string, detail: Record<string, unknown> = {}) => {
      if (!previewUrl || !iframe.current?.contentWindow) return;
      const origin = new URL(previewUrl).origin;
      iframe.current.contentWindow.postMessage(
        { channel, type, ...detail },
        origin,
      );
    },
    [channel, previewUrl],
  );

  const seek = useCallback(
    (time: number) => {
      const video = document.querySelector<HTMLVideoElement>(
        '[data-testid="milestone-video"]',
      );
      if (video) {
        video.currentTime = time;
        video.pause();
        return;
      }
      sendPreview("studio:pause");
      sendPreview("studio:seek", { time });
    },
    [sendPreview],
  );

  // Space plays, arrows step a frame (Shift: a second), N writes a note. Typing is never captured.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        isTyping(event.target) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (document.querySelector("dialog[open]")) return;
      if (
        (event.target as HTMLElement | null)?.closest(
          'button, a, [role="tab"]',
        ) &&
        event.key === " "
      )
        return;
      const now = stateRef.current;
      if (event.key === " ") {
        event.preventDefault();
        sendPreview(now.playing ? "studio:pause" : "studio:play");
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if ((event.target as HTMLElement | null)?.closest('[role="tablist"]'))
          return;
        event.preventDefault();
        const step =
          (event.shiftKey ? 1 : 1 / FPS) * (event.key === "ArrowLeft" ? -1 : 1);
        seek(Math.max(0, Math.min(now.total || Infinity, now.time + step)));
      } else if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        sendPreview("studio:pause");
        focusComposer();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusComposer, seek, sendPreview]);

  const pin = () => ({
    revisionId,
    cutTime: state.time,
    frame: state.frame,
    scene: state.scene || "camera",
    sceneTime: state.sceneTime,
  });

  async function addNote(event?: FormEvent) {
    event?.preventDefault();
    if (!revisionId || !noteBody.trim() || saving) return;
    setSaving(true);
    try {
      sendPreview("studio:pause");
      await api(`/api/projects/${projectId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...pin(), body: noteBody }),
      });
      setNoteBody("");
      await loadReview();
      setTab("notes");
      toast(`Note pinned at frame ${state.frame}`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setSaving(false);
    }
  }

  async function addCaption(event?: FormEvent) {
    event?.preventDefault();
    if (!revisionId || !captionAfter.trim() || saving) return;
    setSaving(true);
    try {
      await api(`/api/projects/${projectId}/captions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...pin(),
          before: captionBefore,
          after: captionAfter,
        }),
      });
      setCaptionBefore(captionAfter);
      setCaptionAfter("");
      await loadReview();
      setTab("notes");
      toast("Caption edit saved");
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setSaving(false);
    }
  }

  const submitOnShortcut = (event: ReactKeyboardEvent, submit: () => void) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  async function refresh() {
    setRefreshing(true);
    try {
      const data = await api<{ revision: Revision }>(
        `/api/projects/${projectId}/revisions`,
        { method: "POST" },
      );
      followLatest.current = true;
      await loadProject();
      setRevisionId(data.revision.id);
      toast(`Showing ${data.revision.sha.slice(0, 7)}`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setRefreshing(false);
    }
  }

  async function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React clears currentTarget once the handler yields, so keep the element before any await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const login = String(form.get("login") ?? "").trim();
    setAddingMember(true);
    try {
      await api(`/api/projects/${projectId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login, role: "reviewer" }),
      });
      formElement.reset();
      await loadMembers();
      toast(`Added ${login} as a reviewer`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setAddingMember(false);
    }
  }

  async function uploadFile(file: File) {
    if (!revisionId) return;
    setUpload({ name: file.name, progress: 0 });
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
        const bytes = file.slice(
          part * start.chunkSize,
          (part + 1) * start.chunkSize,
        );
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
        setUpload({ name: file.name, progress: (part + 1) / start.chunkCount });
      }
      await api(`/api/projects/${projectId}/cuts/${start.uploadId}/complete`, {
        method: "POST",
      });
      await loadProject();
      toast(`Uploaded ${file.name}`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setUpload(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const people = useMemo(() => {
    const byUser = new Map<string, Presence>();
    for (const person of presence) {
      const seen = byUser.get(person.userId);
      if (!seen || Date.parse(person.seenAt) > Date.parse(seen.seenAt))
        byUser.set(person.userId, person);
    }
    return [...byUser.values()];
  }, [presence]);

  const openCount =
    notes?.filter((note) => note.status !== "resolved").length ?? 0;
  const items = useMemo(() => {
    const list: (
      { kind: "note"; note: Note } | { kind: "caption"; edit: CaptionEdit }
    )[] = [];
    for (const note of notes ?? []) {
      if (filter === "open" && note.status === "resolved") continue;
      list.push({ kind: "note", note });
    }
    if (filter === "all")
      for (const edit of captions) list.push({ kind: "caption", edit });
    const time = (item: (typeof list)[number]) =>
      item.kind === "note" ? item.note.cutTime : item.edit.cutTime;
    return list.sort((a, b) => time(a) - time(b));
  }, [captions, filter, notes]);

  if (!project) {
    return (
      <main className="ws">
        <header className="ws-bar">
          <Link className="icon-btn" href="/" aria-label="All projects">
            <ArrowLeft />
          </Link>
          <div className="ws-title">
            {loadError ? null : (
              <div className="skeleton" style={{ width: 220, height: 18 }} />
            )}
          </div>
          <AccountMenu user={user} />
        </header>
        {loadError ? (
          <div className="page narrow">
            <div className="empty">
              <span className="empty-icon" aria-hidden="true">
                <TriangleAlert />
              </span>
              <h1 className="wordmark" style={{ fontSize: 20 }}>
                Couldn&apos;t open this project
              </h1>
              <p>{loadError}</p>
              <Link className="btn btn-outline" href="/">
                Back to projects
              </Link>
            </div>
          </div>
        ) : (
          <div
            className="ws-main"
            aria-busy="true"
            aria-label="Loading project"
          >
            <div className="stage-col">
              <div className="stage skeleton" />
              <div className="skeleton" style={{ height: 112 }} />
            </div>
            <aside className="side" />
          </div>
        )}
      </main>
    );
  }

  const stageError = live
    ? previewError || (state.error ? readableError(state.error) : "")
    : "";

  return (
    <main className="ws">
      <header className="ws-bar">
        <Link className="icon-btn" href="/" aria-label="All projects">
          <ArrowLeft />
        </Link>
        <div className="ws-title">
          <h1 className="wordmark">{project.title}</h1>
          <span className="mono hide-sm">{where(project)}</span>
        </div>
        <div className="ws-actions">
          <div
            className="presence-stack"
            role="group"
            aria-label={`${people.length} here now`}
          >
            {people.slice(0, 4).map((person) => (
              <Avatar
                key={person.userId}
                login={person.login}
                name={person.name}
                image={person.image}
                title={person.login}
              />
            ))}
            {people.length > 4 ? (
              <span className="avatar" style={{ background: "var(--ink-3)" }}>
                +{people.length - 4}
              </span>
            ) : null}
          </div>
          {project.kind === "live" || project.revisions.length > 1 ? (
            <>
              <label className="sr-only" htmlFor="revision">
                Revision
              </label>
              <select
                id="revision"
                className="select revision-select mono"
                value={revisionId}
                onChange={(event) => {
                  followLatest.current =
                    event.target.value === project.activeRevisionId;
                  setRevisionId(event.target.value);
                }}
              >
                {project.revisions.map((revision) => (
                  <option key={revision.id} value={revision.id}>
                    {revision.sha.slice(0, 7)} ·{" "}
                    {revision.message || revision.branch}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {project.kind === "live" ? (
            <button
              className="icon-btn"
              aria-label="Get the latest commit from GitHub"
              title="Get the latest commit from GitHub"
              disabled={refreshing}
              onClick={refresh}
            >
              <RefreshCw className={refreshing ? "spin" : undefined} />
            </button>
          ) : null}
          <button
            className="btn btn-outline btn-sm"
            onClick={() => setConnecting(true)}
            aria-label="Connect agent"
          >
            <Bot aria-hidden="true" />
            <span className="hide-sm">Connect agent</span>
          </button>
          <AccountMenu user={user} />
        </div>
      </header>

      <div className="ws-main">
        <section className="stage-col" aria-label="Preview">
          <div className="stage">
            {live ? (
              previewUrl ? (
                <iframe
                  ref={iframe}
                  title={`${project.title} live preview`}
                  src={previewUrl}
                  sandbox="allow-scripts allow-same-origin"
                  allow="autoplay; fullscreen"
                />
              ) : null
            ) : playingCut ? (
              <video
                key={playingCut.id}
                data-testid="milestone-video"
                controls
                src={`/api/cuts/${playingCut.id}`}
                onTimeUpdate={(event) => {
                  const { currentTime: time, duration } = event.currentTarget;
                  setState((previous) => ({
                    ...previous,
                    time,
                    total: duration || previous.total,
                    frame: Math.floor(time * FPS),
                    scene: "video",
                    sceneTime: time,
                  }));
                }}
              />
            ) : null}
            {live && !previewUrl && !stageError ? (
              <div className="stage-overlay" role="status">
                <div className="inner">
                  <Loader className="lg spin" aria-hidden="true" />
                  <p>Loading the film…</p>
                </div>
              </div>
            ) : null}
            {stageError ? (
              <div className="stage-overlay" role="alert">
                <div className="inner">
                  <TriangleAlert className="lg" aria-hidden="true" />
                  <h2>Couldn&apos;t load the film</h2>
                  <p>{stageError}</p>
                  <p>
                    Check that this folder holds film/edit.mjs at{" "}
                    {currentRevision?.sha.slice(0, 7)}.
                  </p>
                  <button
                    className="btn btn-outline btn-sm"
                    onClick={() => {
                      setPreviewError("");
                      setState((previous) => ({ ...previous, error: "" }));
                      setPreviewEpoch((value) => value + 1);
                    }}
                  >
                    <RefreshCw aria-hidden="true" /> Try again
                  </button>
                </div>
              </div>
            ) : null}
            {!live && !playingCut ? (
              <div className="stage-overlay">
                <div className="inner">
                  <FilmIcon className="lg" aria-hidden="true" />
                  <h2>No video yet</h2>
                  <p>Upload an MP4 to start the review.</p>
                  <button
                    className="btn btn-outline btn-sm"
                    onClick={() => fileRef.current?.click()}
                  >
                    <Upload aria-hidden="true" /> Upload MP4
                  </button>
                </div>
              </div>
            ) : null}
            {shownCut && project.kind === "live" ? (
              <button
                className="btn btn-outline btn-sm stage-back"
                onClick={() => {
                  resumeAt.current = {
                    time: stateRef.current.time,
                    playing: false,
                  };
                  setCutId(null);
                  setPreviewEpoch((value) => value + 1);
                }}
              >
                <ArrowLeft aria-hidden="true" /> Back to live preview
              </button>
            ) : null}
          </div>

          {live || playingCut ? (
            <form
              className="composer"
              onSubmit={mode === "note" ? addNote : addCaption}
              aria-label={mode === "note" ? "Add a note" : "Suggest a caption"}
            >
              <div className="composer-head">
                <div className="review-strip" aria-live="off">
                  <span className="frame-chip">
                    {timecode(state.time)} · frame {state.frame}
                  </span>
                  <span className="pill">{state.scene || "camera"}</span>
                  {currentRevision ? (
                    <span className="mono">
                      {currentRevision.sha.slice(0, 7)}
                    </span>
                  ) : null}
                </div>
                <div
                  className="segmented"
                  role="group"
                  aria-label="What to add"
                >
                  <button
                    type="button"
                    aria-pressed={mode === "note"}
                    onClick={() => setMode("note")}
                  >
                    Note
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === "caption"}
                    onClick={() => setMode("caption")}
                  >
                    Caption
                  </button>
                </div>
              </div>
              {mode === "note" ? (
                <textarea
                  ref={composerRef}
                  className="textarea"
                  aria-label="Add a note at this frame"
                  placeholder="What should change at this frame?"
                  rows={2}
                  value={noteBody}
                  maxLength={4000}
                  onChange={(event) => {
                    if (!noteBody && state.playing) sendPreview("studio:pause");
                    setNoteBody(event.target.value);
                  }}
                  onKeyDown={(event) =>
                    submitOnShortcut(event, () => void addNote())
                  }
                />
              ) : (
                <div className="composer-caption">
                  <input
                    className="input"
                    aria-label="Current caption"
                    placeholder="Current caption"
                    value={captionBefore}
                    onChange={(event) => setCaptionBefore(event.target.value)}
                  />
                  <input
                    className="input"
                    aria-label="Replacement caption"
                    placeholder="New caption"
                    value={captionAfter}
                    onChange={(event) => {
                      if (!captionAfter && state.playing)
                        sendPreview("studio:pause");
                      setCaptionAfter(event.target.value);
                    }}
                    onKeyDown={(event) =>
                      submitOnShortcut(event, () => void addCaption())
                    }
                  />
                </div>
              )}
              <div className="composer-foot">
                <span className="hint hide-sm">
                  <kbd>N</kbd> new note · <kbd>Space</kbd> play · <kbd>←</kbd>
                  <kbd>→</kbd> frame · <kbd>Ctrl</kbd>
                  <kbd>Enter</kbd> send
                </span>
                <span className="mobile-only" />
                <button
                  className="btn btn-primary btn-sm"
                  type="submit"
                  disabled={
                    saving ||
                    !revisionId ||
                    !(mode === "note" ? noteBody.trim() : captionAfter.trim())
                  }
                >
                  {mode === "note" ? "Pin note" : "Save edit"}
                </button>
              </div>
            </form>
          ) : null}
        </section>

        <aside className="side" aria-label="Review">
          <Tabs
            tab={tab}
            setTab={setTab}
            counts={{
              notes: openCount,
              cuts: project.cuts.length,
              people: people.length,
            }}
          />
          <div
            className="panel"
            role="tabpanel"
            id={`panel-${tab}`}
            aria-labelledby={`tab-${tab}`}
          >
            {tab === "notes" ? (
              <>
                <div className="panel-tools">
                  <span className="muted" style={{ fontSize: 12 }}>
                    {openCount} open · {(notes?.length ?? 0) - openCount}{" "}
                    resolved
                  </span>
                  <div className="segmented" role="group" aria-label="Show">
                    <button
                      type="button"
                      aria-pressed={filter === "all"}
                      onClick={() => setFilter("all")}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      aria-pressed={filter === "open"}
                      onClick={() => setFilter("open")}
                    >
                      Open
                    </button>
                  </div>
                </div>
                <div className="panel-body">
                  {notes === null ? (
                    [0, 1, 2].map((index) => (
                      <div
                        className="skeleton"
                        style={{ height: 76, margin: 4 }}
                        key={index}
                      />
                    ))
                  ) : items.length ? (
                    items.map((item) =>
                      item.kind === "note" ? (
                        <NoteCard
                          key={item.note.id}
                          note={item.note}
                          active={activeNote === item.note.id}
                          onSeek={() => {
                            setActiveNote(item.note.id);
                            seek(item.note.cutTime);
                          }}
                        />
                      ) : (
                        <CaptionCard
                          key={item.edit.id}
                          edit={item.edit}
                          onSeek={() => seek(item.edit.cutTime)}
                        />
                      ),
                    )
                  ) : (
                    <div className="panel-empty">
                      {filter === "open" && notes.length ? (
                        <>
                          <CircleCheck aria-hidden="true" />
                          <strong>All notes resolved</strong>
                        </>
                      ) : (
                        <>
                          <MessageSquare aria-hidden="true" />
                          <strong>No notes yet</strong>
                          <span>
                            {live || playingCut ? (
                              <>
                                Pause on a frame and press <kbd>N</kbd>.
                              </>
                            ) : (
                              "Notes appear once a video is uploaded."
                            )}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : tab === "cuts" ? (
              <div className="panel-body padded">
                {project.cuts.length ? (
                  <div style={{ display: "grid", gap: 2, margin: "0 -8px" }}>
                    {project.cuts.map((cut, index) => {
                      const revision = project.revisions.find(
                        (item) => item.id === cut.revisionId,
                      );
                      return (
                        <div
                          className={`cut-row${playingCut?.id === cut.id ? " active" : ""}`}
                          key={cut.id}
                        >
                          <span className="cut-thumb" aria-hidden="true">
                            <Clapperboard />
                          </span>
                          <span style={{ minWidth: 0 }}>
                            <strong>{cut.name}</strong>
                            <small>
                              {megabytes(cut.size)}
                              {revision ? ` · ${revision.sha.slice(0, 7)}` : ""}
                            </small>
                          </span>
                          <button
                            className="btn btn-outline btn-sm"
                            data-testid={
                              index === 0 ? "play-milestone" : undefined
                            }
                            onClick={() => setCutId(cut.id)}
                          >
                            <Play aria-hidden="true" /> Play
                            <span className="sr-only"> {cut.name}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="muted">
                    No cuts yet. Agents can attach one with attach_cut, or
                    upload an MP4.
                  </p>
                )}
                {upload ? (
                  <div className="field" role="status">
                    <span>
                      Uploading {upload.name} ·{" "}
                      {Math.round(upload.progress * 100)}%
                    </span>
                    <div className="progress">
                      <span style={{ width: `${upload.progress * 100}%` }} />
                    </div>
                  </div>
                ) : (
                  <label className="dropzone">
                    <Upload aria-hidden="true" />
                    <strong>Upload an MP4</strong>
                    <span>
                      Attached to{" "}
                      {currentRevision?.sha.slice(0, 7) ?? "this revision"}
                    </span>
                    <input
                      ref={fileRef}
                      className="sr-only"
                      type="file"
                      accept="video/mp4"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void uploadFile(file);
                      }}
                    />
                  </label>
                )}
              </div>
            ) : (
              <div className="panel-body padded">
                <section>
                  <h2 className="label" style={{ marginBottom: 4 }}>
                    Here now
                  </h2>
                  {people.map((person) => (
                    <div className="person" key={person.userId}>
                      <Avatar
                        login={person.login}
                        name={person.name}
                        image={person.image}
                      />
                      <span className="who">
                        <strong>
                          {person.name || person.login}
                          {person.userId === user.id ? " (you)" : ""}
                        </strong>
                        <small>At {timecode(person.cutTime)}</small>
                      </span>
                      <span className="online" aria-label="Online" />
                    </div>
                  ))}
                </section>
                <section>
                  <h2 className="label" style={{ marginBottom: 4 }}>
                    Reviewers
                  </h2>
                  {members.length ? (
                    members.map((member) => (
                      <div className="person" key={member.id}>
                        <Avatar
                          login={member.login}
                          name={member.name}
                          image={member.image}
                        />
                        <span className="who">
                          <strong>{member.name || member.login}</strong>
                          <small>@{member.login}</small>
                        </span>
                        <span className="pill">{member.role}</span>
                      </div>
                    ))
                  ) : (
                    <p className="muted">Only you so far.</p>
                  )}
                </section>
                <form className="inline-form" onSubmit={addMember}>
                  <input
                    className="input"
                    name="login"
                    aria-label="GitHub login"
                    placeholder="GitHub login"
                    required
                    autoComplete="off"
                  />
                  <button
                    className="btn btn-outline"
                    disabled={addingMember}
                    type="submit"
                  >
                    <UserPlus aria-hidden="true" /> Add
                  </button>
                </form>
              </div>
            )}
          </div>
        </aside>
      </div>
      {project.kind === "upload" && tab !== "cuts" ? (
        <input
          ref={fileRef}
          className="sr-only"
          type="file"
          accept="video/mp4"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void uploadFile(file);
          }}
        />
      ) : null}
      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Connect an AI agent"
        description="Your agent can read these notes, see the exact frame, and resolve each one with a commit."
        wide
      >
        <AgentSetup project={{ id: project.id, title: project.title }} />
      </Dialog>
    </main>
  );
}

function Tabs({
  tab,
  setTab,
  counts,
}: {
  tab: Tab;
  setTab: (tab: Tab) => void;
  counts: Record<Tab, number>;
}) {
  const order: Tab[] = ["notes", "cuts", "people"];
  const labels: Record<Tab, string> = {
    notes: "Notes",
    cuts: "Cuts",
    people: "People",
  };
  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="Review panels"
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const next =
          order[
            (order.indexOf(tab) +
              (event.key === "ArrowRight" ? 1 : -1) +
              order.length) %
              order.length
          ];
        setTab(next);
        document.getElementById(`tab-${next}`)?.focus();
      }}
    >
      {order.map((key) => (
        <button
          key={key}
          id={`tab-${key}`}
          className="tab"
          role="tab"
          aria-selected={tab === key}
          aria-controls={`panel-${key}`}
          tabIndex={tab === key ? 0 : -1}
          onClick={() => setTab(key)}
        >
          {labels[key]}
          {counts[key] ? <span className="count">{counts[key]}</span> : null}
        </button>
      ))}
    </div>
  );
}

function NoteCard({
  note,
  active,
  onSeek,
}: {
  note: Note;
  active: boolean;
  onSeek: () => void;
}) {
  return (
    <article
      className={`note ${note.status}${active ? " active" : ""}`}
      aria-label={`Note at ${timecode(note.cutTime)}`}
    >
      <div className="note-head">
        <Avatar login={note.author.login} name={note.author.name} size="sm" />
        <span className="who">{note.author.name || note.author.login}</span>
        <span className="when">{ago(note.createdAt)}</span>
        <span className="grow" />
        {note.status === "claimed" ? (
          <span className="pill pill-warning">
            <Bot aria-hidden="true" />
            {note.claimedBy ?? "Claimed"}
          </span>
        ) : note.status === "resolved" ? (
          <span className="pill pill-success">Resolved</span>
        ) : null}
        <button
          className="seek"
          onClick={onSeek}
          aria-label={`Go to ${timecode(note.cutTime)}, frame ${note.frame}`}
        >
          <Play aria-hidden="true" />
          {timecode(note.cutTime)}
        </button>
      </div>
      <p className="note-body">{note.body}</p>
      <span className="note-meta mono">
        frame {note.frame} · {note.scene} @ {note.sceneTime.toFixed(2)}s ·{" "}
        {note.revision.sha.slice(0, 7)}
      </span>
      {note.status === "resolved" ? (
        <div className="note-resolution">
          <CircleCheck aria-hidden="true" />
          <span>
            {note.resolution}
            {note.resolvedCommit ? (
              <span className="mono"> · {note.resolvedCommit.slice(0, 7)}</span>
            ) : null}
          </span>
        </div>
      ) : null}
    </article>
  );
}

function CaptionCard({
  edit,
  onSeek,
}: {
  edit: CaptionEdit;
  onSeek: () => void;
}) {
  return (
    <article
      className="note"
      aria-label={`Caption edit at ${timecode(edit.cutTime)}`}
    >
      <div className="note-head">
        <Avatar login={edit.author.login} name={edit.author.name} size="sm" />
        <span className="who">{edit.author.name || edit.author.login}</span>
        <span className="when">{ago(edit.createdAt)}</span>
        <span className="grow" />
        <span className="pill">Caption</span>
        <button
          className="seek"
          onClick={onSeek}
          aria-label={`Go to ${timecode(edit.cutTime)}, frame ${edit.frame}`}
        >
          <Play aria-hidden="true" />
          {timecode(edit.cutTime)}
        </button>
      </div>
      <div className="caption-diff">
        {edit.before ? <s>{edit.before}</s> : null}
        <span>{edit.after}</span>
      </div>
    </article>
  );
}
