"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Bot,
  Captions,
  Check,
  ChevronDown,
  Download,
  Eye,
  FilmIcon,
  Globe,
  History,
  LayoutGrid,
  Loader,
  Lock,
  Maximize,
  RefreshCw,
  Settings,
  Trash2,
  TriangleAlert,
  Upload,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { AgentSetup } from "@/components/agent-setup";
import { GrowingTextarea } from "@/components/growing-textarea";
import { renderStatus } from "@/components/render-status";
import {
  INVITE_ROLES,
  PeoplePicker,
  ROLE_LABELS,
  type InviteRole,
  type Person,
  type ProjectRole,
} from "@/components/people-picker";
import {
  BotFace,
  CheckView,
  NotesPanel,
  openStills,
  short,
  Thread,
  Versions,
  type Activity,
  type CaptionEdit,
  type Filter,
  type Member,
  type Note,
  type Target,
} from "@/components/notes";
import {
  AccountMenu,
  api,
  Avatar,
  Brand,
  CopyButton,
  Dialog,
  ErrorBanner,
  message,
  timecode,
  ToastProvider,
  useMenu,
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
  createdAt?: string;
  hasCaptions?: boolean;
};
type Render = {
  id: string;
  state: "queued" | "running" | "done" | "failed";
  stage: string;
  progress: number;
  error: string | null;
  cutId: string | null;
  revisionId: string | null;
  startedAt?: string | null;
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
  render?: Render | null;
  renderEnabled?: boolean;
  linkAccess?: boolean;
};
type Part = { start: number; length: number; scene: string };
type PreviewState = {
  time: number;
  total: number;
  frame: number;
  scene: string;
  sceneTime: number;
  playing: boolean;
  loading: boolean;
  error: string;
  parts?: Part[];
  caption?: string;
  line?: string;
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
type FixToast = { sha: string; revisionId: string; by: string; noteIds: string[] };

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

const fixKey = (note: Note) => `${note.id}:${note.fixRevisionId}`;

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
  // whenever the iframe mounts again after showing a milestone cut or a fix check.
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
  const [muted, setMuted] = useState(false);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [presence, setPresence] = useState<Presence[]>([]);
  const [captions, setCaptions] = useState<CaptionEdit[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [myRole, setMyRole] = useState<ProjectRole>("reviewer");
  const [invitee, setInvitee] = useState<Person | null>(null);
  const [inviteRole, setInviteRole] = useState<InviteRole>("reviewer");
  const [mode, setMode] = useState<"note" | "caption">("note");
  const [noteBody, setNoteBody] = useState("");
  const [captionBefore, setCaptionBefore] = useState("");
  const [captionAfter, setCaptionAfter] = useState("");
  const [view, setView] = useState<"feed" | "inbox">("feed");
  const [filter, setFilter] = useState<Filter>("ready");
  const [dialog, setDialog] = useState<"share" | "versions" | "delete" | null>(null);
  // Signed in through "Anyone with the link": the video and nothing else.
  const [watchOnly, setWatchOnly] = useState(false);
  const watchRef = useRef(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const playerRef = useRef<HTMLDivElement>(null);
  const [openNoteId, setOpenNoteId] = useState("");
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [checking, setChecking] = useState<{ noteId: string; queue: string[] } | null>(null);
  const [fixToast, setFixToast] = useState<FixToast | null>(null);
  const seenFixes = useRef<Set<string> | null>(null);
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
  const checkNote = checking
    ? notes?.find((note) => note.id === checking.noteId && note.fixRevisionId)
    : undefined;
  const live = project?.kind === "live" && !shownCut && !checkNote;
  const previewUrl = preview?.revisionId === revisionId ? preview.url : "";

  const loadProject = useCallback(async () => {
    const data = await api<{ project: Project; role: ProjectRole | null }>(
      `/api/projects/${projectId}`,
    );
    setProject(data.project);
    if (data.role) setMyRole(data.role);
    watchRef.current = !data.role;
    setWatchOnly(!data.role);
    setRevisionId((value) =>
      !value || followLatest.current || !data.role ? data.project.activeRevisionId : value,
    );
    return data.role;
  }, [projectId]);

  const loadReview = useCallback(async () => {
    const [noteData, presenceData, captionData] = await Promise.all([
      api<{ notes: Note[]; activity: Activity[] }>(
        `/api/projects/${projectId}/notes?activity=1`,
      ),
      api<{ presence: Presence[] }>(`/api/projects/${projectId}/presence`),
      api<{ edits: { edit: CaptionEdit; author: CaptionEdit["author"] }[] }>(
        `/api/projects/${projectId}/captions`,
      ),
    ]);
    setNotes(noteData.notes);
    setActivity(noteData.activity);
    setPresence(presenceData.presence);
    setCaptions(
      captionData.edits.map(({ edit, author }) => ({ ...edit, author })),
    );
    // A fix that arrives while the page is open gets a toast; fixes that were already there don't.
    const ready = noteData.notes.filter(
      (note) => note.status === "ready" && note.fixRevisionId,
    );
    if (!seenFixes.current) {
      seenFixes.current = new Set(ready.map(fixKey));
      return;
    }
    const fresh = ready.filter((note) => !seenFixes.current!.has(fixKey(note)));
    for (const note of fresh) seenFixes.current.add(fixKey(note));
    const theirs = fresh.filter(
      (note) => note.assigneeKind === "agent" || note.claimedByUserId !== user.id,
    );
    if (!theirs.length) return;
    const newest = theirs[theirs.length - 1];
    setFixToast({
      sha: newest.fixCommit ?? "",
      revisionId: newest.fixRevisionId!,
      by: newest.assignee?.kind === "agent" ? "Copilot" : (newest.assignee?.name ?? "Someone"),
      noteIds: ready
        .filter((note) => note.fixCommit === newest.fixCommit)
        .map((note) => note.id),
    });
  }, [projectId, user.id]);

  const loadMembers = useCallback(async () => {
    const data = await api<{ members: Member[]; role: ProjectRole }>(
      `/api/projects/${projectId}/members`,
    );
    setMembers(data.members);
    setMyRole(data.role);
  }, [projectId]);

  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => loadProject())
      .then((role) => (role ? Promise.all([loadReview(), loadMembers()]) : undefined))
      .catch((reason) => {
        if (active) setLoadError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [loadProject, loadReview, loadMembers]);

  useEffect(() => {
    const timer = setInterval(() => {
      const wasWatching = watchRef.current;
      void Promise.all([loadProject(), wasWatching ? null : loadReview()])
        .then(([role]) =>
          // Someone watching by link was just added: load what members see.
          wasWatching && role ? Promise.all([loadReview(), loadMembers()]) : undefined,
        )
        .catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [loadProject, loadReview, loadMembers]);

  // A render finishes on another machine: say so when its state changes under the poll.
  const lastRender = useRef<Render | null | undefined>(undefined);
  const renderState = project?.render;
  useEffect(() => {
    const before = lastRender.current;
    lastRender.current = renderState ?? null;
    if (!before || !renderState || before.id !== renderState.id) return;
    if (before.state === renderState.state || (before.state !== "queued" && before.state !== "running")) return;
    if (renderState.state === "done") toast("The MP4 is ready in the MP4 menu");
    if (renderState.state === "failed") toast(renderState.error ?? "The render failed", "error");
  }, [renderState, toast]);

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
          url: `${result.previewUrl}?channel=${channel}&bare=1`,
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
    setOpenNoteId("");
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
      if (event.data.type === "ready") openStills();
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
    if (!revisionId || watchOnly) return;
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
  }, [projectId, revisionId, sessionId, watchOnly]);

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

  const togglePlay = useCallback(() => {
    sendPreview(stateRef.current.playing ? "studio:pause" : "studio:play");
  }, [sendPreview]);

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
      if (checking) return;
      if (
        (event.target as HTMLElement | null)?.closest(
          'button, a, [role="tab"], [role="radio"]',
        ) &&
        event.key === " "
      )
        return;
      const now = stateRef.current;
      if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (
          (event.target as HTMLElement | null)?.closest(
            '[role="tablist"], [role="menu"], [role="radiogroup"]',
          )
        )
          return;
        event.preventDefault();
        const step =
          (event.shiftKey ? 1 : 1 / FPS) * (event.key === "ArrowLeft" ? -1 : 1);
        seek(Math.max(0, Math.min(now.total || Infinity, now.time + step)));
      } else if (event.key.toLowerCase() === "n" && !watchRef.current) {
        event.preventDefault();
        sendPreview("studio:pause");
        focusComposer();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [checking, focusComposer, seek, sendPreview, togglePlay]);

  const pin = () => ({
    // A note left on an MP4 belongs to the version that MP4 was made from.
    revisionId: playingCut?.revisionId ?? revisionId,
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
      setOpenNoteId("");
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
      setOpenNoteId("");
      toast("Caption edit saved");
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setSaving(false);
    }
  }

  const submitOnEnter = (event: ReactKeyboardEvent, submit: () => void) => {
    if (event.key === "Enter" && !event.shiftKey) {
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
    if (!invitee) return;
    const { login } = invitee;
    setAddingMember(true);
    try {
      await api(`/api/projects/${projectId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login, role: inviteRole }),
      });
      setInvitee(null);
      await loadMembers();
      toast(`Added ${login} as ${inviteRole === "editor" ? "an editor" : `a ${inviteRole}`}`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setAddingMember(false);
    }
  }

  async function changeMemberRole(member: Member, role: InviteRole) {
    try {
      await api(`/api/projects/${projectId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: member.login, role }),
      });
      await loadMembers();
      toast(`${member.login} is now ${role === "editor" ? "an editor" : `a ${role}`}`);
    } catch (reason) {
      toast(message(reason), "error");
    }
  }

  async function removeMember(member: Member) {
    try {
      await api(`/api/projects/${projectId}/members/${member.id}`, { method: "DELETE" });
      await loadMembers();
      toast(`Removed ${member.login}`);
    } catch (reason) {
      toast(message(reason), "error");
    }
  }

  async function setGeneralAccess(linkAccess: boolean) {
    setSavingAccess(true);
    try {
      await api(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkAccess }),
      });
      await loadProject();
      toast(linkAccess ? "Anyone signed in with the link can watch" : "Only people added can open it");
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setSavingAccess(false);
    }
  }

  async function startRender() {
    try {
      await api(`/api/projects/${projectId}/renders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revisionId }),
      });
      await loadProject();
    } catch (reason) {
      toast(message(reason), "error");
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

  // Leaving a milestone cut or a fix check mounts the live frame again with a fresh capability.
  const backToLive = () => {
    resumeAt.current = { time: stateRef.current.time, playing: false };
    setPreviewEpoch((value) => value + 1);
  };

  function openNote(note: Note) {
    setOpenNoteId(note.id);
    setSendBackOpen(false);
    seek(note.cutTime);
  }

  function startCheck(noteIds: string[]) {
    const ready = noteIds.filter((id) =>
      notes?.some((note) => note.id === id && note.status === "ready"),
    );
    if (!ready.length) return;
    setCutId(null);
    setFixToast(null);
    setChecking({ noteId: ready[0], queue: ready.slice(1) });
    setOpenNoteId(ready[0]);
    setSendBackOpen(false);
  }

  function endCheck() {
    setChecking(null);
    backToLive();
  }

  async function resolveChecked() {
    if (!checkNote) return;
    try {
      await api(`/api/projects/${projectId}/notes/${checkNote.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await loadReview();
      toast("Resolved");
      const next = checking?.queue ?? [];
      if (next.length) {
        setChecking({ noteId: next[0], queue: next.slice(1) });
        setOpenNoteId(next[0]);
      } else {
        endCheck();
      }
    } catch (reason) {
      toast(message(reason), "error");
    }
  }

  async function resolveNote(note: Note) {
    try {
      await api(`/api/projects/${projectId}/notes/${note.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await loadReview();
      toast("Resolved");
    } catch (reason) {
      toast(message(reason), "error");
    }
  }

  async function assignNote(note: Note, target: Target) {
    try {
      await api(`/api/projects/${projectId}/notes/${note.id}/assign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      });
      await loadReview();
      toast(target.to === "agent" ? "Given to Copilot" : target.to === "me" ? "It's yours" : "Assigned");
    } catch (reason) {
      toast(message(reason), "error");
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
  const others = people.filter((person) => person.userId !== user.id);

  const openNote_ = notes?.find((note) => note.id === openNoteId);
  const threadActivity = useMemo(
    () => activity.filter((event) => event.noteId === openNoteId),
    [activity, openNoteId],
  );
  const latestSha =
    project?.revisions.find((revision) => revision.id === project.activeRevisionId)
      ?.sha ?? "";
  // Versions count up from the first commit Studio saw: the newest of n revisions is vn.
  const revisionList = project?.revisions;
  const versionOf = useMemo(() => {
    const list = revisionList ?? [];
    const numbers = new Map(list.map((revision, index) => [revision.id, list.length - index]));
    return (id?: string | null) => (list.length > 1 && id ? (numbers.get(id) ?? null) : null);
  }, [revisionList]);

  useEffect(() => {
    if (project?.title) document.title = `${project.title} · Promo Studio`;
  }, [project?.title]);

  if (!project) {
    return (
      <main className="ws">
        <header className="ws-bar">
          <Brand />
          <span className="grow" />
          <div className="presence-stack">
            <AccountMenu user={user} title={user.login ?? "you"} />
          </div>
        </header>
        {loadError ? (
          <div className="page narrow">
            <div className="empty">
              <span className="empty-icon" aria-hidden="true">
                <TriangleAlert />
              </span>
              <h1 style={{ fontSize: 20 }}>Couldn&apos;t open this project</h1>
              <p>{loadError}</p>
              <Link className="btn btn-outline" href="/">
                Back to projects
              </Link>
            </div>
          </div>
        ) : (
          <div className="ws-main" aria-busy="true" aria-label="Loading project">
            <section className="card stage-card">
              <div className="player skeleton" style={{ aspectRatio: "16 / 9" }} />
              <div className="skeleton" style={{ height: 120, marginTop: 30 }} />
            </section>
            <aside className="card notes-card">
              <div className="skeleton" style={{ height: 28, width: 220 }} />
            </aside>
          </div>
        )}
      </main>
    );
  }

  const stageError = live
    ? previewError || (state.error ? readableError(state.error) : "")
    : "";
  const reviewing = live || !!playingCut;
  const rendering = project.render?.state === "queued" || project.render?.state === "running";
  const pinnable = (notes ?? []).filter((note) => note.status !== "done");
  const watching = watchingText(others);
  const canShare = myRole === "owner" || myRole === "editor";
  const shareLink = typeof window === "undefined" ? "" : `${window.location.origin}/projects/${project.id}`;
  const shownVersion = shownCut ? versionOf(shownCut.revisionId) : null;
  const shownOlder = !!shownCut && shownCut.revisionId !== project.activeRevisionId;

  return (
    <Versions.Provider value={versionOf}>
    <main className="ws">
      <header className="ws-bar">
        <Brand />
        <div className="ws-switch" role="group" aria-label="What to watch">
          {project.kind === "live" ? (
            <button
              type="button"
              aria-pressed={!shownCut}
              onClick={() => {
                if (!shownCut) return;
                setCutId(null);
                backToLive();
              }}
            >
              Live preview
            </button>
          ) : null}
          <CutsMenu
            cuts={project.cuts}
            revisions={project.revisions}
            activeRevisionId={project.activeRevisionId}
            versionOf={versionOf}
            render={project.render}
            playingId={shownCut ? shownCut.id : project.kind === "upload" ? playingCut?.id : undefined}
            onPlay={(cut) => {
              setChecking(null);
              setCutId(cut.id);
            }}
            onUpload={watchOnly ? undefined : () => fileRef.current?.click()}
            rendering={rendering}
            onRender={
              project.renderEnabled && myRole !== "viewer" && !watchOnly
                ? () => void startRender()
                : undefined
            }
            watchOnly={watchOnly}
          />
        </div>
        <div className="ws-people">
          {rendering && project.render ? (
            <RenderBadge render={project.render} />
          ) : null}
          {upload ? (
            <span className="upload-status" role="status">
              Uploading {upload.name} · {Math.round(upload.progress * 100)}%
            </span>
          ) : null}
          {watchOnly ? null : (
            <button
              type="button"
              className="btn btn-soft share-btn"
              aria-haspopup="dialog"
              onClick={() => setDialog("share")}
            >
              <UserPlus aria-hidden="true" /> Share
            </button>
          )}
          <div
            className="presence-stack"
            role="group"
            aria-label={`${people.length || 1} here now`}
          >
            <AccountMenu
              user={user}
              title={user.login ?? "you"}
              extra={(close) => (
                <ProjectItems
                  close={close}
                  onConnect={watchOnly ? undefined : () => setConnecting(true)}
                  onVersions={watchOnly ? undefined : () => setDialog("versions")}
                  onDelete={myRole === "owner" && !watchOnly ? () => setDialog("delete") : undefined}
                />
              )}
            />
            {others.slice(0, 3).map((person) => (
              <Avatar
                key={person.userId}
                login={person.login}
                name={person.name}
                image={person.image}
                size="lg"
                title={person.login}
              />
            ))}
            {others.length > 3 ? (
              <span className="avatar lg more">+{others.length - 3}</span>
            ) : null}
          </div>
          {watching ? (
            <span className="watching hide-sm">
              <Eye aria-hidden="true" />
              {watching}
            </span>
          ) : null}
        </div>
      </header>

      <div className={`ws-main${watchOnly ? " watch" : ""}`}>
        <section className="card stage-card" aria-label="Preview">
          {checkNote ? (
            <CheckView
              key={checkNote.id}
              projectId={projectId}
              note={checkNote}
              isAuthor={checkNote.authorId === user.id}
              authorName={checkNote.author.name || checkNote.author.login}
              queueLeft={checking?.queue.length ?? 0}
              onClose={endCheck}
              onResolve={() => void resolveChecked()}
              onSendBack={() => {
                setOpenNoteId(checkNote.id);
                setSendBackOpen(true);
                endCheck();
              }}
            />
          ) : (
            <>
              <div className="player" ref={playerRef}>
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
                          parts: undefined,
                        }));
                      }}
                    />
                  ) : null}
                  {live && captionsOn && (state.line || state.caption) ? (
                    <span className="caption-pill">{state.line || state.caption}</span>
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
                        {watchOnly ? null : (
                          <p>
                            Check that this folder holds film/edit.mjs at{" "}
                            {currentRevision?.sha.slice(0, 7)}.
                          </p>
                        )}
                        <button
                          className="btn btn-outline btn-sm on-dark"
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
                        {watchOnly ? null : (
                          <>
                            <p>Upload an MP4 to start the review.</p>
                            <button
                              className="btn btn-outline btn-sm on-dark"
                              onClick={() => fileRef.current?.click()}
                            >
                              <Upload aria-hidden="true" /> Upload MP4
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                  {shownCut ? (
                    <div className="stage-top">
                      <span className="stage-tag">
                        {shownOlder ? "Older version" : shownCut.name}
                        {shownVersion ? ` · v${shownVersion}` : ""}
                      </span>
                      <div className="stage-actions">
                        {watchOnly ? null : (
                          <a
                            className="btn btn-sm stage-back"
                            href={`/api/cuts/${shownCut.id}?download=1`}
                            download
                            aria-label="Download"
                          >
                            <Download aria-hidden="true" />
                            <span className="stage-label">Download</span>
                          </a>
                        )}
                        {shownCut.hasCaptions ? (
                          <a
                            className="btn btn-sm stage-back"
                            href={`/api/cuts/${shownCut.id}/captions`}
                            download
                            aria-label="Captions"
                          >
                            <Captions aria-hidden="true" />
                            <span className="stage-label">Captions</span>
                          </a>
                        ) : null}
                        {project.kind === "live" ? (
                          <button
                            className="btn btn-sm stage-back"
                            aria-label="Back to live preview"
                            onClick={() => {
                              setCutId(null);
                              backToLive();
                            }}
                          >
                            <ArrowLeft aria-hidden="true" />
                            <span className="stage-label">Back to live preview</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
                {live ? (
                  <div className="controls">
                    <button
                      className="play-btn"
                      aria-label={state.playing ? "Pause" : "Play"}
                      disabled={!previewUrl || state.loading}
                      onClick={togglePlay}
                    >
                      {state.playing ? <PauseIcon /> : <PlayIcon />}
                    </button>
                    <span className="clock">
                      {clock(state.time)} / {clock(state.total)}
                    </span>
                    <Scrub time={state.time} total={state.total} onSeek={seek} />
                    <button
                      className="ctl"
                      aria-label={muted ? "Unmute" : "Mute"}
                      aria-pressed={muted}
                      onClick={() => {
                        sendPreview("studio:mute", { muted: !muted });
                        setMuted(!muted);
                      }}
                    >
                      {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                    </button>
                    <button
                      className="ctl"
                      aria-label="Captions"
                      aria-pressed={captionsOn}
                      onClick={() => setCaptionsOn((value) => !value)}
                    >
                      <Captions aria-hidden="true" />
                    </button>
                    <ShortcutsMenu />
                    <button
                      className="ctl"
                      aria-label="Full screen"
                      onClick={() => {
                        if (document.fullscreenElement) void document.exitFullscreen();
                        else void playerRef.current?.requestFullscreen?.();
                      }}
                    >
                      <Maximize aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </div>
              {reviewing ? (
                <Timeline
                  state={state}
                  notes={pinnable}
                  fresh={fixToast?.noteIds ?? []}
                  onSeek={seek}
                  onOpen={openNote}
                />
              ) : null}
              {watchOnly ? (
                <p className="watch-note muted">
                  You can watch. To leave notes, ask the owner to add you.
                </p>
              ) : null}
            </>
          )}
          {fixToast ? (
            <div className="fix-toast" role="status">
              <span className="avatar md bot" aria-hidden="true">
                <BotFace />
              </span>
              <div className="fix-toast-main">
                <p>
                  <strong>{fixToast.by}</strong> pushed {short(fixToast.sha)} ·{" "}
                  {fixToast.noteIds.length} {fixToast.noteIds.length === 1 ? "note" : "notes"} ready
                  to check
                </p>
                <div className="fix-toast-actions">
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      followLatest.current = false;
                      setCutId(null);
                      setChecking(null);
                      setRevisionId(fixToast.revisionId);
                      setFixToast(null);
                    }}
                  >
                    Load new version
                  </button>
                  {openNote_ || view === "inbox" ? (
                    <button
                      className="btn btn-sm btn-soft"
                      onClick={() => startCheck(fixToast.noteIds)}
                    >
                      Check all {fixToast.noteIds.length}
                    </button>
                  ) : null}
                  <button className="btn btn-sm btn-ghost" onClick={() => setFixToast(null)}>
                    Later
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        {watchOnly ? null : (
        <aside className="card notes-card" aria-label="Review">
          {openNote_ ? (
            <Thread
              key={openNote_.id}
              projectId={projectId}
              note={openNote_}
              activity={threadActivity}
              members={members}
              meId={user.id ?? ""}
              latestSha={latestSha}
              onBack={() => setOpenNoteId("")}
              onSeek={seek}
              onCheck={checkNote?.id === openNote_.id ? undefined : () => startCheck([openNote_.id])}
              onChanged={loadReview}
              sendBackOpen={sendBackOpen}
              setSendBackOpen={setSendBackOpen}
            />
          ) : (
            <>
              <NotesPanel
                projectId={projectId}
                notes={notes}
                captions={captions}
                members={members}
                time={state.time}
                meId={user.id ?? ""}
                view={view}
                setView={setView}
                filter={filter}
                setFilter={setFilter}
                onOpen={openNote}
                onSeek={seek}
                onCheck={(note) => startCheck([note.id])}
                fresh={fixToast?.noteIds ?? []}
                onCheckAll={() => fixToast && startCheck(fixToast.noteIds)}
                onResolve={(note) => void resolveNote(note)}
                onAssign={(note, target) => void assignNote(note, target)}
                empty={
                  reviewing ? (
                    <>
                      Pause on a frame and press <kbd>N</kbd>.
                    </>
                  ) : (
                    "Notes appear once a video is uploaded."
                  )
                }
              />
              {reviewing && myRole === "viewer" ? (
                <p className="composer viewer-note muted">You can watch this project but not leave notes.</p>
              ) : reviewing ? (
                <form
                  className={`composer${mode === "caption" ? " caption" : ""}`}
                  onSubmit={mode === "note" ? addNote : addCaption}
                  aria-label={mode === "note" ? "Add a note" : "Suggest a caption"}
                >
                  <p className="review-strip sr-only" aria-live="off">
                    <span className="frame-chip">
                      {timecode(state.time)} · frame {state.frame}
                    </span>{" "}
                    · {sceneLabel(state.scene || "camera")}
                  </p>
                  {mode === "note" ? (
                    <GrowingTextarea
                      ref={composerRef}
                      className="composer-input"
                      aria-label="Add a note at this frame"
                      placeholder={`Add a note at ${timecode(state.time)}`}
                      value={noteBody}
                      maxLength={4000}
                      onChange={(event) => {
                        if (!noteBody && state.playing) sendPreview("studio:pause");
                        setNoteBody(event.target.value);
                      }}
                      onKeyDown={(event) => submitOnEnter(event, () => void addNote())}
                    />
                  ) : (
                    <div className="composer-caption">
                      <input
                        className="composer-input"
                        aria-label="Current caption"
                        placeholder="Current caption"
                        value={captionBefore}
                        onChange={(event) => setCaptionBefore(event.target.value)}
                      />
                      <input
                        className="composer-input"
                        aria-label="Replacement caption"
                        placeholder={`New caption at ${timecode(state.time)}`}
                        value={captionAfter}
                        onChange={(event) => {
                          if (!captionAfter && state.playing) sendPreview("studio:pause");
                          setCaptionAfter(event.target.value);
                        }}
                        onKeyDown={(event) => submitOnEnter(event, () => void addCaption())}
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    className="composer-mode"
                    aria-label="Caption"
                    title={mode === "caption" ? "Back to notes" : "Suggest a new caption"}
                    aria-pressed={mode === "caption"}
                    onClick={() => {
                      if (mode !== "caption" && state.caption) setCaptionBefore(state.caption);
                      setMode(mode === "caption" ? "note" : "caption");
                    }}
                  >
                    <Captions aria-hidden="true" />
                  </button>
                  <button
                    className="send-btn"
                    type="submit"
                    aria-label={mode === "note" ? "Pin note" : "Save edit"}
                    title={mode === "note" ? "Pin note (Enter)" : "Save edit (Enter)"}
                    disabled={
                      saving ||
                      !revisionId ||
                      !(mode === "note" ? noteBody.trim() : captionAfter.trim())
                    }
                  >
                    <SendIcon />
                  </button>
                </form>
              ) : null}
            </>
          )}
        </aside>
        )}
      </div>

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
      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Connect an AI agent"
        description="Your agent picks up notes, sees the exact frame, pushes a fix and asks you to check it."
        wide
      >
        <AgentSetup project={{ id: project.id, title: project.title }} />
      </Dialog>
      <Dialog open={dialog === "share"} onClose={() => setDialog(null)} title={`Share ${project.title}`}>
        <div className="people share">
          {canShare ? (
            <form className="add-person" onSubmit={addMember}>
              <PeoplePicker
                value={invitee}
                onChange={setInvitee}
                label="Add people"
                exclude={members.map((member) => member.login)}
              />
              <select
                className="select"
                aria-label="Their role"
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as InviteRole)}
              >
                {INVITE_ROLES.filter((role) => myRole === "owner" || role !== "editor").map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
              <button className="btn btn-primary" disabled={addingMember || !invitee} type="submit">
                Add
              </button>
            </form>
          ) : null}
          <section>
            <h3 className="label">People with access</h3>
            {members.map((member) => (
              <div className="person" key={member.id}>
                <Avatar login={member.login} name={member.name} image={member.image} />
                <span className="who">
                  <strong>
                    {member.name || member.login}
                    {member.id === user.id ? " (you)" : ""}
                  </strong>
                  <small>
                    @{member.login}
                    {member.lastSignInAt ? "" : " · Not signed in yet"}
                  </small>
                </span>
                {myRole === "owner" && member.role !== "owner" ? (
                  <>
                    <select
                      className="select"
                      aria-label={`Role for ${member.login}`}
                      value={member.role}
                      onChange={(event) =>
                        void changeMemberRole(member, event.target.value as InviteRole)
                      }
                    >
                      {INVITE_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABELS[role]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`Remove ${member.login}`}
                      onClick={() => void removeMember(member)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <span className="chip quiet">{ROLE_LABELS[member.role as ProjectRole] ?? member.role}</span>
                )}
              </div>
            ))}
          </section>
          <section>
            <h3 className="label" id="general-access">General access</h3>
            <div className="person share-access">
              <span className="share-icon" aria-hidden="true">
                {project.linkAccess ? <Globe /> : <Lock />}
              </span>
              <span className="who">
                {canShare ? (
                  <select
                    className="select share-select"
                    aria-labelledby="general-access"
                    value={project.linkAccess ? "link" : "people"}
                    disabled={savingAccess}
                    onChange={(event) => void setGeneralAccess(event.target.value === "link")}
                  >
                    <option value="people">Only people added</option>
                    <option value="link">Anyone with the link</option>
                  </select>
                ) : (
                  <strong>{project.linkAccess ? "Anyone with the link" : "Only people added"}</strong>
                )}
                <small>
                  {project.linkAccess
                    ? "Anyone signed in to Studio can watch. They can't leave notes."
                    : "Only the people above can open it."}
                </small>
              </span>
            </div>
          </section>
          <div className="share-foot">
            <CopyButton value={shareLink} label="Copy link" className="btn btn-outline" />
            <button type="button" className="btn btn-primary" onClick={() => setDialog(null)}>
              Done
            </button>
          </div>
        </div>
      </Dialog>
      <Dialog
        open={dialog === "versions"}
        onClose={() => setDialog(null)}
        title="Versions"
        description={where(project)}
      >
        <div className="versions" role="radiogroup" aria-label="Version">
          {project.revisions.map((revision) => (
            <button
              key={revision.id}
              type="button"
              role="radio"
              aria-checked={revision.id === revisionId}
              className="version"
              onClick={() => {
                followLatest.current = revision.id === project.activeRevisionId;
                setCutId(null);
                setRevisionId(revision.id);
                setDialog(null);
              }}
            >
              <strong>{revision.message || revision.branch}</strong>
              <small>
                {revision.sha.slice(0, 7)}
                {revision.id === project.activeRevisionId ? " · Latest" : ""}
              </small>
            </button>
          ))}
        </div>
        {project.kind === "live" ? (
          <button className="btn btn-outline" disabled={refreshing} onClick={refresh}>
            <RefreshCw className={refreshing ? "spin" : undefined} aria-hidden="true" /> Get latest
            commit
          </button>
        ) : null}
      </Dialog>
      <Dialog open={dialog === "delete"} onClose={() => setDialog(null)} title={`Delete ${project.title}?`}>
        <DeleteProject project={project} onCancel={() => setDialog(null)} />
      </Dialog>
    </main>
    </Versions.Provider>
  );
}

function DeleteProject({
  project,
  onCancel,
}: {
  project: { id: string; kind: string; repoOwner: string | null; repoName: string | null; repoPath: string | null };
  onCancel: () => void;
}) {
  const router = useRouter();
  const [removeFolder, setRemoveFolder] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const folder = project.kind === "live" && project.repoPath ? project.repoPath : "";

  async function remove() {
    setDeleting(true);
    setError("");
    try {
      await api(`/api/projects/${project.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ removeFolder: Boolean(folder) && removeFolder }),
      });
      sessionStorage.setItem("studio-toast", removeFolder && folder ? `Deleted, and removed ${folder} from GitHub` : "Deleted");
      router.push("/");
    } catch (reason) {
      setError(message(reason));
      setDeleting(false);
    }
  }

  return (
    <div className="delete-project">
      <p>Notes, versions and MP4s in Studio go with it. This can&apos;t be undone.</p>
      {folder ? (
        <label className="delete-folder">
          <input
            type="checkbox"
            checked={removeFolder}
            onChange={(event) => setRemoveFolder(event.target.checked)}
          />
          <span>
            Also remove the <strong>{folder}</strong> folder from {project.repoOwner}/{project.repoName} on GitHub
          </span>
        </label>
      ) : null}
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      <div className="dialog-foot">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={deleting}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={() => void remove()} disabled={deleting}>
          {deleting ? "Deleting…" : "Delete project"}
        </button>
      </div>
    </div>
  );
}

/** "Katie is watching", "Katie and James are watching", "Katie and 3 others are watching". */
function watchingText(others: Presence[]) {
  const names = others.map((person) => firstName(person.name || person.login));
  if (!names.length) return "";
  if (names.length === 1) return `${names[0]} is watching`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are watching`;
  return `${names[0]} and ${names.length - 1} others are watching`;
}

const firstName = (value: string) => {
  const first = value.trim().split(/\s+/)[0] ?? "";
  return first.charAt(0).toUpperCase() + first.slice(1);
};

/** Scene ids like "end-card" read as "End card". */
export const sceneLabel = (scene: string) => {
  const words = scene.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const clock = (seconds: number) => {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
};

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 4.8v14.4c0 .8.9 1.3 1.6.9l11.3-7.2c.6-.4.6-1.4 0-1.8L8.6 3.9C7.9 3.5 7 4 7 4.8Z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6" y="4" width="4.5" height="16" rx="1.4" fill="currentColor" />
      <rect x="13.5" y="4" width="4.5" height="16" rx="1.4" fill="currentColor" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M21.4 3.1c.5-.2 1 .3.8.8l-6.6 17.2c-.2.6-1.1.6-1.3 0l-2.6-6.8-6.8-2.6c-.6-.2-.6-1.1 0-1.3L21.4 3.1Z"
        fill="currentColor"
      />
      <path d="m11.7 14.3 4.6-4.6" stroke="#0c53b0" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Scrub({
  time,
  total,
  onSeek,
}: {
  time: number;
  total: number;
  onSeek: (time: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const pct = total ? Math.min(100, Math.max(0, (time / total) * 100)) : 0;
  const seekTo = (event: ReactPointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || !total) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    onSeek(Math.round(ratio * total * FPS) / FPS);
  };
  return (
    <div
      ref={track}
      className="scrub"
      role="slider"
      tabIndex={-1}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Number(total.toFixed(2))}
      aria-valuenow={Number(time.toFixed(2))}
      aria-valuetext={timecode(time)}
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        seekTo(event);
      }}
      onPointerMove={(event) => {
        if (dragging.current) seekTo(event);
      }}
      onPointerUp={() => {
        dragging.current = false;
      }}
    >
      <span className="scrub-fill" style={{ width: `${pct}%` }} />
      <span className="scrub-thumb" style={{ left: `${pct}%` }} />
    </div>
  );
}

function ShortcutsMenu() {
  const { open, setOpen, wrap, button, menuId } = useMenu();
  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={button}
        className="ctl"
        aria-label="Shortcuts"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Settings aria-hidden="true" />
      </button>
      {open ? (
        <div className="menu menu-up shortcuts" id={menuId} role="dialog" aria-label="Shortcuts">
          <p>
            <kbd>Space</kbd> Play or pause
          </p>
          <p>
            <kbd>←</kbd> <kbd>→</kbd> One frame
          </p>
          <p>
            <kbd>Shift</kbd> + <kbd>←</kbd> <kbd>→</kbd> One second
          </p>
          <p>
            <kbd>N</kbd> Add a note
          </p>
        </div>
      ) : null}
    </div>
  );
}

function RenderBadge({ render }: { render: Render }) {
  const { stage, detail } = renderStatus(render);
  return (
    <span className="upload-status render-status" role="status" title={stage}>
      <span className="render-stage">Updating MP4</span>
      {detail ? <span className="render-detail">{detail}</span> : null}
    </span>
  );
}

function CutsMenu({
  cuts,
  revisions,
  activeRevisionId,
  versionOf,
  render,
  playingId,
  onPlay,
  onUpload,
  onRender,
  rendering,
  watchOnly = false,
}: {
  cuts: Cut[];
  revisions: Revision[];
  activeRevisionId: string | null;
  versionOf: (revisionId?: string | null) => number | null;
  render?: Render | null;
  playingId?: string;
  onPlay: (cut: Cut) => void;
  onUpload?: () => void;
  onRender?: () => void;
  rendering: boolean;
  watchOnly?: boolean;
}) {
  const { open, setOpen, wrap, button, menuId } = useMenu();
  const latest = cuts.find((cut) => cut.revisionId === activeRevisionId);
  const older = cuts.filter((cut) => cut !== latest);
  const updating = rendering && render && render.revisionId === activeRevisionId ? renderStatus(render) : null;
  const row = (cut: Cut, index: number) => {
    const revision = revisions.find((item) => item.id === cut.revisionId);
    const version = versionOf(cut.revisionId) ?? cuts.length - cuts.indexOf(cut);
    const made = cut.createdAt ?? revision?.createdAt;
    const date = made
      ? new Date(made).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
      : "";
    return (
      <div key={cut.id} className={`cut-row${cut.id === playingId ? " on" : ""}`}>
        <button
          className="menu-item cut-item"
          role="menuitem"
          data-testid={index === 0 ? "play-milestone" : undefined}
          onClick={() => {
            setOpen(false);
            onPlay(cut);
          }}
        >
          <span className="cut-thumb" aria-hidden="true">
            <PlayIcon />
          </span>
          <span className="cut-text">
            <strong>{cut === latest ? "Latest" : `v${version}`}</strong>
            <small>
              {cut === latest ? `v${version} · ` : ""}
              {date ? `${date} · ` : ""}
              {megabytes(cut.size)}
            </small>
          </span>
        </button>
        {watchOnly ? null : (
          <a
            className="menu-item cut-download"
            role="menuitem"
            href={`/api/cuts/${cut.id}?download=1`}
            download
            aria-label={`Download v${version}`}
            title="Download"
            onClick={() => setOpen(false)}
          >
            <Download aria-hidden="true" />
          </a>
        )}
      </div>
    );
  };
  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={button}
        type="button"
        className={playingId ? "on" : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        MP4
        <ChevronDown aria-hidden="true" />
      </button>
      {open ? (
        <div className="menu cuts-menu" id={menuId} role="menu" aria-label="MP4 cuts">
          {latest ? row(latest, 0) : null}
          {updating ? (
            <div className="cut-row cut-updating" role="status">
              <span className="cut-thumb" aria-hidden="true">
                <FilmIcon />
              </span>
              <span className="cut-text">
                <strong>Updating</strong>
                <small>{[updating.stage, updating.detail].filter(Boolean).join(" · ")}</small>
              </span>
            </div>
          ) : null}
          {older.length ? (
            <>
              <p className="menu-label">Older versions</p>
              {older.map((cut, index) => row(cut, latest ? index + 1 : index))}
            </>
          ) : null}
          {cuts.length || updating ? null : <p className="menu-empty">No MP4s yet.</p>}
          {onRender && !latest && !updating ? (
            <button
              className="menu-item"
              role="menuitem"
              disabled={rendering}
              onClick={() => {
                setOpen(false);
                onRender();
              }}
            >
              <FilmIcon aria-hidden="true" /> {rendering ? "Rendering…" : "Render MP4"}
            </button>
          ) : null}
          {onUpload ? (
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onUpload();
              }}
            >
              <Upload aria-hidden="true" /> Upload MP4
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ProjectItems({
  close,
  onConnect,
  onVersions,
  onDelete,
}: {
  close: () => void;
  onConnect?: () => void;
  onVersions?: () => void;
  onDelete?: () => void;
}) {
  const item = (text: string, icon: ReactNode, run: () => void) => (
    <button
      className="menu-item"
      role="menuitem"
      onClick={() => {
        close();
        run();
      }}
    >
      {icon} {text}
    </button>
  );
  return (
    <>
      {onConnect ? item("Connect agent", <Bot aria-hidden="true" />, onConnect) : null}
      {onVersions ? item("Versions", <History aria-hidden="true" />, onVersions) : null}
      <Link className="menu-item" role="menuitem" href="/">
        <LayoutGrid aria-hidden="true" /> All projects
      </Link>
      {onDelete ? item("Delete project", <Trash2 aria-hidden="true" />, onDelete) : null}
    </>
  );
}

const SCENE_TONES = 5;

function Timeline({
  state,
  notes,
  fresh,
  onSeek,
  onOpen,
}: {
  state: PreviewState;
  notes: Note[];
  fresh: string[];
  onSeek: (time: number) => void;
  onOpen: (note: Note) => void;
}) {
  const total = state.total || 0;
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const parts: Part[] = state.parts?.length
    ? state.parts
    : total
      ? [{ start: 0, length: total, scene: state.scene || "video" }]
      : [];
  const at = (time: number) =>
    `${total ? Math.min(100, Math.max(0, (time / total) * 100)) : 0}%`;
  const seekTo = (event: ReactPointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || !total) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    onSeek(Math.round(ratio * total * FPS) / FPS);
  };
  const scene = sceneLabel(state.scene || "camera");
  return (
    <div className="timeline">
      <div className="tl-pins" aria-label="Notes on the timeline" role="group">
        {notes.map((note) => (
          <button
            key={note.id}
            className={`tl-pin${Math.abs(note.cutTime - state.time) < 0.5 ? " on" : ""}`}
            style={{ left: at(note.cutTime) }}
            aria-label={`Note at ${timecode(note.cutTime)} by ${note.author.name || note.author.login}${fresh.includes(note.id) ? ", ready to check" : ""}`}
            title={note.body}
            onClick={() => onOpen(note)}
          >
            <Avatar
              login={note.author.login}
              name={note.author.name}
              image={note.author.image}
              size="md"
            />
            {fresh.includes(note.id) ? (
              <span className="pin-badge" aria-hidden="true">
                <Check />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div
        ref={track}
        className="track"
        role="slider"
        tabIndex={0}
        aria-label="Playhead"
        aria-valuemin={0}
        aria-valuemax={Number(total.toFixed(2))}
        aria-valuenow={Number(state.time.toFixed(2))}
        aria-valuetext={`${timecode(state.time)}, frame ${state.frame}, ${scene}`}
        onPointerDown={(event) => {
          dragging.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekTo(event);
        }}
        onPointerMove={(event) => {
          if (dragging.current) seekTo(event);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "Home") {
            event.preventDefault();
            onSeek(0);
          } else if (event.key === "End") {
            event.preventDefault();
            onSeek(Math.max(0, total - 1 / FPS));
          }
        }}
      >
        {parts.map((part, index) => (
          <span
            key={`${part.start}-${index}`}
            className={`seg tone-${index % SCENE_TONES}`}
            style={{
              left: at(part.start),
              width: total
                ? `calc(${(part.length / total) * 100}% - ${index === parts.length - 1 ? 0 : 5}px)`
                : 0,
            }}
          >
            <span>{sceneLabel(part.scene)}</span>
          </span>
        ))}
      </div>
      <span className="playhead" style={{ left: at(state.time) }} aria-hidden="true">
        <span className="ph-dot" />
        <span
          className={`ph-time${state.time / (total || 1) < 0.06 ? " at-start" : state.time / (total || 1) > 0.94 ? " at-end" : ""}`}
        >
          {timecode(state.time)}
        </span>
      </span>
    </div>
  );
}
