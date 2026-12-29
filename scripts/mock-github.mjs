/**
 * Preloaded into the smoke-test server (`node --import`), never used by the app.
 * Answers the GitHub calls a team sync makes and rejects every other
 * api.github.com request, so the tests can't reach the real API.
 */
const OWNER = "altersquare";
const collaborators = {
  "repo-a": ["alice"],
  "repo-b": ["alice", "bob"],
  "repo-hidden": ["bob", "carol"],
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.github.com") return realFetch(input, init);

  if (url.pathname === "/user/repos") {
    return json(
      Object.keys(collaborators).map((name) => ({
        name,
        full_name: `${OWNER}/${name}`,
        private: true,
        html_url: `https://github.com/${OWNER}/${name}`,
        description: null,
        archived: false,
      }))
    );
  }

  const match = url.pathname.match(/^\/repos\/altersquare\/([^/]+)\/collaborators$/);
  if (match && collaborators[match[1]]) {
    return json(collaborators[match[1]].map((login) => ({ login, avatar_url: "", html_url: "" })));
  }

  return json({ message: `Not mocked: ${url.pathname}` }, 404);
};
