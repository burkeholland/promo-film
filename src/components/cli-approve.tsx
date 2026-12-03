"use client";

import { useState } from "react";
import { api, ErrorBanner, message } from "@/components/ui";

type Request = { publicKey: string; port: number; state: string; device: string };

/** The Allow step for `node publish.mjs`. The key goes straight back to the script, sealed. */
export function CliApprove({ login, request }: { login: string; request: Request }) {
  const [status, setStatus] = useState<"ask" | "busy" | "done" | "cancelled">("ask");
  const [error, setError] = useState("");

  async function allow() {
    setStatus("busy");
    setError("");
    try {
      const result = await api<{ redirect: string }>("/api/cli-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      setStatus("done");
      window.location.assign(result.redirect);
    } catch (reason) {
      setError(message(reason));
      setStatus("ask");
    }
  }

  function cancel() {
    setStatus("cancelled");
    const url = new URL(`http://127.0.0.1:${request.port}/callback`);
    url.searchParams.set("state", request.state);
    url.searchParams.set("error", "cancelled");
    window.location.assign(url.toString());
  }

  if (status === "done" || status === "cancelled") {
    return (
      <>
        <h1 id="cli-title" className="wordmark">
          {status === "done" ? "You're connected" : "Cancelled"}
        </h1>
        <p>You can close this tab and go back to your terminal.</p>
      </>
    );
  }

  return (
    <>
      <h1 id="cli-title" className="wordmark">
        Allow publish?
      </h1>
      <p>
        publish.mjs on {request.device} wants to publish videos as @{login}. It gets a key you can
        revoke in Agent keys.
      </p>
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}
      <div className="dialog-foot">
        <button className="btn btn-outline" onClick={cancel} disabled={status === "busy"}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={() => void allow()} disabled={status === "busy"}>
          {status === "busy" ? "Allowing…" : "Allow"}
        </button>
      </div>
    </>
  );
}
