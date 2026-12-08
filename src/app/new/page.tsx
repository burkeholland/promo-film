import { redirect } from "next/navigation";

/** GitHub sends people here after they install Studio's App, so they land back in New project. */
export default async function NewProjectReturn({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = Number((await searchParams).installation_id);
  redirect(Number.isSafeInteger(id) && id > 0 ? `/?new=1&installation=${id}` : "/?new=1");
}
