import { redirect } from "next/navigation";
import { GetStarted } from "@/components/get-started";
import { currentActor } from "@/server/http";

export default async function StartPage() {
  const user = await currentActor();
  if (!user) redirect("/login");
  return <GetStarted user={user} />;
}
