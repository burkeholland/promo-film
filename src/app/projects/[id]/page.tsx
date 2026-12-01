import { redirect } from "next/navigation";
import { ProjectWorkspace } from "@/components/project-workspace";
import { currentActor } from "@/server/http";

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await currentActor();
  if (!user) redirect("/login");
  const { id } = await params;
  return <ProjectWorkspace projectId={id} user={user} />;
}
