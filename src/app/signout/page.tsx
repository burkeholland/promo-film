import { signOut } from "@/auth";

export default function SignOutPage() {
  return (
    <main className="login">
      <form
        className="login-card"
        action={async () => {
          "use server";
          await signOut({ redirectTo: "/login" });
        }}
      >
        <h1>Sign out of Promo Film Studio?</h1>
        <button className="primary" type="submit">
          Sign out
        </button>
      </form>
    </main>
  );
}
