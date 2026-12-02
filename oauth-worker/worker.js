// Decap CMS GitHub OAuth proxy (Cloudflare Worker)
// Secrets required (set in Cloudflare dashboard or `wrangler secret put`):
//   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
// Optional var: GITHUB_SCOPE (default "repo,user")

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const clientId = env.GITHUB_CLIENT_ID;
    const scope = env.GITHUB_SCOPE || "repo,user";

    if (url.pathname === "/auth") {
      const state = crypto.randomUUID();
      const redirectUri = `${url.origin}/callback`;
      const authUrl =
        "https://github.com/login/oauth/authorize" +
        `?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&scope=${encodeURIComponent(scope)}` +
        `&state=${state}`;
      return Response.redirect(authUrl, 302);
    }

    if (url.pathname === "/callback") {
      const code = url.searchParams.get("code");
      if (!code) return new Response("Missing code", { status: 400 });
      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code,
        }),
      });
      const data = await tokenRes.json();
      if (!data.access_token) {
        return new Response("OAuth failed: " + JSON.stringify(data), { status: 400 });
      }
      const payload = JSON.stringify({ token: data.access_token, provider: "github" });
      const html = `<!doctype html><html><body><script>
        (function() {
          function receiveMessage(e) {
            window.opener.postMessage('authorization:github:success:' + ${JSON.stringify(payload)}, e.origin);
          }
          window.addEventListener('message', receiveMessage, false);
          window.opener.postMessage('authorizing:github', '*');
        })();
      </script></body></html>`;
      return new Response(html, { headers: { "Content-Type": "text/html" } });
    }

    return new Response("Decap OAuth proxy: use /auth", { status: 200 });
  },
};
