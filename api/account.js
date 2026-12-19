// DELETE /api/account -> permanently delete the authenticated Occulert account.
// The service-role key is used only on the server after the bearer token has
// been verified. The browser must send { confirm: "DELETE" } deliberately.

const { hasRecentAuthentication } = require("./_lib/recent-auth");
const supabaseLib = require("./_lib/supabase");
const { supabaseErrorStatus } = require("./_lib/supabase-errors");
const verifyAccessToken = supabaseLib.verifyAccessToken;
const deleteAuthUser = supabaseLib.deleteAuthUser;
const bearerToken = supabaseLib.bearerToken;
const stripe = require("./_lib/stripe-test");

const { isUuid, validJsonBody } = require("./_lib/validation");
const { json } = require("./_lib/responses");

function validBody(request) {
  return validJsonBody(request, 256) && request.body.confirm === "DELETE";
}

function billingCleanupUnavailable(cause) {
  const error = new Error("billing_cleanup_unavailable");
  error.code = "billing_cleanup_unavailable";
  error.status = cause && (cause.provider === "supabase" || cause.status === 504)
    ? supabaseErrorStatus(cause) : 503;
  return error;
}

// Resolve the verified owner's test customer before any external revocation.
// An empty result is expected for most drivers. A malformed response is not
// evidence that there is nothing to clean up.
async function testCustomerForDeletion(userId) {
  try {
    const fleets = await supabaseLib.pgFetch("fleets", {
      params: { select: "id,owner_user_id", owner_user_id: "eq." + userId, limit: "2" },
    });
    if (!Array.isArray(fleets) || fleets.length > 1) throw new Error("invalid_cleanup_result");
    if (!fleets.length) return null;
    const fleet = fleets[0];
    if (!isUuid(fleet?.id) || fleet.owner_user_id !== userId) throw new Error("invalid_cleanup_fleet");

    let rows;
    try {
      rows = await supabaseLib.pgFetch("fleet_billing_test", {
        params: { select: "fleet_id,stripe_customer_id", fleet_id: "eq." + fleet.id, limit: "2" },
      });
    } catch (error) {
      // Only the test billing table is optional on older installations.
      if (["42P01", "PGRST205"].includes(error?.details?.code)) return null;
      throw error;
    }
    if (!Array.isArray(rows) || rows.length > 1) throw new Error("invalid_cleanup_result");
    if (!rows.length) return null;
    const row = rows[0];
    if (row?.fleet_id !== fleet.id || typeof row.stripe_customer_id !== "string"
      || !/^cus_[A-Za-z0-9]+$/.test(row.stripe_customer_id)) throw new Error("invalid_cleanup_customer");
    return row.stripe_customer_id;
  } catch (error) {
    throw billingCleanupUnavailable(error);
  }
}

module.exports = async function handler(request, response) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return json(response, 501, { ok: false, error: "backend_not_configured" });
  }
  if (request.method !== "DELETE") {
    response.setHeader("Allow", "DELETE");
    return json(response, 405, { ok: false, error: "method_not_allowed" });
  }

  if (!validBody(request)) return json(response, 400, { ok: false, error: "confirmation_required" });

  try {
    const accessToken = bearerToken(request);
    const user = await verifyAccessToken(accessToken, { freshUser: true });
    if (!user || !user.id) return json(response, 401, { ok: false, error: "unauthorized" });
    if (!hasRecentAuthentication(accessToken, user)) return json(response, 401, { ok: false, error: "reauth_required" });
    const initialCustomer = await testCustomerForDeletion(user.id);
    try {
      await require("./_lib/apple-account").revokeForDeletion(user);
    } catch {
      response.setHeader("Retry-After", "60");
      return json(response, 503, { ok: false, error: "apple_revocation_unavailable" });
    }
    try {
      await require('./_lib/live-subscription-cleanup').cancelLiveSubscriptions(user.id);
    } catch { throw billingCleanupUnavailable(); }
    // Checkout may have completed during Apple or Stripe reconciliation.
    // A newly registered customer still needs cleanup. If a known mapping
    // changed or disappeared, keep the account and avoid either stale ID.
    const testCustomer = await testCustomerForDeletion(user.id);
    if (initialCustomer && initialCustomer !== testCustomer) throw billingCleanupUnavailable();
    if (testCustomer) {
      try { await stripe.deleteTestCustomer(testCustomer); }
      catch { throw billingCleanupUnavailable(); }
    }
    // Database foreign keys perform cleanup in the Auth deletion transaction.
    // Never pre-delete rows: any constraint/storage failure must roll back all data.
    await deleteAuthUser(user.id);
    return json(response, 200, { ok: true, deleted: true });
  } catch (error) {
    if (error && error.code === "billing_cleanup_unavailable") {
      return json(response, error.status, { ok: false, error: "billing_cleanup_unavailable" });
    }
    return json(response, supabaseErrorStatus(error), { ok: false, error: "account_deletion_failed" });
  }
};

module.exports = require("./_lib/provider-budget").withProviderBudget(module.exports);
