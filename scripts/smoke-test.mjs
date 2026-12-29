#!/usr/bin/env node
/**
 * Smoke tests against a production build (`npm run build` first).
 *
 * Starts `next start` with dummy credentials and a fixture cache, signs in with
 * locally minted session cookies (admin / member / member without a GitHub
 * username), and checks that pages render, auth redirects work, admin-only
 * routes refuse members, input validation runs, and the CSRF, rate limit and
 * security header protections work. Sign-in runs against mock-authentik.mjs. Nothing talks to GitHub:
 * the token is a dummy and mock-github.mjs, preloaded into the server, answers
 * the calls a team sync makes and rejects any other GitHub request.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "next-auth/jwt";
import { startMockAuthentik } from "./mock-authentik.mjs";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = "smoke-test-secret-smoke-test-secret-0123456789";
const COOKIE = "authjs.session-token";

// ── Fixture cache ───────────────────────────────────────────────────

const cacheDir = mkdtempSync(path.join(tmpdir(), "gh-manager-smoke-"));
const repo = (name, extra = {}) => ({
  name,
  fullName: `altersquare/${name}`,
  private: true,
  url: `https://github.com/altersquare/${name}`,
  description: `${name} description`,
  archived: false,
  ...extra,
});
const writeFixture = (aliceRepos, cachedAt) =>
  writeFileSync(
    path.join(cacheDir, "cache.json"),
    JSON.stringify({
      team: [
        { username: "alice", avatarUrl: "", profileUrl: "", repos: aliceRepos },
        { username: "bob", avatarUrl: "", profileUrl: "", repos: ["repo-b"] },
      ],
      repos: [repo("repo-a"), repo("repo-b", { private: false }), repo("repo-old", { archived: true })],
      cachedAt: cachedAt.toISOString(),
    })
  );
writeFixture(["repo-a", "repo-b"], new Date());

// ── Sessions ────────────────────────────────────────────────────────

const hoursAgo = (h) => Math.floor(Date.now() / 1000 - h * 3600);
const mint = (token) =>
  encode({ secret: SECRET, salt: COOKIE, token: { sub: "1", signedInAt: hoursAgo(0), ...token }, maxAge: 3600 });
const sessions = {
  none: null,
  admin: await mint({ name: "Admin", role: "admin", githubUsername: "octo-admin" }),
  member: await mint({ name: "Alice", role: "member", githubUsername: "alice" }),
  bob: await mint({ name: "Bob", role: "member", githubUsername: "bob" }),
  outsider: await mint({ name: "Dave", role: "member", githubUsername: "dave" }),
  // The cookies themselves are still valid; only the sign-in is too old
  almostExpired: await mint({ name: "Admin", role: "admin", signedInAt: hoursAgo(7.9) }),
  expired: await mint({ name: "Admin", role: "admin", signedInAt: hoursAgo(8.1) }),
  undated: await mint({ name: "Admin", role: "admin", signedInAt: undefined }),
  syncer: await mint({ name: "Sam", role: "member", githubUsername: "sam" }),
  bulkAdmin: await mint({ name: "Bulk", role: "admin", githubUsername: "bulk-admin" }),
  noUsername: await mint({ name: "Nobody", role: "member", githubUsername: null }),
};

// ── Server ──────────────────────────────────────────────────────────

const authentik = await startMockAuthentik("smoke");
const server = spawn(
  process.execPath,
  ["--import", new URL("./mock-github.mjs", import.meta.url).href, path.join("node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT), "-H", "127.0.0.1"],
  {
    env: {
      ...process.env,
      NODE_ENV: "production",
      CACHE_DIR: cacheDir,
      AUTH_SECRET: SECRET,
      AUTH_TRUST_HOST: "true",
      AUTH_URL: BASE,
      NEXTAUTH_URL: BASE,
      AUTH_AUTHENTIK_ID: "smoke",
      AUTH_AUTHENTIK_SECRET: "smoke",
      AUTH_AUTHENTIK_ISSUER: authentik.issuer,
      GITHUB_TOKEN: "smoke-test-dummy-token",
      GITHUB_USERNAME: "altersquare",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }
);
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

function cleanup() {
  server.kill();
  authentik.stop();
  rmSync(cacheDir, { recursive: true, force: true });
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(BASE, { redirect: "manual" });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`Server did not start on ${BASE}\n${serverLog}`);
}

// ── Test helpers ────────────────────────────────────────────────────

const CSRF = { cookie: "smoke-csrf-token", header: "smoke-csrf-token" };

async function request(as, method, url, body, csrf = CSRF) {
  const headers = { ...csrf.extraHeaders };
  const cookies = [];
  if (sessions[as]) cookies.push(`${COOKIE}=${sessions[as]}`);
  if (method === "POST") {
    if (csrf.cookie) cookies.push(`__csrf=${csrf.cookie}`);
    if (csrf.header) headers["x-csrf-token"] = csrf.header;
  }
  if (cookies.length) headers.cookie = cookies.join("; ");
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(BASE + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

function expectStatus(res, expected) {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(res.status)) throw new Error(`expected status ${list.join("/")}, got ${res.status}`);
}

/** Check the status and that the error is the expected one, not a 403/400 for another reason. */
async function expectError(res, status, text) {
  expectStatus(res, status);
  const { error } = await res.json();
  if (!error?.includes(text)) throw new Error(`expected an error containing "${text}", got "${error}"`);
}

