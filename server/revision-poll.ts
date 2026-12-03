import type { Actor } from "@/server/http";
import { liveProjectsWithPresence, refreshProjectRevision } from "@/server/projects";

// Catches pushes when the GitHub webhook is not configured or a delivery was lost. Only projects
// someone has open are polled, so an idle install makes no GitHub calls.
export async function pollLiveRevisions(): Promise<number> {
  let changed = 0;
  for (const { project, owner } of await liveProjectsWithPresence()) {
    const actor: Actor = {
      id: owner.id,
      login: owner.login,
      name: owner.name,
      image: owner.image,
      agent: "Revision poll",
      tokenId: null,
      scope: null,
      projectIds: null,
      siteRole: "member",
    };
    try {
      if ((await refreshProjectRevision(actor, project, { onlyFolderChanges: true })).changed) changed += 1;
    } catch (error) {
      console.warn("[revision-poll] could not refresh project", project.id, (error as Error).message);
    }
  }
  return changed;
}

export function startRevisionPoll(seconds: number): () => void {
  if (seconds <= 0) return () => {};
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    pollLiveRevisions()
      .catch((error) => console.warn("[revision-poll] failed", (error as Error).message))
      .finally(() => {
        running = false;
      });
  }, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
