"use client";

import { useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { AgentSetup } from "@/components/agent-setup";
import { CopyButton, Dialog, ToastProvider, TopBar, type User } from "@/components/ui";

const CLONE = `git clone https://github.com/burkeholland/promo-film "$HOME/.copilot/skills/promo-film"`;
const ASK = "/promo-film Make a promo video from this talk track and these screenshots.";
const PUBLISH = "node publish.mjs";
const README = "https://github.com/burkeholland/promo-film#readme";

export function GetStarted({ user }: { user: User }) {
  return (
    <ToastProvider>
      <Guide user={user} />
    </ToastProvider>
  );
}

function Guide({ user }: { user: User }) {
  const [connecting, setConnecting] = useState(false);
  const canCreate = user.siteRole === "creator" || user.siteRole === "admin";

  return (
    <>
      <TopBar user={user} />
      <main className="page narrow">
        <div className="page-head">
          <div>
            <h1 className="wordmark">Get started</h1>
            <p>Make a promo video with an agent, then review it here with your team.</p>
          </div>
        </div>
        <div className="guide steps">
          <Step n={1} title="Install the skill">
            <p>Clone it into your Copilot skills folder:</p>
            <Code value={CLONE} label="Skill install command" />
            <p>
              That&apos;s it. The first time you use it, the skill checks for what it needs (Node, a browser, ffmpeg,
              Python and the GitHub CLI) and installs anything missing.
            </p>
          </Step>
          <Step n={2} title="Make your first video">
            <p>In the GitHub Copilot app or CLI, pick Claude Opus 5.5 with reasoning set to High, then ask:</p>
            <Code value={ASK} label="What to ask" wrap />
            <p>Screenshots are optional. The agent builds the whole video and gives you a preview link.</p>
          </Step>
          <Step n={3} title="Bring it into Studio">
            <p>From the video&apos;s folder:</p>
            <Code value={PUBLISH} label="Publish command" />
            <p>
              It pushes the video to a private repo on your GitHub (promo-videos, unless you pick another) and prints
              the Studio link. The first time, it asks you to add Studio to that repo: choose Only select repositories
              and pick just that one. Already on GitHub? Use New project on the home page.
            </p>
            {canCreate ? null : (
              <p className="guide-hint">Adding projects takes a creator account. Ask a Studio admin for one.</p>
            )}
          </Step>
          <Step n={4} title="Review it together">
            <p>
              Pin a note to any frame and assign it to Copilot or a teammate. Connect your agent and it picks up its
              notes, fixes them and marks them ready for you to check. Reviewers just sign in with GitHub. They
              don&apos;t install anything.
            </p>
            <div>
              <button className="btn btn-outline" onClick={() => setConnecting(true)}>
                <Bot aria-hidden="true" /> Connect agent
              </button>
            </div>
          </Step>
        </div>
        <p className="guide-more">
          Rendering, running Studio yourself and the local voice model are in the{" "}
          <a href={README} target="_blank" rel="noreferrer">
            README
          </a>
          .
        </p>
      </main>
      <Dialog
        open={connecting}
        onClose={() => setConnecting(false)}
        title="Connect an AI agent"
        description="Your agent can read notes, see the exact frame, and resolve notes with a commit."
        wide
      >
        <AgentSetup />
      </Dialog>
    </>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  const id = `guide-step-${n}`;
  return (
    <section className="step" aria-labelledby={id}>
      <span className="step-num" aria-hidden="true">
        {n}
      </span>
      <div className="step-body">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </section>
  );
}

function Code({ value, label, wrap }: { value: string; label: string; wrap?: boolean }) {
  return (
    <div className={`code-block${wrap ? " wrap" : ""}`}>
      <pre aria-label={label}>{value}</pre>
      <CopyButton value={value} />
    </div>
  );
}
