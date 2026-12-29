import { NextRequest, NextResponse } from "next/server";
import { createOrUpdateRepoSecret } from "@/lib/github";
import { parseBody, secretSchema } from "@/lib/schemas";
import { guardPost, requireMemberRepoAccess } from "@/lib/session";

/**
 * Create or update a repository secret.
 * Body: { repo: string, name: string, value: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  try {
    const { data, invalid } = await parseBody(request, secretSchema);
    if (invalid) return invalid;
    const { repo, name, value } = data;

    const denied = await requireMemberRepoAccess(repo);
    if (denied) return denied;

    await createOrUpdateRepoSecret(repo, name, value);

    return NextResponse.json({ success: true, repo, name });
  } catch (error: unknown) {
    console.error("Failed to create/update secret:", error);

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
          { error: "Validation failed — check the secret name" },
          { status: 422 }
        );
      }
    }

    return NextResponse.json(
      { error: "Failed to create/update secret" },
      { status: 500 }
    );
  }
}
