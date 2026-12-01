"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

type User = { name?: string | null; login?: string | null };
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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Request failed");
  return data as T;
}

export function AgentKeys({ user }: { user: User }) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [fresh, setFresh] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const result = await request<{ tokens: Token[] }>("/api/tokens");
    setTokens(result.tokens);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React clears currentTarget once the handler yields, so keep the element before any await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError("");
    try {
      const result = await request<{ token: { token: string } }>("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.get("name"),
          scope: form.get("scope"),
          expiresInDays: 90,
          projectIds: null,
        }),
      });
      setFresh(result.token.token);
      formElement.reset();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function revoke(tokenId: string) {
    setError("");
    try {
      await request(`/api/tokens/${tokenId}`, { method: "DELETE" });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <main className="app-shell">
      <header className="site-header">
        <Link className="brand" href="/">
          <span className="brand-mark">PF</span>
          Promo Film Studio
        </Link>
        <nav>
          <span>{user.name ?? user.login}</span>
          <Link href="/">Projects</Link>
          <Link href="/signout">Sign out</Link>
        </nav>
      </header>
      <div className="home-grid">
        <section>
          <p className="eyebrow">MCP access</p>
          <h1>Agent keys</h1>
          <p className="helper">
            Keys act as you inside the projects and scope you allow. The secret is shown once.
          </p>
          {fresh ? (
            <div className="create-panel">
              <h2>Copy this key now</h2>
              <input
                aria-label="New agent token"
                readOnly
                value={fresh}
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
          ) : null}
          <div className="project-list" style={{ marginTop: 20 }}>
            {tokens.map((token) => (
              <div className="project-card" key={token.id}>
                <span className="kind">{token.scope}</span>
                <h2>{token.name}</h2>
                <p>{token.projectIds?.length ? `${token.projectIds.length} projects` : "All projects"}</p>
                <small>
                  {token.revokedAt
                    ? "Revoked"
                    : token.lastUsedAt
                      ? `Used ${new Date(token.lastUsedAt).toLocaleString()}`
                      : `Created ${new Date(token.createdAt).toLocaleDateString()}`}
                </small>
                {!token.revokedAt ? (
                  <button
                    className="secondary"
                    style={{ display: "block", marginTop: 16 }}
                    onClick={() => revoke(token.id)}
                  >
                    Revoke
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
        <aside className="create-panel">
          <h2>Create an agent key</h2>
          <form onSubmit={create}>
            <label>
              Agent name
              <input name="name" placeholder="Fix bot" required />
            </label>
            <label>
              Scope
              <select name="scope" defaultValue="full">
                <option value="read">Read only</option>
                <option value="comment">Comment and claim</option>
                <option value="full">Full review access</option>
              </select>
            </label>
            <p className="helper">Keys expire after 90 days.</p>
            {error ? <p className="form-error">{error}</p> : null}
            <button className="primary wide" type="submit">
              Create key
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
