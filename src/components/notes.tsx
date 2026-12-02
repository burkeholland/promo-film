"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  CircleCheck,
  Columns2,
  GitCommitHorizontal,
  Hand,
  MessageSquare,
  Repeat,
  Send,
  SplitSquareHorizontal,
  Undo2,
  UserRound,
  X,
} from "lucide-react";
import { ago, api, Avatar, message, timecode, useToast } from "@/components/ui";

export type NoteStatus = "open" | "assigned" | "in_progress" | "ready" | "done";
export type Activity = {
  id: string;
  noteId: string;
  kind:
    | "assigned"
    | "started"
    | "progress"
    | "fix_ready"
    | "sent_back"
    | "resolved"
    | "reply";
  actorId: string | null;
  actorName: string | null;
  agent: string | null;
  round: number;
  body: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
  actorLogin: string | null;
  actorImage: string | null;
};
export type Note = {
  id: string;
  body: string;
  cutTime: number;
  frame: number;
  scene: string;
  sceneTime: number;
  status: NoteStatus;
  round: number;
  claimedBy: string | null;
  claimedByUserId: string | null;
  assigneeKind: "agent" | "user" | null;
  progress: string | null;
  progressPct: number | null;
  fixCommit: string | null;
  fixRevisionId: string | null;
  fixSummary: string | null;
  fixReadyAt: string | null;
  resolution: string | null;
  resolvedCommit: string | null;
  createdAt: string;
  authorId: string;
  revision: { id: string; sha: string };
  author: { id: string; login: string; name: string | null; image: string | null };
  assignee: {
    kind: "agent" | "user";
    id: string | null;
    login: string | null;
    name: string;
    image: string | null;
  } | null;
};
export type Member = {
  id: string;
  login: string;
  name: string | null;
  image: string | null;
  role: string;
};
export type CaptionEdit = {
  id: string;
  before: string;
  after: string;
  cutTime: number;
  frame: number;
  scene: string;
  createdAt: string;
  author: { login: string; name: string | null };
};
export type Filter = "all" | "ready" | "working" | "open" | "done";

export const STATUS_LABEL: Record<NoteStatus, string> = {
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  ready: "Ready to check",
  done: "Done",
};

const GROUPS: { key: Exclude<Filter, "all">; label: string; has: NoteStatus[] }[] = [
  { key: "ready", label: "Ready to check", has: ["ready"] },
  { key: "working", label: "In progress", has: ["assigned", "in_progress"] },
  { key: "open", label: "Open", has: ["open"] },
  { key: "done", label: "Done", has: ["done"] },
];

export const LOOP = 1.25;

const label = (person: { name?: string | null; login?: string | null }) =>
  person.name || person.login || "Someone";
export const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);
export const loopWindow = (time: number) => ({
  start: Math.max(0, time - LOOP),
  end: time + LOOP,
});

/* Preview links. One capability per revision is shared by every still and check view. */

const links = new Map<string, { promise: Promise<string>; expires: number }>();

function previewLink(projectId: string, revisionId: string): Promise<string> {
  const key = `${projectId}:${revisionId}`;
  const hit = links.get(key);
  if (hit && hit.expires - Date.now() > 60_000) return hit.promise;
  const promise = api<{ previewUrl: string; expiresAt: string }>(
    `/api/projects/${projectId}/preview`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisionId }),
    },
  ).then((result) => {
    const entry = links.get(key);
    if (entry?.promise === promise) entry.expires = Date.parse(result.expiresAt);
    return result.previewUrl;
  });
  links.set(key, { promise, expires: Date.now() + 120_000 });
  promise.catch(() => links.delete(key));
  return promise;
}

