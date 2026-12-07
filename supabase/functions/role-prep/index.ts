// Role brief: reads a job posting next to the user's own profile and GitHub projects and writes down what the
// role needs, where the user already matches, what to recall, and a spoken introduction.
// POST { action: "generate", role_id, job_text?, job_link? }  (Authorization: Bearer <user JWT>)
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@^0.110.0";

const MODEL = "claude-opus-5-5";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// The user's own Anthropic key, stored encrypted by the prep-chat function (same scheme).
async function userKey(userId: string): Promise<string | null> {
  const { data } = await admin.from("pb_ai_settings").select("anthropic_key_enc").eq("user_id", userId).maybeSingle();
  const secret = Deno.env.get("PB_KEY_SECRET");
  if (!data?.anthropic_key_enc || !secret) return null;
  try {
    const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const [iv, ct] = String(data.anthropic_key_enc).split(".");
    const un = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: un(iv) }, key, un(ct)));
  } catch { return null; }
}

function plainText(html: string) {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

// Only public https pages are fetched; nothing on a private network.
async function fetchPosting(link: string): Promise<string> {
  let url: URL;
  try { url = new URL(link); } catch { return ""; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !host.includes(".") || /^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/.test(host) || /\.(local|internal)$/.test(host)) return "";
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; role-brief)" }, signal: AbortSignal.timeout(12000), redirect: "follow" });
    if (!res.ok) return "";
    const text = plainText((await res.text()).slice(0, 1_500_000));
    return text.length > 400 ? text.slice(0, 40_000) : "";
  } catch { return ""; }
}

const list = (item: Record<string, unknown>) => ({ type: "array", items: item });
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: "string" };
const SCHEMA = obj({
  summary: str,
  fit: { type: "integer" },
  requirements: list(obj({ text: str, met: { type: "string", enum: ["yes", "partly", "no"] }, evidence: str })),
  keywords: list(str),
  matches: list(obj({ project: str, why: str })),
  strengths: list(str),
  gaps: list(obj({ gap: str, how_to_handle: str })),
  recall: list(obj({ topic: str, why: str })),
  intro: str,
});

const INSTRUCTIONS = `You prepare one candidate for one job. You are given the candidate's own profile (their full career record and their public GitHub projects) and a role.

Write a brief the candidate reads on a phone before applying or interviewing. Be specific to this role and this person, and use only facts that are in the profile: never invent an employer, project, number or skill. If the profile does not show something the role asks for, say so plainly as a gap.

Fields:
- summary: two sentences on what this role is and what the team most wants.
- fit: 0-100, an honest estimate of how well the profile matches what the role asks for.
- requirements: the 5 to 9 things the role really requires, each in one short line, with whether the candidate meets it and the single best piece of evidence from the profile (empty string when there is none).
- keywords: 8 to 14 exact words or phrases from the posting that should appear in the résumé and in answers.
- matches: 3 to 6 of the candidate's own projects or roles that fit this job best, named exactly as in the profile or GitHub, each with one line on why it matters here.
- strengths: 3 to 5 strengths to lead with for this role.
- gaps: the real gaps, each with a short, honest way to handle the question.
- recall: 5 to 8 things to refresh before an interview (a concept, an API, a past decision, a number from their own work), each with why it is likely to come up.
- intro: a spoken self-introduction for this role in the first person. Aim for about ten minutes when spoken (roughly 1,300 words): who they are, the two or three most relevant pieces of work told as short stories with the decision they made and the result, why this team, and a closing line. Plain spoken English, no headings, no bullet points.`;

