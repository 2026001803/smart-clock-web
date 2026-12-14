const COMMAND_ROUTES = new Set([
  "/api/schedule/add",
  "/api/schedule/del",
  "/api/schedule/toggle",
  "/api/schedule/lcd",
  "/api/todo/add",
  "/api/todo/toggle",
  "/api/todo/del",
  "/api/todo/lcd",
  "/api/settings",
  "/api/beep",
  "/api/alarm/stop",
]);

class BadRequestError extends Error {}

function json(res, status, value) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(status).end(JSON.stringify(value));
}

function readBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body !== "string") return {};

  if ((req.headers["content-type"] || "").includes("application/json")) {
    try {
      return JSON.parse(req.body);
    } catch {
      throw new BadRequestError("Invalid JSON body");
    }
  }
  return Object.fromEntries(new URLSearchParams(req.body));
}

function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing server environment variable: ${name}`);
  return value;
}

async function supabase(path, options = {}) {
  const url = env("SUPABASE_URL").trim().replace(/\/+$/, "");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY").trim();
  const authHeaders = serviceKey.startsWith("sb_secret_")
    ? {}
    : { Authorization: `Bearer ${serviceKey}` };
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      ...authHeaders,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase request failed (${response.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function requestPath(req) {
  if (req.query && req.query.path) {
    const parts = Array.isArray(req.query.path) ? req.query.path : [req.query.path];
    return `/api/${parts.filter(Boolean).join("/")}`;
  }
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  return pathname.replace(/\/+$/, "") || "/";
}

async function handleDeviceSync(req, res) {
  const expected = Buffer.from(env("DEVICE_TOKEN"));
  const supplied = Buffer.from(req.headers["x-device-token"] || "");
  if (expected.length !== supplied.length || !require("crypto").timingSafeEqual(expected, supplied)) {
    return json(res, 401, { error: "Invalid device token" });
  }

  const body = readBody(req);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !body.status || typeof body.status !== "object" || Array.isArray(body.status)) {
    return json(res, 400, { error: "A status object is required" });
  }
  if (Buffer.byteLength(JSON.stringify(body.status), "utf8") > 6000) {
    return json(res, 413, { error: "Status payload is too large" });
  }

  const ackIds = Array.isArray(body.ackIds)
    ? body.ackIds.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 20)
    : [];
  if (ackIds.length) {
    await supabase(
      `clock_commands?id=in.(${ackIds.join(",")})&acked_at=is.null`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ acked_at: new Date().toISOString() }),
      },
    );
  }

  await supabase("clock_state?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      id: 1,
      status: body.status,
      updated_at: new Date().toISOString(),
    }),
  });

  const commands = await supabase(
    "clock_commands?acked_at=is.null&select=id,route,params&order=id.asc&limit=5",
  );
  return json(res, 200, { commands });
}

module.exports = async function handler(req, res) {
  try {
    const path = requestPath(req);

    if (path === "/api/device/sync") {
      if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
      return await handleDeviceSync(req, res);
    }

    if (path === "/api/status") {
      if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
      const rows = await supabase("clock_state?select=status,updated_at&id=eq.1&limit=1");
      if (!rows.length) return json(res, 503, { error: "The clock has not synced yet" });
      const ageMs = Date.now() - new Date(rows[0].updated_at).getTime();
      if (!Number.isFinite(ageMs) || ageMs > 30000) {
        return json(res, 503, { error: "The clock has not synced recently" });
      }
      const status = rows[0].status;
      if (status && typeof status === "object" && !Array.isArray(status) &&
          status.ntpSynced && Number.isFinite(Number(status.epoch))) {
        return json(res, 200, {
          ...status,
          epoch: Math.floor(Number(status.epoch) + Math.max(0, ageMs) / 1000),
        });
      }
      return json(res, 200, status);
    }

    if (path === "/api/command-status") {
      if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
      const id = Number(req.query.id);
      if (!Number.isSafeInteger(id) || id < 1) return json(res, 400, { error: "Invalid command id" });
      const rows = await supabase(`clock_commands?select=acked_at&id=eq.${id}&limit=1`);
      return json(res, 200, { acknowledged: Boolean(rows[0] && rows[0].acked_at) });
    }

    if (!COMMAND_ROUTES.has(path)) return json(res, 404, { error: "Unknown API route" });
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

    const params = readBody(req);
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      return json(res, 400, { error: "Command parameters must be an object" });
    }
    if (Buffer.byteLength(JSON.stringify(params), "utf8") > 512) {
      return json(res, 413, { error: "Command payload is too large" });
    }
    const pending = await supabase("clock_commands?select=id&acked_at=is.null&limit=20");
    if (pending.length >= 20) return json(res, 429, { error: "The command queue is full" });
    const inserted = await supabase("clock_commands?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ route: path, params }),
    });
    return json(res, 202, { queued: true, id: inserted[0].id });
  } catch (error) {
    console.error("Cloud API request failed:", error);
    if (error instanceof BadRequestError) return json(res, 400, { error: error.message });
    return json(res, 502, { error: "Cloud service request failed" });
  }
};
