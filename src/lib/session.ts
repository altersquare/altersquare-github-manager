import { auth } from "@/lib/auth";
import { NextResponse, type NextRequest } from "next/server";
import type { Session } from "next-auth";
import { getFreshCache } from "@/lib/cache";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/csrf";
import type { Collaborator } from "@/lib/github";
import { hitRateLimit, type RateLimitTier } from "@/lib/rate-limit";

/**
 * Get the current session (server-side).
 * Returns null if not authenticated.
 */
export async function getSession() {
  return await auth();
}

type Authenticated = { session: Session; denied?: undefined } | { session?: undefined; denied: NextResponse };

/** 429 response if the user is over the limit, or null if the request may go on. */
function checkRateLimit(tier: RateLimitTier, { user }: Session): NextResponse | null {
  const retryAfter = hitRateLimit(tier, user.email || user.githubUsername || user.name || "unknown");
  if (retryAfter === null) return null;
  return NextResponse.json(
    { error: `Too many requests. Try again in ${retryAfter} seconds.` },
    { status: 429, headers: { "Retry-After": String(retryAfter) } }
  );
}

/** Require a signed-in user who is within the overall request limit. */
async function authenticate(): Promise<Authenticated> {
  const session = await auth();

  if (!session?.user) {
    return {
      denied: NextResponse.json(
        { error: "You're signed out. Reload the page to sign in again." },
        { status: 401 }
      ),
    };
  }

  const denied = checkRateLimit("all", session);
  return denied ? { denied } : { session };
}

/**
 * First check in every POST route: signed in, not cross-site, within limits.
 * Follow it with requireAdmin(), requireGithubUsername() or requireMemberRepoAccess().
 *
 * The X-CSRF-Token header must match the __csrf cookie. Other sites can't read
 * the cookie or send the header, so they can't make changes as the user.
 */
export async function guardPost(
  request: NextRequest,
  tier: RateLimitTier = "write"
): Promise<NextResponse | null> {
  const { session, denied } = await authenticate();
  if (denied) return denied;

  const token = request.cookies.get(CSRF_COOKIE)?.value;
  const site = request.headers.get("sec-fetch-site");
  if (!token || request.headers.get(CSRF_HEADER) !== token || (site && site !== "same-origin")) {
    return NextResponse.json(
      { error: "Security check failed. Reload the page and try again." },
      { status: 403 }
    );
  }

  return checkRateLimit(tier, session);
}

/**
 * Guard for admin-only API routes.
 * Returns a 403 NextResponse if the user is not an admin, or null if access is allowed.
 *
 * Usage:
 *   const denied = await requireAdmin();
 *   if (denied) return denied;
 */
export async function requireAdmin(): Promise<NextResponse | null> {
  const { session, denied } = await authenticate();
  if (denied) return denied;

  if (session.user.role !== "admin") {
    return NextResponse.json(
      { error: "Admin access required" },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Guard that ensures a member user has a GitHub username configured.
 * Admins are always allowed through. Members without a githubUsername get a 403.
 *
 * Usage:
 *   const denied = await requireGithubUsername();
 *   if (denied) return denied;
 */
export async function requireGithubUsername(): Promise<NextResponse | null> {
  const { session, denied } = await authenticate();
  if (denied) return denied;

  if (session.user.role === "admin") {
    return null;
  }

  if (!session.user.githubUsername) {
    return NextResponse.json(
      {
        error:
          "GitHub username not configured. Contact your administrator.",
      },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Guard that checks whether a member is a collaborator on a specific repo.
 * Admins are always allowed. Members without a githubUsername get a 403.
 * Members whose githubUsername is not a collaborator on the repo get a 403.
 *
 * Usage:
 *   const denied = await requireMemberRepoAccess(repo);
 *   if (denied) return denied;
 */
export async function requireMemberRepoAccess(
  repo: string
): Promise<NextResponse | null> {
  const { session, denied } = await authenticate();
  if (denied) return denied;

  if (session.user.role === "admin") {
    return null;
  }

  if (!session.user.githubUsername) {
    return NextResponse.json(
      {
        error:
          "GitHub username not configured. Contact your administrator.",
      },
      { status: 403 }
    );
  }

  const cached = await getFreshCache();
  const ghUser = session.user.githubUsername.toLowerCase();
  const collaborator = cached.team.find(
    (c) => c.username.toLowerCase() === ghUser
  );

  if (!collaborator || !collaborator.repos.includes(repo)) {
    return NextResponse.json(
      { error: "You are not a collaborator on this repository" },
      { status: 403 }
    );
  }

  return null;
}

/**
 * Get the list of repos a member has access to.
 * Returns null for admins (meaning "no filtering — show all").
 * Returns an empty array for members without a githubUsername or not found in the cache.
 * Returns the collaborator's repo list for valid members.
 */
export async function getMemberRepos(): Promise<string[] | null> {
  const session = await auth();

  if (!session?.user) {
    return [];
  }

  if (session.user.role === "admin") {
    return null;
  }

  if (!session.user.githubUsername) {
    return [];
  }

  const cached = await getFreshCache();
  const ghUser = session.user.githubUsername.toLowerCase();
  const collaborator = cached.team.find(
    (c) => c.username.toLowerCase() === ghUser
  );

  return collaborator ? collaborator.repos : [];
}

/**
 * Limit team data to what the current session may see.
 * Admins get everything. Members only get repos they collaborate on, and the
 * people who share those repos. Use this for every response containing team data.
 */
export async function filterTeamForSession(
  team: Collaborator[],
  repoNames: string[]
): Promise<{ team: Collaborator[]; repos: string[] }> {
  const memberRepos = await getMemberRepos();
  if (memberRepos === null) return { team, repos: repoNames };

  const allowed = new Set(memberRepos);
  return {
    team: team
      .map((member) => ({
        ...member,
        repos: member.repos.filter((r) => allowed.has(r)),
      }))
      .filter((member) => member.repos.length > 0),
    repos: repoNames.filter((name) => allowed.has(name)),
  };
}