function usePreviewLink(projectId: string, revisionId: string | null) {
  const [link, setLink] = useState<{ revisionId: string; url: string } | null>(
    null,
  );
  useEffect(() => {
    if (!revisionId) return;
    let active = true;
    previewLink(projectId, revisionId)
      .then((url) => {
        if (active) setLink({ revisionId, url });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, revisionId]);
  return link && link.revisionId === revisionId ? link.url : "";
}

/*
 * Each still is a whole film, so stills load one at a time and only after the main preview is
 * up. Loading them all at once starves the main preview, which then times out.
 */
let gateOpen = false;
let gateTimer: ReturnType<typeof setTimeout> | null = null;
const waiting: Array<() => void> = [];
let busy = false;

function pump() {
  if (!gateOpen || busy) return;
  const next = waiting.shift();
  if (!next) return;
  busy = true;
  next();
}

/** Lets stills start loading. The workspace calls this once its preview is ready. */
export function openStills() {
  if (gateTimer) clearTimeout(gateTimer);
  gateOpen = true;
  pump();
}

function takeSlot(start: () => void) {
  // A page without a main preview still shows stills after a short wait.
  if (!gateOpen && !gateTimer) gateTimer = setTimeout(openStills, 12_000);
  waiting.push(start);
  pump();
  return () => {
    const index = waiting.indexOf(start);
    if (index >= 0) waiting.splice(index, 1);
  };
}

function freeSlot() {
  busy = false;
  pump();
}

function useStillTurn(active: boolean, frame: RefObject<HTMLIFrameElement | null>) {
  const [turn, setTurn] = useState(false);
  useEffect(() => {
    if (!active) return;
    let holding = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const release = () => {
      if (!holding || done) return;
      done = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      freeSlot();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.source === "promo-film-preview" && event.data.type === "ready") release();
    };
    const cancel = takeSlot(() => {
      holding = true;
      window.addEventListener("message", onMessage);
      timer = setTimeout(release, 15_000);
      setTurn(true);
    });
    return () => {
      cancel();
      release();
      window.removeEventListener("message", onMessage);
    };
  }, [active, frame]);
  return turn;
}

/** A paused, silent frame of one revision at one moment. */
export function Still({
  projectId,
  revisionId,
  time,
  title,
  className,
}: {
  projectId: string;
  revisionId: string | null;
  time: number;
  title: string;
  className?: string;
}) {
  const url = usePreviewLink(projectId, revisionId);
  const box = useRef<HTMLSpanElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = box.current;
    if (!node || seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const fit = () => node.style.setProperty("--still-scale", String(node.clientWidth / 960));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const turn = useStillTurn(Boolean(url) && seen, frame);
  return (
    <span ref={box} className={`still${className ? ` ${className}` : ""}`}>
      {url && turn ? (
        <iframe
          ref={frame}
          title={title}
          src={`${url}?bare=still#t=${time.toFixed(2)}`}
          sandbox="allow-scripts allow-same-origin"
          tabIndex={-1}
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}

export function StatusPill({ note }: { note: Note }) {
  const kind =
    note.status === "ready"
      ? "coral"
      : note.status === "done"
        ? "success"
        : note.status === "open"
          ? "neutral"
          : "accent";
  return (
    <span className={`status status-${kind}`}>
      {note.status === "done" ? <Check aria-hidden="true" /> : null}
      {STATUS_LABEL[note.status]}
    </span>
  );
}

function AssigneeAvatar({ note }: { note: Note }) {
  if (!note.assignee) return null;
  if (note.assignee.kind === "agent") {
    return (
      <span
        className="avatar sm agent"
        role="img"
        aria-label="Assigned to Copilot"
        title="Copilot"
      >
        <Bot aria-hidden="true" />
      </span>
    );
  }
  return (
    <Avatar
      login={note.assignee.login ?? "?"}
      name={note.assignee.name}
      image={note.assignee.image}
      size="sm"
      title={`Assigned to ${note.assignee.name}`}
    />
  );
}

/* Inbox */

export function Inbox({
  projectId,
  notes,
  captions,
  filter,
  setFilter,
  onOpen,
  onSeek,
  empty,
}: {
  projectId: string;
  notes: Note[] | null;
  captions: CaptionEdit[];
  filter: Filter;
  setFilter: (filter: Filter) => void;
  onOpen: (note: Note) => void;
  onSeek: (time: number) => void;
  empty: ReactNode;
}) {
  const counts = useMemo(() => {
    const count: Record<Filter, number> = {
      all: notes?.length ?? 0,
      ready: 0,
      working: 0,
      open: 0,
      done: 0,
    };
    for (const note of notes ?? [])
      for (const group of GROUPS)
        if (group.has.includes(note.status)) count[group.key]++;
    return count;
  }, [notes]);
  const filters: { key: Filter; label: string }[] = [
    { key: "all", label: "All" },
    ...GROUPS.map(({ key, label }) => ({ key, label })),
  ];
  const groups = GROUPS.filter((group) => filter === "all" || filter === group.key)
    .map((group) => ({
      ...group,
      notes: (notes ?? [])
        .filter((note) => group.has.includes(note.status))
        .sort((a, b) => a.cutTime - b.cutTime),
    }))
    .filter((group) => group.notes.length);

  return (
    <>
      <div className="filters" role="group" aria-label="Show notes">
        {filters.map((item) => (
          <button
            key={item.key}
            type="button"
            className="filter"
            aria-pressed={filter === item.key}
            onClick={() => setFilter(item.key)}
          >
            {item.label}
            <span className="n">{counts[item.key]}</span>
          </button>
        ))}
      </div>
      <div className="inbox">
        {notes === null ? (
          [0, 1, 2].map((index) => (
            <div className="skeleton" style={{ height: 92 }} key={index} />
          ))
        ) : groups.length || (filter === "all" && captions.length) ? (
          <>
            {groups.map((group) => (
              <section key={group.key} className="group" aria-label={group.label}>
                <h3 className="group-head">
                  {group.label}
                  <span>{group.notes.length}</span>
                </h3>
                {group.notes.map((note) => (
                  <NoteCard
                    key={note.id}
                    projectId={projectId}
                    note={note}
                    onOpen={() => onOpen(note)}
                  />
                ))}
              </section>
            ))}
            {filter === "all" && captions.length ? (
              <section className="group" aria-label="Caption edits">
                <h3 className="group-head">
                  Caption edits<span>{captions.length}</span>
                </h3>
                {captions.map((edit) => (
                  <CaptionCard
                    key={edit.id}
                    edit={edit}
                    onSeek={() => onSeek(edit.cutTime)}
                  />
                ))}
              </section>
            ) : null}
          </>
        ) : filter !== "all" && notes.length ? (
          <div className="panel-empty">
            <CircleCheck aria-hidden="true" />
            <strong>Nothing here</strong>
          </div>
        ) : (
          <div className="panel-empty">
            <MessageSquare aria-hidden="true" />
            <strong>No notes yet</strong>
            <span>{empty}</span>
          </div>
        )}
      </div>
    </>
  );
}

function NoteCard({
  projectId,
  note,
  onOpen,
}: {
  projectId: string;
  note: Note;
  onOpen: () => void;
}) {
  const working =
    note.status === "in_progress" && note.assignee?.kind === "agent";
  return (
    <article className={`nc nc-${note.status}`}>
      <div className="nc-thumb">
        <Still
          projectId={projectId}
          revisionId={note.status === "ready" ? note.fixRevisionId : note.revision.id}
          time={note.cutTime}
          title={`Frame at ${timecode(note.cutTime)}`}
        />
      </div>
      <div className="nc-main">
        <div className="nc-top">
          <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="sm" />
          <span className="who">{label(note.author)}</span>
          <span className="when">{ago(note.createdAt)}</span>
          <span className="grow" />
          <StatusPill note={note} />
        </div>
        <button className="nc-link" onClick={onOpen}>
          {note.body}
        </button>
        {note.status === "ready" && note.fixSummary ? (
          <p className="nc-fix">
            <GitCommitHorizontal aria-hidden="true" />
            <span>{note.fixSummary}</span>
          </p>
        ) : null}
        {working ? (
          <div className="nc-work" aria-label="Copilot is working">
            <span className="nc-work-text">
              <span className="dot" aria-hidden="true" />
              {note.progress || "Copilot is working"}
            </span>
            {note.progressPct != null ? (
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${note.progressPct}%` }} />
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="nc-foot">
          <span className="chip mono">
            {timecode(note.cutTime)} · {note.scene}
          </span>
          {note.round > 1 ? <span className="chip">Round {note.round}</span> : null}
          <span className="grow" />
          <AssigneeAvatar note={note} />
        </div>
      </div>
    </article>
  );
}

function CaptionCard({ edit, onSeek }: { edit: CaptionEdit; onSeek: () => void }) {
  return (
    <article className="nc nc-caption" aria-label={`Caption edit at ${timecode(edit.cutTime)}`}>
      <div className="nc-main">
        <div className="nc-top">
          <Avatar login={edit.author.login} name={edit.author.name} size="sm" />
          <span className="who">{label(edit.author)}</span>
          <span className="when">{ago(edit.createdAt)}</span>
        </div>
        <div className="caption-diff">
          {edit.before ? <s>{edit.before}</s> : null}
          <span>{edit.after}</span>
        </div>
        <div className="nc-foot">
          <button
            className="chip chip-btn mono"
            onClick={onSeek}
            aria-label={`Go to ${timecode(edit.cutTime)}, frame ${edit.frame}`}
          >
            {timecode(edit.cutTime)} · {edit.scene}
          </button>
        </div>
      </div>
    </article>
  );
}

/* Assign menu */

type Target = { to: "agent" | "me" | "user"; userId?: string };

function AssignMenu({
  members,
  meId,
  onPick,
  label: buttonLabel = "Assign",
  disabled,
}: {
  members: Member[];
  meId: string;
  onPick: (target: Target) => void;
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const items = () => [
      ...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
    ];
    items()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const list = items();
        const at = list.indexOf(document.activeElement as HTMLElement);
        list[(at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
      } else if (event.key === "Tab") setOpen(false);
    };
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);
  const pick = (target: Target) => {
    setOpen(false);
    onPick(target);
  };
  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={button}
        className="btn btn-primary btn-sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {buttonLabel} <ChevronDown aria-hidden="true" />
      </button>
      {open ? (
        <div className="menu menu-up" id={id} role="menu" aria-label="Assign to">
          <button className="menu-item" role="menuitem" onClick={() => pick({ to: "agent" })}>
            <span className="avatar sm agent" aria-hidden="true">
              <Bot />
            </span>
            Copilot
            <span className="menu-tag">Recommended</span>
          </button>
          <button className="menu-item" role="menuitem" onClick={() => pick({ to: "me" })}>
            <Hand aria-hidden="true" /> Take it myself
          </button>
          {members
            .filter((member) => member.id !== meId)
            .map((member) => (
              <button
                key={member.id}
                className="menu-item"
                role="menuitem"
                onClick={() => pick({ to: "user", userId: member.id })}
              >
                <Avatar login={member.login} name={member.name} image={member.image} size="sm" />
                {label(member)}
              </button>
            ))}
        </div>
      ) : null}
    </div>
  );
}

/* Thread */

function eventText(event: Activity, note: Note): ReactNode {
  const who = event.agent ? "Copilot" : event.actorName || event.actorLogin || "Someone";
  const target = String(event.data?.assignee ?? "");
  switch (event.kind) {
    case "assigned":
      return (
        <>
          <strong>{who}</strong> gave this to <strong>{target}</strong>
        </>
      );
    case "started":
      return (
        <>
          <strong>{who}</strong> started{event.round > 1 ? ` round ${event.round}` : ""}
        </>
      );
    case "resolved":
      return (
        <>
          <strong>{who}</strong> resolved this
          {note.resolvedCommit ? <span className="mono"> · {short(note.resolvedCommit)}</span> : null}
        </>
      );
    default:
      return null;
  }
}

export function Thread({
  projectId,
  note,
  activity,
  members,
  meId,
  latestSha,
  onBack,
  onSeek,
  onCheck,
  onChanged,
  sendBackOpen,
  setSendBackOpen,
}: {
  projectId: string;
  note: Note;
  activity: Activity[];
  members: Member[];
  meId: string;
  latestSha: string;
  onBack: () => void;
  onSeek: (time: number) => void;
  onCheck: () => void;
  onChanged: () => Promise<void>;
  sendBackOpen: boolean;
  setSendBackOpen: (open: boolean) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState("");
  const isAuthor = note.authorId === meId;
  const isWorker = note.status === "in_progress" && note.claimedByUserId === meId && note.assignee?.kind !== "agent";
  const author = label(note.author);

  async function call(path: string, body: unknown, done?: string) {
    setBusy(true);
    try {
      await api(`/api/projects/${projectId}/notes/${note.id}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      await onChanged();
      if (done) toast(done);
      return true;
    } catch (reason) {
      toast(message(reason), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function sendReply(event: FormEvent) {
    event.preventDefault();
    if (!reply.trim()) return;
    if (await call("reply", { body: reply })) setReply("");
  }

  const assign = (target: Target) =>
    call(
      "assign",
      target,
      target.to === "agent" ? "Given to Copilot" : target.to === "me" ? "It's yours" : "Assigned",
    );

  return (
    <div className="thread">
      <div className="thread-bar">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          <ArrowLeft aria-hidden="true" /> All notes
        </button>
        <span className="grow" />
        {note.round > 1 ? <span className="chip">Round {note.round}</span> : null}
        <StatusPill note={note} />
      </div>
      <div className="thread-scroll">
        <div className="thread-frame">
          <Still
            projectId={projectId}
            revisionId={note.revision.id}
            time={note.cutTime}
            title={`Frame ${note.frame} of ${short(note.revision.sha)}`}
          />
          <button
            className="chip chip-btn chip-on-frame mono"
            onClick={() => onSeek(note.cutTime)}
            aria-label={`Go to ${timecode(note.cutTime)}, frame ${note.frame}`}
          >
            {timecode(note.cutTime)} · {note.scene} · frame {note.frame}
          </button>
        </div>
        <ol className="tl" aria-label="Thread">
          <li className="tl-msg">
            <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="sm" />
            <div>
              <div className="tl-head">
                <strong>{author}</strong>
                <span className="when">{ago(note.createdAt)}</span>
              </div>
              <p className="tl-body">{note.body}</p>
            </div>
          </li>
          {activity.map((event) => {
            if (event.kind === "reply" || event.kind === "sent_back") {
              const who = event.agent ? "Copilot" : event.actorName || event.actorLogin || "Someone";
              return (
                <li key={event.id} className="tl-msg">
                  {event.agent ? (
                    <span className="avatar sm agent" aria-hidden="true">
                      <Bot />
                    </span>
                  ) : (
                    <Avatar login={event.actorLogin ?? "?"} name={event.actorName} image={event.actorImage} size="sm" />
                  )}
                  <div>
                    <div className="tl-head">
                      <strong>{who}</strong>
                      {event.kind === "sent_back" ? (
                        <span className="chip chip-coral">
                          <Undo2 aria-hidden="true" /> Sent back · Round {event.round}
                        </span>
                      ) : null}
                      <span className="when">{ago(event.createdAt)}</span>
                    </div>
                    {event.body ? <p className="tl-body">{event.body}</p> : null}
                  </div>
                </li>
              );
            }
            if (event.kind === "progress") {
              const pct = typeof event.data?.percent === "number" ? event.data.percent : null;
              return (
                <li key={event.id} className="tl-progress">
                  <span className="avatar sm agent" aria-hidden="true">
                    <Bot />
                  </span>
                  <div className="tl-progress-card">
                    <span>{event.body}</span>
                    {pct != null ? (
                      <span className="bar" aria-label={`${pct}% done`}>
                        <span style={{ width: `${pct}%` }} />
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            }
            if (event.kind === "fix_ready") {
              const commit = String(event.data?.commit ?? "");
              const fixRevision = String(event.data?.revisionId ?? "");
              const current = note.status === "ready" && note.fixRevisionId === fixRevision;
              return (
                <li key={event.id} className="tl-fix">
                  <div className="fix-card">
                    <div className="fix-head">
                      <GitCommitHorizontal aria-hidden="true" />
                      <strong>
                        Fix ready in <span className="mono">{short(commit)}</span>
                      </strong>
                      <span className="when">{ago(event.createdAt)}</span>
                    </div>
                    {event.body ? <p className="fix-summary">{event.body}</p> : null}
                    <div className="fix-frames">
                      <figure>
                        <Still
                          projectId={projectId}
                          revisionId={note.revision.id}
                          time={note.cutTime}
                          title={`Before, at ${timecode(note.cutTime)}`}
                        />
                        <figcaption>Before</figcaption>
                      </figure>
                      <figure>
                        <Still
                          projectId={projectId}
                          revisionId={fixRevision}
                          time={note.cutTime}
                          title={`After, at ${timecode(note.cutTime)}`}
                        />
                        <figcaption>After</figcaption>
                      </figure>
                    </div>
                    {current ? (
                      <>
                        <div className="fix-actions">
                          <button className="btn btn-primary btn-sm" onClick={onCheck}>
                            Check it
                          </button>
                          {isAuthor ? (
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => setSendBackOpen(true)}
                            >
                              Send back
                            </button>
                          ) : null}
                        </div>
                        {!isAuthor ? (
                          <p className="fine">Only {author} can resolve this note.</p>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </li>
              );
            }
            const text = eventText(event, note);
            return text ? (
              <li key={event.id} className="tl-sys">
                <span className="tl-dot" aria-hidden="true" />
                <span>
                  {text} <span className="when">· {ago(event.createdAt)}</span>
                </span>
              </li>
            ) : null;
          })}
        </ol>
      </div>

      <div className="thread-foot">
        {sendBackOpen && isAuthor && note.status === "ready" ? (
          <SendBack
            note={note}
            members={members}
            meId={meId}
            busy={busy}
            onCancel={() => setSendBackOpen(false)}
            onSend={async (target, body) => {
              if (await call("send-back", { ...target, body }, `Sent back · Round ${note.round + 1}`))
                setSendBackOpen(false);
            }}
          />
        ) : (
          <>
            {note.status === "open" || note.status === "assigned" ? (
              <div className="thread-actions">
                <span className="muted">
                  {note.status === "open"
                    ? "Nobody has this yet."
                    : `Waiting for ${note.assignee?.name ?? "someone"}.`}
                </span>
                <AssignMenu
                  members={members}
                  meId={meId}
                  disabled={busy}
                  label={note.status === "open" ? "Assign" : "Reassign"}
                  onPick={(target) => void assign(target)}
                />
              </div>
            ) : null}
            {isWorker ? (
              <FixReadyForm
                latestSha={latestSha}
                busy={busy}
                onSubmit={(commit, summary) => call("fix-ready", { commit, summary }, "Marked ready to check")}
              />
            ) : null}
            <form className="reply" onSubmit={sendReply}>
              <label className="sr-only" htmlFor={`reply-${note.id}`}>
                Reply
              </label>
              <input
                id={`reply-${note.id}`}
                className="input"
                placeholder="Reply"
                value={reply}
                maxLength={4000}
                onChange={(event) => setReply(event.target.value)}
              />
              <button
                className="send-btn"
                type="submit"
                aria-label="Send reply"
                disabled={busy || !reply.trim()}
              >
                <Send aria-hidden="true" />
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function FixReadyForm({
  latestSha,
  busy,
  onSubmit,
}: {
  latestSha: string;
  busy: boolean;
  onSubmit: (commit: string, summary: string) => Promise<boolean>;
}) {
  const [commit, setCommit] = useState(latestSha);
  const [summary, setSummary] = useState("");
  return (
    <form
      className="fix-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await onSubmit(commit.trim(), summary)) setSummary("");
      }}
    >
      <strong>You&apos;re on this. Pushed a fix?</strong>
      <div className="fix-form-row">
        <input
          className="input mono"
          aria-label="Commit"
          placeholder="Commit sha"
          value={commit}
          onChange={(event) => setCommit(event.target.value)}
        />
        <input
          className="input"
          aria-label="What changed"
          placeholder="What changed"
          value={summary}
          maxLength={1000}
          onChange={(event) => setSummary(event.target.value)}
        />
      </div>
      <button className="btn btn-primary btn-sm" disabled={busy || !summary.trim() || !commit.trim()}>
        Mark ready to check
      </button>
    </form>
  );
}

function SendBack({
  note,
  members,
  meId,
  busy,
  onCancel,
  onSend,
}: {
  note: Note;
  members: Member[];
  meId: string;
  busy: boolean;
  onCancel: () => void;
  onSend: (target: Target, body: string) => void;
}) {
  const options: { key: string; target: Target; text: string; icon: ReactNode }[] = [
    { key: "agent", target: { to: "agent" }, text: "Send back to Copilot", icon: <Bot aria-hidden="true" /> },
    ...members
      .filter((member) => member.id !== meId)
      .map((member) => ({
        key: member.id,
        target: { to: "user" as const, userId: member.id },
        text: `Give to ${label(member)}`,
        icon: <UserRound aria-hidden="true" />,
      })),
    { key: "me", target: { to: "me" }, text: "Take it myself", icon: <Hand aria-hidden="true" /> },
  ];
  const lastWorker =
    note.assignee?.kind === "agent" ? "agent" : (note.assignee?.id ?? "agent");
  const [pick, setPick] = useState(
    options.some((option) => option.key === lastWorker) ? lastWorker : "agent",
  );
  const [body, setBody] = useState("");
  const chosen = options.find((option) => option.key === pick) ?? options[0];
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="send-back"
      aria-label="Send back"
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim()) onSend(chosen.target, body);
      }}
    >
      <div className="send-back-head">
        <strong>What&apos;s still not right?</strong>
        <span className="chip chip-coral">Round {note.round + 1}</span>
        <span className="grow" />
        <button type="button" className="icon-btn sm" aria-label="Cancel" onClick={onCancel}>
          <X aria-hidden="true" />
        </button>
      </div>
      <textarea
        ref={ref}
        className="textarea"
        aria-label="What's still not right"
        placeholder="The title still lands late…"
        rows={3}
        value={body}
        maxLength={4000}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className="choice" role="radiogroup" aria-label="Who fixes it">
        {options.map((option) => (
          <button
            type="button"
            key={option.key}
            role="radio"
            aria-checked={pick === option.key}
            className="choice-item"
            onClick={() => setPick(option.key)}
          >
            {option.icon}
            {option.text}
          </button>
        ))}
      </div>
      {chosen.target.to === "agent" ? (
        <p className="fine">Copilot will see your reply and the frame.</p>
      ) : null}
      <div className="send-back-foot">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn btn-coral btn-sm" disabled={busy || !body.trim()}>
          <Undo2 aria-hidden="true" /> Send back
        </button>
      </div>
    </form>
  );
}

/* Check the fix */

type CompareMode = "side" | "swipe" | "flip";

export function CheckView({
  projectId,
  note,
  isAuthor,
  authorName,
  queueLeft,
  onClose,
  onResolve,
  onSendBack,
}: {
  projectId: string;
  note: Note;
  isAuthor: boolean;
  authorName: string;
  queueLeft: number;
  onClose: () => void;
  onResolve: () => void;
  onSendBack: () => void;
}) {
  const [mode, setMode] = useState<CompareMode>("side");
  const [swipe, setSwipe] = useState(50);
  const [showAfter, setShowAfter] = useState(true);
  const beforeUrl = usePreviewLink(projectId, note.revision.id);
  const afterUrl = usePreviewLink(projectId, note.fixRevisionId);
  const before = useRef<HTMLIFrameElement>(null);
  const after = useRef<HTMLIFrameElement>(null);
  const channels = useMemo(
    () => ({
      before: crypto.randomUUID().replaceAll("-", ""),
      after: crypto.randomUUID().replaceAll("-", ""),
    }),
    [],
  );
  const { start, end } = loopWindow(note.cutTime);

  useEffect(() => {
    const frames = { before, after } as const;
    const post = (which: "before" | "after", type: string, detail = {}) => {
      const frame = frames[which].current;
      if (!frame?.contentWindow || !frame.src) return;
      frame.contentWindow.postMessage(
        { channel: channels[which], type, ...detail },
        new URL(frame.src).origin,
      );
    };
    const restart = () => {
      for (const which of ["before", "after"] as const) {
        post(which, "studio:seek", { time: start });
        post(which, "studio:play");
      }
    };
    function onMessage(event: MessageEvent) {
      if (event.data?.source !== "promo-film-preview") return;
      const which = event.data.channel === channels.before ? "before" : event.data.channel === channels.after ? "after" : null;
      if (!which || event.source !== frames[which].current?.contentWindow) return;
      if (event.data.type === "ready") {
        post(which, "studio:seek", { time: start });
        post(which, "studio:play");
      }
      if (which === "before" && event.data.type === "state" && event.data.state) {
        const { time, playing } = event.data.state as { time: number; playing: boolean };
        if (time >= end || (!playing && time >= end - 0.05)) restart();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channels, end, start]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.key === "Escape") onClose();
      if (event.key.toLowerCase() === "f" && mode === "flip") setShowAfter((value) => !value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, onClose]);

  const frame = (which: "before" | "after", url: string) =>
    url ? (
      <iframe
        ref={which === "before" ? before : after}
        title={`${which === "before" ? "Before" : "After"}, looping ${timecode(start)} to ${timecode(end)}`}
        src={`${url}?bare=still&channel=${channels[which]}#t=${start.toFixed(2)}`}
        sandbox="allow-scripts allow-same-origin"
        allow="autoplay"
        tabIndex={-1}
      />
    ) : null;

  return (
    <section className="check" aria-label="Check the fix">
      <div className="check-bar">
        <div className="check-title">
          <strong>Check the fix</strong>
          <span className="mono">
            {short(note.revision.sha)} → {short(note.fixCommit)}
          </span>
        </div>
        <div className="segmented on-dark" role="group" aria-label="Compare">
          {(
            [
              ["side", "Side by side", <Columns2 key="i" aria-hidden="true" />],
              ["swipe", "Swipe", <SplitSquareHorizontal key="i" aria-hidden="true" />],
              ["flip", "Flip", <Repeat key="i" aria-hidden="true" />],
            ] as const
          ).map(([key, text, icon]) => (
            <button
              key={key}
              type="button"
              aria-label={text}
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
            >
              {icon}
              <span className="hide-sm" aria-hidden="true">{text}</span>
            </button>
          ))}
        </div>
        <button className="icon-btn on-dark" aria-label="Close check" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      <div className={`check-stage mode-${mode}`}>
        <div
          className="check-pane before"
          hidden={mode === "flip" && showAfter}
        >
          {frame("before", beforeUrl)}
          <span className="pane-tag">Before · {short(note.revision.sha)}</span>
        </div>
        <div
          className="check-pane after"
          hidden={mode === "flip" && !showAfter}
          style={mode === "swipe" ? { clipPath: `inset(0 0 0 ${swipe}%)` } : undefined}
        >
          {frame("after", afterUrl)}
          <span className="pane-tag coral">After · {short(note.fixCommit)}</span>
        </div>
        {mode === "swipe" ? (
          <>
            <span className="swipe-line" style={{ left: `${swipe}%` }} aria-hidden="true" />
            <input
              className="swipe-range"
              type="range"
              min={0}
              max={100}
              value={swipe}
              aria-label="Swipe between before and after"
              onChange={(event) => setSwipe(Number(event.target.value))}
            />
          </>
        ) : null}
      </div>
      <div className="check-foot">
        <span className="chip chip-dark mono">
          <Repeat aria-hidden="true" /> {timecode(start)} – {timecode(end)}
        </span>
        {mode === "flip" ? (
          <button className="btn btn-outline btn-sm on-dark" onClick={() => setShowAfter((value) => !value)}>
            Showing {showAfter ? "after" : "before"} · Flip <kbd>F</kbd>
          </button>
        ) : null}
        <p className="check-note">{note.body}</p>
        <span className="grow" />
        {isAuthor ? (
          <>
            <button className="btn btn-outline btn-sm on-dark" onClick={onSendBack}>
              Still not right…
            </button>
            <button className="btn btn-primary btn-sm" onClick={onResolve}>
              <Check aria-hidden="true" /> Looks good, resolve
              {queueLeft ? <span className="sr-only">, {queueLeft} more to check</span> : null}
            </button>
          </>
        ) : (
          <span className="fine on-dark">Only {authorName} can resolve this note.</span>
        )}
      </div>
    </section>
  );
}
