import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import { fetchTeam, type Collaborator, type Repo } from "./github";

// CACHE_DIR lets tests point at a fixture without touching the real cache
const CACHE_DIR = process.env.CACHE_DIR || path.join(process.cwd(), "data");
const CACHE_FILE = path.join(CACHE_DIR, "cache.json");

/** How long cached collaborators may be trusted for access decisions. */
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS) || 60 * 60 * 1000;

export interface CacheData {
  team: Collaborator[];
  repos: Repo[];
  cachedAt: string; // ISO timestamp
}

/**
 * Read cached team data from disk.
 * Returns null if cache doesn't exist or is unreadable.
 */
export async function readCache(): Promise<CacheData | null> {
  try {
    const raw = await fs.readFile(CACHE_FILE, "utf-8");
    return JSON.parse(raw) as CacheData;
  } catch {
    return null;
  }
}

/**
 * Write team data to disk cache.
 * Writes to a temp file and renames it, so readers never see a partial file.
 */
export async function writeCache(
  team: Collaborator[],
  repos: Repo[],
  cachedAt: string = new Date().toISOString()
): Promise<CacheData> {
  const data: CacheData = { team, repos, cachedAt };

  await fs.mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${CACHE_FILE}.${randomUUID()}.tmp`;
  try {
    // Owner-only: the file lists who can access which private repos
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf-8", mode: 0o600 });
    await fs.rename(tmp, CACHE_FILE);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }

  return data;
}

// Route bundles can each load their own copy of this module, so share via globalThis
const shared = globalThis as typeof globalThis & { __cacheRefresh?: Promise<CacheData> };

/**
 * Fetch everything from GitHub and replace the cache.
 * Concurrent callers share one fetch. If it fails, the old cache is kept.
 */
export function refreshCache(): Promise<CacheData> {
  shared.__cacheRefresh ??= fetchTeam()
    .then(({ team, repos }) => writeCache(team, repos))
    .finally(() => {
      shared.__cacheRefresh = undefined;
    });
  return shared.__cacheRefresh;
}

/** Cached data of any age, fetched only if there is none. For display. */
export async function getCache(): Promise<CacheData> {
  return (await readCache()) ?? (await refreshCache());
}

/**
 * Cached data no older than the TTL. For access decisions, so that access
 * removed on GitHub also ends here. Throws if a needed refresh fails.
 */
export async function getFreshCache(): Promise<CacheData> {
  const cached = await readCache();
  if (cached && Date.now() - Date.parse(cached.cachedAt) < CACHE_TTL_MS) return cached;
  return refreshCache();
}
