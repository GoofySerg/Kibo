// HTTPS landing page that bounces back into the desktop app. Stripe only accepts
// http(s) success/cancel/return URLs, but the app listens on the custom scheme
// kibo://. This page redirects the browser to kibo://billing/<status>, where the
// Electron main process picks it up and refreshes the account + usage state.
// Deploy with verify_jwt=false so the browser can load it without a Supabase JWT.
Deno.serve((req) => {
  const url = new URL(req.url);
  const status = url.searchParams.get("status") === "cancel" ? "cancel" : "success";
  const deepLink = `kibo://billing/${status}`;
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0; url=${deepLink}" />
    <title>Returning to Kibo…</title>
    <style>
      body { font-family: system-ui, sans-serif; text-align: center; padding: 3rem 1.5rem; color: #222; }
      a { color: #5b8def; }
    </style>
  </head>
  <body>
    <h1>Returning to Kibo…</h1>
    <p>You can close this tab and switch back to the app.</p>
    <p><a href="${deepLink}">Click here if Kibo doesn't reopen automatically.</a></p>
    <script>location.replace(${JSON.stringify(deepLink)});</script>
  </body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
});