/** Sign in through the mock Authentik like a browser would; returns the session. */
async function signIn(claims) {
  authentik.setClaims(claims);
  const jar = new Map();
  const go = async (url, init = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(url, { ...init, redirect: "manual", headers: { ...init.headers, cookie } });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = line.match(/^([^=]+)=([^;]*)/);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return res;
  };
  const { csrfToken } = await (await go(`${BASE}/api/auth/csrf`)).json();
  let res = await go(`${BASE}/api/auth/signin/authentik`, {
    method: "POST",
    body: new URLSearchParams({ csrfToken, callbackUrl: BASE }),
  });
  if (!res.headers.get("location")?.startsWith(authentik.issuer)) {
    throw new Error(`sign-in did not go to Authentik: ${res.status} ${res.headers.get("location")}`);
  }
  res = await go(res.headers.get("location")); // Authentik approves
  await go(res.headers.get("location")); // back to the app's callback
  return (await go(`${BASE}/api/auth/session`)).json();
}

function expectUser(session, role, githubUsername) {
  const { user } = session ?? {};
  if (user?.role !== role || user?.githubUsername !== githubUsername) {
    throw new Error(`expected ${role} / ${githubUsername}, got ${JSON.stringify(session)}`);
  }
}

function expectRedirect(res, pathPrefix) {
  expectStatus(res, [302, 303, 307, 308]);
  const loc = new URL(res.headers.get("location"), BASE);
  if (!loc.pathname.startsWith(pathPrefix)) throw new Error(`expected redirect to ${pathPrefix}, got ${loc.pathname}${loc.search}`);
  return loc;
}

/** Compare a team response with { username: [repos] } and the list of repo names. */
function expectTeam(data, members, repos) {
  const normalize = (team, names) =>
    JSON.stringify({
      team: Object.entries(team).map(([u, r]) => [u, [...r].sort()]).sort(),
      totalMembers: Object.keys(team).length,
      repos: [...names].sort(),
      totalRepos: names.length,
    });
  const actual = normalize(Object.fromEntries(data.team.map((m) => [m.username, m.repos])), data.repos);
  const expected = normalize(members, repos);
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`);
  if (data.totalMembers !== data.team.length || data.totalRepos !== data.repos.length) {
    throw new Error(`totals don't match the lists: ${data.totalMembers} members / ${data.totalRepos} repos`);
  }
}

async function expectPage(as, url, text) {
  const res = await request(as, "GET", url);
  expectStatus(res, 200);
  const html = await res.text();
  if (!html.includes(text)) throw new Error(`page ${url} does not contain "${text}"`);
}