function parseJson(text: string) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("no JSON in the reply");
  return JSON.parse(text.slice(a, b + 1));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await admin.auth.getUser(jwt);
  const user = auth?.user;
  if (!user) return json({ error: "Sign in first." }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  if (body.action !== "generate") return json({ error: "Unknown action" }, 400);

  const roleId = String(body.role_id ?? "");
  const { data: role } = await admin.from("pb_roles").select("id, company, title, role_number, location, link").eq("user_id", user.id).eq("id", roleId).maybeSingle();
  if (!role) return json({ error: "That application was not found." }, 404);

  const key = (await userKey(user.id)) ?? Deno.env.get("ANTHROPIC_API_KEY") ?? "";
  if (!key) return json({ error: "Add your Anthropic API key in the app's account screen first.", needs_key: true }, 400);

  const { data: profile } = await admin.from("pb_profile").select("profile, github, github_repos").eq("user_id", user.id).maybeSingle();
  if (!profile?.profile) return json({ error: "Your profile is not saved yet, so there is nothing to match the role against." }, 400);

  const { data: old } = await admin.from("pb_role_prep").select("job_text, job_link").eq("user_id", user.id).eq("role_id", roleId).maybeSingle();
  const pasted = String(body.job_text ?? "").trim().slice(0, 40_000);
  const link = String(body.job_link ?? "").trim() || old?.job_link || role.link || "";
  let jobText = pasted, basedOn = pasted ? "pasted text" : "";
  if (!jobText && link) { jobText = await fetchPosting(link); if (jobText) basedOn = "posting link"; }
  if (!jobText && /^apple$/i.test(role.company ?? "") && role.role_number) {
    jobText = await fetchPosting(`https://jobs.apple.com/en-us/details/${role.role_number}`);
    if (jobText) basedOn = "Apple's posting";
  }
  if (!jobText && old?.job_text) { jobText = old.job_text; basedOn = "saved posting"; }
  if (!jobText) basedOn = "role title only";

  const roleBlock = [
    `Company: ${role.company || "unknown"}`, `Role: ${role.title || "not recorded"}`,
    role.role_number ? `Role number: ${role.role_number}` : "", role.location ? `Location: ${role.location}` : "",
    jobText ? `\nJob posting:\n${jobText}` : "\nNo posting text is available. Work from the company and role title, keep requirements to what such a role reliably asks for, and say in the summary that the posting was not available.",
  ].filter(Boolean).join("\n");

  const client = new Anthropic({ apiKey: key });
  const request = (structured: boolean) => client.beta.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", ...(structured ? { format: { type: "json_schema", schema: SCHEMA } } : {}) },
    system: [
      { type: "text", text: INSTRUCTIONS + (structured ? "" : "\n\nReply with one JSON object and nothing else, with exactly these keys: summary, fit, requirements[{text,met,evidence}], keywords[], matches[{project,why}], strengths[], gaps[{gap,how_to_handle}], recall[{topic,why}], intro.") },
      // The profile is the same for every role, so it is cached and only the role changes.
      { type: "text", text: `Candidate profile:\n${profile.profile}\n\nPublic GitHub projects (${profile.github || "account not given"}):\n${JSON.stringify(profile.github_repos ?? [])}`, cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: roleBlock }],
  } as never).finalMessage();

  try {
    // deno-lint-ignore no-explicit-any
    let res: any;
    try { res = await request(true); }
    catch (err) { if (err instanceof Anthropic.BadRequestError) res = await request(false); else throw err; }
    if (res.stop_reason === "refusal") return json({ error: "The model declined to write this brief." }, 422);
    if (res.stop_reason === "max_tokens") return json({ error: "The brief came out too long. Try again." }, 502);
    // deno-lint-ignore no-explicit-any
    const text = (res.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("");
    const out = parseJson(text);
    const arr = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20) : []);
    const row = {
      user_id: user.id, role_id: roleId, job_text: jobText, job_link: link, based_on: basedOn,
      summary: String(out.summary ?? ""), fit: Number.isFinite(Number(out.fit)) ? Math.max(0, Math.min(100, Math.round(Number(out.fit)))) : null,
      requirements: arr(out.requirements), keywords: arr(out.keywords), matches: arr(out.matches), strengths: arr(out.strengths),
      gaps: arr(out.gaps), recall: arr(out.recall), intro: String(out.intro ?? ""), updated_at: new Date().toISOString(),
    };
    const { error } = await admin.from("pb_role_prep").upsert(row, { onConflict: "user_id,role_id" });
    if (error) return json({ error: "The brief was written but could not be saved." }, 500);
    return json({ ok: true, based_on: basedOn });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "Anthropic rejected the saved API key. Add it again in the account screen.", needs_key: true }, 400);
    if (err instanceof Anthropic.RateLimitError) return json({ error: "Anthropic is rate limiting this key. Try again in a minute." }, 429);
    if (err instanceof Anthropic.APIError) return json({ error: `Anthropic could not write the brief (${err.status ?? "network"}).` }, 502);
    return json({ error: "The brief could not be written. Try again." }, 500);
  }
});
