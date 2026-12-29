import { NextRequest, NextResponse } from "next/server";
import { updateEnvVariable } from "@/lib/github";
import { parseBody, envVariableSchema } from "@/lib/schemas";
import { guardPost, requireMemberRepoAccess } from "@/lib/session";

/**
 * Update an environment variable.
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

    await updateEnvVariable(repo, env, name, value);

    return NextResponse.json({ success: true, repo, env, name });
  } catch (error: unknown) {
    console.error("Failed to update environment variable:", error);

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
          { error: "Variable, environment, or repository not found" },
          { status: 404 }
        );
      }
      if (status === 422) {
        return NextResponse.json(
          { error: "Validation failed — check the variable name and value" },
          { status: 422 }
        );
      }
    }

    return NextResponse.json(
      { error: "Failed to update environment variable" },
      { status: 500 }
    );
  }
}