// ── Tests ───────────────────────────────────────────────────────────

try {
  await waitForServer();
  console.log(`Smoke testing ${BASE}\n`);

  console.log("Auth & routing");
  await check("signed-out visitors are sent to sign-in", async () => {
    expectRedirect(await request("none", "GET", "/"), "/api/auth/signin");
  });
  await check("members without a GitHub username are sent to /no-access", async () => {
    expectRedirect(await request("noUsername", "GET", "/repos"), "/no-access");
  });
  await check("legacy /secrets page redirects to the manage page", async () => {
    const loc = expectRedirect(await request("admin", "GET", "/repos/repo-a/secrets"), "/repos/repo-a/manage");
    if (loc.searchParams.get("tab") !== "secrets") throw new Error(`expected ?tab=secrets, got ${loc.search}`);
  });

  console.log("\nSign-in through Authentik");
  await check("admin claim gives an admin session", async () => {
    expectUser(await signIn({ name: "A", role: "admin", github_username: "octo-admin" }), "admin", "octo-admin");
  });
  await check("missing role claim gives a member session", async () => {
    expectUser(await signIn({ name: "B", github_username: "alice" }), "member", "alice");
  });
  for (const role of ["ADMIN", "superadmin", ["admin"]]) {
    await check(`role claim ${JSON.stringify(role)} does not give admin`, async () => {
      expectUser(await signIn({ name: "C", role, github_username: "alice" }), "member", "alice");
    });
  }
  await check("invalid github_username claim is dropped", async () => {
    expectUser(await signIn({ name: "D", role: "member", github_username: "../../admin" }), "member", null);
  });

  console.log("\nSession length");
  await check("session works until 8 hours after sign-in", async () => {
    expectStatus(await request("almostExpired", "GET", "/api/team"), 200);
  });
  await check("using the session doesn't extend it", async () => {
    const res = await request("almostExpired", "GET", "/api/auth/session");
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
    const token = await decode({ secret: SECRET, salt: COOKIE, token: cookie.match(/=([^;]*)/)[1] });
    if (Math.abs(token.signedInAt - hoursAgo(7.9)) > 120) throw new Error("sign-in time was reset");
  });
  for (const as of ["expired", "undated"]) {
    await check(`${as} session is refused`, async () => {
      await expectError(await request(as, "GET", "/api/team"), 401, "signed out");
      await expectError(await request(as, "POST", "/api/team/add", {}), 401, "signed out");
      expectRedirect(await request(as, "GET", "/"), "/api/auth/signin");
    });
  }

  console.log("\nSecurity headers");
  for (const url of ["/", "/api/team", "/api/auth/signin"]) {
    await check(`${url} sends security headers`, async () => {
      const { headers } = await request("admin", "GET", url);
      const expected = {
        "content-security-policy": "frame-ancestors 'none'",
        "strict-transport-security": "max-age=",
        "x-frame-options": "DENY",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin",
        "permissions-policy": "camera=()",
      };
      for (const [name, text] of Object.entries(expected)) {
        if (!headers.get(name)?.includes(text)) throw new Error(`${name} is "${headers.get(name)}"`);
      }
      if (headers.get("content-security-policy").includes("unsafe-eval")) throw new Error("CSP allows eval in production");
      if (headers.get("x-powered-by")) throw new Error("x-powered-by is exposed");
    });
  }
  await check("image optimization endpoint is off", async () => {
    expectStatus(await request("none", "GET", "/_next/image?url=%2Ficon.png&w=64&q=75"), 404);
  });

  console.log("\nCSRF protection");
  const csrfPost = (csrf) => request("admin", "POST", "/api/team/add", {}, csrf);
  await check("pages set the CSRF cookie", async () => {
    const cookie = (await request("admin", "GET", "/")).headers.getSetCookie().find((c) => c.startsWith("__csrf="));
    if (!cookie) throw new Error("no __csrf cookie");
    if (!/samesite=strict/i.test(cookie) || /httponly/i.test(cookie)) throw new Error(`wrong attributes: ${cookie}`);
  });
  await check("POST without a token is refused", async () => {
    await expectError(await csrfPost({}), 403, "Security check failed");
  });
  await check("POST with only the cookie is refused", async () => {
    await expectError(await csrfPost({ cookie: "a" }), 403, "Security check failed");
  });
  await check("POST with a wrong token is refused", async () => {
    await expectError(await csrfPost({ cookie: "a", header: "b" }), 403, "Security check failed");
  });
  await check("cross-site POST is refused even with a token", async () => {
    const res = await csrfPost({ ...CSRF, extraHeaders: { "sec-fetch-site": "same-site" } });
    await expectError(res, 403, "Security check failed");
  });
  await check("POST with a matching token gets past the check", async () => {
    await expectError(await csrfPost(CSRF), 400, "is required");
  });

  console.log("\nPages render");
  await check("team page", () => expectPage("admin", "/", "Team · GitHub Manager"));
  await check("repos page", () => expectPage("admin", "/repos", "Repositories · GitHub Manager"));
  await check("repo manage page", () => expectPage("admin", "/repos/repo-a/manage", "repo-a · GitHub Manager"));
  await check("access review page", () => expectPage("admin", "/access", "Access review · GitHub Manager"));
  await check("no-access page", () => expectPage("noUsername", "/no-access", "GitHub Username Not Configured"));

  console.log("\nCached data APIs");
  await check("admin sees the whole team", async () => {
    const res = await request("admin", "GET", "/api/team");
    expectStatus(res, 200);
    const data = await res.json();
    if (data.totalMembers !== 2 || data.totalRepos !== 3) {
      throw new Error(`expected 2 members / 3 repos, got ${data.totalMembers} / ${data.totalRepos}`);
    }
  });
  await check("member only sees repos they collaborate on", async () => {
    const res = await request("member", "GET", "/api/repos/details");
    expectStatus(res, 200);
    const names = (await res.json()).repos.map((r) => r.name).sort().join(",");
    if (names !== "repo-a,repo-b") throw new Error(`expected repo-a,repo-b, got ${names}`);
  });
  await check("member only sees teammates and repos they share", async () => {
    const res = await request("bob", "GET", "/api/team");
    expectStatus(res, 200);
    expectTeam(await res.json(), { alice: ["repo-b"], bob: ["repo-b"] }, ["repo-b"]);
  });
  await check("repo details include archived flag", async () => {
    const res = await request("admin", "GET", "/api/repos/details");
    const old = (await res.json()).repos.find((r) => r.name === "repo-old");
    if (old?.archived !== true) throw new Error("repo-old should be archived");
  });
  await check("sync status endpoint returns cachedAt", async () => {
    const res = await request("admin", "GET", "/api/team/status");
    expectStatus(res, 200);
    if (!(await res.json()).cachedAt) throw new Error("missing cachedAt");
  });

  console.log("\nAdmin-only routes refuse members");
  const adminOnly = [
    ["GET", "/api/access/invitations"],
    ["POST", "/api/access/resend", { repo: "repo-a", invitationId: 1, username: "x" }],
    ["POST", "/api/team/add", { repo: "repo-a", username: "x" }],
    ["POST", "/api/team/remove-one", { repo: "repo-a", username: "bob" }],
    ["POST", "/api/repos/invitations/revoke", { repo: "repo-a", invitationId: 1 }],
    ["POST", "/api/deploy-keys/create", { repo: "repo-a", title: "k", key: "ssh-ed25519 AAAA", readOnly: true }],
    ["POST", "/api/deploy-keys/delete", { repo: "repo-a", keyId: 1 }],
    ["GET", "/api/repos/settings?repo=repo-a"],
    ["POST", "/api/repos/settings/update", { repo: "repo-a", private: false }],
    ["POST", "/api/secrets/delete", { repo: "repo-a", name: "X" }],
    ["POST", "/api/variables/delete", { repo: "repo-a", name: "X" }],
    ["POST", "/api/team/remove", { username: "bob" }],
    ["POST", "/api/environments/delete", { repo: "repo-a", name: "prod" }],
    ["POST", "/api/environments/secrets/delete", { repo: "repo-a", env: "prod", name: "X" }],
    ["POST", "/api/environments/variables/delete", { repo: "repo-a", env: "prod", name: "X" }],
  ];
  for (const [method, url, body] of adminOnly) {
    await check(`${method} ${url.split("?")[0]} → 403 for members`, async () => {
      await expectError(await request("member", method, url, body), 403, "Admin access required");
    });
  }
  await check("member can't read a repo they don't collaborate on", async () => {
    expectStatus(await request("member", "GET", "/api/deploy-keys?repo=repo-old"), 403);
  });
  await check("member can't write to a repo they don't collaborate on", async () => {
    const res = await request("member", "POST", "/api/secrets/create", { repo: "repo-old", name: "X", value: "x" });
    await expectError(res, 403, "not a collaborator");
  });
  await check("GET /api/repos only lists a member's repos", async () => {
    const list = async (as) => {
      const res = await request(as, "GET", "/api/repos");
      expectStatus(res, 200);
      return (await res.json()).repos.map((r) => r.name).sort().join(",");
    };
    const [member, admin] = [await list("member"), await list("admin")];
    if (member !== "repo-a,repo-b") throw new Error(`member got ${member}`);
    if (admin !== "repo-a,repo-b,repo-hidden") throw new Error(`admin got ${admin}`);
  });

  console.log("\nInput validation (rejected before calling GitHub)");
  await check("deploy key: rejects a non-SSH key", async () => {
    expectStatus(
      await request("admin", "POST", "/api/deploy-keys/create", { repo: "repo-a", title: "k", key: "-----BEGIN PRIVATE KEY-----", readOnly: true }),
      400
    );
  });
  await check("repo settings: rejects invalid topics", async () => {
    expectStatus(await request("admin", "POST", "/api/repos/settings/update", { repo: "repo-a", topics: ["Not Valid!"] }), 400);
  });
  await check("repo settings: rejects non-boolean visibility", async () => {
    expectStatus(await request("admin", "POST", "/api/repos/settings/update", { repo: "repo-a", private: "yes" }), 400);
  });
  await check("re-send: requires a numeric invitationId", async () => {
    expectStatus(await request("admin", "POST", "/api/access/resend", { repo: "repo-a", invitationId: "1", username: "x" }), 400);
  });
  const entry = { repo: "repo-a", name: "OK_NAME", value: "x" };
  const invalid = [
    ["path traversal in repo", "/api/secrets/create", { ...entry, repo: "../../etc" }, "repo must be"],
    ["repo set to ..", "/api/secrets/create", { ...entry, repo: ".." }, "repo must be"],
    ["lowercase secret name", "/api/secrets/create", { ...entry, name: "bad-name" }, "Name must contain"],
    ["GITHUB_ prefix", "/api/variables/create", { ...entry, name: "GITHUB_X" }, "cannot start with GITHUB_"],
    ["path in variable update name", "/api/variables/update", { ...entry, name: "../x" }, "Name must contain"],
    ["oversized value", "/api/secrets/create", { ...entry, value: "x".repeat(50_000) }, "48 KB"],
    ["empty secret value", "/api/secrets/create", { ...entry, value: "" }, "value is required"],
    ["environment set to ..", "/api/environments/secrets/create", { ...entry, env: ".." }, "Environment name"],
    ["oversized environment name", "/api/environments/create", { repo: "repo-a", name: "a".repeat(256) }, "255"],
    ["invalid username", "/api/team/add", { repo: "repo-a", username: "../x" }, "username must be"],
    ["javascript: homepage", "/api/repos/settings/update", { repo: "repo-a", homepage: "javascript:alert(1)" }, "homepage must be"],
  ];
  for (const [name, url, body, error] of invalid) {
    await check(`rejects ${name}`, async () => {
      await expectError(await request("admin", "POST", url, body), 400, error);
    });
  }
  await check("rejects a body that isn't JSON", async () => {
    const res = await fetch(`${BASE}/api/team/add`, {
      method: "POST",
      headers: { cookie: `${COOKIE}=${sessions.admin}; __csrf=t`, "x-csrf-token": "t" },
      body: "{nope",
    });
    await expectError(res, 400, "valid JSON");
  });
  await check("rejects path traversal in query parameters", async () => {
    await expectError(await request("admin", "GET", "/api/secrets?repo=.."), 400, "valid repo");
  });

  // Last, because a sync replaces the fixture cache with the mocked GitHub data
  console.log("\nTeam sync (mocked GitHub)");
  const refresh = (as) => request(as, "POST", "/api/team/refresh");
  await check("signed-out visitors can't sync", async () => {
    expectStatus(await refresh("none"), 401);
  });
  await check("members without a GitHub username can't sync", async () => {
    expectStatus(await refresh("noUsername"), 403);
  });
  await check("admin sync returns the whole team", async () => {
    const res = await refresh("admin");
    expectStatus(res, 200);
    expectTeam(
      await res.json(),
      { alice: ["repo-a", "repo-b"], bob: ["repo-b", "repo-hidden"], carol: ["repo-hidden"] },
      ["repo-a", "repo-b", "repo-hidden"]
    );
  });
  await check("member sync hides other repos and people", async () => {
    const res = await refresh("member");
    expectStatus(res, 200);
    expectTeam(await res.json(), { alice: ["repo-a", "repo-b"], bob: ["repo-b"] }, ["repo-a", "repo-b"]);
  });
  await check("sync returns nothing to a member with no shared repos", async () => {
    const res = await refresh("outsider");
    expectStatus(res, 200);
    expectTeam(await res.json(), {}, []);
  });
  await check("member sync still caches the full team for admins", async () => {
    expectStatus(await refresh("member"), 200);
    const res = await request("admin", "GET", "/api/team");
    expectStatus(res, 200);
    const data = await res.json();
    if (data.totalMembers !== 3 || data.totalRepos !== 3) {
      throw new Error(`expected 3 members / 3 repos, got ${data.totalMembers} / ${data.totalRepos}`);
    }
  });
  await check("access removed on GitHub ends once the cache expires", async () => {
    const read = () => request("member", "GET", "/api/deploy-keys?repo=repo-old");
    writeFixture(["repo-old"], new Date());
    if ((await read()).status === 403) throw new Error("fresh cache should still allow access");
    writeFixture(["repo-old"], new Date(Date.now() - 2 * 60 * 60 * 1000));
    await expectError(await read(), 403, "not a collaborator");
  });

  console.log("\nRate limiting");
  await check("the sixth sync in a minute is refused", async () => {
    const all = await Promise.all(Array.from({ length: 8 }, () => refresh("syncer")));
    const statuses = all.map((r) => r.status).sort().join(",");
    if (statuses !== "200,200,200,200,200,429,429,429") throw new Error(`got ${statuses}`);
    const limited = all.find((r) => r.status === 429);
    if (!(Number(limited.headers.get("retry-after")) > 0)) throw new Error("missing Retry-After");
    await expectError(limited, 429, "Too many requests");
  });
  await check("one user's limit doesn't affect others", async () => {
    expectStatus(await refresh("bob"), 200);
  });
  await check("bulk changes fit, runaway changes are refused", async () => {
    const statuses = [];
    for (let i = 0; i < 21; i++) {
      const batch = Array.from({ length: 10 }, () => request("bulkAdmin", "POST", "/api/team/add", {}));
      statuses.push(...(await Promise.all(batch)).map((r) => r.status));
    }
    const allowed = statuses.filter((s) => s === 400).length;
    if (allowed !== 200 || statuses.filter((s) => s === 429).length !== 10) throw new Error(`${allowed} of 210 allowed`);
  });
} catch (err) {
  console.error(err.message);
  results.push({ name: "setup", ok: false });
} finally {
  cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) {
  console.log("\n--- server log ---\n" + serverLog.slice(-4000));
  process.exit(1);
}
