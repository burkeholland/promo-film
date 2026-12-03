"use client";

import { useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, Search, X } from "lucide-react";
import { Avatar } from "@/components/ui";

export type Person = {
  login: string;
  name: string | null;
  image: string | null;
};

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; term: string; people: Person[] }
  | { kind: "error"; term: string; text: string };

const DEBOUNCE_MS = 250;

export type ProjectRole = "owner" | "editor" | "reviewer" | "viewer";
export type InviteRole = Exclude<ProjectRole, "owner">;
export const INVITE_ROLES: InviteRole[] = ["viewer", "reviewer", "editor"];
export const ROLE_LABELS: Record<ProjectRole, string> = {
  owner: "Owner",
  editor: "Editor",
  reviewer: "Reviewer",
  viewer: "Viewer",
};

/**
 * Type-ahead search over GitHub accounts. Controlled: the chosen person is `value`, shown as a
 * chip, and clearing it brings the search box back.
 */
export function PeoplePicker({
  value,
  onChange,
  label = "GitHub person",
  placeholder = "Search GitHub by name or login",
  exclude = [],
  autoFocus,
}: {
  value: Person | null;
  onChange: (person: Person | null) => void;
  label?: string;
  placeholder?: string;
  /** Logins already chosen elsewhere, hidden from results. */
  exclude?: string[];
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const excluded = exclude.map((login) => login.toLowerCase()).join(",");

  useEffect(() => {
    const term = query.trim();
    if (!term) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setStatus({ kind: "loading" });
      try {
        const response = await fetch(`/api/github/people?q=${encodeURIComponent(term)}`, {
          signal: controller.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const wait = Number(data.retryAfter);
          setStatus({
            kind: "error",
            term,
            text:
              response.status === 429 && Number.isFinite(wait)
                ? `GitHub needs a break. Try again in ${wait} seconds.`
                : (data.error ?? "Couldn't search GitHub. Try again."),
          });
          return;
        }
        const skip = new Set(excluded ? excluded.split(",") : []);
        const people = (data.people as Person[]).filter((person) => !skip.has(person.login));
        setStatus({ kind: "done", term, people });
        setActive(0);
      } catch (reason) {
        if ((reason as Error).name === "AbortError") return;
        setStatus({
          kind: "error",
          term,
          text: "Couldn't reach the studio. Check your connection.",
        });
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, excluded]);

  const term = query.trim();
  // Results for an older, shorter search must never be shown or picked with Enter.
  const view: Status =
    (status.kind === "done" || status.kind === "error") && status.term !== term
      ? { kind: "loading" }
      : status.kind === "idle" && term
        ? { kind: "loading" }
        : status;
  const people = view.kind === "done" ? view.people : [];
  const showList = open && term.length > 0 && view.kind !== "idle";

  function choose(person: Person) {
    onChange(person);
    setQuery("");
    setStatus({ kind: "idle" });
    setOpen(false);
  }

  function clear() {
    onChange(null);
    // The input mounts again after the chip goes away.
    requestAnimationFrame(() => input.current?.focus());
  }

  if (value) {
    return (
      <div className="picker-chosen">
        <Avatar login={value.login} name={value.name} image={value.image} size="sm" />
        <span className="who">
          <strong>{value.name || value.login}</strong>
          <small>@{value.login}</small>
        </span>
        <button
          type="button"
          className="icon-btn sm"
          aria-label={`Remove ${value.login}`}
          onClick={clear}
        >
          <X aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="picker">
      <Search className="picker-icon" aria-hidden="true" />
      <input
        ref={input}
        className="input picker-input"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && people.length ? optionId(active) : undefined}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        data-autofocus={autoFocus ? "" : undefined}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          if (!event.target.value.trim()) setStatus({ kind: "idle" });
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            if (!people.length) return;
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((index) => (index + step + people.length) % people.length);
          } else if (event.key === "Enter") {
            // Enter picks a result; it never submits the surrounding form with a half-typed name.
            event.preventDefault();
            if (showList && people[active]) choose(people[active]);
          } else if (event.key === "Escape" && showList) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {view.kind === "loading" ? (
        <LoaderCircle className="picker-spin spin" aria-hidden="true" />
      ) : null}
      <ul
        className="picker-list"
        id={listId}
        role="listbox"
        aria-label={`${label} results`}
        hidden={!showList}
      >
        {view.kind === "loading" && !people.length ? (
          <li className="picker-note" role="presentation">
            Searching…
          </li>
        ) : view.kind === "error" ? (
          <li className="picker-note error" role="presentation">
            {view.text}
          </li>
        ) : view.kind === "done" && !people.length ? (
          <li className="picker-note" role="presentation">
            No GitHub people match that.
          </li>
        ) : (
          people.map((person, index) => (
            <li
              key={person.login}
              id={optionId(index)}
              className="picker-option"
              role="option"
              aria-selected={index === active}
              // Keep focus in the input so blur doesn't close the list before the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(person)}
            >
              <Avatar login={person.login} name={person.name} image={person.image} size="sm" />
              <span className="who">
                <strong>{person.name || person.login}</strong>
                <small>@{person.login}</small>
              </span>
            </li>
          ))
        )}
      </ul>
      <span className="sr-only" role="status" aria-live="polite">
        {showList && view.kind === "done"
          ? `${people.length} ${people.length === 1 ? "person" : "people"} found`
          : ""}
      </span>
    </div>
  );
}
