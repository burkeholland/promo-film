"use client";

import { useEffect, useRef, useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { api, CopyButton, ErrorBanner, message } from "@/components/ui";

type Scope = "read" | "comment" | "full";
type Token = { id: string; lastUsedAt: string | null };

const SCOPES: Record<Scope, string> = {
  full: "Fix notes and upload cuts",
  comment: "Fix and reply to notes",
  read: "Read only",
};

const EXPIRY: Record<string, string> = { "30": "30 days", "90": "90 days", "365": "1 year" };

// Stop polling after ten minutes; a key that has not been used by then is still valid.
const WAIT_LIMIT_MS = 10 * 60_000;

export function agentPrompt(project?: { id: string; title: string }) {
  const target = project
    ? `the Promo Film Studio project "${project.title}" (id ${project.id})`
    : "my Promo Film Studio projects (use list_projects to find them)";
  return `Review ${target}. Call watch to wait for notes assigned to Copilot. For each one: claim_note, get_frame to see the exact frame, fix it in the repo, and post_progress as you go. Commit and push, then call mark_fix_ready with the full commit SHA and a one-line summary. The author checks the fix. If they send it back, read get_note and try again. Keep watching until I say stop.`;
}

/**
 * Connects an MCP client in two steps, the same way Markdoc does: make a key and paste the config,
 * then paste a sentence that tells the agent what to do. It waits until the key is first used.
 */
export function AgentSetup({
  project,
  onCreated,
}: {
  project?: { id: string; title: string };
  onCreated?: () => void;
}) {
  const [name, setName] = useState("Copilot");
  const [scope, setScope] = useState<Scope>("full");
  const [expiry, setExpiry] = useState("90");
  const [onlyProject, setOnlyProject] = useState(Boolean(project));
  const [options, setOptions] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ id: string; token: string } | null>(null);
  const [connected, setConnected] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const copyRef = useRef<HTMLButtonElement>(null);
  // Only rendered inside an open dialog, so this never runs during server rendering.
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
  const createdCallback = useRef(onCreated);
  useEffect(() => {
    createdCallback.current = onCreated;
  }, [onCreated]);

  useEffect(() => {
    if (created) copyRef.current?.focus();
  }, [created]);

  useEffect(() => {
    if (!created || connected) return;
    const started = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - started > WAIT_LIMIT_MS) {
        clearInterval(timer);
        setGaveUp(true);
        return;
      }
      try {
        const data = await api<{ tokens: Token[] }>("/api/tokens");
        if (data.tokens.find((token) => token.id === created.id)?.lastUsedAt) {
          setConnected(true);
          clearInterval(timer);
          createdCallback.current?.();
        }
      } catch {
        // The next poll tries again.
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [created, connected]);

  async function create() {
    setCreating(true);
    setError("");
    try {
      const result = await api<{ token: { id: string; token: string } }>("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "Agent",
          scope,
          expiresInDays: Number(expiry),
          projectIds: project && onlyProject ? [project.id] : null,
        }),
      });
      setCreated({ id: result.token.id, token: result.token.token });
      createdCallback.current?.();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setCreating(false);
    }
  }

  const url = `${origin}/api/mcp`;
  const config = created
    ? JSON.stringify(
        {
          mcpServers: {
            "promo-studio": {
              type: "http",
              url,
              headers: { Authorization: `Bearer ${created.token}` },
            },
          },
        },
        null,
        2,
      )
    : "";
  const prompt = agentPrompt(project);

  return (
    <div className="steps">
      <section className={`step${created ? " done" : ""}`} aria-labelledby="agent-step-1">
        <span className="step-num" aria-hidden="true">
          1
        </span>
        <div className="step-body">
          <h3 id="agent-step-1">{created ? "Add this to your agent's MCP config" : "Create a key"}</h3>
          {!created ? (
            <>
              <div className="summary-line">
                <span>
                  {SCOPES[scope]} · {project && onlyProject ? "This project only" : "All your projects"} ·{" "}
                  Expires in {EXPIRY[expiry]}
                </span>
                <button
                  type="button"
                  className="link-btn"
                  aria-expanded={options}
                  onClick={() => setOptions((value) => !value)}
                >
                  {options ? "Done" : "Change"}
                </button>
              </div>
              {options ? (
                <div className="options">
                  <label className="field">
                    <span>Agent name</span>
                    <input
                      className="input"
                      value={name}
                      maxLength={80}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                  <div className="field-row">
                    <label className="field">
                      <span>Access</span>
                      <select
                        className="select"
                        value={scope}
                        onChange={(event) => setScope(event.target.value as Scope)}
                      >
                        {Object.entries(SCOPES).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Expires</span>
                      <select className="select" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
                        {Object.entries(EXPIRY).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {project ? (
                    <label className="summary-line" style={{ color: "var(--ink-2)" }}>
                      <input
                        type="checkbox"
                        checked={onlyProject}
                        onChange={(event) => setOnlyProject(event.target.checked)}
                      />
                      Only {project.title}
                    </label>
                  ) : null}
                </div>
              ) : null}
              {error ? <ErrorBanner>{error}</ErrorBanner> : null}
              <div>
                <button className="btn btn-primary" disabled={creating} onClick={create}>
                  {creating ? "Creating key…" : "Create key"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="code-block">
                <pre aria-label="MCP config">{config}</pre>
                <CopyButton value={config} buttonRef={copyRef} />
              </div>
              <details className="disclosure">
                <summary>Does your agent ask for a URL and header instead?</summary>
                <div className="kv">
                  <div className="kv-row">
                    <span className="label">Server URL</span>
                    <code>{url}</code>
                    <CopyButton value={url} />
                  </div>
                  <div className="kv-row">
                    <span className="label">Authorization</span>
                    <code>Bearer {created.token.slice(0, 12)}…</code>
                    <CopyButton value={`Bearer ${created.token}`} />
                  </div>
                </div>
              </details>
              <div className="banner banner-warning">
                <TriangleAlert aria-hidden="true" />
                <span>Copy it now. The key is shown only once.</span>
              </div>
              {connected ? (
                <div className="banner banner-success" role="status">
                  <CircleCheck aria-hidden="true" />
                  <span>Your agent is connected.</span>
                </div>
              ) : (
                <div className="waiting" role="status">
                  <span className="pulse" aria-hidden="true" />
                  {gaveUp
                    ? "No connection yet. The key still works whenever your agent is ready."
                    : "Waiting for your agent to connect…"}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <section className="step" aria-labelledby="agent-step-2">
        <span className="step-num" aria-hidden="true">
          2
        </span>
        <div className="step-body">
          <h3 id="agent-step-2">Tell your agent what to do</h3>
          <div className="code-block wrap">
            <pre aria-label="Prompt for your agent">{prompt}</pre>
            <CopyButton value={prompt} />
          </div>
        </div>
      </section>
    </div>
  );
}
