import { notFound, redirect } from "next/navigation";
import { AdminPeople } from "@/components/admin-people";
import { currentActor } from "@/server/http";

export default async function AdminPage() {
  const user = await currentActor();
  if (!user) redirect("/login");
  if (user.siteRole !== "admin") notFound();
  return <AdminPeople user={user} />;
}
