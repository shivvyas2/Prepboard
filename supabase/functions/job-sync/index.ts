// Employment tracker sync.
//
// POST /functions/v1/job-sync  { action, ... }
//   cron        header x-sync-secret: syncs every user with an active Google connection (called by pg_cron).
//   start       { toolkit: "gmail" | "googlecalendar" } -> { redirect_url }   begins Google consent via Composio
//   refresh     -> { connections }   checks pending connections, syncs when one becomes active
//   sync        -> { roles, events, signals, errors }   syncs the signed-in user now
//   disconnect  { composio_id } -> { ok }
//   delete_data -> { ok }   disconnects everything and deletes what the sync stored for this user
// Every action except cron needs the signed-in user's JWT. The sync never updates or deletes pb_roles rows
// that it did not create; it only inserts applications found in mail.

import { createClient } from "npm:@supabase/supabase-js@^2.45.4";
import { client as composioClient } from "./composio.js";
import { syncUser } from "./sync.js";
import { feedUrl, fetchFeed, parseIcs } from "./ics.js";
import { sender } from "./push.js";

const env = (k: string) => Deno.env.get(k) ?? "";
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const SITE = env("TRACKER_SITE_URL") || "https://employmentfollowsmybrother.shivvyas.com";
// Other addresses the site is served from (comma-separated), e.g. the Vercel address before the custom domain resolves.
const EXTRA = env("TRACKER_EXTRA_ORIGINS").split(",").map((x) => x.trim()).filter((x) => /^https:\/\/[^/]+$/.test(x));
const ORIGINS = new Set([SITE, ...EXTRA, "http://localhost:3000", "http://localhost:5173"]);
const backTo = (req: Request) => { const o = req.headers.get("origin") ?? ""; return o.startsWith("https://") && ORIGINS.has(o) ? o : SITE; };
const AUTH_CONFIG: Record<string, string> = { gmail: env("COMPOSIO_GMAIL_AUTH_CONFIG"), googlecalendar: env("COMPOSIO_CALENDAR_AUTH_CONFIG") };

function cors(req: Request) {
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : SITE,
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });

function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function must<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error("database: " + r.error.message);
  return r.data as T;
}

