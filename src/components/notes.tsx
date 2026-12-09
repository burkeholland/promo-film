"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  ChevronsLeftRight,
  CircleCheck,
  CodeXml,
  Hand,
  MessageSquare,
  Pause,
  Pin,
  Play,
  Send,
  Settings,
  Sparkles,
  Undo2,
  UserRound,
  Volume2,
  X,
} from "lucide-react";
import { GrowingTextarea } from "@/components/growing-textarea";
import { ago, api, Avatar, message, timecode, useMenu, useToast } from "@/components/ui";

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
  lastSignInAt?: string | null;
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
export type Filter = "ready" | "working" | "open" | "done";

export const STATUS_LABEL: Record<NoteStatus, string> = {
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  ready: "Ready to check",
  done: "Done",
};

const GROUPS: { key: Filter; label: string; has: NoteStatus[] }[] = [
  { key: "ready", label: "Ready to check", has: ["ready"] },
  { key: "working", label: "In progress", has: ["assigned", "in_progress"] },
  { key: "open", label: "Open", has: ["open"] },
  { key: "done", label: "Done", has: ["done"] },
];

export const LOOP = 1.25;

const label = (person: { name?: string | null; login?: string | null }) =>
  person.name || person.login || "Someone";
export const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);

/** Maps a revision to its version number. Returns null when the project has only one version. */
export const Versions = createContext<(revisionId?: string | null) => number | null>(() => null);

function useNoteVersions(note: Note) {
  const versionOf = useContext(Versions);
  const left = versionOf(note.revision.id);
  const fix = versionOf(note.fixRevisionId);
  return { left, fixed: fix && (!left || fix > left) ? fix : null };
}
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
      {note.status === "done" || note.status === "ready" ? <Check aria-hidden="true" /> : null}
      {STATUS_LABEL[note.status]}
    </span>
  );
}

