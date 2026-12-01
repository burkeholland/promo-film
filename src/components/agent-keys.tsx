"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, KeyRound, Plus } from "lucide-react";
import { AgentSetup } from "@/components/agent-setup";
import { ago, api, Dialog, ErrorBanner, message, ToastProvider, TopBar, useToast, type User } from "@/components/ui";

type Token = {
  id: string;
  name: string;
  scope: "read" | "comment" | "full";
  projectIds: string[] | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

const SCOPE_LABEL = { full: "Claim and resolve", comment: "Comment and claim", read: "Read only" } as const;

export function AgentKeys({ user }: { user: User }) {
  return (
    <ToastProvider>
      <Keys user={user} />
    </ToastProvider>
  );
}

function Keys({ user }: { user: User }) {
  const toast = useToast();
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [revoking, setRevoking] = useState<Token | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await api<{ tokens: Token[] }>("/api/tokens");
    setTokens(result.tokens);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((reason) => setError(message(reason)));
  }, [load]);

  async function revoke(token: Token) {
    setBusy(true);
    try {
      await api(`/api/tokens/${token.id}`, { method: "DELETE" });
      await load();
      setRevoking(null);
      toast(`Revoked ${token.name}`);
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setBusy(false);
    }
  }

  const active = tokens?.filter((token) => !token.revokedAt) ?? [];
  const revoked = tokens?.filter((token) => token.revokedAt) ?? [];

  return (
    <>
      <TopBar user={user} />
      <main className="page narrow">
        <div className="page-head">
          <div>
            <h1 className="wordmark">Agent keys</h1>
            <p>Agents use a key to read notes, see frames, and resolve notes as you.</p>
          </div>
          <button className="btn btn-primary" onClick={() => setConnecting(true)}>
            <Plus aria-hidden="true" /> Connect agent
          </button>
        </div>
        {error ? <ErrorBanner>{error}</ErrorBanner> : null}
        {tokens === null && !error ? (
          <div className="skeleton" style={{ height: 168 }} aria-busy="true" aria-label="Loading keys" />
        ) : tokens && !active.length ? (
          <div className="empty">
            <span className="empty-icon" aria-hidden="true">
              <Bot />
            </span>
            <h2 className="wordmark">No agents connected</h2>
            <p>Connect Copilot or any MCP client. It can claim notes, see the frame, and push the fix.</p>
            <button className="btn btn-primary" onClick={() => setConnecting(true)}>
              <Plus aria-hidden="true" /> Connect agent
            </button>
          </div>
        ) : active.length ? (
          <KeyTable tokens={active} onRevoke={setRevoking} />
        ) : null}
        {revoked.length ? (
          <section className="section">
            <h2>Revoked</h2>
            <KeyTable tokens={revoked} />
          </section>
        ) : null}
      </main>
      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Connect an AI agent"
        description="Your agent can read notes, see the exact frame, and resolve notes with a commit."
        wide
      >
        <AgentSetup onCreated={() => void load()} />
      </Dialog>
      <Dialog
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title={`Revoke ${revoking?.name ?? "key"}?`}
        description="Agents using this key lose access right away. This can't be undone."
      >
        <div className="dialog-foot">
          <button className="btn btn-outline" onClick={() => setRevoking(null)} data-autofocus>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            style={{ background: "var(--danger)" }}
            disabled={busy}
            onClick={() => revoking && revoke(revoking)}
          >
            {busy ? "Revoking…" : "Revoke key"}
          </button>
        </div>
      </Dialog>
    </>
  );
}

function KeyTable({ tokens, onRevoke }: { tokens: Token[]; onRevoke?: (token: Token) => void }) {
  return (
    <div className="table" role="table" aria-label={onRevoke ? "Active keys" : "Revoked keys"}>
      <div className="table-row head" role="row">
        <span role="columnheader">Name</span>
        <span role="columnheader" className="col-md">
          Access
        </span>
        <span role="columnheader" className="col-md">
          Last used
        </span>
        <span role="columnheader">
          <span className="sr-only">Actions</span>
        </span>
      </div>
      {tokens.map((token) => (
        <div className={`table-row${token.revokedAt ? " revoked" : ""}`} role="row" key={token.id}>
          <span role="cell" style={{ minWidth: 0 }}>
            <strong>
              <KeyRound
                aria-hidden="true"
                style={{ width: 14, height: 14, verticalAlign: -2, marginRight: 6, color: "var(--ink-4)" }}
              />
              {token.name}
            </strong>
            <span className="sub">
              {token.projectIds?.length
                ? `${token.projectIds.length} project${token.projectIds.length === 1 ? "" : "s"}`
                : "All projects"}
              {token.revokedAt
                ? ` · revoked ${ago(token.revokedAt)}`
                : token.expiresAt
                  ? ` · expires ${new Date(token.expiresAt).toLocaleDateString()}`
                  : ""}
            </span>
          </span>
          <span role="cell" className="col-md">
            {SCOPE_LABEL[token.scope]}
          </span>
          <span role="cell" className="col-md muted">
            {token.lastUsedAt ? ago(token.lastUsedAt) : "Never"}
          </span>
          <span role="cell">
            {onRevoke ? (
              <button className="btn btn-ghost btn-sm btn-danger" onClick={() => onRevoke(token)}>
                Revoke<span className="sr-only"> {token.name}</span>
              </button>
            ) : null}
          </span>
        </div>
      ))}
    </div>
  );
}
