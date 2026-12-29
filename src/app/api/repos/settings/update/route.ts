import { NextRequest, NextResponse } from "next/server";
import { replaceRepoTopics, updateRepoSettings } from "@/lib/github";
import { readCache, writeCache } from "@/lib/cache";
import { parseBody, repoSettingsSchema } from "@/lib/schemas";
import { guardPost, requireAdmin } from "@/lib/session";

/**
 * Update repository settings (admin only). Only provided fields change.
 * Body: { repo, description?, homepage?, topics?, private?, archived? }
 */
export async function POST(request: NextRequest) {
  const blocked = await guardPost(request);
  if (blocked) return blocked;

  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const { data, invalid } = await parseBody(request, repoSettingsSchema);
    if (invalid) return invalid;
    const { repo } = data;

    const changes: { description?: string; homepage?: string; private?: boolean; archived?: boolean } = {};
    if (data.description !== undefined) changes.description = data.description;
    if (data.homepage !== undefined) changes.homepage = data.homepage;
    if (data.private !== undefined) changes.private = data.private;
    if (data.archived !== undefined) changes.archived = data.archived;

    if (Object.keys(changes).length > 0) await updateRepoSettings(repo, changes);
    if (data.topics !== undefined) await replaceRepoTopics(repo, data.topics);

    // Keep the cached repo list in step (description / visibility / archived)
    const cached = await readCache();
    if (cached) {
      const repos = cached.repos.map((r) =>
        r.name === repo
          ? {
              ...r,
              ...(changes.description !== undefined && { description: changes.description || null }),
              ...(changes.private !== undefined && { private: changes.private }),
              ...(changes.archived !== undefined && { archived: changes.archived }),
            }
          : r
      );
      await writeCache(cached.team, repos, cached.cachedAt);
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Failed to update repo settings:", error);

    if (error instanceof Error && "status" in error) {
      const status = (error as { status: number }).status;
      if (status === 401) {
        return NextResponse.json({ error: "Invalid or expired GitHub token" }, { status: 401 });
      }
      if (status === 403) {
        return NextResponse.json(
          { error: "GitHub refused the change — the repo may be archived, or the token lacks admin rights" },
          { status: 403 }
        );
      }
      if (status === 422) {
        return NextResponse.json({ error: "GitHub rejected the change (validation failed)" }, { status: 422 });
      }
    }

    return NextResponse.json({ error: "Failed to update repository settings" }, { status: 500 });
  }
}
