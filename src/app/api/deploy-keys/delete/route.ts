import { NextRequest, NextResponse } from "next/server";
import { deleteDeployKey } from "@/lib/github";
import { parseBody, deleteDeployKeySchema } from "@/lib/schemas";
import { guardPost, requireAdmin } from "@/lib/session";

/**
 * Delete a deploy key (admin only).
 * Body: { repo: string, keyId: number }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const { data, invalid } = await parseBody(request, deleteDeployKeySchema);
    if (invalid) return invalid;
    const { repo, keyId } = data;

    await deleteDeployKey(repo, keyId);
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Failed to delete deploy key:", error);

    if (error instanceof Error && "status" in error) {
      const status = (error as { status: number }).status;
      if (status === 401) {
        return NextResponse.json({ error: "Invalid or expired GitHub token" }, { status: 401 });
      }
      if (status === 403) {
        return NextResponse.json({ error: "Insufficient permissions or rate limited" }, { status: 403 });
      }
      if (status === 404) {
        return NextResponse.json({ error: "Deploy key or repository not found" }, { status: 404 });
      }
    }

    return NextResponse.json({ error: "Failed to delete deploy key" }, { status: 500 });
  }
}
