const crypto = require("crypto");
const path = require("path");
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { createClient } = require("@supabase/supabase-js");
require("dotenv").config({ path: __dirname + "/.env" });
// Version the CSS and JS URLs from their contents. "prestart" was meant to do
// this, but Hostinger starts this file directly and skips npm's hooks, so the
// pages kept an old version for days. It never throws, so it cannot stop boot.
require("../tools/stamp-assets");
// Loaded after dotenv, because it reads the mail credentials at require time.
const {
  sendConfirmation,
  renderConfirmation,
  priceFor,
  mailConfigured,
  FIELD_GROUPS,
  ALL_FIELDS,
  WORDING,
  WORDING_KEYS,
  NOTE_POSITIONS,
  NOTE_SLOTS,
  NOTE_KEYS,
  MAIL_USER,
  MAIL_REPLY_TO,
} = require("./mail");

// ---------------------------------------------------------------- config
const {
  SUPABASE_URL,
  SUPABASE_KEY,
  ADMIN_PASSWORD,
  REGISTRATION_PASSWORD,
  ALLOWED_ORIGINS,
  PORT = 5000,
} = process.env;

const missing = ["SUPABASE_URL", "SUPABASE_KEY", "ADMIN_PASSWORD"].filter(
  (k) => !process.env[k],
);
if (missing.length) {
  console.error(
    "\nMissing in backend/.env: " +
      missing.join(", ") +
      "\nCopy .env.example to .env and fill it in. SUPABASE_KEY must be the" +
      "\nservice_role key, because Row Level Security blocks the anon key.\n",
  );
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = express();

// Hostinger's CDN (Server: hcdn) sits in front, so without this every request
// looks like it comes from the same address: the login throttle would be
// global and eleven bad guesses from anyone would lock the owner out.
app.set("trust proxy", 1);

// No need to tell every visitor which framework serves the site.
app.disable("x-powered-by");

// Headers the CDN does not set for us.
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(), microphone=(), camera=(), payment=()",
  );
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  next();
});

// The pages call /api/... on their own origin, so nothing needs CORS. Left
// open it reflected whatever Origin was sent, which let any site on the web
// post to /api/register and hammer /api/admin/login from someone's browser.
app.use(
  cors({
    origin: ALLOWED_ORIGINS
      ? ALLOWED_ORIGINS.split(",").map((o) => o.trim())
      : false,
  }),
);
app.use(express.json({ limit: "64kb" }));

// ---------------------------------------------------------------- uploads
// Files never touch the disk. They are held in memory just long enough to be
// checked and pushed into Supabase Storage.
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const DOC_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_FILE = 5 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE, files: 24, fields: 40, parts: 80 },
});

// Study guides come straight out of Canva at 4 to 9 MB, so they get the
// study-guides bucket's own 20 MB ceiling instead of the 5 MB photo limit.
const uploadGuide = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 4, parts: 6 },
});

const EXT = {
  "image/jpeg": "jpg", "image/png": "png",
  "image/webp": "webp", "application/pdf": "pdf",
};

// Supabase also enforces the bucket's own mime allow-list, so a forged
// Content-Type still cannot land something unexpected in the bucket.
// A browser sets Content-Type itself, so an executable renamed to .jpg and
// sent as image/jpeg would pass a type check. These are the first bytes each
// format actually starts with.
const looksLike = (buf, mime) => {
  if (!buf || buf.length < 12) return false;
  if (mime === "image/jpeg") return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === "image/png")
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
      (b, i) => buf[i] === b,
    );
  if (mime === "application/pdf")
    return buf.subarray(0, 4).toString("latin1") === "%PDF";
  if (mime === "image/webp")
    return (
      buf.subarray(0, 4).toString("latin1") === "RIFF" &&
      buf.subarray(8, 12).toString("latin1") === "WEBP"
    );
  return false;
};

const userError = (msg) => Object.assign(new Error(msg), { userFacing: true });

const assertRealFile = (file, label) => {
  if (!looksLike(file.buffer, file.mimetype))
    throw userError(
      (label || "That file") + " is not the kind of file it claims to be.",
    );
};

const putFile = async (bucket, path, file) => {
  assertRealFile(file);
  const { error } = await supabase.storage
    .from(bucket)
    .upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
  if (error) throw new Error("upload failed: " + error.message);
  return path;
};

// ---------------------------------------------------------------- dashboards
// Nothing the dashboards ask for may be kept by a browser or the CDN: it is
// all answered according to who is signed in. The public site text is the one
// exception, and is asked for without signing in.
app.use("/api", (req, res, next) => {
  if (!(req.method === "GET" && req.path === "/content"))
    res.setHeader("Cache-Control", "private, no-store");
  next();
});

const { requireAdmin, requireStaff, record, missingTable, NOT_READY } =
  require("./access")({ app, supabase, ADMIN_PASSWORD, REGISTRATION_PASSWORD });

// ---------------------------------------------------------------- site content
let contentCache = { at: 0, map: {} };

const loadContent = async (force) => {
  if (!force && Date.now() - contentCache.at < 15000) return contentCache.map;
  const { data, error } = await supabase
    .from("site_content")
    .select("key,value");
  if (error) throw error;
  contentCache = {
    at: Date.now(),
    map: Object.fromEntries(data.map((r) => [r.key, r.value])),
  };
  return contentCache.map;
};

// Every page view asks for the text, and the database sits in Mumbai, so a
// visitor who arrived after the 15 seconds were up waited up to a second for
// it. The public route answers from memory straight away and refreshes in the
// background instead. Saves from the dashboards still refresh immediately,
// and the registration check keeps using loadContent, so the open/closed
// switch is never served stale.
let contentRefresh = null;
const loadContentFast = async () => {
  if (!contentCache.at) return loadContent();
  if (Date.now() - contentCache.at >= 15000 && !contentRefresh)
    contentRefresh = loadContent(true)
      .catch((err) => console.error("content refresh:", err.message))
      .finally(() => (contentRefresh = null));
  return contentCache.map;
};
loadContent().catch((err) => console.error("content warm-up:", err.message));

// After a write that already succeeded, a failed re-read must not take the
// request (or the whole process) down with it: keep the old copy and move on.
const refreshContent = () =>
  loadContent(true).catch((err) => {
    console.error("content refresh:", err.message);
    contentCache.at = 0;
    return contentCache.map;
  });

// Save many settings in two queries, however many there are: read the rows
// that exist, then write back the ones that differ in one go. A key with no
// row is skipped, so this can never create a setting. Returns what changed,
// for the history.
const saveValues = async (entries, max) => {
  const wanted = new Map(entries.map(([k, v]) => [k, String(v).slice(0, max)]));
  if (!wanted.size) return { updated: 0, changes: [] };
  const { data, error } = await supabase
    .from("site_content")
    .select("*")
    .in("key", [...wanted.keys()]);
  if (error) throw error;
  const differ = data.filter((row) => row.value !== wanted.get(row.key));
  if (differ.length) {
    const { error: e2 } = await supabase
      .from("site_content")
      .upsert(
        differ.map((row) => ({ ...row, value: wanted.get(row.key) })),
        { onConflict: "key" },
      );
    if (e2) throw e2;
    await loadContent(true);
  }
  return {
    updated: data.length,
    changes: differ.map((row) => ({
      key: row.key, label: row.label || row.key, from: row.value, to: wanted.get(row.key),
    })),
  };
};

// One line for the history: the switch that was flipped, or how much text.
const SWITCHES = {
  "registration.open": ["Opened registration", "Closed registration"],
  "event.postponed": ["Marked RSIC as postponed", "Put RSIC back on schedule"],
  "guides.open": ["Showed the study guides", "Hid the study guides"],
};
const recordChanges = (req, changes) => {
  if (!changes.length) return;
  const c = changes[0];
  const realm = /^realm\.([a-z]+)\.active$/.exec(c.key);
  if (changes.length === 1 && SWITCHES[c.key])
    return record(req, SWITCHES[c.key][c.to === "on" ? 0 : 1], "", changes);
  if (changes.length === 1 && realm)
    return record(req, c.to === "on" ? "Brought a realm back" : "Removed a realm",
      contentCache.map["realm." + realm[1] + ".name"] || realm[1], changes);
  record(req, "Changed site text",
    changes.slice(0, 3).map((x) => x.label).join(", ") +
      (changes.length > 3 ? " and " + (changes.length - 3) + " more" : ""), changes);
};

