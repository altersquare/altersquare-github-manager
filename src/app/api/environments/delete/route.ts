import { NextRequest, NextResponse } from "next/server";
import { deleteEnvironment } from "@/lib/github";
import { parseBody, environmentSchema } from "@/lib/schemas";
import { guardPost, requireAdmin } from "@/lib/session";

/**
 * Delete an environment from a repository.
 * Body: { repo: string, name: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const { data, invalid } = await parseBody(request, environmentSchema);
    if (invalid) return invalid;
    const { repo, name } = data;

    await deleteEnvironment(repo, name);

    return NextResponse.json({ success: true, repo, name });
  } catch (error: unknown) {
    console.error("Failed to delete environment:", error);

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
          { error: "Environment or repository not found" },
          { status: 404 }
        );
      }
    }

    return NextResponse.json(
      { error: "Failed to delete environment" },
      { status: 500 }
    );
  }
}
