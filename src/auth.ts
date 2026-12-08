import NextAuth, { type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import GitHub from "next-auth/providers/github";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { devAuthEnabled, env } from "@/server/env";
import {
  reconcileGitHubUser,
  type GitHubProfile,
} from "@/server/github-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      login: string;
    } & DefaultSession["user"];
  }
}

function developmentProvider() {
  return Credentials({
    id: "dev",
    name: "Development account",
    credentials: {
      login: { label: "GitHub login", type: "text" },
    },
    async authorize(credentials) {
      if (!devAuthEnabled()) return null;
      const login = String(credentials?.login ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 39);
      if (!login) return null;
      const db = await getDb();
      const githubId = `dev:${login}`;
      const [existing] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.githubId, githubId));
      if (existing) {
        const [signedIn] = await db
          .update(schema.users)
          .set({ lastSignInAt: new Date() })
          .where(eq(schema.users.id, existing.id))
          .returning();
        return signedIn ?? existing;
      }
      const [created] = await db
        .insert(schema.users)
        .values({
          id: crypto.randomUUID(),
          githubId,
          login,
          name: login.charAt(0).toUpperCase() + login.slice(1),
          email: `${login}@dev.local`,
          image: `https://avatars.githubusercontent.com/${login}`,
          lastSignInAt: new Date(),
        })
        .returning();
      return created;
    },
  });
}

const config = env();
const providers = [
  ...(config.AUTH_GITHUB_ID && config.AUTH_GITHUB_SECRET
    ? [
        GitHub({
          clientId: config.AUTH_GITHUB_ID,
          clientSecret: config.AUTH_GITHUB_SECRET,
          authorization: {
            // No scopes: sign-in only proves who someone is. Repo work goes through Studio's GitHub App.
            params: { scope: "" },
          },
        }),
      ]
    : []),
  ...(devAuthEnabled(config) ? [developmentProvider()] : []),
];

// The custom server sees requests on its internal port, so pin OAuth callbacks and the secure
// cookie choice to the public origin instead of whatever host:port Next reconstructs.
process.env.AUTH_URL ??= `${config.PROMO_STUDIO_URL}/api/auth`;

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: config.AUTH_SECRET,
  providers,
  session: { strategy: "jwt" },
  trustHost: true,
  pages: { signIn: "/login", signOut: "/signout", error: "/login" },
  callbacks: {
    async signIn({ account, profile, user, credentials }) {
      if (account?.provider === "dev") return Boolean(credentials?.login);
      if (account?.provider !== "github" || !profile) {
        return false;
      }
      try {
        const stored = await reconcileGitHubUser(profile as unknown as GitHubProfile);
        user.id = stored.id;
        user.name = stored.name;
        user.email = stored.email;
        user.image = stored.image;
        Object.assign(user, { login: stored.login });
        return true;
      } catch (error) {
        console.error("[auth] GitHub sign-in failed", error);
        return false;
      }
    },
    async jwt({ token, user }) {
      if (user) {
        token.sub = user.id;
        token.login = (user as typeof user & { login?: string }).login ?? token.login;
        token.name = user.name ?? token.name;
        token.picture = user.image ?? token.picture;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.sub) {
        session.user.id = token.sub;
        session.user.login =
          String(token.login ?? session.user.email?.split("@")[0] ?? "").toLowerCase();
      }
      return session;
    },
  },
});