const db = {
  roles: async (u: string) => must(await admin.from("pb_roles").select("id, company, title, link, stage, role_number, applied_at").eq("user_id", u)) ?? [],
  track: async (u: string) => must(await admin.from("pb_role_track").select("role_id, furthest_stage, first_response_at, first_response_kind").eq("user_id", u)) ?? [],
  signalIds: async (u: string) => (must(await admin.from("pb_signals").select("id").eq("user_id", u)) ?? []).map((r: { id: string }) => r.id),
  signals: async (u: string) => must(await admin.from("pb_signals").select("id, subject, role_id").eq("user_id", u)) ?? [],
  events: async (u: string) => must(await admin.from("pb_events").select("id, role_id, starts_at").eq("user_id", u)) ?? [],
  removeEvents: async (u: string, ids: string[]) => { must(await admin.from("pb_events").delete().eq("user_id", u).in("id", ids)); },
  connections: async (u: string) => must(await admin.from("pb_connections").select("composio_id, toolkit, synced_once").eq("user_id", u).eq("status", "active")) ?? [],
  insertRoles: async (u: string, rows: object[]) => { must(await admin.from("pb_roles").upsert(rows.map((r) => ({ ...r, user_id: u })), { onConflict: "user_id,id", ignoreDuplicates: true })); },
  upsertEvents: async (u: string, rows: object[]) => { must(await admin.from("pb_events").upsert(rows.map((r) => ({ ...r, user_id: u })), { onConflict: "user_id,id" })); },
  pruneEvents: async (u: string, account: string, from: string, to: string, keep: string[]) => {
    const inWindow = must(await admin.from("pb_events").select("id").eq("user_id", u).eq("account", account).gte("starts_at", from).lte("starts_at", to)) ?? [];
    const gone = inWindow.map((r: { id: string }) => r.id).filter((id: string) => !keep.includes(id));
    if (gone.length) must(await admin.from("pb_events").delete().eq("user_id", u).eq("account", account).in("id", gone));
  },
  insertSignals: async (u: string, rows: object[]) => { must(await admin.from("pb_signals").upsert(rows.map((r) => ({ ...r, user_id: u })), { onConflict: "user_id,id", ignoreDuplicates: true })); },
  upsertTrack: async (u: string, rows: object[]) => { must(await admin.from("pb_role_track").upsert(rows.map((r) => ({ ...r, user_id: u })), { onConflict: "user_id,role_id" })); },
  setState: async (u: string, source: string, account: string, s: { ok: boolean; error: string; at: string }) => {
    must(await admin.from("pb_sync_state").upsert(
      { user_id: u, source, account, last_run_at: s.at, last_error: s.error, ...(s.ok ? { last_ok_at: s.at } : {}) },
      { onConflict: "user_id,source,account" }));
  },
  feedUrl: async (u: string, id: string) => ((must(await admin.from("pb_calendar_links").select("url").eq("user_id", u).eq("composio_id", id)) ?? [])[0] as { url?: string } | undefined)?.url ?? "",
  // Only ever moves an application forward; one that is saved or closed is left alone.
  advanceStages: async (u: string, rows: { id: string; stage: string }[]) => {
    for (const r of rows) {
      must(await admin.from("pb_roles").update({ stage: r.stage, updated_at: new Date().toISOString() }).eq("user_id", u).eq("id", r.id).in("stage", ["Applied", "Recruiter", "Technical", "Onsite"].slice(0, Math.max(1, ["Applied", "Recruiter", "Technical", "Onsite", "Offer"].indexOf(r.stage)))));
    }
  },
  // Fills in the role on an application that was recorded without one; never overwrites a title.
  nameRoles: async (u: string, rows: { id: string; title: string; role_number: string }[]) => {
    for (const r of rows) {
      must(await admin.from("pb_roles").update({ title: r.title, role_number: r.role_number, updated_at: new Date().toISOString() }).eq("user_id", u).eq("id", r.id).in("title", ["", "a"]));
    }
  },
  markSynced: async (u: string, id: string) => { must(await admin.from("pb_connections").update({ synced_once: true }).eq("user_id", u).eq("composio_id", id)); },
};

type Note = { title: string; body: string; role_id?: string };
const apns = env("APNS_KEY_P8") && env("APNS_KEY_ID") && env("APNS_TEAM_ID")
  ? sender({ keyP8: env("APNS_KEY_P8"), keyId: env("APNS_KEY_ID"), teamId: env("APNS_TEAM_ID"), topic: env("APNS_TOPIC") || "com.shivvyas.jobtracker" })
  : null;

// Sends each note to every phone the user registered. Tokens Apple no longer knows are forgotten, and one that
// answered on the other environment is corrected. A push that fails never fails the sync.
async function notify(u: string, notes: Note[]) {
  const sent = { sent: 0, gone: 0, failed: 0, devices: 0, reasons: [] as string[] };
  if (!apns || !notes.length) return sent;
  try {
    const devices = must(await admin.from("pb_device_tokens").select("token, environment").eq("user_id", u)) ?? [];
    sent.devices = devices.length;
    for (const d of devices as { token: string; environment: string }[]) {
      for (const n of notes) {
        const r = await apns(d, n);
        if (r.result === "sent") {
          sent.sent += 1;
          if (r.environment !== d.environment) {
            d.environment = r.environment as string;
            await admin.from("pb_device_tokens").update({ environment: r.environment }).eq("user_id", u).eq("token", d.token);
          }
        } else if (r.result === "gone") {
          sent.gone += 1;
          await admin.from("pb_device_tokens").delete().eq("user_id", u).eq("token", d.token);
          break;
        } else { sent.failed += 1; if (r.reason) sent.reasons.push(String(r.reason)); }
      }
    }
  } catch (e) { console.error("job-sync push", String((e as Error)?.message ?? e)); }
  return sent;
}

// Runs a sync and pushes its news; what the browser gets back has no `news` in it.
async function syncAndNotify(args: Parameters<typeof syncUser>[0]) {
  const { news, ...result } = await syncUser(args) as { news?: Note[]; errors: string[] } & Record<string, unknown>;
  await notify(args.userId, news ?? []);
  return result;
}

