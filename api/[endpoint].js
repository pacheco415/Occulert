// One Vercel Function serves these explicit API paths to fit the Hobby
// deployment limit. Dispatch from the actual path, never a query parameter.
const { json } = require("./_lib/responses");
const handlers = Object.freeze({
  "/api/apple-session": require("./_lib/routes/apple-session"),
  "/api/billing-checkout": require("./_lib/routes/billing-checkout"),
  "/api/billing-portal": require("./_lib/routes/billing-portal"),
  "/api/billing-status": require("./_lib/routes/billing-status"),
  "/api/billing-webhook": require("./_lib/routes/billing-webhook"),
  "/api/fleet-ask": require("./_lib/routes/fleet-ask"),
  "/api/fleet-dispatch-push": require("./_lib/routes/fleet-dispatch-push"),
  "/api/fleet-digest-preferences": require("./_lib/routes/fleet-digest-preferences"),
  "/api/fleet-digest-unsubscribe": require("./_lib/routes/fleet-digest-unsubscribe"),
  "/api/fleet-insights": require("./_lib/routes/fleet-insights"),
  "/api/fleet-operations": require("./_lib/routes/fleet-operations"),
  "/api/fleet-period-report": require("./_lib/routes/fleet-period-report"),
  "/api/fleet-session-history": require("./_lib/routes/fleet-session-history"),
  "/api/fleet-time-of-day": require("./_lib/routes/fleet-time-of-day"),
  "/api/parked-alert-checks": require("./_lib/routes/parked-alert-checks"),
});

module.exports = function handler(request, response) {
  let publicUrl;
  let pathname;
  try {
    publicUrl = new URL(request.url, "https://occulert.invalid");
    pathname = publicUrl.pathname;
  } catch {
    pathname = null;
  }
  if (pathname && Object.hasOwn(handlers, pathname)) {
    const routeName = pathname.slice('/api/'.length);
    const query = request.query;
    if (query && Object.hasOwn(query, 'endpoint') && query.endpoint !== routeName) {
      return json(response, 400, { error: 'invalid_query' });
    }
    // Vercel adds one matching [endpoint] parameter to both request.url and
    // request.query. Remove exactly one from the forwarded URL. Extra values
    // that survive Vercel's same-name query normalization, and all other
    // caller parameters and duplicates, remain for strict handlers to reject.
    // Preserve the original request stream for Stripe's raw-body signature.
    if (pathname === '/api/billing-webhook') {
      return handlers[pathname](request, response);
    }
    const urlEntries = [...publicUrl.searchParams.entries()];
    const platformEntry = query?.endpoint === routeName
      ? urlEntries.findIndex(([key, value]) => key === 'endpoint' && value === routeName)
      : -1;
    if (platformEntry !== -1) urlEntries.splice(platformEntry, 1);
    const search = new URLSearchParams(urlEntries).toString();
    const normalizedUrl = pathname + (search ? '?' + search : '');
    const forwarded = Object.create(request);
    Object.defineProperty(forwarded, 'url', { value: normalizedUrl, enumerable: true });
    Object.defineProperty(forwarded, 'query', {
      value: Object.fromEntries(urlEntries), enumerable: true,
    });
    return handlers[pathname](forwarded, response);
  }
  return json(response, 404, { error: "not_found" });
};

module.exports = require("./_lib/provider-budget").withProviderBudget(module.exports);
