import { redirect } from "next/navigation";
import { CliApprove } from "@/components/cli-approve";
import { BrandMark } from "@/components/ui";
import { cliLoginSchema } from "@/server/cli-login";
import { currentActor } from "@/server/http";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function CliLoginPage({ searchParams }: Props) {
  const params = await searchParams;
  const flat = Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]),
  );
  const parsed = cliLoginSchema.safeParse(flat);
  const user = await currentActor();
  if (!user) {
    const query = new URLSearchParams(flat as Record<string, string>).toString();
    redirect(`/login?next=${encodeURIComponent(`/cli?${query}`)}`);
  }
  return (
    <main className="auth">
      <section className="auth-card" aria-labelledby="cli-title">
        <span className="brand wordmark">
          <BrandMark />
          Promo Studio
        </span>
        {parsed.success ? (
          <CliApprove login={user.login} request={parsed.data} />
        ) : (
          <>
            <h1 id="cli-title" className="wordmark">
              Link expired
            </h1>
            <p>Run node publish.mjs again to get a new sign-in link.</p>
          </>
        )}
      </section>
    </main>
  );
}
