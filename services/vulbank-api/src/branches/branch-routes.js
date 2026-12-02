const EARTH_RADIUS_METERS = 6_371_000;
const SEARCH_RADIUS_METERS = 10_000;
const LATITUDE_MARGIN = SEARCH_RADIUS_METERS / EARTH_RADIUS_METERS * 180 / Math.PI;

function distanceMeters(lat, lng, branch) {
  const rad = (n) => n * Math.PI / 180;
  const a = Math.sin(rad(branch.latitude - lat) / 2) ** 2
    + Math.cos(rad(lat)) * Math.cos(rad(branch.latitude)) * Math.sin(rad(branch.longitude - lng) / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}
function validLocation(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}
module.exports = function createRouteHandler({ db, HttpsError, key, fetchRoute = fetch }) {
  // Pace routing calls across requests in this Node process (single Render instance).
  let nextRouteAt = 0;
  async function waitForSlot() {
    const now = Date.now();
    const slot = Math.max(now, nextRouteAt);
    if (slot - now > 10_000) throw new Error("Route queue is busy");
    nextRouteAt = slot + 350;
    if (slot > now) await new Promise((resolve) => setTimeout(resolve, slot - now));
  }
  return async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to find a branch.");
    const { latitude, longitude } = request.data || {};
    if (!validLocation(latitude, longitude)) throw new HttpsError("invalid-argument", "Invalid location.");
    const profile = await db.collection("users").doc(request.auth.uid).get();
    if (!["customer", "officer"].includes(profile.get("role")) || profile.get("disabled") === true) {
      throw new HttpsError("permission-denied", "A banking profile is required for this service.");
    }
    const apiKey = key();
    if (!apiKey) throw new HttpsError("failed-precondition", "Walking-route service is not configured. You can open directions in a map app.");
    const quotaRef = db.collection("routeRequests").doc(request.auth.uid);
    await db.runTransaction(async (transaction) => {
      const quota = await transaction.get(quotaRef);
      const now = Date.now();
      const sameWindow = quota.exists && now - quota.get("windowStartedAtMs") < 3600_000;
      if (quota.exists && now - quota.get("lastRequestedAtMs") < 10_000
        || sameWindow && quota.get("count") >= 30) throw new HttpsError("resource-exhausted", "Please wait before requesting another route.");
      transaction.set(quotaRef, { lastRequestedAtMs: now, windowStartedAtMs: sameWindow ? quota.get("windowStartedAtMs") : now,
        count: sameWindow ? quota.get("count") + 1 : 1 });
    });
    const snapshot = await db.collection("branches")
      .where("latitude", ">=", latitude - LATITUDE_MARGIN)
      .where("latitude", "<=", latitude + LATITUDE_MARGIN).get();
    const nearby = snapshot.docs.map((doc) => ({ branchId: doc.id, ...doc.data() }))
      .filter((branch) => validLocation(branch.latitude, branch.longitude)
        && branch.type !== "atm" && distanceMeters(latitude, longitude, branch) <= SEARCH_RADIUS_METERS);
    if (!nearby.length) throw new HttpsError("not-found", "No branch was found within 10 km.");
    const routes = [];
    const deadline = Date.now() + 45_000;
    try {
      for (const branch of nearby) {
        await waitForSlot();
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("Route comparison timed out");
        const url = new URL("https://api.geoapify.com/v1/routing");
        url.search = new URLSearchParams({
          waypoints: `${latitude},${longitude}|${branch.latitude},${branch.longitude}`,
          mode: "walk", type: "short", units: "metric", format: "geojson",
          details: "polyline5", apiKey,
        }).toString();
        const response = await fetchRoute(url.toString(), {
          signal: AbortSignal.timeout(Math.min(20_000, remaining)),
        });
        if (!response.ok) throw new Error("Route service failed");
        const data = await response.json();
        for (const feature of data.features || []) {
          const r = feature.properties || {};
          if (!Number.isFinite(r.distance) || r.distance < 0
            || !Number.isFinite(r.time) || r.time < 0
            || typeof r.polyline5 !== "string" || !r.polyline5) throw new Error("Invalid route response");
          routes.push({ branchId: branch.branchId, branchName: branch.name,
            distanceMeters: r.distance, duration: `${r.time}s`, encodedPolyline: r.polyline5 });
        }
        if (!data.features?.length) throw new Error("Missing route response");
      }
    } catch {
      // Never log the provider URL: it contains the API key and the user's location.
      // Do not label a partial comparison as the nearest route.
      throw new HttpsError("unavailable", "Could not compare all nearby walking routes. Please retry.");
    }
    routes.sort((a, b) => a.distanceMeters - b.distanceMeters);
    if (!routes.length) throw new HttpsError("not-found", "No walking route is available for nearby branches.");
    return { ...routes[0], branchesCompared: nearby.length };
  };
};
