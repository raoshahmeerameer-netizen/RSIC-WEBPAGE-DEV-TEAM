// Who may use the dashboards, and the record of what they did.
//
// Sign-in lives in an HttpOnly cookie, so no script on any page can read it.
// Every request that changes something must also carry the X-RSIC-Dash header,
// which another website cannot send, so a link or form elsewhere cannot act
// with someone's sign-in.
//
// There are two kinds of password. The two in the environment always work:
// ADMIN_PASSWORD is the owner, REGISTRATION_PASSWORD the registration team.
// The owner can also give a person their own password from the People tab. It
// is made here, shown once and stored only as a hash, so the history can name
// who did something and one person can be removed without changing the rest.
const crypto = require("crypto");

const MAX_HOURS = 12;
const IDLE_HOURS = 2;
const COOKIES = { admin: "rsic_admin", team: "rsic_team" };
const ROLES = { admin: "Dashboard", registration: "Registration team" };

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) =>
  crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

// Twenty characters with nothing easily misread, about 99 bits. Long enough
// that a plain hash is safe to store: there is nothing to guess.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const newPassword = () =>
  Array.from({ length: 4 }, () =>
    Array.from({ length: 5 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join(""),
  ).join("-");

const missingTable = (e) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || /schema cache|does not exist/i.test(e.message || ""));
const NOT_READY = "Run tools/2026-12-25-dashboard.sql in Supabase first.";

module.exports = ({ app, supabase, ADMIN_PASSWORD, REGISTRATION_PASSWORD }) => {
  // ---------------------------------------------------------------- sessions
  // In memory, so restarting the server signs everyone out.
  const sessions = new Map();

  const readCookie = (req, name) => {
    for (const part of String(req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return "";
  };
  const cookieOptions = (req) => ({
    httpOnly: true,
    sameSite: "strict",
    // the live site is always https; only a local copy is not
    secure: !/^(localhost|127\.0\.0\.1)$/.test(req.hostname),
    path: "/",
  });

  const sessionOf = (req) => {
    const dash = req.headers["x-rsic-dash"];
    const names = COOKIES[dash] ? [COOKIES[dash]] : Object.values(COOKIES);
    for (const name of names) {
      const token = readCookie(req, name);
      const id = token && sha(token);
      const s = id && sessions.get(id);
      if (!s) continue;
      const now = Date.now();
      if (now > s.expires || now - s.seen > IDLE_HOURS * 36e5) {
        sessions.delete(id);
        continue;
      }
      s.seen = now;
      return s;
    }
    return null;
  };

  const requireRole = (...roles) => (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) && !COOKIES[req.headers["x-rsic-dash"]])
      return res.status(403).json({ error: "Refresh the dashboard and try again." });
    const s = sessionOf(req);
    if (!s) return res.status(401).json({ error: "Not signed in." });
    if (!roles.includes(s.role))
      return res.status(403).json({ error: "Not allowed from this dashboard." });
    req.session = s;
    req.role = s.role;
    next();
  };
  const requireAdmin = requireRole("admin");
  const requireStaff = requireRole("admin", "registration");
  // People and sign-ins belong to whoever holds the main password.
  const requireOwner = [
    requireAdmin,
    (req, res, next) =>
      req.session.person == null
        ? next()
        : res.status(403).json({ error: "Only the main password can manage people." }),
  ];

  // ---------------------------------------------------------------- history
  // Never holds up or fails the thing being recorded.
  let warned = false;
  const record = (req, action, target, changes) => {
    const s = req.session || {};
    supabase
      .from("admin_activity")
      .insert([{
        who: s.name || "Unknown",
        role: s.role || "",
        action,
        target: String(target || "").slice(0, 200),
        changes: changes && changes.length ? changes : null,
      }])
      .then(({ error }) => {
        if (error && !(missingTable(error) && warned)) console.error("history:", error.message);
        if (missingTable(error)) warned = true;
      }, (e) => console.error("history:", e.message));
  };

  // ---------------------------------------------------------------- sign in
  // Ten wrong passwords per address in 15 minutes. A right one clears the
  // count. If wrong ones pour in from many addresses, every answer slows down
  // rather than locking the real team out.
  const tries = new Map();
  let wrong = { n: 0, until: 0 };
  const WINDOW = 9e5;

  const findPerson = async (password, role) => {
    if (!/^[a-z0-9-]{23}$/.test(password)) return null;
    const { data, error } = await supabase
      .from("dashboard_people")
      .select("id,name,role")
      .eq("pass_hash", sha(password))
      .eq("role", role)
      .maybeSingle();
    if (error && !missingTable(error)) throw error;
    return data || null;
  };

  const signIn = (role, dash, main, mainName) => async (req, res) => {
    const now = Date.now();
    const t = tries.get(req.ip);
    const entry = t && t.until > now ? t : { n: 0, until: now + WINDOW };
    tries.set(req.ip, entry);
    // counted before the check, so a burst sent at once is still held to ten
    entry.n += 1;
    if (entry.n > 10)
      return res.status(429).json({ error: "Too many attempts. Wait 15 minutes." });
    if (wrong.until < now) wrong = { n: 0, until: now + WINDOW };
    if (wrong.n > 60) await new Promise((r) => setTimeout(r, 1500));

    const raw = String((req.body && req.body.password) || "");
    const password = raw.trim();
    let who = null;
    try {
      if (main && raw && same(raw, main)) who = { name: mainName, id: null };
      else if (password) who = await findPerson(password, role);
    } catch (e) {
      console.error("sign in:", e.message);
      return res.status(500).json({ error: "Could not check that. Try again." });
    }
    if (!who) {
      wrong.n += 1;
      if (!main)
        return res.status(503).json({ error: "This dashboard is not set up yet." });
      return res.status(401).json({ error: "Wrong password." });
    }
    tries.delete(req.ip);

    const token = crypto.randomBytes(32).toString("hex");
    const old = readCookie(req, COOKIES[dash]);
    if (old) sessions.delete(sha(old));
    const s = {
      role, name: who.name, person: who.id,
      started: now, seen: now, expires: now + MAX_HOURS * 36e5,
    };
    sessions.set(sha(token), s);
    res.cookie(COOKIES[dash], token, cookieOptions(req));
    req.session = s;
    record(req, "Signed in", "");
    res.json(describe(s));
  };
  const describe = (s) => ({
    ok: true, role: s.role, name: s.name, owner: s.role === "admin" && s.person == null,
  });

  app.post("/api/admin/login", signIn("admin", "admin", ADMIN_PASSWORD, "Main password"));
  app.post("/api/regi/login", signIn("registration", "team", REGISTRATION_PASSWORD, "Team password"));

  // Works without a live session, so signing out always clears the cookie.
  app.post("/api/admin/logout", (req, res) => {
    const name = COOKIES[req.headers["x-rsic-dash"]];
    if (!name) return res.status(403).json({ error: "Refresh the dashboard and try again." });
    const token = readCookie(req, name);
    if (token) sessions.delete(sha(token));
    res.clearCookie(name, cookieOptions(req));
    res.json({ ok: true });
  });

  app.get("/api/admin/check", requireAdmin, (req, res) => res.json(describe(req.session)));
  app.get("/api/regi/check", requireStaff, (req, res) => res.json(describe(req.session)));

  // ---------------------------------------------------------------- people
  const endSessions = (match) => {
    let n = 0;
    for (const [k, s] of sessions) if (match(s)) { sessions.delete(k); n += 1; }
    return n;
  };
  const fail = (res, error) => {
    if (missingTable(error)) return res.status(503).json({ error: NOT_READY });
    console.error("people:", error.message);
    return res.status(500).json({ error: "That did not save. Try again." });
  };
  const idOf = (req) => (/^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null);

  app.get("/api/admin/people", requireOwner, async (req, res) => {
    const { data, error } = await supabase
      .from("dashboard_people")
      .select("id,name,role,created_at")
      .order("created_at");
    if (error && !missingTable(error)) return fail(res, error);
    const now = Date.now();
    res.json({
      ready: !error,
      note: error ? NOT_READY : "",
      people: (data || []).map(({ id, name, role, created_at }) => ({ id, name, role, created_at })),
      signedIn: [...sessions.values()]
        .filter((s) => now < s.expires && now - s.seen < IDLE_HOURS * 36e5)
        .map((s) => ({ name: s.name, role: ROLES[s.role], since: s.started, seen: s.seen, you: s === req.session })),
    });
  });

  app.post("/api/admin/people", requireOwner, async (req, res) => {
    const name = String((req.body && req.body.name) || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const role = String((req.body && req.body.role) || "");
    if (name.length < 2) return res.status(400).json({ error: "Type the person's name." });
    if (!ROLES[role]) return res.status(400).json({ error: "Choose what they can use." });
    const password = newPassword();
    const { error } = await supabase
      .from("dashboard_people")
      .insert([{ name, role, pass_hash: sha(password) }]);
    if (error) return fail(res, error);
    record(req, "Added a person", name + " (" + ROLES[role] + ")");
    res.json({ ok: true, name, password });
  });

  app.post("/api/admin/people/:id/reset", requireOwner, async (req, res) => {
    const id = idOf(req);
    if (id == null) return res.status(400).json({ error: "Bad id." });
    const password = newPassword();
    const { data, error } = await supabase
      .from("dashboard_people")
      .update({ pass_hash: sha(password) })
      .eq("id", id)
      .select("name");
    if (error) return fail(res, error);
    if (!data || !data.length) return res.status(404).json({ error: "No such person." });
    endSessions((s) => s.person === id);
    record(req, "Gave a new password", data[0].name);
    res.json({ ok: true, name: data[0].name, password });
  });

  app.delete("/api/admin/people/:id", requireOwner, async (req, res) => {
    const id = idOf(req);
    if (id == null) return res.status(400).json({ error: "Bad id." });
    const { data, error } = await supabase
      .from("dashboard_people").delete().eq("id", id).select("name");
    if (error) return fail(res, error);
    endSessions((s) => s.person === id);
    record(req, "Removed a person", data && data[0] ? data[0].name : "");
    res.json({ ok: true });
  });

  app.post("/api/admin/sign-out-others", requireOwner, (req, res) => {
    const ended = endSessions((s) => s !== req.session);
    record(req, "Signed everyone else out", "");
    res.json({ ok: true, ended });
  });

  // ---------------------------------------------------------------- upkeep
  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of tries) if (v.until < now) tries.delete(k);
    for (const [k, s] of sessions)
      if (s.expires < now || now - s.seen > IDLE_HOURS * 36e5) sessions.delete(k);
  };
  // History is kept for 180 days.
  const prune = () =>
    supabase
      .from("admin_activity")
      .delete()
      .lt("at", new Date(Date.now() - 180 * 864e5).toISOString())
      .then(() => {}, () => {});
  setInterval(sweep, 6e5).unref();
  setInterval(prune, 864e5).unref();
  prune();

  return { requireAdmin, requireStaff, record, missingTable, NOT_READY };
};
