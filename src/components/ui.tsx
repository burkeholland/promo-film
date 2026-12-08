"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  CircleHelp,
  Copy,
  KeyRound,
  LogOut,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";

export type User = {
  id?: string;
  name?: string | null;
  login?: string | null;
  image?: string | null;
  siteRole?: "member" | "creator" | "admin";
};

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(data.error ?? "Something went wrong. Try again."), { code: data.code });
  return data as T;
}

export const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

export function timecode(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe % 60).toFixed(2).padStart(5, "0")}`;
}

export function ago(value: string | null | undefined): string {
  if (!value) return "";
  const seconds = Math.round((Date.now() - Date.parse(value)) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(value).toLocaleDateString();
}

const AVATAR_COLORS = [
  "#0f766e",
  "#7c3aed",
  "#b45309",
  "#be185d",
  "#1d4ed8",
  "#15803d",
  "#9f1239",
  "#0e7490",
];

export function Avatar({
  login,
  name,
  image,
  size,
  title,
}: {
  login: string;
  name?: string | null;
  image?: string | null;
  size?: "sm" | "md" | "lg" | "xl";
  /** Gives the avatar its own accessible name, for avatars that stand alone (presence). */
  title?: string;
}) {
  let hash = 0;
  for (const char of login) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const label = name || login;
  return (
    <span
      className={`avatar${size ? ` ${size}` : ""}`}
      style={{
        ["--avatar" as string]: AVATAR_COLORS[hash % AVATAR_COLORS.length],
      }}
      {...(title
        ? { title, role: "img", "aria-label": title }
        : { "aria-hidden": true })}
    >
      {image ? (
        // GitHub avatars are already small; next/image would need a remote loader for no gain here.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" />
      ) : (
        label.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

/** Two overlapping petals: ocean over coral. */
export function BrandMark({ className = "brand-mark" }: { className?: string }) {
  const blue =
    "M6 14h9c6.1 0 11 4.9 11 11v8c0 6.6-5.4 12-12 12H6c-3.3 0-6-2.7-6-6V20c0-3.3 2.7-6 6-6Z";
  const coral =
    "M28 1h8c4.4 0 8 3.6 8 8v18c0 3.3-2.7 6-6 6h-8c-6.6 0-12-5.4-12-12v-8c0-6.6 4.5-12 10-12Z";
  return (
    <svg className={className} viewBox="0 0 44 45" aria-hidden="true">
      <defs>
        <linearGradient id="brand-blue" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3f89e8" />
          <stop offset="1" stopColor="#1c63cc" />
        </linearGradient>
        <linearGradient id="brand-coral" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ff8463" />
          <stop offset="1" stopColor="#f86c4b" />
        </linearGradient>
        <clipPath id="brand-clip">
          <path d={coral} />
        </clipPath>
      </defs>
      <path d={coral} fill="url(#brand-coral)" />
      <path d={blue} fill="url(#brand-blue)" />
      <path d={blue} fill="#0b4fb3" clipPath="url(#brand-clip)" />
    </svg>
  );
}

export function Brand() {
  return (
    <Link className="brand wordmark" href="/" aria-label="Promo Studio home">
      <BrandMark />
      <span className="hide-sm">Promo Studio</span>
    </Link>
  );
}

/** Open state plus the keyboard and outside-click handling every popup menu shares. */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setOpen(false);
          button.current?.focus();
        } else if (event.key === "Tab") {
          setOpen(false);
        } else if (
          ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
        ) {
          const items = [
            ...(wrap.current?.querySelectorAll<HTMLElement>(
              '[role="menuitem"]',
            ) ?? []),
          ];
          if (!items.length) return;
          event.preventDefault();
          const at = items.indexOf(document.activeElement as HTMLElement);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length;
          items[next].focus();
        }
        return;
      }
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return { open, setOpen, wrap, button, menuId };
}

export function AccountMenu({
  user,
  title,
  extra,
}: {
  user: User;
  title?: string;
  /** More items at the top of the menu, such as a project's own actions. */
  extra?: (close: () => void) => ReactNode;
}) {
  const { open, setOpen, wrap, button, menuId } = useMenu();
  const login = user.login ?? "you";

  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={button}
        className="avatar-btn"
        aria-label={`Account: ${login}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar
          login={login}
          name={user.name}
          image={user.image}
          size={title ? "lg" : undefined}
          title={title}
        />
      </button>
      {open ? (
        <div className="menu" id={menuId} role="menu" aria-label="Account">
          <div className="menu-head">
            <strong>{user.name || login}</strong>
            <span>@{login}</span>
          </div>
          {extra ? (
            <>
              {extra(() => setOpen(false))}
              <div className="menu-sep" role="separator" />
            </>
          ) : null}
          <Link className="menu-item" role="menuitem" href="/start">
            <CircleHelp aria-hidden="true" /> Get started
          </Link>
          <Link className="menu-item" role="menuitem" href="/settings">
            <KeyRound aria-hidden="true" /> Agent keys
          </Link>
          {user.siteRole === "admin" ? (
            <Link className="menu-item" role="menuitem" href="/admin">
              <ShieldCheck aria-hidden="true" /> Admin
            </Link>
          ) : null}
          <Link className="menu-item" role="menuitem" href="/signout">
            <LogOut aria-hidden="true" /> Sign out
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function TopBar({
  user,
  children,
}: {
  user: User;
  children?: ReactNode;
}) {
  return (
    <header className="topbar">
      <Brand />
      <div className="topbar-spacer" />
      <nav aria-label="Main">{children}</nav>
      <AccountMenu user={user} />
    </header>
  );
}

/** A modal on the native dialog element: the browser traps focus and Escape closes it. */
export function Dialog({
  open,
  onClose,
  title,
  description,
  wide,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement as HTMLElement | null;
      dialog.showModal();
      (
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        dialog.querySelector<HTMLElement>(
          "input, select, textarea, button:not(.dialog-close)",
        )
      )?.focus();
    }
    if (!open && dialog.open) {
      dialog.close();
    }
    if (!open && opener.current) {
      opener.current.focus();
      opener.current = null;
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? " wide" : ""}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      {open ? (
        <>
          <div className="dialog-head">
            <div>
              <h2 id={titleId} className="wordmark">
                {title}
              </h2>
              {description ? <p id={descriptionId}>{description}</p> : null}
            </div>
            <button
              className="icon-btn dialog-close"
              aria-label="Close"
              onClick={onClose}
            >
              <X />
            </button>
          </div>
          <div className="dialog-body">{children}</div>
        </>
      ) : null}
    </dialog>
  );
}

export function ErrorBanner({ children }: { children: ReactNode }) {
  return (
    <div className="banner banner-error" role="alert">
      <TriangleAlert aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export function CopyButton({
  value,
  label = "Copy",
  className = "btn btn-outline btn-sm",
  buttonRef,
}: {
  value: string;
  label?: string;
  className?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      ref={buttonRef}
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          const area = document.createElement("textarea");
          area.value = value;
          document.body.append(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        setCopied(true);
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  );
}

type Toast = { id: number; text: string; tone: "info" | "error" };
const ToastContext = createContext<
  (text: string, tone?: Toast["tone"]) => void
>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const push = useCallback((text: string, tone: Toast["tone"] = "info") => {
    const id = ++next.current;
    setToasts((list) => [...list.slice(-2), { id, text, tone }]);
    setTimeout(
      () => setToasts((list) => list.filter((toast) => toast.id !== id)),
      tone === "error" ? 6000 : 2800,
    );
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div className={`toast ${toast.tone}`} key={toast.id}>
            {toast.tone === "error" ? (
              <TriangleAlert aria-hidden="true" />
            ) : (
              <Check aria-hidden="true" />
            )}
            {toast.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