// Public: every editable string, so the pages can fill themselves in.
app.get("/api/content", async (_req, res) => {
  try {
    res.json({ content: withStatus(withRealmCount(await loadContentFast())) });
  } catch (err) {
    console.error("content:", err.message);
    res.status(500).json({ error: "Could not load site content." });
  }
});

// Admin: the same rows with their labels, for the editor.
app.get("/api/content/all", requireAdmin, async (_req, res) => {
  const { data, error } = await supabase
    .from("site_content")
    .select("*")
    .order("category")
    .order("position");
  if (error) return res.status(500).json({ error: error.message });
  // the Bonfire is off the site (owner, 2026-12-25); its old settings stay in
  // the database but there is nothing left for them to edit
  res.json({ content: data.filter((r) => !r.key.startsWith("bonfire.")) });
});

// Text the advanced editor picked off a page. These pieces have no data-cms of
// their own, so the key carries the page and the element's position path and the
// row has to be created the first time it is edited.
const AUTO_KEY = /^auto:(\*|\/[a-z0-9\-\/]*)::[a-z0-9>:()\-]{3,300}$/;

app.put("/api/content/auto", requireAdmin, async (req, res) => {
  const body = req.body || {};
  const key = String(body.key || "");
  const value = String(body.value == null ? "" : body.value);
  const label = String(body.label || "").slice(0, 120);
  if (key.length > 400 || !AUTO_KEY.test(key))
    return res.status(400).json({ error: "That is not a piece of text I can save." });
  if (value.length > 4000)
    return res.status(400).json({ error: "That text is too long." });

  const before = (await refreshContent())[key];
  const { error } = await supabase.from("site_content").upsert(
    {
      key,
      value,
      label: label || "Extra text",
      category: "Extra text",
      input: "textarea",
      position: 1,
    },
    { onConflict: "key" },
  );
  if (error) return res.status(500).json({ error: error.message });
  recordChanges(req, [{ key, label: label || "Extra text", from: before ?? null, to: value }]);
  await refreshContent();
  res.json({ ok: true });
});

// Putting a piece back means dropping the row, so the page shows whatever is
// written in the HTML again.
app.delete("/api/content/auto", requireAdmin, async (req, res) => {
  const key = String(req.query.key || "");
  if (key.length > 400 || !AUTO_KEY.test(key))
    return res.status(400).json({ error: "That is not a piece of text I can reset." });
  const before = (await refreshContent())[key];
  const { error } = await supabase.from("site_content").delete().eq("key", key);
  if (error) return res.status(500).json({ error: error.message });
  if (before != null)
    recordChanges(req, [{ key, label: "Extra text", from: before, to: null }]);
  await refreshContent();
  res.json({ ok: true });
});

