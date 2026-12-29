import { NextRequest, NextResponse } from "next/server";
import { deleteEnvVariable } from "@/lib/github";
import { parseBody, envEntryRefSchema } from "@/lib/schemas";
import { guardPost, requireAdmin } from "@/lib/session";

/**
 * Delete an environment variable.
 * Body: { repo: string, env: string, name: string }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const { data, invalid } = await parseBody(request, envEntryRefSchema);
    if (invalid) return invalid;
    const { repo, env, name } = data;

    await deleteEnvVariable(repo, env, name);

    return NextResponse.json({ success: true, repo, env, name });
  } catch (error: unknown) {
    console.error("Failed to delete environment variable:", error);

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
    }

    return NextResponse.json(
      { error: "Failed to delete environment variable" },
      { status: 500 }
    );
  }
}
