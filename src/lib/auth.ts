import NextAuth from "next-auth";
import { USERNAME_PATTERN } from "@/lib/schemas";

/**
 * Roles are only read from Authentik at sign-in, so this is the longest a
 * removed admin can keep access.
 */
const SESSION_SECONDS = 8 * 60 * 60;

/** Anything other than an exact, known role gets the least access. */
function readRole(claim: unknown): "admin" | "member" {
  if (claim === "admin" || claim === "member") return claim;
  if (claim !== undefined) console.warn("Ignoring unknown role claim from Authentik");
  return "member";
}

/** Without a valid username, members are sent to /no-access. */
function readGithubUsername(claim: unknown): string | null {
  if (typeof claim === "string" && USERNAME_PATTERN.test(claim)) return claim;
  if (claim) console.warn("Ignoring invalid github_username claim from Authentik");
  return null;
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    {
      id: "authentik",
      name: "Authentik",
      type: "oidc",
      issuer: process.env.AUTH_AUTHENTIK_ISSUER,
      clientId: process.env.AUTH_AUTHENTIK_ID,
      clientSecret: process.env.AUTH_AUTHENTIK_SECRET,
      authorization: { params: { scope: "openid email profile role github_username" } },
    },
  ],
  session: { maxAge: SESSION_SECONDS },
  callbacks: {
    jwt({ token, profile }) {
      const now = Math.floor(Date.now() / 1000);
      if (profile) {
        token.signedInAt = now;
        token.role = readRole(profile.role);
        token.githubUsername = readGithubUsername(profile.github_username);
      } else if (!token.signedInAt || now - token.signedInAt >= SESSION_SECONDS) {
        // maxAge alone restarts on every request; null ends the session for good
        return null;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.role = (token.role as string) ?? "member";
        session.user.githubUsername = token.githubUsername ?? null;
      }
      return session;
    },
  },
});
