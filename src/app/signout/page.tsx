import { Clapperboard } from "lucide-react";
import Link from "next/link";
import { signOut } from "@/auth";

export default function SignOutPage() {
  return (
    <main className="auth">
      <form
        className="auth-card"
        aria-labelledby="signout-title"
        action={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      >
        <span className="brand wordmark">
          <span className="brand-mark" aria-hidden="true">
            <Clapperboard />
          </span>
          Promo Film Studio
        </span>
        <h1 id="signout-title" className="wordmark">
          Sign out?
        </h1>
        <p>Your agent keys keep working until you revoke them.</p>
        <div className="dialog-foot">
          <Link className="btn btn-outline" href="/">
            Cancel
          </Link>
          <button className="btn btn-primary" type="submit" autoFocus>
            Sign out
          </button>
        </div>
      </form>
    </main>
  );
}
