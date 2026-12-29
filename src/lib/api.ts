import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/csrf";

/** Header the API requires on every POST. The cookie is set by src/proxy.ts. */
export function csrfHeaders(): Record<string, string> {
  const cookie = document.cookie.split("; ").find((c) => c.startsWith(`${CSRF_COOKIE}=`));
  return cookie ? { [CSRF_HEADER]: cookie.slice(CSRF_COOKIE.length + 1) } : {};
}

/** POST JSON and throw the API's error message on failure. */
export async function postJson(url: string, body: unknown, fallbackError: string) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...csrfHeaders() },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || fallbackError);
  }
  return res.json().catch(() => ({}));
}
