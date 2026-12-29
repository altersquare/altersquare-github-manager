import { NextRequest, NextResponse } from "next/server";
import { refreshCache } from "@/lib/cache";
import { guardPost, requireGithubUsername, filterTeamForSession } from "@/lib/session";

export async function POST(request: NextRequest) {
  const blocked = await guardPost(request, "sync");
  if (blocked) return blocked;

  const denied = await requireGithubUsername();
  if (denied) return denied;

  try {
    const { team, repos, cachedAt } = await refreshCache();

    // The cache holds everything; members only get back what they may see
    const visible = await filterTeamForSession(team, repos.map((r) => r.name));

    return NextResponse.json({
      team: visible.team,
      totalMembers: visible.team.length,
      totalRepos: visible.repos.length,
      repos: visible.repos,
      cachedAt,
    });
  } catch (error: unknown) {
    console.error("Failed to refresh team:", error);

    if (error instanceof Error && "status" in error) {
      const status = (error as { status: number }).status;
      const headers: Record<string, string> = {};
      if ("response" in error) {
        const retryAfter = (error as { response?: { headers?: Record<string, string> } }).response?.headers?.["retry-after"];
        if (retryAfter) headers["retry-after"] = retryAfter;
      }
      if (status === 401) {
        return NextResponse.json(
          { error: "GitHub rejected the server's credentials. Ask an admin to check the token." },
          { status: 401, headers }
        );
      }
      if (status === 403 || status === 429) {
        return NextResponse.json(
          { error: "GitHub API rate limit exceeded — please wait a few minutes and try again" },
          { status: 403, headers }
        );
      }
    }
    return NextResponse.json(
      { error: "Failed to refresh team data" },
      { status: 500 }
    );  }
}