async function userOf(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  return error ? null : data.user;
}

async function forget(u: string, account: string) {
  must(await admin.from("pb_events").delete().eq("user_id", u).eq("account", account));
  must(await admin.from("pb_signals").delete().eq("user_id", u).eq("account", account));
  must(await admin.from("pb_sync_state").delete().eq("user_id", u).eq("account", account));
  must(await admin.from("pb_connections").delete().eq("user_id", u).eq("composio_id", account));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");
    const apiKey = env("COMPOSIO_API_KEY");
    if (!apiKey) return json(req, { error: "Google connection is not set up on the server yet." }, 503);
    const composio = composioClient(apiKey);

    // Sends one test notification to a user's phones. Same secret as cron, so only the owner of the server can call it.
    if (action === "push_test") {
      if (!sameSecret(req.headers.get("x-sync-secret") ?? "", env("SYNC_SECRET"))) return json(req, { error: "forbidden" }, 403);
      if (!apns) return json(req, { error: "Push is not set up on the server." }, 503);
      // The account is named by id, or by its sign-in email.
      let target = String(body.user_id ?? "");
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!target && email) {
        const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        target = data?.users.find((x) => (x.email ?? "").toLowerCase() === email)?.id ?? "";
      }
      if (!target) return json(req, { error: "No such account." }, 404);
      return json(req, await notify(target, [{ title: "Push is working", body: "You will hear about each application update here." }]));
    }

    if (action === "cron") {
      if (!sameSecret(req.headers.get("x-sync-secret") ?? "", env("SYNC_SECRET"))) return json(req, { error: "forbidden" }, 403);
      const rows = must(await admin.from("pb_connections").select("user_id").eq("status", "active")) ?? [];
      // Longest-waiting users first, and stop before the function's time limit so nobody is starved.
      const runs = must(await admin.from("pb_sync_state").select("user_id, last_run_at")) ?? [];
      const last = new Map<string, string>();
      for (const r of runs as { user_id: string; last_run_at: string | null }[]) {
        if ((r.last_run_at ?? "") > (last.get(r.user_id) ?? "")) last.set(r.user_id, r.last_run_at ?? "");
      }
      const users = [...new Set(rows.map((r: { user_id: string }) => r.user_id))].sort((a, b) => (last.get(a) ?? "").localeCompare(last.get(b) ?? ""));
      const deadline = Date.now() + 100_000;
      let errors = 0, done = 0;
      for (const u of users) {
        if (Date.now() > deadline) break;
        try { errors += (await syncAndNotify({ db, composio, userId: u, now: new Date() })).errors.length; } catch { errors += 1; }
        done += 1;
      }
      return json(req, { ok: true, users: users.length, synced: done, errors });
    }

    const user = await userOf(req);
    if (!user) return json(req, { error: "Sign in first." }, 401);
    const u = user.id;

    if (action === "start") {
      const toolkit = String(body.toolkit ?? "");
      const authConfigId = AUTH_CONFIG[toolkit];
      if (!authConfigId) return json(req, { error: "Unknown or unconfigured connection." }, 400);
      const have = must(await admin.from("pb_connections").select("composio_id").eq("user_id", u)) ?? [];
      if (have.length >= 6) return json(req, { error: "You have the most connections allowed. Disconnect one first." }, 400);
      const link = await composio.createLink({ authConfigId, userId: u, callbackUrl: backTo(req) + "/?connected=1" });
      if (!link.id || !/^https:\/\//.test(link.redirectUrl ?? "")) throw new Error("Composio returned no link");
      must(await admin.from("pb_connections").upsert({ user_id: u, composio_id: link.id, toolkit, status: "pending" }, { onConflict: "user_id,composio_id" }));
      return json(req, { redirect_url: link.redirectUrl });
    }

    if (action === "add_link") {
      const url = feedUrl(String(body.url ?? ""));
      const label = String(body.label ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40) || "Calendar";
      if (!url) return json(req, { error: "That is not a calendar link. It should start with webcal:// or https://." }, 400);
      const have = must(await admin.from("pb_connections").select("composio_id").eq("user_id", u)) ?? [];
      if (have.length >= 6) return json(req, { error: "You have the most connections allowed. Disconnect one first." }, 400);
      const same = must(await admin.from("pb_calendar_links").select("composio_id").eq("user_id", u).eq("url", url)) ?? [];
      if (same.length) return json(req, { error: "That calendar is already added." }, 400);
      // Read it once before saving, so a wrong or private link is refused now and not at the next sync.
      try {
        const now = Date.now();
        parseIcs(await fetchFeed(url), { from: new Date(now - 86400000).toISOString(), to: new Date(now + 45 * 86400000).toISOString() });
      } catch (e) {
        const m = String((e as Error)?.message ?? "");
        return json(req, { error: /not a calendar|answered|too large|followed/.test(m) ? m + " Check that the calendar is shared publicly and the link is complete." : "The calendar link could not be read. Check that it is shared publicly." }, 400);
      }
      const id = "ics-" + crypto.randomUUID();
      must(await admin.from("pb_connections").insert({ user_id: u, composio_id: id, toolkit: "ics", status: "active", synced_once: true, label }));
      must(await admin.from("pb_calendar_links").insert({ user_id: u, composio_id: id, url }));
      const result = await syncAndNotify({ db, composio, userId: u, now: new Date() });
      return json(req, { ok: true, composio_id: id, synced: result });
    }

    if (action === "refresh") {
      const mine = must(await admin.from("pb_connections").select("composio_id, toolkit, status, created_at, label").eq("user_id", u)) ?? [];
      let activated = false;
      for (const c of mine.filter((c: { status: string }) => c.status === "pending")) {
        const s = await composio.status(c.composio_id);
        if (s === "ACTIVE") {
          must(await admin.from("pb_connections").update({ status: "active" }).eq("user_id", u).eq("composio_id", c.composio_id));
          c.status = "active"; activated = true;
        } else if (Date.now() - Date.parse(c.created_at) > 15 * 60 * 1000) {
          await forget(u, c.composio_id); // consent link expired unused
          c.status = "expired";
        }
      }
      const result = activated ? await syncAndNotify({ db, composio, userId: u, now: new Date() }) : null;
      return json(req, { connections: mine.filter((c: { status: string }) => c.status !== "expired").map((c: { toolkit: string; status: string; composio_id: string }) => ({ toolkit: c.toolkit, status: c.status, composio_id: c.composio_id })), synced: result });
    }

    if (action === "sync") {
      const recent = must(await admin.from("pb_sync_state").select("last_run_at").eq("user_id", u).gt("last_run_at", new Date(Date.now() - 60000).toISOString()).limit(1)) ?? [];
      if (recent.length) return json(req, { skipped: "Synced less than a minute ago." });
      return json(req, await syncAndNotify({ db, composio, userId: u, now: new Date() }));
    }

    if (action === "disconnect") {
      const id = String(body.composio_id ?? "");
      const owned = must(await admin.from("pb_connections").select("composio_id").eq("user_id", u).eq("composio_id", id)) ?? [];
      if (!owned.length) return json(req, { error: "No such connection." }, 404);
      if (!id.startsWith("ics-")) await composio.remove(id);
      await forget(u, id);
      return json(req, { ok: true });
    }

    if (action === "delete_data") {
      // The user's data goes first; revoking at Composio is then tried for each connection.
      const mine = must(await admin.from("pb_connections").select("composio_id").eq("user_id", u)) ?? [];
      for (const t of ["pb_events", "pb_signals", "pb_sync_state", "pb_connections", "pb_device_tokens"]) must(await admin.from(t).delete().eq("user_id", u));
      must(await admin.from("pb_role_track").delete().eq("user_id", u).like("role_id", "gm-%"));
      must(await admin.from("pb_roles").delete().eq("user_id", u).like("id", "gm-%"));
      let revoked = true;
      for (const c of mine) { if (c.composio_id.startsWith("ics-")) continue; try { await composio.remove(c.composio_id); } catch { revoked = false; } }
      return json(req, { ok: true, revoked });
    }

    return json(req, { error: "Unknown action." }, 400);
  } catch (e) {
    console.error("job-sync", String((e as Error)?.message ?? e));
    return json(req, { error: "Something went wrong on the server. Try again in a minute." }, 500);
  }
});