function AssigneeAvatar({ note }: { note: Note }) {
  if (!note.assignee) return null;
  if (note.assignee.kind === "agent") {
    return (
      <span className="avatar sm bot" role="img" aria-label="Assigned to Copilot" title="Copilot">
        <BotFace />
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

/** Copilot's face: a filled robot head, drawn to read at avatar size. */
export function BotFace() {
  return (
    <svg className="bot-face" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="3.6" r="1.7" fill="currentColor" />
      <path d="M12 5v3" stroke="currentColor" strokeWidth="1.8" />
      <rect x="3.5" y="7.5" width="17" height="13" rx="4.5" fill="currentColor" />
      <rect x="1.2" y="11.5" width="2.6" height="5" rx="1.3" fill="currentColor" />
      <rect x="20.2" y="11.5" width="2.6" height="5" rx="1.3" fill="currentColor" />
      <circle cx="8.8" cy="13.6" r="1.9" fill="#fff" />
      <circle cx="15.2" cy="13.6" r="1.9" fill="#fff" />
    </svg>
  );
}
function PinMark({ on }: { on: boolean }) {
  return (
    <span className={`pin-mark${on ? " on" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 20 20">
        <circle cx="10" cy="7.6" r="6" fill="currentColor" />
        <path d="M10 13v5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

const firstName = (person: { name?: string | null; login?: string | null }) => {
  const word = (person.name || person.login || "Someone").trim().split(/\s+/)[0];
  return word.charAt(0).toUpperCase() + word.slice(1);
};

/* Notes panel: a quiet feed by default, the full inbox on demand */

export function NotesPanel({
  projectId,
  notes,
  captions,
  members,
  meId,
  time,
  view,
  setView,
  filter,
  setFilter,
  onOpen,
  onSeek,
  onCheck,
  fresh,
  onCheckAll,
  onResolve,
  onAssign,
  empty,
}: {
  projectId: string;
  notes: Note[] | null;
  captions: CaptionEdit[];
  members: Member[];
  meId: string;
  time: number;
  view: "feed" | "inbox";
  setView: (view: "feed" | "inbox") => void;
  filter: Filter;
  setFilter: (filter: Filter) => void;
  onOpen: (note: Note) => void;
  onSeek: (time: number) => void;
  onCheck: (note: Note) => void;
  fresh: string[];
  onCheckAll: () => void;
  onResolve: (note: Note) => void;
  onAssign: (note: Note, target: Target) => void;
  empty: ReactNode;
}) {
  const active = (notes ?? []).filter((note) => note.status !== "done");
  const inbox = view === "inbox";
  return (
    <div className="notes">
      <div className="notes-head">
        <h2>{inbox ? "Notes inbox" : "Notes & feedback"}</h2>
        <button
          type="button"
          className="notes-count"
          aria-expanded={inbox}
          title={inbox ? "Back to the feed" : "Sort notes by status"}
          onClick={() => setView(inbox ? "feed" : "inbox")}
        >
          {active.length} {active.length === 1 ? "note" : "notes"}
          <ChevronDown aria-hidden="true" />
        </button>
        {fresh.length && !inbox ? (
          <button type="button" className="btn btn-primary check-all" onClick={onCheckAll}>
            Check all {fresh.length}
          </button>
        ) : null}
      </div>
      {inbox ? (
        <Inbox
          projectId={projectId}
          notes={notes}
          members={members}
          meId={meId}
          filter={filter}
          setFilter={setFilter}
          onOpen={onOpen}
          onAssign={onAssign}
        />
      ) : (
        <Feed
          notes={notes}
          captions={captions}
          meId={meId}
          time={time}
          fresh={fresh}
          onOpen={onOpen}
          onSeek={onSeek}
          onCheck={onCheck}
          onResolve={onResolve}
          empty={empty}
        />
      )}
    </div>
  );
}

function Feed({
  notes,
  captions,
  meId,
  time,
  fresh,
  onOpen,
  onSeek,
  onCheck,
  onResolve,
  empty,
}: {
  notes: Note[] | null;
  captions: CaptionEdit[];
  meId: string;
  time: number;
  fresh: string[];
  onOpen: (note: Note) => void;
  onSeek: (time: number) => void;
  onCheck: (note: Note) => void;
  onResolve: (note: Note) => void;
  empty: ReactNode;
}) {
  if (notes === null) {
    return (
      <div className="feed">
        {[0, 1, 2].map((index) => (
          <div className="skeleton" style={{ height: 96, borderRadius: 18 }} key={index} />
        ))}
      </div>
    );
  }
  const items = [
    ...notes
      .filter((note) => note.status !== "done")
      .map((note) => ({ time: note.cutTime, note, edit: null })),
    ...captions.map((edit) => ({ time: edit.cutTime, note: null, edit })),
  ].sort((a, b) => a.time - b.time);
  if (!items.length) {
    return (
      <div className="feed">
        <div className="panel-empty">
          <MessageSquare aria-hidden="true" />
          <strong>{notes.length ? "All notes are done" : "No notes yet"}</strong>
          <span>{empty}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="feed">
      {items.map((item) =>
        item.note ? (
          <NoteRow
            key={item.note.id}
            note={item.note}
            on={Math.abs(item.note.cutTime - time) < 0.5}
            fresh={fresh.includes(item.note.id)}
            isAuthor={item.note.authorId === meId}
            onOpen={() => onOpen(item.note!)}
            onCheck={() => onCheck(item.note!)}
            onResolve={() => onResolve(item.note!)}
          />
        ) : (
          <CaptionRow key={item.edit!.id} edit={item.edit!} onSeek={() => onSeek(item.edit!.cutTime)} />
        ),
      )}
    </div>
  );
}

function NoteRow({
  note,
  on,
  fresh,
  isAuthor,
  onOpen,
  onCheck,
  onResolve,
}: {
  note: Note;
  on: boolean;
  fresh: boolean;
  isAuthor: boolean;
  onOpen: () => void;
  onCheck: () => void;
  onResolve: () => void;
}) {
  const worker = note.assignee && note.status !== "open" ? note.assignee : null;
  const versions = useNoteVersions(note);
  return (
    <>
      <article className="row" aria-label={`Note by ${label(note.author)} at ${timecode(note.cutTime)}`}>
        <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="xl" />
        <button className={`bubble${on ? " on" : ""}`} onClick={onOpen}>
          <span className="bubble-head">
            <strong>{firstName(note.author)}</strong>
            <span className="t">{timecode(note.cutTime)}</span>
            {versions.left ? <span className="t">· v{versions.left}</span> : null}
            {note.round > 1 ? <span className="t">· Round {note.round}</span> : null}
          </span>
          <span className="bubble-body">{note.body}</span>
          {fresh ? (
            <span className="ready-tag">
              <Check aria-hidden="true" /> Ready to check
            </span>
          ) : null}
          <PinMark on={on} />
        </button>
      </article>
      {worker ? (
        <article className="row worker" aria-label={`${worker.kind === "agent" ? "Copilot" : worker.name} on this note`}>
          {worker.kind === "agent" ? (
            <span className="avatar xl bot" aria-hidden="true">
              <BotFace />
            </span>
          ) : (
            <Avatar login={worker.login ?? "?"} name={worker.name} image={worker.image} size="xl" />
          )}
          <div className="row-main">
            <div className="bubble">
              <span className="bubble-head">
                <strong>{worker.kind === "agent" ? "Copilot" : firstName(worker)}</strong>
                <span className="t">{timecode(note.cutTime)}</span>
                {versions.fixed ? <span className="t">· Fixed in v{versions.fixed}</span> : null}
              </span>
              {note.status === "ready" ? (
                <button className="fix-chip" onClick={onCheck} title="Check the fix">
                  <span>{note.fixSummary || `Fix ready in ${short(note.fixCommit)}`}</span>
                  <CircleCheck aria-hidden="true" />
                </button>
              ) : note.status === "in_progress" ? (
                <span className="work">
                  <span className="bubble-body">{note.progress || "Working on it"}</span>
                  {note.progressPct != null ? (
                    <span
                      className="bar"
                      role="progressbar"
                      aria-label="Progress"
                      aria-valuenow={note.progressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span style={{ width: `${note.progressPct}%` }} />
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="bubble-body muted">Hasn&apos;t started yet</span>
              )}
            </div>
            {note.status === "ready" && isAuthor ? (
              <button className="resolve-pill" onClick={onResolve}>
                <Check aria-hidden="true" /> Looks good, resolve
              </button>
            ) : null}
          </div>
        </article>
      ) : null}
    </>
  );
}

function CaptionRow({ edit, onSeek }: { edit: CaptionEdit; onSeek: () => void }) {
  return (
    <article className="row" aria-label={`Caption edit at ${timecode(edit.cutTime)}`}>
      <Avatar login={edit.author.login} name={edit.author.name} size="xl" />
      <button className="bubble" onClick={onSeek} aria-label={`Go to ${timecode(edit.cutTime)}, frame ${edit.frame}`}>
        <span className="bubble-head">
          <strong>{firstName(edit.author)}</strong>
          <span className="t">{timecode(edit.cutTime)} · Caption</span>
        </span>
        <span className="caption-diff">
          {edit.before ? <s>{edit.before}</s> : null}
          <span>{edit.after}</span>
        </span>
      </button>
    </article>
  );
}

/* Inbox */

const SEGMENTS: { key: Filter; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "working", label: "In progress" },
  { key: "ready", label: "Ready to check" },
  { key: "done", label: "Done" },
];

export function Inbox({
  projectId,
  notes,
  members,
  meId,
  filter,
  setFilter,
  onOpen,
  onAssign,
}: {
  projectId: string;
  notes: Note[] | null;
  members: Member[];
  meId: string;
  filter: Filter;
  setFilter: (filter: Filter) => void;
  onOpen: (note: Note) => void;
  onAssign: (note: Note, target: Target) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const groups = GROUPS.map((group) => ({
    ...group,
    notes: (notes ?? [])
      .filter((note) => group.has.includes(note.status))
      .sort((a, b) => a.cutTime - b.cutTime),
  }));
  const count = (key: Filter) => groups.find((group) => group.key === key)?.notes.length ?? 0;
  const shown = groups.filter((group) => group.notes.length);
  const current = shown.some((group) => group.key === filter) ? filter : shown[0]?.key;
  return (
    <>
      <div className="status-seg" role="group" aria-label="Jump to">
        {SEGMENTS.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-pressed={current === item.key}
            disabled={!count(item.key)}
            onClick={() => {
              setFilter(item.key);
              list.current
                ?.querySelector(`[data-group="${item.key}"]`)
                ?.scrollIntoView({ block: "start", behavior: "smooth" });
            }}
          >
            {item.label}
            {count(item.key) ? <span className="n">{count(item.key)}</span> : null}
          </button>
        ))}
      </div>
      <div className="inbox" ref={list}>
        {notes === null ? (
          [0, 1, 2].map((index) => <div className="skeleton" style={{ height: 112 }} key={index} />)
        ) : shown.length ? (
          shown.map((group) => (
            <section key={group.key} className="group" data-group={group.key} aria-label={group.label}>
              <h3 className="group-head">
                {group.label}
                <span>{group.notes.length}</span>
              </h3>
              {group.notes.map((note) => (
                <InboxCard
                  key={note.id}
                  projectId={projectId}
                  note={note}
                  members={members}
                  meId={meId}
                  onOpen={() => onOpen(note)}
                  onAssign={(target) => onAssign(note, target)}
                />
              ))}
            </section>
          ))
        ) : (
          <div className="panel-empty">
            <MessageSquare aria-hidden="true" />
            <strong>No notes yet</strong>
          </div>
        )}
      </div>
    </>
  );
}

function InboxCard({
  projectId,
  note,
  members,
  meId,
  onOpen,
  onAssign,
}: {
  projectId: string;
  note: Note;
  members: Member[];
  meId: string;
  onOpen: () => void;
  onAssign: (target: Target) => void;
}) {
  const agentWorking = note.status === "in_progress" && note.assignee?.kind === "agent";
  const versions = useNoteVersions(note);
  return (
    <article className="ic">
      <button className="ic-thumb" onClick={onOpen} tabIndex={-1} aria-hidden="true">
        <Still
          projectId={projectId}
          revisionId={note.status === "ready" ? note.fixRevisionId : note.revision.id}
          time={note.cutTime}
          title={`Frame at ${timecode(note.cutTime)}`}
        />
      </button>
      <div className="ic-main">
        <span className="ic-chip">
          {timecode(note.cutTime)}
          <span aria-hidden="true">·</span>
          {sceneName(note.scene)}
          {versions.left ? (
            <>
              <span aria-hidden="true">·</span>v{versions.left}
            </>
          ) : null}
          {versions.fixed ? (
            <>
              <span aria-hidden="true">·</span>Fixed in v{versions.fixed}
            </>
          ) : null}
        </span>
        <span className="ic-who">
          <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="sm" />
          <strong>{label(note.author)}</strong>
        </span>
        <button className="ic-body" onClick={onOpen}>
          {note.body}
        </button>
      </div>
      <div className="ic-side">
        {note.status === "open" ? (
          <AssignMenu members={members} meId={meId} label="Open" quiet onPick={onAssign} />
        ) : agentWorking ? (
          <span className="status status-working">
            <Bot aria-hidden="true" /> Copilot is working
            <span className="dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </span>
        ) : (
          <StatusPill note={note} />
        )}
        <AssigneeAvatar note={note} />
      </div>
    </article>
  );
}

export const sceneName = (scene: string) => {
  const words = scene.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/* Assign menu */

export type Target = { to: "agent" | "me" | "user"; userId?: string };

function AssignMenu({
  members,
  meId,
  onPick,
  label: buttonLabel = "Assign",
  disabled,
  quiet,
}: {
  members: Member[];
  meId: string;
  onPick: (target: Target) => void;
  label?: string;
  disabled?: boolean;
  quiet?: boolean;
}) {
  const { open, setOpen, wrap, button, menuId } = useMenu();
  const me = members.find((member) => member.id === meId);
  const pick = (target: Target) => {
    setOpen(false);
    onPick(target);
  };
  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={button}
        className={quiet ? "btn btn-outline btn-sm assign-btn" : "btn btn-primary btn-sm"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {buttonLabel}
        {quiet ? null : <ChevronDown aria-hidden="true" />}
      </button>
      {open ? (
        <div className="menu assign-menu" id={menuId} role="menu" aria-label="Assign to">
          <p className="menu-title">Assign to…</p>
          <button className="menu-item" role="menuitem" onClick={() => pick({ to: "agent" })}>
            <span className="avatar sm bot" aria-hidden="true">
              <BotFace />
            </span>
            Copilot <span className="menu-tag">(recommended)</span>
          </button>
          <button className="menu-item" role="menuitem" onClick={() => pick({ to: "me" })}>
            {me ? (
              <Avatar login={me.login} name={me.name} image={me.image} size="sm" />
            ) : (
              <Hand aria-hidden="true" />
            )}{" "}
            Me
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
          <strong>{who}</strong> assigned this to <strong>{target}</strong>
        </>
      );
    case "started":
      return (
        <>
          <strong>{who}</strong> started working{event.round > 1 ? ` on round ${event.round}` : ""}
        </>
      );
    case "resolved":
      return (
        <>
          <strong>{who}</strong> resolved this
          {note.resolvedCommit ? ` in ${short(note.resolvedCommit)}` : ""}
        </>
      );
    default:
      return null;
  }
}

const sysIcon = (kind: Activity["kind"]) =>
  kind === "assigned" ? (
    <UserRound />
  ) : kind === "started" ? (
    <Settings />
  ) : (
    <CircleCheck />
  );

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
  onCheck?: () => void;
  onChanged: () => Promise<void>;
  sendBackOpen: boolean;
  setSendBackOpen: (open: boolean) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState("");
  const isAuthor = note.authorId === meId;
  const isWorker =
    note.status === "in_progress" && note.claimedByUserId === meId && note.assignee?.kind !== "agent";
  const sendingBack = sendBackOpen && isAuthor && note.status === "ready";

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
    if (busy || !reply.trim()) return;
    if (await call("reply", { body: reply })) setReply("");
  }

  const assign = (target: Target) =>
    call(
      "assign",
      target,
      target.to === "agent" ? "Given to Copilot" : target.to === "me" ? "It's yours" : "Assigned",
    );

  const lastFix = [...activity].reverse().find((event) => event.kind === "fix_ready");
  const worker = note.assignee?.kind === "agent" ? "Copilot" : (note.assignee?.name ?? "Someone");
  const versions = useNoteVersions(note);
  const scroller = useRef<HTMLDivElement>(null);
  const jumped = useRef(false);
  // A note that's ready to check opens on its fix, since that's what the reader came for.
  useEffect(() => {
    if (jumped.current || note.status !== "ready" || !lastFix) return;
    const box = scroller.current;
    const cards = box?.querySelectorAll<HTMLElement>(".tl-fix");
    const card = cards?.[cards.length - 1];
    if (!card || !box) return;
    jumped.current = true;
    // Show the fix card in full and start the view on a whole item, so nothing above it is cut in half.
    const top = (el: Element) => el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const need = top(card) + card.getBoundingClientRect().height - box.clientHeight;
    const items = Array.from(box.querySelectorAll<HTMLElement>("li"));
    const start = items.map(top).find((y) => y - 6 >= need) ?? top(card);
    box.scrollTop = Math.max(0, Math.min(start - 6, top(card) - 12));
  }, [note.status, lastFix]);

  return (
    <div className="thread">
      <div className="thread-bar">
        <button className="btn btn-ghost btn-sm back-btn" onClick={onBack}>
          <ArrowLeft aria-hidden="true" /> All notes
        </button>
        <span className="grow" />
        {sendingBack ? null : (
          <>
            {note.round > 1 ? <span className="chip">Round {note.round}</span> : null}
            {versions.fixed ? <span className="chip">Fixed in v{versions.fixed}</span> : null}
            <StatusPill note={note} />
          </>
        )}
      </div>
      {sendingBack ? (
        <div className="thread-scroll">
          <span className="round-pill">Round {note.round + 1}</span>
          <div className="sb-card">
            <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="xl" />
            <div>
              <div className="sb-head">
                <strong>{firstName(note.author)}</strong>
                <span className="when">{ago(note.createdAt)}</span>
              </div>
              <p className="sb-body">{note.body}</p>
            </div>
          </div>
          {lastFix ? (
            <div className="sb-fix">
              <span className="sb-fix-icon" aria-hidden="true">
                <Sparkles />
              </span>
              <span className="sb-fix-text">
                <strong>
                  {lastFix.agent ? "Copilot" : worker} {lowerFirst(lastFix.body || "pushed a fix")}
                </strong>
                <span>Fix ready in {short(String(lastFix.data?.commit ?? note.fixCommit))}</span>
              </span>
              <span className="when">{ago(lastFix.createdAt)}</span>
            </div>
          ) : null}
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
        </div>
      ) : (
        <>
          <div className="thread-scroll" ref={scroller}>
            <div className="thread-frame">
              <Still
                projectId={projectId}
                revisionId={note.revision.id}
                time={note.cutTime}
                title={`Frame ${note.frame} of ${short(note.revision.sha)}`}
              />
              <button
                className="frame-tag"
                onClick={() => onSeek(note.cutTime)}
                aria-label={`Go to ${timecode(note.cutTime)}, frame ${note.frame}`}
              >
                {timecode(note.cutTime)} <span aria-hidden="true">·</span> frame {note.frame}{" "}
                <span aria-hidden="true">·</span> {sceneName(note.scene)}
                {versions.left ? (
                  <>
                    {" "}
                    <span aria-hidden="true">·</span> v{versions.left}
                  </>
                ) : null}
              </button>
              <span className="frame-pin" aria-hidden="true">
                <Pin />
              </span>
            </div>
            <ol className="tl" aria-label="Thread">
              <li className="tl-msg">
                <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="xl" />
                <div className="tl-card">
                  <div className="tl-head">
                    <strong>{firstName(note.author)}</strong>
                    <span className="when">{ago(note.createdAt)}</span>
                  </div>
                  <p className="tl-body lg">{note.body}</p>
                </div>
              </li>
              {activity.map((event) => {
                if (event.kind === "reply" || event.kind === "sent_back") {
                  const who = event.agent ? "Copilot" : event.actorName || event.actorLogin || "Someone";
                  return (
                    <li key={event.id} className="tl-msg">
                      {event.agent ? (
                        <span className="avatar xl bot" aria-hidden="true">
                          <BotFace />
                        </span>
                      ) : (
                        <Avatar
                          login={event.actorLogin ?? "?"}
                          name={event.actorName}
                          image={event.actorImage}
                          size="xl"
                        />
                      )}
                      <div className="tl-card">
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
                    <li key={event.id} className="tl-msg">
                      <span className="avatar xl bot solid" aria-hidden="true">
                        <BotFace />
                      </span>
                      <div className="tl-card">
                        <div className="tl-head">
                          <strong>{event.agent ? "Copilot" : event.actorName || "Someone"}</strong>
                        </div>
                        <p className="tl-body muted">{event.body}</p>
                        {pct != null ? (
                          <span
                            className="bar lg"
                            role="progressbar"
                            aria-label="Progress"
                            aria-valuenow={pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                          >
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
                        <span className="fix-icon" aria-hidden="true">
                          <CodeXml />
                        </span>
                        <div className="fix-main">
                          <div className="fix-head">
                            <strong>Fix ready in {short(commit)}</strong>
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
                                {onCheck ? (
                                  <button className="btn btn-primary btn-lg" onClick={onCheck}>
                                    Check it
                                  </button>
                                ) : null}
                                {isAuthor ? (
                                  <button className="btn btn-outline btn-lg" onClick={() => setSendBackOpen(true)}>
                                    Send back
                                  </button>
                                ) : null}
                              </div>
                              {!isAuthor ? (
                                <p className="fine">Only {firstName(note.author)} can resolve this note.</p>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                }
                const text = eventText(event, note);
                return text ? (
                  <li key={event.id} className="tl-sys">
                    <span className="sys-icon" aria-hidden="true">
                      {sysIcon(event.kind)}
                    </span>
                    <span>
                      {text} <span className="when">· {ago(event.createdAt)}</span>
                    </span>
                  </li>
                ) : null;
              })}
            </ol>
          </div>
          <div className="thread-foot">
            {note.status === "open" || note.status === "assigned" ? (
              <div className="thread-actions">
                <span className="muted">
                  {note.status === "open" ? "Nobody has this yet." : `Waiting for ${worker}.`}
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
              <GrowingTextarea
                id={`reply-${note.id}`}
                className="composer-input"
                placeholder={`Reply to ${firstName(note.author)}`}
                value={reply}
                maxLength={4000}
                onChange={(event) => setReply(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (busy) return;
                  event.currentTarget.form?.requestSubmit();
                }}
              />
              <button className="send-btn" type="submit" aria-label="Send reply" disabled={busy || !reply.trim()}>
                <Send aria-hidden="true" />
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}

const lowerFirst = (text: string) => {
  const trimmed = text.trim().replace(/\.$/, "");
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
};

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
          className="input"
          aria-label="Commit"
          placeholder="Commit"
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
  const people = members.filter((member) => member.id !== meId);
  const lastWorker = note.assignee?.kind === "agent" ? "agent" : (note.assignee?.id ?? "agent");
  const [personId, setPersonId] = useState(
    people.find((member) => member.id === lastWorker)?.id ?? people[0]?.id ?? "",
  );
  const person = people.find((member) => member.id === personId);
  const options: { key: string; target: Target; text: string; icon?: ReactNode }[] = [
    { key: "agent", target: { to: "agent" }, text: "Send back to Copilot", icon: <Send aria-hidden="true" /> },
    ...(person
      ? [
          {
            key: "person",
            target: { to: "user" as const, userId: person.id },
            text: `Give to ${firstName(person)}`,
          },
        ]
      : []),
    { key: "me", target: { to: "me" }, text: "Take it myself" },
  ];
  const [pick, setPick] = useState(lastWorker === "agent" || !person ? "agent" : "person");
  const personMenu = useMenu();
  const [body, setBody] = useState("");
  const chosen = options.find((option) => option.key === pick) ?? options[0];
  const ref = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    formRef.current?.scrollIntoView({ block: "end" });
  }, []);
  return (
    <form
      ref={formRef}
      className="send-back"
      aria-label="Send back"
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim()) onSend(chosen.target, body);
      }}
    >
      <div className="sb-form">
        <div className="sb-head">
          <Avatar login={note.author.login} name={note.author.name} image={note.author.image} size="xl" />
          <strong>{firstName(note.author)}</strong>
          <span className="when">now</span>
          <span className="grow" />
          <button type="button" className="icon-btn sm" aria-label="Cancel" onClick={onCancel}>
            <X aria-hidden="true" />
          </button>
        </div>
        <textarea
          ref={ref}
          className="textarea"
          aria-label="What's still not right"
          placeholder="What's still not right?"
          rows={3}
          value={body}
          maxLength={4000}
          onChange={(event) => setBody(event.target.value)}
        />
        <div className="choice" role="radiogroup" aria-label="Who fixes it">
          {options.map((option) =>
            option.key === "person" && people.length > 1 ? (
              <div className="menu-wrap choice-split" ref={personMenu.wrap} key={option.key}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={pick === option.key}
                  className="choice-item"
                  onClick={() => setPick(option.key)}
                >
                  {option.text}
                </button>
                <button
                  type="button"
                  ref={personMenu.button}
                  aria-label="Choose who"
                  aria-haspopup="menu"
                  aria-expanded={personMenu.open}
                  aria-controls={personMenu.open ? personMenu.menuId : undefined}
                  className="choice-more"
                  onClick={() => personMenu.setOpen((value) => !value)}
                >
                  <ChevronDown aria-hidden="true" />
                </button>
                {personMenu.open ? (
                  <div className="menu" id={personMenu.menuId} role="menu" aria-label="Give to">
                    {people.map((member) => (
                      <button
                        type="button"
                        key={member.id}
                        className="menu-item"
                        role="menuitem"
                        onClick={() => {
                          setPersonId(member.id);
                          setPick("person");
                          personMenu.setOpen(false);
                        }}
                      >
                        <Avatar login={member.login} name={member.name} image={member.image} size="sm" />
                        {firstName(member)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <button
                type="button"
                key={option.key}
                role="radio"
                aria-checked={pick === option.key}
                className="choice-item"
                onClick={() => setPick(option.key)}
              >
                {pick === option.key ? option.icon : null}
                {option.text}
              </button>
            ),
          )}
        </div>
        <button className="btn btn-primary btn-block btn-lg" disabled={busy || !body.trim()}>
          Send back
        </button>
        <p className="fine center">
          {chosen.target.to === "agent"
            ? "Copilot will see your reply and the frame."
            : chosen.target.to === "me"
              ? "It comes back to you as round " + (note.round + 1) + "."
              : `${chosen.text.replace(/^Give to /, "")} will see your reply and the frame.`}
        </p>
      </div>
    </form>
  );
}

/* Check the fix */

type CompareMode = "side" | "swipe" | "flip";
type CompareSound = "after" | "before" | "both";
const SOUND_KEY = "studio.check.sound";

function savedSound(): CompareSound {
  try {
    const value = sessionStorage.getItem(SOUND_KEY);
    return value === "before" || value === "both" ? value : "after";
  } catch {
    return "after";
  }
}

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
  const [playing, setPlaying] = useState(true);
  const [sound, setSound] = useState<CompareSound>(savedSound);
  const soundRef = useRef(sound);
  const [clock, setClock] = useState({ time: note.cutTime, total: 0 });
  const beforeUrl = usePreviewLink(projectId, note.revision.id);
  const afterUrl = usePreviewLink(projectId, note.fixRevisionId);
  const before = useRef<HTMLIFrameElement>(null);
  const after = useRef<HTMLIFrameElement>(null);
  const playingRef = useRef(true);
  const channels = useMemo(
    () => ({
      before: crypto.randomUUID().replaceAll("-", ""),
      after: crypto.randomUUID().replaceAll("-", ""),
    }),
    [],
  );
  const { start, end } = loopWindow(note.cutTime);

  const post = useCallback(
    (which: "before" | "after", type: string, detail = {}) => {
      const frame = (which === "before" ? before : after).current;
      if (!frame?.contentWindow || !frame.src) return;
      frame.contentWindow.postMessage({ channel: channels[which], type, ...detail }, new URL(frame.src).origin);
    },
    [channels],
  );

  useEffect(() => {
    const restart = () => {
      for (const which of ["before", "after"] as const) {
        post(which, "studio:seek", { time: start });
        if (playingRef.current) post(which, "studio:play");
      }
    };
    function onMessage(event: MessageEvent) {
      if (event.data?.source !== "promo-film-preview") return;
      const which =
        event.data.channel === channels.before ? "before" : event.data.channel === channels.after ? "after" : null;
      const frame = which === "before" ? before : which === "after" ? after : null;
      if (!which || !frame || event.source !== frame.current?.contentWindow) return;
      if (event.data.type === "ready") {
        post(which, "studio:sound", { on: soundRef.current === "both" || soundRef.current === which });
        post(which, "studio:seek", { time: start });
        if (playingRef.current) post(which, "studio:play");
      }
      if (which === "before" && event.data.type === "state" && event.data.state) {
        const { time, playing: on, total } = event.data.state as { time: number; playing: boolean; total: number };
        setClock({ time, total });
        if (playingRef.current && (time >= end || (!on && time >= end - 0.05))) restart();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channels, end, post, start]);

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

  const chooseSound = (next: CompareSound) => {
    soundRef.current = next;
    setSound(next);
    try {
      sessionStorage.setItem(SOUND_KEY, next);
    } catch {
      // Storage can be blocked; the choice still holds while this view is open.
    }
    for (const which of ["before", "after"] as const) post(which, "studio:sound", { on: next === "both" || next === which });
  };

  const togglePlay = () => {
    const next = !playingRef.current;
    playingRef.current = next;
    setPlaying(next);
    for (const which of ["before", "after"] as const) post(which, next ? "studio:play" : "studio:pause");
  };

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
  const total = Math.max(clock.total, end);
  // The track zooms in around the loop so its two ends never crowd together.
  const span = end - start;
  const viewStart = Math.max(0, start - span * 1.4);
  const viewEnd = Math.min(total, end + span * 2.4);
  const pos = (time: number) =>
    `${Math.min(100, Math.max(0, ((time - viewStart) / Math.max(0.001, viewEnd - viewStart)) * 100))}%`;
  const loopText = `${clockText(Math.floor(start))} – ${clockText(Math.ceil(end))}`;

  return (
    <section className="check" aria-label="Check the fix">
      <div className="check-banner">
        <span className="cb-icon" aria-hidden="true">
          <MessageSquare />
        </span>
        <strong>
          Checking {firstName({ name: authorName })}&apos;s note: {note.body}
        </strong>
        <button className="icon-btn" aria-label="Close check" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      <div className="check-modes" role="group" aria-label="Compare">
        {(
          [
            ["side", "Side by side"],
            ["swipe", "Swipe"],
            ["flip", "Flip"],
          ] as const
        ).map(([key, text]) => (
          <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}>
            {text}
          </button>
        ))}
      </div>
      <div className="check-box">
      <div className={`check-stage mode-${mode}`}>
        <div className="check-pane before" hidden={mode === "flip" && showAfter}>
          <span className="pane-tag">Before · {short(note.revision.sha)}</span>
          <div className="pane-frame">
            {frame("before", beforeUrl)}
            <span className="pane-time">{timecode(note.cutTime)}</span>
          </div>
        </div>
        <div
          className="check-pane after"
          hidden={mode === "flip" && !showAfter}
          style={mode === "swipe" ? { clipPath: `inset(0 0 0 ${swipe}%)` } : undefined}
        >
          <span className="pane-tag">After · {short(note.fixCommit)}</span>
          <div className="pane-frame">
            {frame("after", afterUrl)}
            <span className="pane-time">{timecode(note.cutTime)}</span>
          </div>
        </div>
        {mode === "swipe" ? (
          <>
            <span className="swipe-line" style={{ left: `${swipe}%` }} aria-hidden="true">
              <span className="swipe-grip">
                <ChevronsLeftRight />
              </span>
            </span>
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
        {mode === "flip" ? (
          <button className="flip-toggle" onClick={() => setShowAfter((value) => !value)}>
            Showing {showAfter ? "after" : "before"} · Flip <kbd>F</kbd>
          </button>
        ) : null}
      </div>
      <div className="check-foot">
        <button className="loop-play" aria-label={playing ? "Pause" : "Play"} onClick={togglePlay}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
        <span className="loop-chip">
          <span>Loop</span> {loopText}
        </span>
        <div className="loop-track" aria-hidden="true">
          <span className="loop-range" style={{ left: pos(start), width: `calc(${pos(end)} - ${pos(start)})` }} />
          <span className="loop-dot" style={{ left: pos(start) }} />
          <span className="loop-dot" style={{ left: pos(end) }} />
          <span className="loop-head" style={{ left: pos(clock.time) }} />
          <span className="loop-label" style={{ left: pos(start) }}>
            {timecode(start)}
          </span>
          <span className="loop-label" style={{ left: pos(end) }}>
            {timecode(end)}
          </span>
        </div>
        <div className="check-sound" role="group" aria-label="Sound from">
          <Volume2 aria-hidden="true" />
          {(
            [
              ["after", "After"],
              ["before", "Before"],
              ["both", "Both"],
            ] as const
          ).map(([key, text]) => (
            <button key={key} type="button" aria-pressed={sound === key} onClick={() => chooseSound(key)}>
              {text}
            </button>
          ))}
        </div>
      </div>
      </div>
      <div className="check-decide">
        {isAuthor ? (
          <>
            <button className="btn btn-primary btn-lg" onClick={onResolve}>
              Looks good, resolve
              {queueLeft ? <span className="sr-only">, {queueLeft} more to check</span> : null}
            </button>
            <button className="btn btn-outline btn-lg" onClick={onSendBack}>
              Still not right…
            </button>
          </>
        ) : (
          <span className="fine">Only {firstName({ name: authorName })} can resolve this note.</span>
        )}
      </div>
    </section>
  );
}

const clockText = (seconds: number) => {
  const safe = Math.max(0, Math.round(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
};
