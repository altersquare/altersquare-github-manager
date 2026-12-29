import { NextRequest, NextResponse } from "next/server";
import { createDeployKey } from "@/lib/github";
import { parseBody, createDeployKeySchema } from "@/lib/schemas";
import { guardPost, requireAdmin } from "@/lib/session";

/**
 * Add a deploy key (admin only — it grants repo access).
 * Body: { repo: string, title: string, key: string, readOnly: boolean }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const { data, invalid } = await parseBody(request, createDeployKeySchema);
    if (invalid) return invalid;
    const { repo, title, key, readOnly } = data;

    await createDeployKey(repo, title, key, readOnly);
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Failed to create deploy key:", error);

    if (error instanceof Error && "status" in error) {
      const status = (error as { status: number }).status;
      if (status === 401) {
        return NextResponse.json({ error: "Invalid or expired GitHub token" }, { status: 401 });
      }
      if (status === 403) {
        return NextResponse.json({ error: "Insufficient permissions or rate limited" }, { status: 403 });
      }
      if (status === 422) {
        return NextResponse.json(
          { error: "GitHub rejected the key — it may be invalid or already in use on another repo" },
          { status: 422 }
        );
      }
    }

    return NextResponse.json({ error: "Failed to create deploy key" }, { status: 500 });
  }
}
