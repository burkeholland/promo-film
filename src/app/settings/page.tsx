import { redirect } from "next/navigation";
import { AgentKeys } from "@/components/agent-keys";
import { currentActor } from "@/server/http";

export default async function SettingsPage() {
  const user = await currentActor();
  if (!user) redirect("/login");
  return <AgentKeys user={user} />;
}
