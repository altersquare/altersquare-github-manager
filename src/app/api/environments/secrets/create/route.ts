import { NextRequest, NextResponse } from "next/server";
import { createOrUpdateEnvSecret } from "@/lib/github";
import { parseBody, envSecretSchema } from "@/lib/schemas";
import { guardPost, requireMemberRepoAccess } from "@/lib/session";

/**
 * Create or update an environment secret.
 * Body: { repo: string, env: string, name: string, value: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  try {
    const { data, invalid } = await parseBody(request, envSecretSchema);
    if (invalid) return invalid;
    const { repo, env, name, value } = data;

    const denied = await requireMemberRepoAccess(repo);
    if (denied) return denied;

    await createOrUpdateEnvSecret(repo, env, name, value);

    return NextResponse.json({ success: true, repo, env, name });
  } catch (error: unknown) {
    console.error("Failed to create/update environment secret:", error);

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
          { error: "Repository or environment not found" },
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
      { error: "Failed to create/update environment secret" },
      { status: 500 }
    );
  }
}
