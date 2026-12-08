import { redirect } from "next/navigation";
import { StudioHome } from "@/components/studio-home";
import { currentActor } from "@/server/http";

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await currentActor();
  if (!user) redirect("/login");
  const params = await searchParams;
  const installation = Number(params.installation);
  return (
    <StudioHome
      user={user}
      startNew={params.new === "1"}
      installation={Number.isSafeInteger(installation) && installation > 0 ? installation : undefined}
    />
  );
}
