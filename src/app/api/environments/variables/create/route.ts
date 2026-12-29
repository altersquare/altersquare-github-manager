import { NextRequest, NextResponse } from "next/server";
import { createEnvVariable } from "@/lib/github";
import { parseBody, envVariableSchema } from "@/lib/schemas";
import { guardPost, requireMemberRepoAccess } from "@/lib/session";

/**
 * Create an environment variable.
 * Body: { repo: string, env: string, name: string, value: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  try {
    const { data, invalid } = await parseBody(request, envVariableSchema);
    if (invalid) return invalid;
    const { repo, env, name, value } = data;

    const denied = await requireMemberRepoAccess(repo);
    if (denied) return denied;

    await createEnvVariable(repo, env, name, value);

    return NextResponse.json({ success: true, repo, env, name });
  } catch (error: unknown) {
    console.error("Failed to create environment variable:", error);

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
      if (status === 409) {
        return NextResponse.json(
          { error: "Variable with this name already exists" },
          { status: 409 }
        );
      }
      if (status === 422) {
        return NextResponse.json(
          { error: "Validation failed — check the variable name" },
          { status: 422 }
        );
      }
    }

    return NextResponse.json(
      { error: "Failed to create environment variable" },
      { status: 500 }
    );
  }
}
