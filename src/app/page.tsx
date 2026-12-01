import { redirect } from "next/navigation";
import { StudioHome } from "@/components/studio-home";
import { currentActor } from "@/server/http";

export default async function HomePage() {
  const user = await currentActor();
  if (!user) redirect("/login");
  return <StudioHome user={user} />;
}
