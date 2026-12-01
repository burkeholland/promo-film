import { redirect } from "next/navigation";
import { signIn } from "@/auth";
import { devAuthEnabled, env } from "@/server/env";
import { currentActor } from "@/server/http";

export default async function LoginPage() {
  const user = await currentActor();
  if (user) redirect("/");
  const githubEnabled = Boolean(env().AUTH_GITHUB_ID && env().AUTH_GITHUB_SECRET);

  return (
    <main className="login">
      <section className="login-card">
        <div className="eyebrow">Promo Film Studio</div>
        <h1>Review the film. Fix it from the exact frame.</h1>
        <p>
          A shared review room for live promo-film code, caption changes, and milestone cuts.
        </p>
        {githubEnabled ? (
          <form
            action={async () => {
              "use server";
              await signIn("github", { redirectTo: "/" });
            }}
          >
            <button className="primary wide" type="submit">
              Continue with GitHub
            </button>
          </form>
        ) : null}
        {devAuthEnabled() ? (
          <form
            className="dev-login"
            action={async (formData) => {
              "use server";
              await signIn("dev", {
                login: String(formData.get("login") ?? ""),
                redirectTo: "/",
              });
            }}
          >
            <label htmlFor="login">Local test account</label>
            <input id="login" name="login" defaultValue="burke" required />
            <button className="secondary" type="submit">
              Sign in locally
            </button>
            <small>Development only. Production refuses this provider.</small>
          </form>
        ) : (
          <p className="error-copy">
            {githubEnabled
              ? "Sign-in is limited to active GitHub and Microsoft organization members."
              : "GitHub sign-in is not configured on this server."}
          </p>
        )}
      </section>
    </main>
  );
}