app.patch("/api/content", requireAdmin, async (req, res) => {
  const updates = req.body && req.body.updates;
  if (!updates || typeof updates !== "object")
    return res.status(400).json({ error: "Nothing to update." });

  const entries = Object.entries(updates).slice(0, 200);
  try {
    const { updated, changes } = await saveValues(entries, 8000);
    recordChanges(req, changes);
    res.json({ ok: true, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------- history
app.get("/api/admin/activity", requireAdmin, async (_req, res) => {
  const { data, error } = await supabase
    .from("admin_activity")
    .select("*")
    .order("at", { ascending: false })
    .limit(150);
  if (error)
    return missingTable(error)
      ? res.json({ ready: false, note: NOT_READY, data: [] })
      : res.status(500).json({ error: "Could not load the history." });
  res.json({ ready: true, data });
});

// Put text back the way it was before one change. Refused if any of it has
// been changed again since, so an undo never wipes out somebody's newer edit.
app.post("/api/admin/activity/:id/undo", requireAdmin, async (req, res) => {
  if (!/^\d{1,12}$/.test(req.params.id))
    return res.status(400).json({ error: "Bad id." });
  try {
    const { data: row, error } = await supabase
      .from("admin_activity").select("*").eq("id", Number(req.params.id)).maybeSingle();
    if (error) throw error;
    const changes = (row && row.changes) || [];
    if (!changes.length)
      return res.status(404).json({ error: "There is nothing to undo there." });
    const now = await loadContent(true);
    if (changes.some((c) => (now[c.key] ?? null) !== c.to))
      return res.status(409).json({
        error: "That was changed again later. Undo the newer change first.",
      });
    const made = changes.filter((c) => c.from == null);
    const gone = changes.filter((c) => c.to == null && AUTO_KEY.test(c.key));
    const plain = changes.filter((c) => c.from != null && c.to != null);
    if (made.length) {
      const { error: e } = await supabase
        .from("site_content").delete().in("key", made.map((c) => c.key).filter((k) => AUTO_KEY.test(k)));
      if (e) throw e;
    }
    if (gone.length) {
      const { error: e } = await supabase.from("site_content").upsert(
        gone.map((c) => ({
          key: c.key, value: c.from, label: c.label, category: "Extra text", input: "textarea", position: 1,
        })),
        { onConflict: "key" },
      );
      if (e) throw e;
    }
    if (plain.length) await saveValues(plain.map((c) => [c.key, c.from]), 8000);
    await loadContent(true);
    record(req, "Undid a change", row.target || row.action,
      changes.map((c) => ({ ...c, from: c.to, to: c.from })));
    res.json({ ok: true });
  } catch (err) {
    console.error("undo:", err.message);
    res.status(500).json({ error: "Could not undo that. Try again." });
  }
});

// The files are built in the browser, so the dashboard says when it makes one.
// An export carries every student's details, which is why it is worth a line.
app.post("/api/admin/exported", requireStaff, (req, res) => {
  const kind = { pdf: "PDF", xlsx: "Excel" }[req.body && req.body.kind];
  if (!kind) return res.status(400).json({ error: "Unknown file." });
  record(req, "Exported registrations", kind);
  res.json({ ok: true });
});

// ------------------------------------------- the registration team's settings
// The only site settings /regidash may change: the fees, the registration
// messages and the registration contact. Not the open/closed switch, the realm
// and delegate limits, the email wording or any page text. registration.open
// is sent so the page can show whether registration is open, never written.
const REGI_KEYS = [
  "fee.early_bird",
  "fee.normal",
  "fee.delegation",
  "fee.security",
  "event.registration_opens",
  "registration.open_note",
  "registration.closed_note",
  "registration.realms_note",
  "contact.registration.name",
  "contact.registration.role",
  "contact.registration.phone",
];

app.get("/api/regi/content", requireStaff, async (_req, res) => {
  const { data, error } = await supabase
    .from("site_content")
    .select("*")
    .in("key", [...REGI_KEYS, "registration.open"])
    .order("category")
    .order("position");
  if (error) return res.status(500).json({ error: error.message });
  res.json({ content: data });
});

app.patch("/api/regi/content", requireStaff, async (req, res) => {
  const updates = req.body && req.body.updates;
  if (!updates || typeof updates !== "object")
    return res.status(400).json({ error: "Nothing to update." });
  const entries = Object.entries(updates);
  const refused = entries.filter(([key]) => !REGI_KEYS.includes(key));
  if (refused.length)
    return res
      .status(403)
      .json({ error: "Not allowed from this dashboard: " + refused[0][0] });
  try {
    const { updated, changes } = await saveValues(entries, 2000);
    recordChanges(req, changes);
    res.json({ ok: true, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ------------------------------------------------- the confirmation email page
// A made-up delegation, so the Email page can show what the mail looks like
// before any school has registered and without putting a real one on screen.
const SAMPLE_DELEGATION = {
  id: 0,
  reg_no: 1,
  school: "Beaconhouse School System, Johar Town Campus",
  team_name: "Team Orion",
  supervisor_name: "Mrs. Ayesha Siddiqui",
  supervisor_phone: "+92 300 1234567",
  supervisor_email: "supervisor@example.edu.pk",
  delegates: 7,
  realms: ["business", "math", "cs", "psych", "film"],
  head_delegate: {
    name: "Hamza Raza",
    email: "head@example.com",
    phone: "+92 321 7654321",
  },
  delegate_list: [
    { name: "Zara Khan" },
    { name: "Bilal Ahmed" },
    { name: "Fatima Noor" },
    { name: "Usman Tariq" },
    { name: "Mariam Javed" },
    { name: "Daniyal Shah" },
  ],
};

const EMAIL_KEYS = [
  "email.confirm.enabled",
  "email.confirm.subject",
  "email.confirm.intro",
  "email.confirm.notes",
  "email.confirm.signoff",
  "email.confirm.fields",
  "email.confirm.site_link",
  ...WORDING_KEYS,
  ...NOTE_KEYS,
];

// Details the email shows that are also on the website. They are edited on the
// Email page too, so every word of the email can be changed from one place,
// and the page says that changing them changes the site as well.
const SHARED_EMAIL_KEYS = [
  ["event.dates", "Event dates"],
  ["event.postponed_dates", "Shown instead of the dates while RSIC is marked as postponed"],
  ["event.venue", "Venue"],
  ["payment.instructions", "How to pay (the pink box)", true],
];
const EMAIL_LINKS = [
  ["event.map_url", "Google Maps link for the venue (also on the website)"],
  ["contact.email", "Contact email address (also on the website)"],
  ["email.confirm.site_link", "Website link at the bottom of the email"],
];
EMAIL_KEYS.push(...SHARED_EMAIL_KEYS.concat(EMAIL_LINKS.slice(0, 2)).map((k) => k[0]));

// The draft the page is showing, laid over the stored settings, so a preview
// reflects unsaved edits without writing them to the database first.
const draftContent = async (body) => {
  const content = { ...(await loadContent()) };
  const draft = (body && body.draft) || {};
  EMAIL_KEYS.forEach((k) => {
    if (typeof draft[k] === "string") content[k] = draft[k].slice(0, 8000);
  });
  return content;
};

app.get("/api/admin/email-config", requireAdmin, async (_req, res) => {
  try {
    const content = await loadContent();
    const stored = content["email.confirm.fields"];
    res.json({
      groups: FIELD_GROUPS,
      wording: WORDING,
      shared: SHARED_EMAIL_KEYS,
      links: EMAIL_LINKS,
      notePositions: NOTE_POSITIONS,
      noteSlots: NOTE_SLOTS,
      // null means nothing has been chosen yet, which the renderer reads as
      // everything on, so the page ticks every box to match.
      fields:
        stored == null
          ? ALL_FIELDS
          : String(stored)
              .split(",")
              .map((s) => s.trim())
              .filter((s) => ALL_FIELDS.indexOf(s) !== -1),
      values: Object.fromEntries(
        EMAIL_KEYS.map((k) => [k, content[k] == null ? "" : content[k]]),
      ),
      mailReady: mailConfigured(),
      mailUser: MAIL_REPLY_TO || MAIL_USER || "",
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/admin/email-preview", requireAdmin, async (req, res) => {
  try {
    const content = await draftContent(req.body);
    const { subject, html, text } = renderConfirmation(
      SAMPLE_DELEGATION,
      content,
    );
    res.json({ subject, html, text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// A test only ever goes to the organisers' own address, the one the mail is
// sent from. There is no field to type a recipient into, so a leaked dashboard
// password cannot turn this into a way to mail strangers.
let lastTestAt = 0;
app.post("/api/admin/email-test", requireAdmin, async (req, res) => {
  if (!mailConfigured())
    return res.status(400).json({
      error:
        "Email is not set up yet: MAIL_USER and MAIL_APP_PASSWORD are missing on the server.",
    });
  if (Date.now() - lastTestAt < 10000)
    return res.status(429).json({ error: "Just a moment, that was sent twice." });
  lastTestAt = Date.now();
  try {
    const content = await draftContent(req.body);
    const row = {
      ...SAMPLE_DELEGATION,
      head_delegate: {
        ...SAMPLE_DELEGATION.head_delegate,
        email: MAIL_REPLY_TO || MAIL_USER,
      },
      supervisor_email: "",
    };
    const result = await sendConfirmation(row, {
      ...content,
      // a test is sent even when sending is switched off, because that is the
      // setting you are most likely to be testing around
      "email.confirm.enabled": "on",
    });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------------------------------------------------------------- registration
const emailLooksReal = (e) =>
  /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(String(e || ""));

// One registration per address per 20 seconds, to catch double submits and bots.
const lastPost = new Map();

const REALM_KEYS = [
  "math","pure","bio","chem","physics","cs",
  "psych","business","film","law","robotics",
];

// ------------------------------------------------------------ realm switches
// Every realm has an on/off switch, realm.<key>.active, flipped from the
// dashboard (owner, 2026-11-09). A realm that is off disappears from the site
// and from registration, and comes back whole when it is switched on again:
// nothing is deleted, the pages just carry markers the server cuts out.
// In site order, with each realm's page and its wheel label on the About page.
const REALMS = [
  ["pure", "nexus", "Project Nexus", ["Pure", "Sciences"]],
  ["business", "gaias-exchange", "Gaia's Exchange", ["Environmental", "Business"]],
  ["math", "cartesian", "The Cartesian Realm", ["Mathematics"]],
  ["bio", "watson-street", "The Watson Street", ["Biology"]],
  ["chem", "curies-chamber", "Curie's Chamber", ["Chemistry"]],
  ["physics", "astral-axiom", "Astral Axiom", ["Physics"]],
  ["cs", "hypatias-enclave", "Hypatia's Enclave", ["Computer", "Science"]],
  ["psych", "pterions-sanctum", "Pterion's Sanctum", ["Psychology"]],
  ["film", "jokers-act", "The Joker's Act", ["Film & Drama"]],
  ["law", "athenas-bench", "Athena's Bench", ["Law &", "Sociology"]],
  ["robotics", "theseus-circuit", "Theseus' Circuit", ["Robotics"]],
];
const realmIsOn = (content, key) =>
  String((content && content["realm." + key + ".active"]) || "on")
    .trim()
    .toLowerCase() !== "off";
const activeRealms = (content) => REALMS.filter((r) => realmIsOn(content, r[0]));

const NUMBER_WORDS = [
  "no", "one", "two", "three", "four", "five", "six",
  "seven", "eight", "nine", "ten", "eleven", "twelve",
];
const countWords = (n) => {
  const word = NUMBER_WORDS[n] || String(n);
  return { lower: word, upper: word.charAt(0).toUpperCase() + word.slice(1), n: String(n) };
};

// Stored site text can say {realm_count}, {Realm_count} or {realm_number}, so a
// heading like "{Realm_count} worlds" stays right whichever realms are on.
// Stored text can also carry the same <!--realm:key--> markers as the pages,
// so a sentence naming a realm loses that realm's words while it is off.
// Event status (owner, 2026-11-13). Two switches set from the dashboard:
// event.postponed puts the postponed notice everywhere, swaps the dates for
// it, while registration keeps its own switch; guides.open hides every study guide button. Both only change
// what is served, so switching back restores the site exactly.
const isPostponed = (c) =>
  String((c && c["event.postponed"]) || "off").toLowerCase() === "on";
const guidesOpen = (c) =>
  String((c && c["guides.open"]) || "on").toLowerCase() !== "off";
const POSTPONED_DATES = "Postponed. New dates to be announced.";
const withStatus = (content) => {
  const out = { ...content };
  Object.keys(out).forEach((k) => k.startsWith("bonfire.") && delete out[k]);
  if (!guidesOpen(content))
    Object.keys(out).forEach((k) => {
      if (/^realm\.[a-z]+\.guide$/.test(k)) out[k] = "";
    });
  if (isPostponed(content)) {
    // registration keeps its own switch while postponed (owner, 2026-11-13)
    const when = String(content["event.postponed_dates"] || "").trim() || POSTPONED_DATES;
    const old = String(content["event.dates"] || "").trim();
    // a value that is only the dates (a "When" card) shows the new line
    if (old) {
      const bare = old.replace(/\s+\d{4}$/, "");
      Object.keys(out).forEach((k) => {
        const v = typeof out[k] === "string" ? out[k].trim() : "";
        if (v && (v === old || v === bare)) out[k] = when;
      });
    }
    out["event.dates"] = when;
    if (content["event.postponed_note"])
      out["registration.closed_note"] = content["event.postponed_note"];
  }
  return out;
};

const withRealmCount = (content) => {
  const on = activeRealms(content);
  const onKeys = new Set(on.map((r) => r[0]));
  const c = countWords(on.length);
  const out = {};
  Object.entries(content || {}).forEach(([k, v]) => {
    if (typeof v !== "string") return (out[k] = v);
    let s = v
      .split("{realm_count}").join(c.lower)
      .split("{Realm_count}").join(c.upper)
      .split("{realm_number}").join(c.n);
    if (s.includes("<!--realm")) {
      REALMS.forEach(([key]) => {
        const open = "<!--realm:" + key + "-->";
        const close = "<!--/realm:" + key + "-->";
        s = onKeys.has(key)
          ? s.split(open).join("").split(close).join("")
          : s.replace(new RegExp(open + "[\\s\\S]*?" + close, "g"), "");
      });
      s = s.replace(
        /<!--realm-count:(lower|upper|n)-->[^<]*<!--\/realm-count-->/g,
        (_m, kind) => (kind === "lower" ? c.lower : kind === "upper" ? c.upper : c.n),
      );
    }
    out[k] = s;
  });
  return out;
};

const escHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// The About page's wheel, drawn for however many realms are on: spokes evenly
// round a circle of 150, dots at its edge and labels 192 out, the same
// geometry the hand-placed eleven-spoke wheel used.
const wheelSvg = (realms) => {
  const n = realms.length || 1;
  const f = (v) => v.toFixed(1);
  const spokes = [];
  const marks = [];
  realms.forEach((r, i) => {
    const a = (2 * Math.PI * i) / n;
    const sx = 260 + 150 * Math.sin(a);
    const sy = 260 - 150 * Math.cos(a);
    spokes.push('<line x1="260" y1="260" x2="' + f(sx) + '" y2="' + f(sy) + '"/>');
    const lines = r[3];
    const lx = 260 + 192 * Math.sin(a);
    const ly = 260 - 192 * Math.cos(a) + 5 - (lines.length - 1) * 11.6;
    const s = Math.sin(a);
    const anchor = Math.abs(s) < 0.15 ? "middle" : s > 0 ? "start" : "end";
    marks.push(
      '<circle cx="' + f(sx) + '" cy="' + f(sy) + '" r="4" fill="var(--rsic-pink-soft)"/>',
      '<text x="' + f(lx) + '" y="' + f(ly) + '" text-anchor="' + anchor + '">' +
        lines
          .map(
            (t, j) =>
              '<tspan x="' + f(lx) + '"' + (j ? ' dy="1.45em"' : "") + ">" + escHtml(t) + "</tspan>",
          )
          .join("") +
        "</text>",
    );
  });
  return (
    '<svg viewBox="-92 -26 704 572" fill="none">\n' +
    '<circle cx="260" cy="260" r="150" stroke="var(--line)" stroke-width="1"/>\n' +
    '<g stroke="var(--line)" stroke-width="1">\n' + spokes.join("\n") + "\n</g>\n" +
    '<circle cx="260" cy="260" r="44" fill="none" stroke="var(--rsic-pink)" stroke-width="1"/>\n' +
    '<g font-family="Manrope, system-ui, sans-serif" font-size="16" font-weight="600" fill="var(--muted)">\n' +
    marks.join("\n") +
    "\n</g></svg>"
  );
};

// Cut a page down to the realms that are on. Pieces of a page that belong to
// one realm sit between <!--realm:key--> and <!--/realm:key-->; a realm count
// sits between <!--realm-count:lower|upper|n--> and <!--/realm-count-->; the
// wheel between <!--realm-wheel--> and <!--/realm-wheel-->. A realm page's
// "Previous realm" and "Next realm" step over any realm that is off.
// Words that depend on a switch sit between markers too, so a date written
// into a sentence or a meta tag cannot outlive a postponement:
// <!--on-schedule--> shows while the event is on, <!--postponed--> while it is
// postponed and <!--reg-open--> while registration is open.
const filterStatus = (html, content) => {
  const late = isPostponed(content);
  const shown = {
    "on-schedule": !late,
    postponed: late,
    "reg-open": String((content && content["registration.open"]) || "off").toLowerCase() === "on",
  };
  // the dates written into the pages, for anyone reading without the script
  if (late) {
    const served = withStatus(content);
    html = html.replace(
      /(data-cms="(event\.dates)"[^>]*>)[^<]*/g,
      (_m, tag, key) => tag + escHtml(served[key]),
    );
    // the notice is sent with the page, because adding it from the script
    // pushed everything down after the page had already been drawn
    const note = escHtml(
      content["event.postponed_note"] ||
        "*RSIC 2026 has been postponed.* New dates will be announced here.",
    ).replace(/\*([^*]+)\*/g, "<em>$1</em>");
    html = html.replace(
      /(<header class="site-head">[\s\S]*?<\/header>)/,
      (_m, head) =>
        head + '\n<div class="postponed-bar" role="status"><p class="wrap">' + note + "</p></div>",
    );
  }
  return Object.entries(shown).reduce((out, [name, show]) => {
    const open = "<!--" + name + "-->";
    const close = "<!--/" + name + "-->";
    return show
      ? out.split(open).join("").split(close).join("")
      : out.replace(new RegExp(open + "[\\s\\S]*?" + close, "g"), "");
  }, html);
};
const filterRealms = (html, content, pageKey) => {
  const on = activeRealms(content);
  const onKeys = new Set(on.map((r) => r[0]));
  let out = filterStatus(html, content);
  REALMS.forEach(([key]) => {
    const open = "<!--realm:" + key + "-->";
    const close = "<!--/realm:" + key + "-->";
    if (onKeys.has(key)) out = out.split(open).join("").split(close).join("");
    else
      out = out.replace(
        // a whole line goes with its line break; a piece inside a sentence
        // leaves the spaces around it alone
        new RegExp(open + "[\\s\\S]*?" + close + "(?:[ \\t]*\\r?\\n)?", "g"),
        "",
      );
  });
  const c = countWords(on.length);
  out = out.replace(
    /<!--realm-count:(lower|upper|n)-->[^<]*<!--\/realm-count-->/g,
    (_m, kind) => (kind === "lower" ? c.lower : kind === "upper" ? c.upper : c.n),
  );
  out = out.replace(/<!--realm-wheel-->[\s\S]*?<!--\/realm-wheel-->/, () =>
    on.length ? wheelSvg(on) : "",
  );
  if (pageKey && on.length) {
    const i = on.findIndex((r) => r[0] === pageKey);
    if (i !== -1) {
      const near = { prev: on[(i - 1 + on.length) % on.length], next: on[(i + 1) % on.length] };
      out = out.replace(
        /<a class="(prev|next)" href="\/realms\/([a-z-]+)">[\s\S]*?<\/a>/g,
        (whole, dir, slug) => {
          const target = REALMS.find((r) => r[1] === slug);
          if (target && onKeys.has(target[0])) return whole;
          const r = near[dir];
          const name = (content && content["realm." + r[0] + ".name"]) || r[2];
          return (
            '<a class="' + dir + '" href="/realms/' + r[1] + '"><small>' +
            (dir === "prev" ? "Previous realm" : "Next realm") +
            '</small><strong data-cms="realm.' + r[0] + '.name">' + escHtml(name) + "</strong></a>"
          );
        },
      );
    }
  }
  return out;
};

// Five registrations per address per hour, counting only ones that went
// through. Refused attempts used to count too, so a school fixing a mistake,
// or a whole school on one Wi-Fi, could lock itself out for an hour. Attempts
// of any kind are capped far higher, which still stops a script.
const postTries = new Map(); // registrations saved
const attemptTries = new Map(); // every post
const windowed = (map, ip, add) => {
  const now = Date.now();
  let entry = map.get(ip);
  if (!entry || entry.until < now) {
    entry = { count: 0, until: now + 36e5 };
    map.set(ip, entry);
  }
  if (add) entry.count += 1;
  return entry.count;
};

// The form asks for agreement to the privacy policy and terms, and for permission to share the delegates' details, most
// of whom are minors. The server refuses the form without it and stores
// when it was given and to which version of the pages. Change the version
// whenever the wording of /privacy, /terms or /refunds changes.
const CONSENT_VERSION = "2026-12-25";
const hasConsent = (c, ...names) => !!c && names.every((n) => c[n] === true);
// If the consent columns have not been added yet the entry is still saved,
// with a line in the log, rather than losing a school's registration.
const insertWithConsent = async (run, row) => {
  const consent = { consent_at: new Date().toISOString(), consent_version: CONSENT_VERSION };
  const first = await run({ ...row, ...consent });
  if (!first.error || !/consent_(at|version)/.test(first.error.message || "")) return first;
  console.error("consent columns are missing, run tools/2026-12-25-consent.sql");
  return run(row);
};

// A refused registration is saved with its reason, so a school that tries,
// gives up and goes quiet still reaches the organisers (owner, 2026-11-01).
// Both dashboards list these. It never holds up the response, and a post with
// nothing to contact anyone by (a bot, an empty probe) is only logged.
const recordAttempt = (body, reason) => {
  let b = body || {};
  if (typeof b.payload === "string") {
    try {
      b = { ...b, ...JSON.parse(b.payload) };
    } catch (e) {}
  }
  const t = (v, n) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
  const head = b.headDelegate || {};
  const row = {
    school: t(b.school, 160),
    team_name: t(b.teamName, 120),
    supervisor_name: t(b.supervisorName, 120),
    supervisor_email: t(b.supervisorEmail || b.contactEmail, 160),
    supervisor_phone: t(b.supervisorPhone || b.phone, 40),
    head_name: t(head.name, 120),
    head_phone: t(head.phone, 40),
    delegates: Number.isFinite(parseInt(b.delegates, 10)) ? parseInt(b.delegates, 10) : null,
    reason: t(reason, 300) || "Unknown",
  };
  console.warn("registration refused:", row.reason);
  // nobody's details are kept without their agreement
  if (!hasConsent(b.consent, "permission", "terms")) return;
  if (!row.school && !row.supervisor_email && !row.supervisor_phone && !row.head_phone) return;
  supabase
    .from("registration_attempts")
    .insert([row])
    .then(({ error }) => {
      if (error) console.error("attempt:", error.message);
    });
};

// These maps held one entry per address for the life of the process. Sweep
// the expired ones so a long-running server does not creep upwards.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of postTries) if (v.until < now) postTries.delete(k);
  for (const [k, v] of attemptTries) if (v.until < now) attemptTries.delete(k);
}, 6e5).unref();

// Delete a delegation's photos. Used when a registration is deleted and when
// one fails part way, so no student's picture is left with no row behind it.
const removeFolder = async (folder) => {
  if (!folder || !/^[0-9a-f-]{36}$/.test(folder)) return;
  try {
    const bucket = supabase.storage.from("registration-files");
    const { data: files } = await bucket.list(folder);
    if (files && files.length)
      await bucket.remove(files.map((f) => folder + "/" + f.name));
  } catch (e) {
    console.error("clearing photos:", e.message);
  }
};

app.post("/api/register", upload.any(), async (req, res) => {
  // every refusal below goes out through res.json, so this is the one place
  // that sees them all and records the attempt
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400) recordAttempt(req.body, body && body.error);
    return send(body);
  };
  try {
    // the form sends everything else as one JSON field alongside the files
    if (typeof req.body.payload === "string") {
      try {
        req.body = { ...req.body, ...JSON.parse(req.body.payload) };
      } catch (e) {
        return res.status(400).json({ error: "Could not read the form." });
      }
    }
    const byField = new Map((req.files || []).map((f) => [f.fieldname, f]));
    const needFile = (field, label, types) => {
      const f = byField.get(field);
      if (!f) throw new Error(label + " is required.");
      if (!types.includes(f.mimetype))
        throw new Error(
          label + " must be " + (types === PHOTO_TYPES ? "a JPG, PNG or WebP image" : "a PDF or image") + ".",
        );
      return f;
    };
    const content = await loadContent();
    if ((content["registration.open"] || "off").toLowerCase() !== "on") {
      return res.status(403).json({
        error:
          content["registration.closed_note"] ||
          "Registration is not open yet.",
      });
    }

    const now = Date.now();
    if (now - (lastPost.get(req.ip) || 0) < 20000)
      return res
        .status(429)
        .json({ error: "Just a moment, that was sent twice." });
    // A delegation registers once. Without a ceiling, one script could fill
    // the table and push tens of megabytes of photos into storage.
    if (windowed(attemptTries, req.ip, true) > 30 || windowed(postTries, req.ip, false) >= 5)
      return res.status(429).json({
        error: "That is a lot of registrations from one place. Try again later.",
      });

    if (!hasConsent(req.body.consent, "permission", "terms"))
      return res.status(400).json({
        error:
          "Please tick both boxes above the button to agree before sending. If you can't see them, refresh the page.",
      });

    // The same limits the form uses, read from the admin's settings so the two
    // can never drift apart.
    const num = (key, fallback) => {
      const n = parseInt(content[key], 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const realmsMin = num("registration.realms_min", 5);
    const realmsMax = num("registration.realms_max", 7);
    const delegatesMin = num("registration.delegates_min", 5);
    const delegatesMax = num("registration.delegates_max", 7);
    const compulsory = String(content["registration.compulsory"] || "pure,business")
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);

    const { school, contactName, contactEmail, phone, delegates } =
      req.body || {};

    // the supervisor's email replaced the old "contact email" field
    const primaryEmail = contactEmail || (req.body && req.body.supervisorEmail);
    if (!school || !primaryEmail)
      return res
        .status(400)
        .json({ error: "School name and supervisor email are required." });
    if (!emailLooksReal(primaryEmail))
      return res.status(400).json({ error: "That email doesn't look right." });

    const headcount = parseInt(delegates, 10);
    if (
      !Number.isFinite(headcount) ||
      headcount < delegatesMin ||
      headcount > delegatesMax
    )
      return res.status(400).json({
        error:
          "A delegation is " + delegatesMin + " to " + delegatesMax + " delegates.",
      });

    // one entry per delegate: name, age and class, checked here as well as in
    // the browser, because a form can be bypassed
    // the head delegate is one of the headcount and is collected separately,
    // so the list covers the others
    const others = headcount - 1;
    const people = Array.isArray(req.body.people) ? req.body.people : [];
    if (people.length !== others)
      return res.status(400).json({
        error:
          "Give details for the other " + others + " delegates, besides the head delegate.",
      });

    const delegateList = [];
    for (const person of people) {
      const name = String((person && person.name) || "").trim().slice(0, 120);
      if (!name)
        return res.status(400).json({ error: "Every delegate needs a name." });
      const pEmail = String((person && person.email) || "").trim().slice(0, 160);
      const pPhone = String((person && person.phone) || "").trim().slice(0, 40);
      if (!pEmail || !emailLooksReal(pEmail))
        return res
          .status(400)
          .json({ error: "Every delegate needs a real email address." });
      if (!pPhone)
        return res
          .status(400)
          .json({ error: "Every delegate needs a phone number." });
      const pCnic = String((person && person.cnic) || "").trim().slice(0, 30);
      if (!pCnic)
        return res.status(400).json({
          error: "Every delegate needs a CNIC, their own or a parent's.",
        });
      const pParent = String((person && person.parentCnic) || "").trim().slice(0, 30);
      if (!pParent)
        return res.status(400).json({
          error: "Every delegate needs a parent CNIC as well as their own.",
        });
      delegateList.push({
        name, email: pEmail, phone: pPhone, cnic: pCnic, parentCnic: pParent,
      });
    }

    // Unknown keys are dropped and duplicates collapsed. The compulsory realms
    // are added for every delegation whatever was sent, and the limits are
    // totals that count them, so the extras are what the school chose.
    // A realm switched off in the dashboard cannot be entered, even by a form
    // that still shows it.
    const open = new Set(activeRealms(content).map((r) => r[0]));
    const picked = Array.isArray(req.body.realms) ? req.body.realms : [];
    const clean = [
      ...new Set(picked.filter((k) => REALM_KEYS.includes(k) && open.has(k))),
    ];
    const core = compulsory.filter((k) => REALM_KEYS.includes(k) && open.has(k));
    const extras = clean.filter((k) => !compulsory.includes(k));
    const label = (k) => content["realm." + k + ".name"] || k;

    const realms = [...core, ...extras];
    if (realms.length < realmsMin || realms.length > realmsMax)
      return res.status(400).json({
        error:
          "Choose " + (realmsMin - core.length) + " to " +
          (realmsMax - core.length) + " more realms on top of " +
          core.map(label).join(" and ") + ".",
      });

    const clip = (v, n) => (v == null ? null : String(v).trim().slice(0, n));

    // supervisor, team name and head delegate
    const b = req.body || {};
    const head = b.headDelegate || {};
    for (const [v, label] of [
      [b.schoolEmail, "The school email"],
      [b.supervisorName, "The supervisor's name"],
      [b.supervisorPhone, "The supervisor's number"],
      [b.supervisorEmail, "The supervisor's email"],
      [b.teamName, "The team name"],
      [head.name, "The head delegate's name"],
      [head.email, "The head delegate's email"],
      [head.phone, "The head delegate's number"],
      [head.cnic, "The head delegate's student CNIC"],
      [head.parentCnic, "The head delegate's parent CNIC"],
    ])
      if (!String(v || "").trim())
        return res.status(400).json({ error: label + " is required." });

    for (const [v, label] of [
      [b.schoolEmail, "school email"],
      [b.supervisorEmail, "supervisor email"],
      [head.email, "head delegate email"],
    ])
      if (!emailLooksReal(v))
        return res.status(400).json({ error: "That " + label + " doesn't look right." });

    // files: the two documents, the head delegate's photo and one per delegate
    let folder, headPhoto;
    try {
      folder = crypto.randomUUID();
      const hPhoto = needFile("photoHead", "The head delegate's photo", PHOTO_TYPES);
      for (let i = 0; i < others; i++)
        needFile("photo" + i, "A photo for delegate " + (i + 2), PHOTO_TYPES);

      // all together, so seven photos take about as long as one; every upload
      // is waited for, so a failure can clear up what the others stored
      const jobs = [
        ["head-photo." + EXT[hPhoto.mimetype], hPhoto],
        ...Array.from({ length: others }, (_, i) => {
          const f = byField.get("photo" + i);
          return ["delegate-" + (i + 2) + "." + EXT[f.mimetype], f];
        }),
      ];
      const done = await Promise.allSettled(
        jobs.map(([name, f]) => putFile("registration-files", folder + "/" + name, f)),
      );
      const failed = done.find((d) => d.status === "rejected");
      if (failed) throw failed.reason;
      headPhoto = done[0].value;
      done.slice(1).forEach((d, i) => (delegateList[i].photo = d.value));
    } catch (e) {
      await removeFolder(folder);
      return res.status(400).json({ error: e.message });
    }

    const payload = {
      route: "school",
      school: clip(school, 160),
      school_email: clip(b.schoolEmail, 160),
      team_name: clip(b.teamName, 120),
      supervisor_name: clip(b.supervisorName, 120),
      supervisor_phone: clip(b.supervisorPhone, 40),
      supervisor_email: clip(b.supervisorEmail, 160),
      head_delegate: {
        name: clip(head.name, 120),
        email: clip(head.email, 160),
        phone: clip(head.phone, 40),
        cnic: clip(head.cnic, 30),
        parentCnic: clip(head.parentCnic, 30),
        photo: headPhoto,
      },
      files_folder: folder,
      contact_name: clip(contactName || b.supervisorName, 120),
      contact_email: clip(contactEmail || b.supervisorEmail, 160),
      phone: clip(phone || b.supervisorPhone, 40),
      delegates: headcount,
      delegate_list: delegateList,
      realms,
      realm: null,
      name: null,
      email: null,
      status: "Pending",
    };

    const { error } = await insertWithConsent(
      (row) => supabase.from("registrations").insert([row]),
      payload,
    );
    if (error) {
      await removeFolder(folder);
      console.error("insert:", error.message);
      return res
        .status(500)
        .json({ error: "Could not save your registration." });
    }

    lastPost.set(req.ip, now);
    windowed(postTries, req.ip, true);
    res.json({
      message: content["registration.thanks"] || "Registration received.",
    });
  } catch (err) {
    // things the person can actually fix say so; anything else stays vague
    if (err.userFacing) return res.status(400).json({ error: err.message });
    console.error("register:", err.message);
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
});

// ---------------------------------------------------------------- admin data
// Registrations the server refused, newest first, for both dashboards to
// follow up. Dismissing one deletes it once someone has been in touch.
app.get("/api/registration-attempts", requireStaff, async (_req, res) => {
  const { data, error } = await supabase
    .from("registration_attempts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ data });
});

app.delete("/api/registration-attempts/:id", requireStaff, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Bad id." });
  const { error } = await supabase.from("registration_attempts").delete().eq("id", id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

app.get("/api/registrations", requireStaff, async (_req, res) => {
  const { data, error } = await supabase
    .from("registrations")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true, data });
});

const regLabel = (r) =>
  r ? String(r.reg_no || r.id).padStart(3, "0") + " " + (r.school || r.name || "") : "";

app.patch("/api/registrations/:id", requireStaff, async (req, res) => {
  const status = req.body && req.body.status;
  const payment = req.body && req.body.payment;
  const resend = Boolean(req.body && req.body.resend);

  // Payment is tracked on its own (owner, 2026-10-22): a registration is
  // confirmed and emailed first, and marked paid later when the money arrives.
  // Both dashboards can do this.
  if (payment !== undefined) {
    if (!["Pending", "Received"].includes(payment))
      return res
        .status(400)
        .json({ error: "Payment must be Pending or Received." });
    const { data: updated, error } = await supabase
      .from("registrations")
      .update({
        payment_status: payment,
        payment_received_at: payment === "Received" ? new Date().toISOString() : null,
      })
      .eq("id", req.params.id)
      .select("id,reg_no,school,payment_received_at");
    if (error) return res.status(500).json({ error: error.message });
    if (!updated || !updated.length)
      return res.status(404).json({ error: "No such registration." });
    record(req, payment === "Received" ? "Marked as paid" : "Set payment back to pending", regLabel(updated[0]));
    return res.json({
      ok: true,
      row: { payment_status: payment, payment_received_at: updated[0].payment_received_at },
    });
  }

  if (!["Pending", "Confirmed"].includes(status))
    return res
      .status(400)
      .json({ error: "Status must be Pending or Confirmed." });

  // Read the row before changing it. The confirmation needs the school, the
  // realms and both addresses, and the old status is what decides whether this
  // is a real approval or a second click on something already approved.
  const { data: row, error: readError } = await supabase
    .from("registrations")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();
  if (readError) return res.status(500).json({ error: readError.message });
  if (!row) return res.status(404).json({ error: "No such registration." });

  const wasConfirmed = row.status === "Confirmed";

  let content = {};
  try {
    content = await loadContent();
  } catch (_e) {
    // The template falls back to the wording built into mail.js, so an
    // unreachable site_content still gets a correct confirmation out.
  }

  // The first confirmation fixes the price tier and the amount on the row, so
  // the bill a school was sent never changes under it, on a resend or after a
  // fee is edited.
  const update = { status };
  if (status === "Confirmed" && !wasConfirmed) {
    const price = priceFor({ ...row, amount_due: null, fee_tier: null }, content);
    update.confirmed_at = new Date().toISOString();
    update.fee_tier = price.tier;
    update.amount_due = price.amount;
  }

  const { error } = await supabase
    .from("registrations")
    .update(update)
    .eq("id", req.params.id);
  if (error) return res.status(500).json({ error: error.message });

  // Confirming mails the head delegate and the supervisor. Confirming something
  // already confirmed sends nothing, so a second click cannot mail a school
  // twice; Resend asks for it deliberately.
  let mail = null;
  if (status === "Confirmed" && (!wasConfirmed || resend)) {
    mail = await sendConfirmation({ ...row, ...update }, content);
    if (!mail.ok)
      console.error(
        "Confirmation email failed for registration " +
          (row.reg_no || row.id) +
          ": " +
          mail.error,
      );
  }

  // The approval itself has already been saved. A mail server having a moment
  // is reported back for the dashboard to show, never a reason to fail it.
  if (status !== (row.status || "Pending") || resend)
    record(req, resend && wasConfirmed ? "Sent the email again"
      : status === "Confirmed" ? "Confirmed" : "Set back to pending", regLabel(row));
  res.json({ ok: true, mail, row: update });
});

app.delete("/api/registrations/:id", requireAdmin, async (req, res) => {
  // Take the delegation's photos with it. These are students' pictures, so
  // leaving them in the bucket after the row is gone keeps personal data
  // around with nothing pointing at it.
  const { data: row } = await supabase
    .from("registrations")
    .select("id,reg_no,school,name,files_folder")
    .eq("id", req.params.id)
    .maybeSingle();

  const { error } = await supabase
    .from("registrations")
    .delete()
    .eq("id", req.params.id);
  if (error) return res.status(500).json({ error: error.message });

  await removeFolder(row && row.files_folder);
  record(req, "Deleted a registration", regLabel(row));

  res.json({ ok: true });
});

// ---------------------------------------------------------------- files
// Registration files are in a PRIVATE bucket. There is no public URL for
// them. An admin gets a link that works for 60 seconds and nobody else can
// reach them at all.
app.get("/api/admin/file", requireStaff, async (req, res) => {
  const path = String(req.query.path || "");
  // only ever inside the bucket, never a traversal or an absolute path
  if (!/^[0-9a-f-]{36}\/[a-z0-9-]+\.(jpg|png|webp|pdf)$/i.test(path))
    return res.status(400).json({ error: "Bad path." });
  const { data, error } = await supabase.storage
    .from("registration-files")
    .createSignedUrl(path, 60);
  if (error || !data)
    return res.status(404).json({ error: "File not found." });
  res.redirect(data.signedUrl);
});

// Study guides are meant to be downloaded by delegates, so they sit in a
// public bucket. The admin uploads one per realm and the realm page shows a
// download button once the key has a value.
app.post("/api/admin/guide", requireAdmin, uploadGuide.single("guide"), async (req, res) => {
  const realm = String(req.body.realm || "");
  if (!REALM_KEYS.includes(realm))
    return res.status(400).json({ error: "Unknown realm." });
  if (!req.file) return res.status(400).json({ error: "No file." });
  if (req.file.mimetype !== "application/pdf")
    return res.status(400).json({ error: "The study guide must be a PDF." });
  if (!looksLike(req.file.buffer, req.file.mimetype))
    return res.status(400).json({ error: "That file is not really a PDF." });

  const path = realm + ".pdf";
  const { error } = await supabase.storage
    .from("study-guides")
    .upload(path, req.file.buffer, { contentType: "application/pdf", upsert: true });
  if (error) return res.status(500).json({ error: error.message });

  const { data } = supabase.storage.from("study-guides").getPublicUrl(path);
  const url = data.publicUrl + "?v=" + Date.now();
  const { error: e2 } = await supabase
    .from("site_content")
    .upsert(
      {
        key: "realm." + realm + ".guide",
        value: url,
        label: "Study guide (PDF)",
        category: "Study guides",
        input: "text",
        position: 1,
      },
      { onConflict: "key" },
    );
  if (e2) return res.status(500).json({ error: e2.message });
  await refreshContent();
  record(req, "Uploaded a study guide", contentCache.map["realm." + realm + ".name"] || realm);
  res.json({ ok: true, url });
});

// A realm's logo. Public, and it replaces the drawn glyph everywhere.
app.post("/api/admin/logo", requireAdmin, upload.single("logo"), async (req, res) => {
  const realm = String(req.body.realm || "");
  if (!REALM_KEYS.includes(realm))
    return res.status(400).json({ error: "Unknown realm." });
  if (!req.file) return res.status(400).json({ error: "No file." });
  if (
    !["image/png", "image/webp"].includes(req.file.mimetype) ||
    !looksLike(req.file.buffer, req.file.mimetype)
  )
    return res.status(400).json({ error: "The logo must be a PNG or WebP." });

  const path = "logos/" + realm + "." + EXT[req.file.mimetype];
  const { error } = await supabase.storage
    .from("realm-logos")
    .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: true });
  if (error) return res.status(500).json({ error: error.message });

  const { data } = supabase.storage.from("realm-logos").getPublicUrl(path);
  const url = data.publicUrl + "?v=" + Date.now();
  const { error: e2 } = await supabase.from("site_content").upsert(
    {
      key: "realm." + realm + ".logo",
      value: url,
      label: "Realm logo",
      category: "Realm logos",
      input: "text",
      position: 1,
    },
    { onConflict: "key" },
  );
  if (e2) return res.status(500).json({ error: e2.message });
  await refreshContent();
  record(req, "Uploaded a logo", contentCache.map["realm." + realm + ".name"] || realm);
  res.json({ ok: true, url });
});

app.delete("/api/admin/logo", requireAdmin, async (req, res) => {
  const realm = String(req.query.realm || "");
  if (!REALM_KEYS.includes(realm))
    return res.status(400).json({ error: "Unknown realm." });
  await supabase.storage
    .from("realm-logos")
    .remove(["logos/" + realm + ".png", "logos/" + realm + ".webp"]);
  await supabase
    .from("site_content")
    .update({ value: "" })
    .eq("key", "realm." + realm + ".logo");
  await refreshContent();
  record(req, "Removed a logo", contentCache.map["realm." + realm + ".name"] || realm);
  res.json({ ok: true });
});

// The three blank forms schools download. Public, like the study guides.
const FORM_KEYS = {
  waiver: "docs.waiver",
  head_form: "docs.head_form",
  delegate_form: "docs.delegate_form",
};
const FORM_NAMES = {
  waiver: "Waiver of liability",
  head_form: "Head delegate form",
  delegate_form: "Delegate form",
};

app.post("/api/admin/document", requireAdmin, upload.single("doc"), async (req, res) => {
  const which = String(req.body.which || "");
  if (!FORM_KEYS[which])
    return res.status(400).json({ error: "Unknown form." });
  if (!req.file) return res.status(400).json({ error: "No file." });
  if (req.file.mimetype !== "application/pdf")
    return res.status(400).json({ error: "The form must be a PDF." });
  if (!looksLike(req.file.buffer, req.file.mimetype))
    return res.status(400).json({ error: "That file is not really a PDF." });

  const path = which + ".pdf";
  const { error } = await supabase.storage
    .from("event-forms")
    .upload(path, req.file.buffer, { contentType: "application/pdf", upsert: true });
  if (error) return res.status(500).json({ error: error.message });

  const { data } = supabase.storage.from("event-forms").getPublicUrl(path);
  const url = data.publicUrl + "?v=" + Date.now();
  const { error: e2 } = await supabase
    .from("site_content")
    .update({ value: url })
    .eq("key", FORM_KEYS[which]);
  if (e2) return res.status(500).json({ error: e2.message });
  await refreshContent();
  record(req, "Uploaded a form", FORM_NAMES[which]);
  res.json({ ok: true, url });
});

app.delete("/api/admin/document", requireAdmin, async (req, res) => {
  const which = String(req.query.which || "");
  if (!FORM_KEYS[which]) return res.status(400).json({ error: "Unknown form." });
  await supabase.storage.from("event-forms").remove([which + ".pdf"]);
  await supabase.from("site_content").update({ value: "" }).eq("key", FORM_KEYS[which]);
  await refreshContent();
  record(req, "Removed a form", FORM_NAMES[which]);
  res.json({ ok: true });
});

app.delete("/api/admin/guide", requireAdmin, async (req, res) => {
  const realm = String(req.query.realm || "");
  if (!REALM_KEYS.includes(realm))
    return res.status(400).json({ error: "Unknown realm." });
  await supabase.storage.from("study-guides").remove([realm + ".pdf"]);
  await supabase
    .from("site_content")
    .update({ value: "" })
    .eq("key", "realm." + realm + ".guide");
  await refreshContent();
  record(req, "Removed a study guide", contentCache.map["realm." + realm + ".name"] || realm);
  res.json({ ok: true });
});

// multer's own errors are not friendly, so translate the ones people hit
app.use((err, req, res, next) => {
  if (err && err.name === "MulterError") {
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? req.path === "/api/admin/guide"
          ? "That study guide is too big. It must be 20 MB or less."
          : "That file is too big. Each file must be 5 MB or less."
        : "There was a problem with the files you attached.";
    // multer stops before the route runs, so record the attempt here
    if (req.path === "/api/register") recordAttempt(req.body, msg);
    return res.status(400).json({ error: msg });
  }
  return next(err);
});

// mail says whether confirmation emails are set up, which is the one thing
// worth being able to check without the admin password. The host's Node
// version was reported here while that was in question and is Node 22.
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, mail: mailConfigured() }),
);

// ---------------------------------------------------------------- the website
// The site and the API share one origin, so the pages call /api/... with no
// base URL and there is no CORS to configure. Only public/ is ever served:
// the backend source and node_modules sit outside it and cannot be requested.
const SITE_DIR = path.join(__dirname, "..", "public");

// The dashboards may only run their own scripts and the three export
// libraries, by exact address, and no other site may show them in a frame.
const EXPORT_LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.4/jspdf.plugin.autotable.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
].join(" ");
const FILES_AT = new URL(SUPABASE_URL).origin;
const DASHBOARD_CSP = [
  "default-src 'self'",
  "script-src 'self' " + EXPORT_LIBS,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: " + FILES_AT,
  "connect-src 'self' " + FILES_AT,
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const sendPage = (res, file) => {
  if (/^(admin|advanced|admin-email)\.html$/.test(file)) {
    res.setHeader("Content-Security-Policy", DASHBOARD_CSP);
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  // the dashboard is never worth caching; the public pages revalidate
  res.setHeader(
    "Cache-Control",
    /^(admin|advanced|admin-email)\.html$/.test(file)
      ? "no-store"
      : "public, max-age=0, must-revalidate",
  );
  res.sendFile(path.join(SITE_DIR, file));
};

// The dashboard answers at /admindashboard and nowhere else. Nothing on the
// site links to it; you reach it by typing the address.
app.get("/admindashboard", (_req, res) => sendPage(res, "admin.html"));
app.get("/admindashboard/advanced", (_req, res) =>
  sendPage(res, "advanced.html"),
);
app.get("/admindashboard/email", (_req, res) =>
  sendPage(res, "admin-email.html"),
);
// The registration team's dashboard: the same page as the owner's, run in a
// narrower mode. What it may do is decided by the server, not by the page.
app.get(["/regidash", "/regidash/"], (_req, res) =>
  sendPage(res, "admin.html"),
);
app.get(["/advanced", "/advanced.html"], (_req, res) =>
  res.redirect(301, "/admindashboard/advanced"),
);
app.get(["/admin-email", "/admin-email.html"], (_req, res) =>
  res.redirect(301, "/admindashboard/email"),
);
app.get(["/admin", "/admin.html", "/admindashboard.html"], (_req, res) =>
  res.redirect(301, "/admindashboard"),
);

// Public pages go through the realm switches (see filterRealms): each is read
// once, cut down to the realms that are on and sent from here, even when every
// realm is on, so a marker inside a meta tag never reaches a visitor. A
// switched-off realm's own page sends visitors to /realms.
const pageCache = new Map();
const readPage = async (file) => {
  if (!pageCache.has(file))
    pageCache.set(file, await require("fs").promises.readFile(file, "utf8"));
  return pageCache.get(file);
};
app.use(async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const p = req.path;
  let rel = null;
  if (p === "/") rel = "index.html";
  else if (p === "/sitemap.xml" || p === "/llms.txt") rel = p.slice(1);
  else if (/^\/[a-z0-9-]+(\/[a-z0-9-]+)?\/?$/.test(p))
    rel = p.replace(/^\/|\/$/g, "") + ".html";
  if (!rel) return next();
  // Hostinger sends anything it finds in public/ itself, before this runs, so
  // these two live outside it or the switched-off realms would stay listed.
  const dir = rel.endsWith(".html") ? SITE_DIR : path.join(__dirname, "pages");
  const file = path.join(dir, rel);
  if (!file.startsWith(dir + path.sep)) return next();
  try {
    const content = await loadContentFast();
    const slug = (rel.match(/^realms\/([a-z-]+)\.html$/) || [])[1];
    const realm = slug && REALMS.find((r) => r[1] === slug);
    if (realm && !realmIsOn(content, realm[0])) return res.redirect(302, "/realms");
    // the dashboards keep their own routes and are never cut down
    if (/^(admin|advanced|admin-email)\.html$/.test(rel)) return next();
    let body;
    try {
      body = await readPage(file);
    } catch {
      return next();
    }
    res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
    res.type(rel.endsWith(".xml") ? "application/xml" : rel.endsWith(".txt") ? "text/plain" : "html");
    res.send(filterRealms(body, content, realm && realm[0]));
  } catch (e) {
    next();
  }
});

// realms.html and the realms/ folder share a name, so serve the page directly
// before express.static looks for a directory index that does not exist.
app.get(["/realms", "/realms/"], (_req, res) => sendPage(res, "realms.html"));
app.get(["/team", "/team/"], (_req, res) => sendPage(res, "team.html"));

// Browsers and crawlers ask for /favicon.ico whatever the page links, so
// point them at the head icon instead of logging a 404 on every visit.
app.get(["/bonfire", "/bonfire.html"], (_req, res) => res.redirect(302, "/"));
app.get("/favicon.ico", (_req, res) =>
  res.redirect(301, "/assets/icon-48.png"),
);

// One address per page: /about, never /about.html.
app.get(/^\/(.+)\.html$/, (req, res) => {
  const clean = "/" + req.params[0];
  // "//evil.example/x.html" would otherwise redirect off the site entirely,
  // because a browser reads a leading // as "any host". Same for /\\.
  if (/^[/\\]{2}/.test(clean)) return res.redirect(301, "/");
  res.redirect(301, clean === "/index" ? "/" : clean);
});

app.use(
  express.static(SITE_DIR, {
    extensions: ["html"],
    index: "index.html",
    dotfiles: "ignore",
    setHeaders: (res, filePath) => {
      // Pictures and icons do not change without changing their name.
      const web = filePath.split(path.sep).join("/");
      if (web.includes("/assets/"))
        return res.setHeader(
          "Cache-Control",
          "public, max-age=31536000, immutable",
        );
      // The service worker must always be checked, or a fix to it could not
      // reach anyone whose browser was holding the old copy.
      if (web.endsWith("/sw.js"))
        return res.setHeader("Cache-Control", "no-cache, no-store");
      // The stylesheet and the script were being fetched again on every one
      // of the 29 pages. Five minutes saves that without making a deploy take
      // long to reach anyone.
      if (/\.(css|js)$/.test(filePath))
        return res.setHeader("Cache-Control", "public, max-age=300");
      // Pages always get checked, so dashboard edits show up straight away.
      res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
    },
  }),
);

app.use(async (req, res) => {
  if (req.path.startsWith("/api/"))
    return res.status(404).json({ error: "Not found" });
  try {
    const body = await readPage(path.join(SITE_DIR, "404.html"));
    res.status(404).type("html").send(filterRealms(body, await loadContentFast()));
  } catch {
    res.status(404).type("text/plain").send("Page not found");
  }
});

// Last resort. NODE_ENV is not set on the host, so Express's own handler
// would put a stack trace in front of a visitor. This one never does.
app.use((err, req, res, _next) => {
  // A malformed or oversized body is the client's mistake, not ours:
  // body-parser marks those 400 or 413, so answer with that and skip the log.
  const status = err && (err.status || err.statusCode);
  if (status >= 400 && status < 500 && !res.headersSent)
    return res
      .status(status)
      .json({ error: status === 413 ? "That was too large." : "Bad request." });
  console.error("unhandled:", (err && err.stack) || err);
  if (res.headersSent) return;
  if (req.path.startsWith("/api/"))
    return res.status(500).json({ error: "Something went wrong." });
  res.status(500).sendFile(path.join(SITE_DIR, "500.html"), (e) => {
    if (e) res.status(500).type("text/plain").send("Something went wrong.");
  });
});

// One failed database call in a dashboard route used to be able to stop the
// website itself, because both run in this process. Log it and carry on.
process.on("unhandledRejection", (err) =>
  console.error("unhandled rejection:", (err && err.stack) || err),
);

app.listen(PORT, () => console.log("RSIC backend running on port " + PORT));
