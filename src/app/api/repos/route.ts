import { NextResponse } from "next/server";
import { fetchAllRepos } from "@/lib/github";
import { getMemberRepos, requireGithubUsername } from "@/lib/session";

export async function GET() {
  const denied = await requireGithubUsername();
  if (denied) return denied;

  try {
    const memberRepos = await getMemberRepos();
    const repos = (await fetchAllRepos()).filter((r) => memberRepos === null || memberRepos.includes(r.name));
    return NextResponse.json({ repos, count: repos.length });
  } catch (error: unknown) {
    console.error("Failed to fetch repos:", error);
    return NextResponse.json(
      { error: "Failed to fetch repositories" },
      { status: 500 }
    );
  }
}
