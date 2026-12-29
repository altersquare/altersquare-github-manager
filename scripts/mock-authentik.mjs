/**
 * Minimal OpenID Connect provider for the smoke tests, standing in for Authentik.
 * Only covers what Auth.js needs: discovery, authorize, token and signing keys.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export async function startMockAuthentik(clientId) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
  let claims = {};
  let issuer;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, issuer);
    const json = (body) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return json({
          issuer,
          authorization_endpoint: `${issuer}authorize`,
          token_endpoint: `${issuer}token`,
          userinfo_endpoint: `${issuer}userinfo`, // required by Auth.js, never called
          jwks_uri: `${issuer}jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
      case "/jwks":
        return json({ keys: [jwk] });
      case "/authorize": {
        const back = new URL(url.searchParams.get("redirect_uri"));
        back.searchParams.set("code", randomUUID());
        const state = url.searchParams.get("state");
        if (state) back.searchParams.set("state", state);
        res.writeHead(302, { location: back.href });
        return res.end();
      }
      case "/token":
        return json({
          access_token: "test",
          token_type: "Bearer",
          expires_in: 300,
          id_token: await new SignJWT(claims)
            .setProtectedHeader({ alg: "RS256", kid: "test" })
            .setIssuer(issuer)
            .setAudience(clientId)
            .setSubject("user-1")
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(privateKey),
        });
      default:
        res.statusCode = 404;
        return res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${server.address().port}/`;

  return {
    issuer,
    /** Claims for the next user who signs in. */
    setClaims: (next) => (claims = next),
    stop: () => server.close(),
  };
}
