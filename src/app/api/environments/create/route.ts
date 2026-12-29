import { NextRequest, NextResponse } from "next/server";
import { createEnvironment } from "@/lib/github";
import { parseBody, environmentSchema } from "@/lib/schemas";
import { guardPost, requireMemberRepoAccess } from "@/lib/session";

/**
 * Create an environment for a repository.
 * Body: { repo: string, name: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  try {
    const { data, invalid } = await parseBody(request, environmentSchema);
    if (invalid) return invalid;
    const { repo, name } = data;

    const denied = await requireMemberRepoAccess(repo);
    if (denied) return denied;

    await createEnvironment(repo, name);

    return NextResponse.json({ success: true, repo, name });
  } catch (error: unknown) {
    console.error("Failed to create environment:", error);

    if (error instanceof Error && "status" in error) {
      const status = (error as { status: number }).status;
      if (status === 401) {
        return NextResponse.json(
          { error: "Invalid or expired GitHub token" },
          { status: 401 }
        );
      }
      if (status === 403) {
        return NextResponse.json(
          { error: "Insufficient permissions or rate limited" },
          { status: 403 }
        );
      }
      if (status === 404) {
        return NextResponse.json(
          { error: "Repository not found" },
          { status: 404 }
        );
      }
      if (status === 422) {
        return NextResponse.json(
          { error: "Validation failed — check the environment name" },
          { status: 422 }
        );
      }
    }

    return NextResponse.json(
      { error: "Failed to create environment" },
      { status: 500 }
    );
  }
}
