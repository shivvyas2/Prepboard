// One-time import of the hand-kept application tracker CSV into Prepboard's tables.
//   node scripts/import-tracker-csv.mjs <csv> <user-id>            prints what would be imported
//   node scripts/import-tracker-csv.mjs <csv> <user-id> --sql      prints SQL to pipe into psql (insert-only)
// Rows that were skipped are left out; rows prepared but not yet sent come in as Saved.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const [csvPath, userId, flag] = process.argv.slice(2);
if (!csvPath || !/^[0-9a-f-]{36}$/.test(userId || "")) { console.error("usage: import-tracker-csv.mjs <csv> <user-id> [--sql]"); process.exit(1); }

function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// What the tracker calls a résumé -> the .tex variant it is. First match wins; no match = not recorded.
const VARIANTS = [
  [/mercury/i, "Shiv-Vyas-Mercury-SoftwareEngineer"],
  [/betterment/i, "Shiv-Vyas-Betterment-MobileEngineer"],
  [/linear var/i, "Shiv-Vyas-Linear-ProductEngineer"],
  [/google sw|SWE3-FrontEnd/i, "Shiv-Vyas-Google-SWE3-FrontEnd-NYC"],
  [/PartnerSolutionsEngineer/i, "Shiv-Vyas-Google-PartnerSolutionsEngineer"],
  [/GeminiEverywhere/i, "Shiv-Vyas-Google-GeminiEverywhere"],
  [/Affirm-SoftwareEngineerI\b/i, "Shiv-Vyas-Affirm-SoftwareEngineerI"],
  [/Ramp-SoftwareEngineer-iOS/i, "Shiv-Vyas-Ramp-SoftwareEngineer-iOS"],
  [/Audible/i, "Shiv-Vyas-Amazon-Audible-SDE-iOS"],
  [/Screen Sharing SDE/i, "Shiv-Vyas-Apple-ScreenSharing-SDE"],
  [/AllRoles/i, "Shiv-Vyas-Apple-AllRoles"],
  [/OnDeviceAudio-Watch/i, "Shiv-Vyas-Apple-OnDeviceAudio-Watch"],
  [/CitadelSecurities UI/i, "Shiv-Vyas-CitadelSecurities-UIEngineer"],
  [/Partiful-ProductEngineer/i, "Shiv-Vyas-Partiful-ProductEngineer"],
  [/Meta-SoftwareEngineerProduct/i, "Shiv-Vyas-Meta-SoftwareEngineerProduct"],
  [/Yahoo-DeveloperExperience/i, "Shiv-Vyas-Yahoo-DeveloperExperience-SrSDE"],
  [/WaaS/i, "WaaS profile"],
];
const variant = (s) => (/none|unknown/i.test(s) && !/=/.test(s) ? "" : (VARIANTS.find(([re]) => re.test(s)) || [, ""])[1]);

const out = { roles: [], track: [], skipped: [] };
const seen = new Set();
for (const r of parseCsv(readFileSync(csvPath, "utf8"))) {
  const what = `${r.company} — ${r.role}`;
  if (/^SKIPPED|WITHOUT resume/i.test(r.outcome)) { out.skipped.push(`${what}: ${r.outcome.slice(0, 50)}`); continue; }
  const notSent = /not yet submitted/i.test(r.furthest_stage) || /^NOT submitted/i.test(r.outcome);
  const rejected = /reject|failed/i.test(r.outcome);
  const progress = `${r.furthest_stage} ${r.outcome}`;
  const reached = /interview|round|panel|coding|technical|exploratory/i.test(r.furthest_stage) ? "Technical"
    : /recruiter screen/i.test(r.furthest_stage) ? "Recruiter" : "Applied";
  const assessed = /assessment/i.test(r.furthest_stage);
  const title = r.role.replace(/\s+\([^)]*submission\)$/i, "").replace(/\s+gh\s+\d+$/i, "").replace(/\s+(JR\d{4,}|\d{6,})$/i, "").trim();
  const key = `${r.company.toLowerCase()}|${title.toLowerCase()}|${r.date_applied.slice(0, 7)}`;
  if (seen.has(key)) { out.skipped.push(`${what}: duplicate row`); continue; }
  seen.add(key);
  const id = "imp-" + createHash("sha1").update(key).digest("hex").slice(0, 12);
  const date = /^\d{4}-\d{2}$/.test(r.date_applied) ? r.date_applied + "-01" : r.date_applied;
  out.roles.push({
    id, company: r.company, title: /^unknown/i.test(title) ? "" : title, location: r.region,
    stage: notSent ? "Saved" : rejected ? "Closed" : reached, source: "import",
    resume_variant: variant(r.resume_variant), applied_at: notSent ? null : date + "T12:00:00Z",
    notes: [r.furthest_stage, r.outcome, r.notes].filter((x) => x && !/^(none|pending)/i.test(x)).join(" · ").slice(0, 600),
  });
  if (!notSent && (reached !== "Applied" || assessed)) {
    out.track.push({ role_id: id, furthest_stage: reached, first_response_kind: assessed ? "assessment" : "interview", first_response_at: date + "T12:00:00Z" });
  }
  void progress;
}

if (flag !== "--sql") {
  for (const r of out.roles) console.log(`${r.stage.padEnd(9)} ${r.applied_at?.slice(0, 10) ?? "not sent "}  ${r.company} — ${r.title}  [${r.resume_variant || "not recorded"}]`);
  console.log(`\nwould insert ${out.roles.length} roles (${out.roles.filter((r) => r.stage === "Saved").length} not sent yet), ${out.track.length} progress rows; skipped ${out.skipped.length}:`);
  out.skipped.forEach((s) => console.log("  skipped  " + s));
} else {
  const lit = (o) => "$imp$" + JSON.stringify(o).replaceAll("$imp$", "") + "$imp$::jsonb";
  console.log(`begin;
insert into public.pb_roles (user_id, id, company, title, location, stage, source, resume_variant, applied_at, notes)
select '${userId}', id, company, title, location, stage, source, resume_variant, applied_at, notes
from jsonb_to_recordset(${lit(out.roles)}) as x(id text, company text, title text, location text, stage text, source text, resume_variant text, applied_at timestamptz, notes text)
on conflict (user_id, id) do nothing;
insert into public.pb_role_track (user_id, role_id, furthest_stage, first_response_kind, first_response_at)
select '${userId}', role_id, furthest_stage, first_response_kind, first_response_at
from jsonb_to_recordset(${lit(out.track)}) as x(role_id text, furthest_stage text, first_response_kind text, first_response_at timestamptz)
on conflict (user_id, role_id) do nothing;
commit;`);
}
