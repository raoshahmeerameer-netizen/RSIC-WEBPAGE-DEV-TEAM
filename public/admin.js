// The dashboards. /admindashboard is the full one; /regidash is the same page
// for the registration team with less on it. What each may do is decided by
// the server, so hiding something here is only tidiness.
(() => {
  // The CDN can answer for the bare .html file without the page's protection
  // headers, so that address always goes to the real one.
  if (/\.html$/.test(location.pathname)) return location.replace("/admindashboard");

  const TEAM = /^\/regidash\/?$/.test(location.pathname);
  const DASH = TEAM ? "team" : "admin";
  const URLS = TEAM
    ? { login: "/api/regi/login", check: "/api/regi/check", save: "/api/regi/content", all: "/api/regi/content" }
    : { login: "/api/admin/login", check: "/api/admin/check", save: "/api/content", all: "/api/content/all" };
  const EXPORT_SRC = document.currentScript.dataset.export;
  const MB = 1024 * 1024;

  // key, name, page, and the word that identifies its study guide's file name
  const REALMS = [
    ["pure", "Project Nexus", "nexus", "nexus"],
    ["business", "Gaia's Exchange", "gaias-exchange", "gaia"],
    ["math", "The Cartesian Realm", "cartesian", "cartesian"],
    ["bio", "The Watson Street", "watson-street", "watson"],
    ["chem", "Curie's Chamber", "curies-chamber", "curie"],
    ["physics", "Astral Axiom", "astral-axiom", "astral"],
    ["cs", "Hypatia's Enclave", "hypatias-enclave", "enclave"],
    ["psych", "Pterion's Sanctum", "pterions-sanctum", "pterion"],
    ["film", "The Joker's Act", "jokers-act", "joker"],
    ["law", "Athena's Bench", "athenas-bench", "athena"],
    ["robotics", "Theseus' Circuit", "theseus-circuit", "theseus"],
  ];
  const REALM_LABELS = Object.fromEntries(REALMS.map(([k, n]) => [k, n]));

  const $ = (id) => document.getElementById(id);
  // Everything on the page is built with this, never with innerHTML, so a
  // school name containing HTML is shown as text instead of being run.
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k in el && k !== "list") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    el.append(...kids.flat().filter((x) => x != null && x !== false && x !== ""));
    return el;
  };
  const button = (text, onclick, cls = "quiet") =>
    h("button", { type: "button", className: "btn " + cls, onclick }, text);

  const when = (t) =>
    t ? new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Karachi" }) : "";
  const pkr = (n) => (n == null ? "" : "PKR " + Number(n).toLocaleString("en-US"));
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");

  let toastTimer;
  const toast = (text, bad) => {
    const t = $("toast");
    t.textContent = text;
    t.className = "toast show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = "toast"), bad ? 9000 : 5000);
  };

  // ------------------------------------------------------------ state
  let me = null;
  let rows = [];
  let attempts = [];
  let content = [];
  let edits = {};
  let filter = "all";
  let loadedAt = 0;

  // ------------------------------------------------------------ server
  const call = async (method, path, body) => {
    const form = body instanceof FormData;
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: { "X-RSIC-Dash": DASH, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
        body: body ? (form ? body : JSON.stringify(body)) : undefined,
      });
    } catch {
      throw new Error("Could not reach the server. Check your connection and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== URLS.login) {
      lock();
      throw new Error("You were signed out. Sign in to carry on; unsaved text is still here.");
    }
    if (!res.ok) throw new Error(data.error || "That did not work. Try again.");
    return data;
  };
  // Run something from a button: no double presses, and errors are shown.
  const run = async (btn, work, busy) => {
    const text = btn && btn.textContent;
    if (btn) { btn.disabled = true; if (busy) btn.textContent = busy; }
    try { return await work(); }
    catch (e) { toast(e.message, true); }
    finally { if (btn) { btn.disabled = false; if (busy) btn.textContent = text; } }
  };

  // ------------------------------------------------------------ asking
  // Resolves to null when cancelled, or the values of its fields.
  const ask = ({ title, text, yes, fields = [], typed, secret }) =>
    new Promise((done) => {
      const d = $("ask");
      $("askTitle").textContent = title;
      $("askText").textContent = text || "";
      $("askYes").textContent = yes;
      $("askNo").hidden = !!secret;
      const inputs = {};
      const kids = fields.map((f) => {
        const el = f.options
          ? h("select", { id: "ask-" + f.name }, f.options.map(([v, t]) => h("option", { value: v }, t)))
          : h("input", { id: "ask-" + f.name, type: "text", required: true, maxLength: 60, autocomplete: "off" });
        inputs[f.name] = el;
        return [h("label", { htmlFor: "ask-" + f.name }, f.label), el];
      });
      $("askYes").disabled = !!typed;
      if (typed) {
        const el = h("input", { id: "ask-typed", type: "text", autocomplete: "off", oninput: () => ($("askYes").disabled = el.value.trim() !== typed) });
        kids.push(h("label", { htmlFor: "ask-typed" }, "Type " + typed + " to confirm"), el);
      }
      if (secret)
        kids.push(h("code", { className: "secret" }, secret),
          h("div", { className: "row end" }, button("Copy password", async () => {
            try { await navigator.clipboard.writeText(secret); toast("Copied."); }
            catch { toast("Select the password and copy it by hand.", true); }
          })));
      $("askFields").replaceChildren(...kids.flat());
      const form = d.querySelector("form");
      let ok = false;
      form.onsubmit = () => (ok = true);
      $("askNo").onclick = () => d.close();
      d.onclose = () => {
        done(ok ? Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])) : null);
        $("askFields").replaceChildren();
      };
      d.showModal();
    });

  // ------------------------------------------------------------ sign in
  // Locking also clears everyone's details off the screen. Unsaved text stays.
  function lock() {
    me = null;
    rows = [];
    attempts = [];
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    ["regRows", "attempts", "dBody", "people", "history"].forEach((id) => $(id).replaceChildren());
    $("bar").hidden = $("main").hidden = true;
    $("savebar").hidden = true;
    $("gate").hidden = false;
    $("pass").focus();
  }
  function unlock(who) {
    me = who;
    $("gate").hidden = true;
    $("bar").hidden = $("main").hidden = false;
    $("who").textContent = who.name;
    buildTabs();
    paintSave();
    load();
  }
  $("gateForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("gateMsg").textContent = "";
    $("gateBtn").disabled = true;
    try {
      const who = await call("POST", URLS.login, { password: $("pass").value });
      $("pass").value = "";
      $("showPass").checked = false;
      $("pass").type = "password";
      unlock(who);
    } catch (err) {
      $("gateMsg").textContent = err.message;
    } finally {
      $("gateBtn").disabled = false;
    }
  });
  $("showPass").addEventListener("change", (e) => ($("pass").type = e.target.checked ? "text" : "password"));
  $("signOutBtn").addEventListener("click", async () => {
    if (dirty() && !(await ask({ title: "Sign out without saving?", text: "You have text changes that are not saved.", yes: "Sign out" }))) return;
    try { await call("POST", "/api/admin/logout"); }
    catch (e) { return toast("Not signed out. " + e.message, true); }
    edits = {};
    lock();
  });
  // Walked away: lock after two hours without a touch, as the server does.
  let touched = Date.now();
  ["pointerdown", "keydown"].forEach((ev) => addEventListener(ev, () => (touched = Date.now()), { passive: true }));
  setInterval(() => { if (me && Date.now() - touched > 72e5) lock(); }, 6e4);

  // ------------------------------------------------------------ tabs
  let tab = "";
  function buildTabs() {
    const list = [["registrations", "Registrations"]];
    if (TEAM) list.push(["text", "Fees and notes"]);
    // the two with an address are pages of their own
    else list.push(["email", "Email", "/admindashboard/email"], ["switches", "Open and close"], ["text", "Text and prices"], ["advanced", "Click-to-edit pages", "/admindashboard/advanced"], ["files", "Files"], ["team", me.owner ? "People and history" : "History"]);
    $("peopleBox").hidden = !me.owner;
    $("tabs").replaceChildren(
      ...list.map(([id, name, href]) => href
        ? h("a", { className: "tab", "data-id": id, href }, name)
        : h("button", { type: "button", className: "tab", "data-id": id, onclick: () => show(id) }, name)),
    );
    const wanted = location.hash.slice(1);
    show(list.some(([id, , href]) => id === wanted && !href) ? wanted : "registrations");
  }
  function show(id) {
    tab = id;
    history.replaceState(null, "", "#" + id);
    document.querySelectorAll("main > section").forEach((s) => (s.hidden = s.dataset.tab !== id));
    [...$("tabs").children].forEach((b) => b.dataset.id === id ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
    if (id === "text") paintFields();
    if (id === "team") loadTeam();
  }

  // ------------------------------------------------------------ loading
  async function load() {
    loadedAt = Date.now();
    await Promise.all([loadRegistrations(), loadContent()]);
  }
  async function loadRegistrations() {
    try {
      const [a, b] = await Promise.all([call("GET", "/api/registrations"), call("GET", "/api/registration-attempts")]);
      rows = a.data || [];
      attempts = b.data || [];
      paintRegistrations();
    } catch (e) {
      if (me) $("summary").textContent = "Could not load registrations. " + e.message;
    }
  }
  async function loadContent() {
    try {
      content = (await call("GET", URLS.all)).content || [];
      paintContent();
    } catch (e) {
      if (me) toast(e.message, true);
    }
  }
  function paintContent() {
    paintState();
    if (!TEAM) { paintSwitches(); paintFiles(); }
    paintGroups();
    if (tab === "text") paintFields();
    paintSave();
  }
  // Coming back to the tab after a while brings it up to date by itself.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !me || Date.now() - loadedAt < 6e4) return;
    // not while somebody is typing: rebuilding the fields would lose the cursor
    if (tab === "text" || document.querySelector("dialog[open]")) return;
    load();
  });
  $("refreshBtn").addEventListener("click", (e) => run(e.target, load, "Refreshing…"));

  const stored = (key) => { const r = content.find((x) => x.key === key); return r ? r.value || "" : ""; };
  const isOn = (key, def) => (stored(key) || def).toLowerCase() === "on";
  const setStored = (key, value) => {
    const r = content.find((x) => x.key === key);
    if (r) r.value = value;
    else content.push({ key, value, label: key, category: "", position: 1 });
  };

  // ------------------------------------------------------------ registrations
  // Rows saved before delegations existed hold one realm and one person.
  const realmsOf = (r) => (Array.isArray(r.realms) && r.realms.length ? r.realms : r.realm ? [r.realm] : []);
  const realmName = (k) => REALM_LABELS[k] || k || "Unassigned";
  const refNo = (r) => (r.reg_no != null ? String(r.reg_no).padStart(3, "0") : "#" + r.id);
  const confirmed = (r) => r.status === "Confirmed";
  const paid = (r) => r.payment_status === "Received";
  const schoolOf = (r) => r.school || r.name || "Unnamed";
  const FILTERS = [
    ["all", "All", () => true],
    ["confirm", "To confirm", (r) => !confirmed(r)],
    ["pay", "Waiting for payment", (r) => confirmed(r) && !paid(r)],
    ["paid", "Paid", (r) => confirmed(r) && paid(r)],
  ];

  function paintState() {
    if (!content.length) return;
    const open = isOn("registration.open", "off");
    $("stateLine").replaceChildren(
      "Registration is " + (open ? "open" : "closed") +
        (!TEAM && isOn("event.postponed", "off") ? ", and the event is marked as postponed. " : ". "),
      ...(TEAM ? [] : [h("button", { type: "button", onclick: () => show("switches") }, "Change")]),
    );
  }

  function paintRegistrations() {
    const people = rows.reduce((n, r) => n + (Number(r.delegates) || 1), 0);
    const entries = rows.reduce((n, r) => n + realmsOf(r).length, 0);
    const sum = (test) => rows.filter(test).reduce((n, r) => n + (Number(r.amount_due) || 0), 0);
    $("summary").textContent = rows.length
      ? plural(rows.length, "school") + ", " + plural(people, "delegate") + ", " + plural(entries, "realm entry", "realm entries") + ". " +
        pkr(sum((r) => confirmed(r) && paid(r))) + " received, " + pkr(sum((r) => confirmed(r) && !paid(r))) + " still to come."
      : "No school has registered yet.";

    $("filters").replaceChildren(
      ...FILTERS.map(([id, name, test]) =>
        h("button", { type: "button", className: "chip", "aria-pressed": String(filter === id), onclick: () => { filter = id; paintRegistrations(); } },
          name + " (" + rows.filter(test).length + ")")),
    );

    const q = $("search").value.trim().toLowerCase();
    const words = (r) => {
      const d = r.head_delegate || {};
      return [refNo(r), r.school, r.team_name, r.name, r.email, r.school_email, r.contact_name, r.contact_email,
        r.supervisor_name, r.supervisor_email, r.supervisor_phone, d.name, d.email, d.phone,
        ...(r.delegate_list || []).flatMap((p) => [p.name, p.email, p.phone]), ...realmsOf(r).map(realmName)].join(" ").toLowerCase();
    };
    const test = FILTERS.find((f) => f[0] === filter)[2];
    const list = rows.filter((r) => test(r) && (!q || words(r).includes(q)));
    $("regRows").replaceChildren(
      ...(list.length ? list.map(regRow)
        : [h("tr", {}, h("td", { colSpan: 5, className: "empty" }, rows.length ? "Nothing matches. Clear the search or choose All." : "Schools appear here as soon as they register."))]),
    );

    const tabBtn = $("tabs").querySelector('[data-id="registrations"]');
    const waiting = rows.filter((r) => !confirmed(r)).length;
    if (tabBtn) tabBtn.replaceChildren("Registrations", ...(waiting ? [h("b", { title: "Waiting to be confirmed" }, waiting)] : []));

    $("attemptsCount").textContent = "(" + attempts.length + ")";
    $("attempts").replaceChildren(
      ...(attempts.length ? attempts.map((a) =>
        h("div", { className: "item" },
          h("div", {},
            h("strong", {}, a.school || "No school given"),
            h("small", {}, [when(a.created_at), a.team_name && "Team " + a.team_name, a.delegates && a.delegates + " delegates"].filter(Boolean).join(" · ")),
            h("small", {}, [a.supervisor_name, a.supervisor_phone, a.supervisor_email].filter(Boolean).join(" · ")),
            a.head_name && h("small", {}, "Head delegate: " + [a.head_name, a.head_phone].filter(Boolean).join(" · ")),
            h("p", { className: "note" }, a.reason || "")),
          button("Dismiss", (e) => run(e.target, async () => {
            await call("DELETE", "/api/registration-attempts/" + a.id);
            attempts = attempts.filter((x) => x !== a);
            paintRegistrations();
          }))))
        : [h("p", { className: "soft" }, "None. Every registration went through.")]),
    );

    const counts = REALMS.map(([k, n]) => [n, rows.filter((r) => realmsOf(r).includes(k)).length]);
    const max = Math.max(1, ...counts.map((c) => c[1]));
    $("realmCounts").replaceChildren(
      ...counts.map(([n, c]) => h("div", {}, h("span", {}, n), h("meter", { min: 0, max, value: c, "aria-label": n }), h("b", {}, c))),
    );
  }
  $("search").addEventListener("input", paintRegistrations);

  const statusPill = (r) =>
    !confirmed(r) ? h("span", { className: "pill" }, "To confirm")
      : paid(r) ? h("span", { className: "pill good" }, "Paid")
        : h("span", { className: "pill wait" }, "Waiting for payment");
  const feeText = (r) =>
    r.amount_due == null ? "" : pkr(r.amount_due) + (r.fee_tier === "early" ? ", early bird" : r.fee_tier === "normal" ? ", normal fee" : "");

  function regRow(r) {
    const keys = realmsOf(r);
    return h("tr", {},
      h("td", { className: "no" }, refNo(r)),
      h("td", {}, h("strong", {}, schoolOf(r)),
        h("small", {}, [r.supervisor_name || r.contact_name, r.supervisor_phone || r.phone].filter(Boolean).join(" · ")),
        h("small", {}, plural(Number(r.delegates) || 1, "delegate") + " · " + when(r.created_at))),
      h("td", {}, h("small", {}, keys.length ? keys.length + ": " + keys.map(realmName).join(", ") : "None chosen")),
      h("td", {}, statusPill(r), confirmed(r) && h("small", {}, feeText(r) || "Amount not set")),
      h("td", {}, h("div", { className: "row" },
        !confirmed(r) ? button("Confirm", (e) => confirmReg(r, e.target), "")
          : !paid(r) && button("Mark paid", (e) => setPaid(r, true, e.target), ""),
        button("Details", () => openDetails(r)))),
    );
  }

  const patchReg = async (r, body) => {
    const d = await call("PATCH", "/api/registrations/" + r.id, body);
    Object.assign(r, d.row || {});
    paintRegistrations();
    if ($("details").open) openDetails(r);
    return d;
  };
  const mailTo = (r) =>
    [...new Set([(r.head_delegate || {}).email, r.supervisor_email || r.contact_email].filter(Boolean))].join(" and ") || "the school";
  const mailResult = (mail, done) => {
    if (!mail) return toast(done);
    if (mail.ok)
      return toast(done + " Email sent to " + mail.to.join(" and ") + "." +
        (mail.missing && mail.missing.length ? " Not attached: " + mail.missing.join(", ") + "." : ""));
    toast(done + " The email was not sent. " + mail.error, !mail.skipped);
  };

  async function confirmReg(r, btn) {
    if (!(await ask({ title: "Confirm " + schoolOf(r) + "?", text: "This emails the amount, how to pay and the forms to " + mailTo(r) + ".", yes: "Confirm and email" }))) return;
    run(btn, async () => mailResult((await patchReg(r, { status: "Confirmed" })).mail, "Confirmed."), "Sending…");
  }
  async function resend(r, btn) {
    if (!(await ask({ title: "Send the email again?", text: "It goes to " + mailTo(r) + ".", yes: "Send again" }))) return;
    run(btn, async () => mailResult((await patchReg(r, { status: "Confirmed", resend: true })).mail, "Done."), "Sending…");
  }
  async function unconfirm(r, btn) {
    if (!(await ask({ title: "Set " + schoolOf(r) + " back to pending?", text: "No email is sent. If you confirm it again, the amount is worked out again and the school gets a new email.", yes: "Set back to pending" }))) return;
    run(btn, async () => { await patchReg(r, { status: "Pending" }); toast("Set back to pending."); });
  }
  // Shown straight away, and put back if the server refuses it.
  function setPaid(r, yes, btn) {
    const before = { payment_status: r.payment_status, payment_received_at: r.payment_received_at };
    Object.assign(r, { payment_status: yes ? "Received" : "Pending", payment_received_at: yes ? new Date().toISOString() : null });
    paintRegistrations();
    run(btn, async () => {
      try { await patchReg(r, { payment: yes ? "Received" : "Pending" }); }
      catch (e) { Object.assign(r, before); if (me) paintRegistrations(); throw new Error("Not saved, so it was put back. " + e.message); }
      toast(schoolOf(r) + (yes ? " marked as paid." : " set back to waiting for payment."));
    });
  }
  async function removeReg(r, btn) {
    if (!(await ask({ title: "Delete " + schoolOf(r) + "?", text: "This removes the registration and every delegate's photo for good. It cannot be undone.", yes: "Delete for good", typed: refNo(r) }))) return;
    run(btn, async () => {
      await call("DELETE", "/api/registrations/" + r.id);
      rows = rows.filter((x) => x !== r);
      $("details").close();
      paintRegistrations();
      toast("Deleted.");
    });
  }

  // Identity numbers stay covered until somebody asks for them, so they are
  // not on show to whoever is standing behind.
  let idsShown = false;
  const cnic = (v) => (!v ? "Not given" : idsShown ? v : "•••••" + String(v).slice(-3));
  const link = (scheme, v) => (v ? h("a", { href: scheme + String(v).replace(/[^\w@.+\-]/g, "") }, v) : null);
  const facts = (pairs) => h("dl", {}, pairs.filter((p) => p[1]).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
  const person = (p, role) => {
    const src = p.photo && "/api/admin/file?path=" + encodeURIComponent(p.photo);
    return h("div", { className: "person" },
      src ? h("a", { href: src, target: "_blank", rel: "noopener", title: "Open the full photo" }, h("img", { loading: "lazy", alt: "Photo of " + (p.name || "delegate"), src }))
        : h("span", { className: "noimg" }, "No photo"),
      h("div", {}, h("strong", {}, p.name || "No name"), h("small", {}, role),
        (p.email || p.phone) && h("small", {}, link("mailto:", p.email), p.email && p.phone && " · ", link("tel:", p.phone)),
        (p.cnic || p.parentCnic) && h("small", {}, "CNIC or B-Form " + cnic(p.cnic) + " · Parent " + cnic(p.parentCnic))));
  };

  function openDetails(r) {
    const d = $("details");
    const top = d.scrollTop;
    const head = r.head_delegate || {};
    const team = Array.isArray(r.delegate_list) ? r.delegate_list : [];
    $("dNo").textContent = "Registration " + refNo(r);
    $("dTitle").textContent = schoolOf(r);
    $("dBody").replaceChildren(
      h("h3", {}, "Status"),
      facts([
        ["Now", statusPill(r)], ["Amount", feeText(r) || "Set when you confirm it"],
        ["Registered", when(r.created_at)], ["Confirmed", when(r.confirmed_at)], ["Paid", paid(r) && when(r.payment_received_at)],
        ["Agreed to policies", r.consent_at ? when(r.consent_at) + " (version " + r.consent_version + ")" : "Not recorded: registered before the form asked"],
      ]),
      h("h3", {}, "School"),
      facts([
        ["Email", link("mailto:", r.school_email)], ["Team name", r.team_name],
        ["Delegates", r.delegates && String(r.delegates)], ["Realms", realmsOf(r).map(realmName).join(", ") || "None chosen"],
      ]),
      h("h3", {}, "Supervisor"),
      facts([
        ["Name", r.supervisor_name || r.contact_name],
        ["Phone", link("tel:", r.supervisor_phone || r.phone)],
        ["Email", link("mailto:", r.supervisor_email || r.contact_email || r.email)],
      ]),
      h("h3", {}, "Delegates"),
      h("label", { className: "check" },
        h("input", { type: "checkbox", checked: idsShown, onchange: (e) => { idsShown = e.target.checked; openDetails(r); } }), "Show full CNIC numbers"),
      ...(head.name ? [person(head, "Head delegate")] : []),
      ...team.map((p, i) => person(p, "Delegate " + (i + 2))),
      !head.name && !team.length ? h("p", { className: "soft" }, "No delegates on file.") : "",
    );
    $("dActions").replaceChildren(
      ...(!confirmed(r)
        ? [button("Confirm and email", (e) => confirmReg(r, e.target), "")]
        : [
            button(paid(r) ? "Mark as not paid" : "Mark paid", (e) => setPaid(r, !paid(r), e.target), paid(r) ? "quiet" : ""),
            button("Send email again", (e) => resend(r, e.target)),
            button("Set back to pending", (e) => unconfirm(r, e.target)),
          ]),
      ...(TEAM ? [] : [button("Delete", (e) => removeReg(r, e.target), "quiet danger")]),
    );
    if (!d.open) d.showModal();
    d.scrollTop = top;
  }
  $("dClose").addEventListener("click", () => $("details").close());
  $("details").addEventListener("close", () => { idsShown = false; $("dBody").replaceChildren(); });

  // ------------------------------------------------------------ exports
  let exporter;
  const getExporter = () =>
    (exporter = exporter || new Promise((ok, bad) => {
      const s = h("script", { src: EXPORT_SRC });
      s.onload = () => ok(window.rsicExport({ realmsOf, realmName, refNo, pkr, say: (t) => toast(t) }));
      s.onerror = () => { exporter = null; bad(new Error("Could not load the export. Try again.")); };
      document.head.append(s);
    }));
  const exportAs = (kind) => (e) => run(e.target, async () => {
    if (!rows.length) throw new Error("There is nothing to export yet.");
    const { noPhoto } = await (await getExporter())[kind](rows);
    call("POST", "/api/admin/exported", { kind }).catch(() => {});
    if (noPhoto)
      return toast("Exported, but " + plural(noPhoto, "photo") + " would not load. Export again to retry.", true);
    toast(plural(rows.length, "school") + " exported. The file holds students' details, so keep it private.");
  }, "Preparing…");
  $("pdfBtn").addEventListener("click", exportAs("pdf"));
  $("xlsxBtn").addEventListener("click", exportAs("xlsx"));

  // ------------------------------------------------------------ switches
  // [setting, default, name, words when on, words when off, question on, question off]
  const SWITCHES = [
    ["registration.open", "off", "Registration", "Open. Schools can register now.", "Closed. The form refuses everyone and shows your closed message.",
      "Open registration for everyone?", "Close registration? Nobody will be able to register until you open it again."],
    ["event.postponed", "off", "Event postponed", "Every page shows the postponed notice, and the dates and countdown are hidden.", "The event is on schedule. Dates and countdown are showing.",
      "Mark RSIC as postponed? Registration keeps its own switch.", "Put RSIC back on schedule? The old dates and countdown come back, so check the dates under Text and prices first."],
    ["guides.open", "on", "Study guides", "Realm pages show a download button for each guide you have uploaded.", "Hidden from every realm page.",
      "Show the study guides?", "Hide the study guides?"],
  ];
  function switchRow([key, def, name, onText, offText, askOn, askOff]) {
    const on = isOn(key, def);
    return h("div", { className: "item" },
      h("div", {}, h("strong", {}, name), h("small", {}, on ? onText : offText)),
      h("button", {
        type: "button", className: "switch" + (key === "event.postponed" ? " warn" : ""), role: "switch",
        "aria-checked": String(on), "aria-label": name,
        onclick: async (e) => {
          const btn = e.currentTarget;
          if (!(await ask({ title: name, text: on ? askOff : askOn, yes: on ? "Switch off" : "Switch on" }))) return;
          run(btn, async () => {
            const value = on ? "off" : "on";
            const d = await call("PATCH", "/api/content", { updates: { [key]: value } });
            if (!d.updated) throw new Error("That setting is missing from the database.");
            setStored(key, value);
            paintContent();
            toast(name + " is " + value + ". The website is updated.");
          });
        },
      }),
    );
  }
  function paintSwitches() {
    $("mainSwitches").replaceChildren(...SWITCHES.map(switchRow));
    $("realmSwitches").replaceChildren(
      ...REALMS.map(([k, n]) => {
        const name = stored("realm." + k + ".name") || n;
        return switchRow(["realm." + k + ".active", "on", name, "On the website", "Off the website",
          "Bring " + name + " back to the website and the registration form?", "Take " + name + " off the website and the registration form?"]);
      }),
    );
  }

  // ------------------------------------------------------------ text
  // Settings with a proper control somewhere else are left out of this list.
  const ELSEWHERE = /^(email|docs)\.|\.(active|guide|logo)$|^(registration\.open|event\.postponed|guides\.open)$/;
  const FIRST = ["Fees", "Payment details", "Event", "Event status", "Registration", "Registration rules", "Contact details"];
  const PAGES = {
    "Page: Home": "/", "Page: About": "/about", "Page: Realms": "/realms", "Page: Realms (Lab section)": "/realms",
    "Page: Experience": "/experience", "Page: Team": "/team", "Page: Code of Conduct": "/conduct", "Page: Updates": "/updates",
    "Page: Media": "/media", "Page: Register": "/register", Team: "/team", Registration: "/register", "Registration rules": "/register",
    Fees: "/register", "Payment details": "/register", "Contact details": "/register",
  };
  const pageFor = (r) => {
    let m = /^realm\.([a-z]+)\./.exec(r.key);
    if (m) { const q = REALMS.find((x) => x[0] === m[1]); return q ? "/realms/" + q[2] : "/realms"; }
    m = /^team\.member\.([a-z-]+)\./.exec(r.key);
    if (m) return "/team/" + m[1];
    m = /^auto:(\/[^:]*)::/.exec(r.key);
    if (m) return m[1];
    return PAGES[r.category] || "/";
  };
  const editable = () => content.filter((r) => !ELSEWHERE.test(r.key));
  const rank = (c) => {
    const i = FIRST.indexOf(c);
    return i >= 0 ? i : c.startsWith("Page:") ? 20 : c.startsWith("Realm") ? 30 : c.startsWith("Team") ? 40 : 50;
  };
  function paintGroups() {
    const groups = [...new Set(editable().map((r) => r.category))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const keep = $("textGroup").value;
    $("textGroup").replaceChildren(...groups.map((g) => h("option", { value: g }, g)));
    if (groups.includes(keep)) $("textGroup").value = keep;
    if (TEAM) $("textGroup").hidden = true;
  }

  const dirty = () => Object.keys(edits).length;
  function paintSave() {
    const n = dirty();
    $("savebar").hidden = !n || !me;
    $("saveCount").textContent = plural(n, "change") + " not saved";
  }

  function paintFields() {
    const q = $("textSearch").value.trim().toLowerCase();
    const list = editable().filter((r) =>
      q ? [r.label, r.key, r.category, edits[r.key] ?? r.value].join(" ").toLowerCase().includes(q)
        : TEAM || r.category === $("textGroup").value);
    const out = [];
    let last = null;
    list.slice(0, 80).forEach((r) => {
      if (r.category !== last) {
        out.push(h("h2", {}, r.category));
        if (r.category === "Fees")
          out.push(h("p", { className: "soft" }, "A new fee applies to schools you confirm from now on. Amounts already sent stay the same."));
        last = r.category;
      }
      out.push(field(r));
    });
    if (list.length > 80) out.push(h("p", { className: "empty" }, list.length - 80 + " more match. Type another word to narrow it down."));
    $("fields").replaceChildren(...(out.length ? out : [h("p", { className: "empty" }, "Nothing matches. Text that isn't listed can be changed with Click-to-edit pages.")]));
    if (list.length) preview(pageFor(list[0]));
  }
  function field(r) {
    const id = "f-" + r.key;
    const long = r.input === "textarea" || String(r.value || "").length > 90;
    const el = h(long ? "textarea" : "input", {
      id, value: edits[r.key] ?? r.value ?? "",
      onfocus: () => { preview(pageFor(r)); spot(r.key); },
      oninput: () => {
        if (el.value === (r.value || "")) delete edits[r.key];
        else edits[r.key] = el.value;
        box.classList.toggle("changed", r.key in edits);
        paintSave();
        spot(r.key, el.value);
      },
    });
    const box = h("div", { className: "field" + (r.key in edits ? " changed" : "") }, h("label", { htmlFor: id }, r.label || r.key), el);
    return box;
  }
  $("textSearch").addEventListener("input", paintFields);
  $("textGroup").addEventListener("change", () => { $("textSearch").value = ""; paintFields(); });

  let framed = "";
  function preview(url, again) {
    if (tab !== "text" || (url === framed && !again)) return;
    framed = url;
    $("previewUrl").textContent = "cityrsic.com" + url;
    $("previewOpen").href = url;
    $("frame").contentWindow.location.replace(url + "?preview=" + Date.now());
  }
  $("frame").addEventListener("load", () => Object.keys(edits).forEach((k) => spot(k, edits[k], true)));
  // Show the words in the preview while they are typed, and scroll to them.
  function spot(key, value, still) {
    let doc;
    try { doc = $("frame").contentDocument; } catch { return; }
    if (!doc) return;
    const els = [...doc.querySelectorAll('[data-cms="' + CSS.escape(key) + '"]')];
    if (value != null && !/\{\w+\}|<!--/.test(value))
      els.forEach((el) => el.replaceChildren(...value.split(/\*([^*]+)\*/).map((part, i) => {
        if (!(i % 2)) return doc.createTextNode(part);
        const em = doc.createElement("em");
        em.textContent = part;
        return em;
      })));
    const seen = els.find((el) => el.offsetParent);
    // scrolls the preview only; scrollIntoView would move this page as well
    if (seen && !still) {
      const w = $("frame").contentWindow, b = seen.getBoundingClientRect();
      w.scrollTo(0, w.scrollY + b.top - w.innerHeight / 2 + b.height / 2);
    }
  }

  async function save() {
    if (!dirty()) return;
    await run($("saveEdits"), async () => {
      const sent = { ...edits };
      const d = await call("PATCH", URLS.save, { updates: sent });
      Object.entries(sent).forEach(([k, v]) => {
        setStored(k, v);
        if (edits[k] === v) delete edits[k];
      });
      // the highlights go, but the cursor stays where it was
      document.querySelectorAll(".field.changed").forEach((f) => {
        const key = f.querySelector("input,textarea").id.slice(2);
        f.classList.toggle("changed", key in edits);
      });
      paintState();
      paintSave();
      preview(framed || "/", true);
      toast(plural(d.updated, "change") + " saved. The website is updated.");
    }, "Saving…");
  }
  $("saveEdits").addEventListener("click", save);
  $("undoEdits").addEventListener("click", async () => {
    if (!(await ask({ title: "Discard your changes?", text: "The text goes back to what is on the website now.", yes: "Discard" }))) return;
    edits = {};
    paintSave();
    if (tab === "text") { paintFields(); preview(framed || "/", true); }
  });
  addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && me) { e.preventDefault(); save(); }
  });
  addEventListener("beforeunload", (e) => { if (dirty()) e.preventDefault(); });

  // ------------------------------------------------------------ files
  const pick = (accept, multiple) =>
    new Promise((done) => {
      const i = h("input", { type: "file", accept, multiple });
      i.addEventListener("change", () => done([...i.files]));
      i.addEventListener("cancel", () => done([]));
      i.click();
    });
  const checkFile = (f, max, types) => {
    if (types && !types.includes(f.type)) throw new Error(f.name + " is the wrong kind of file.");
    if (f.size > max) throw new Error(f.name + " is " + (f.size / MB).toFixed(1) + " MB. The limit is " + max / MB + " MB.");
  };
  const FORMS = [["waiver", "Waiver of liability"], ["head_form", "Head delegate form"], ["delegate_form", "Delegate form"]];
  const PDF = ["application/pdf"], PIC = ["image/png", "image/webp"];
  const KINDS = {
    form: { path: "/api/admin/document", id: "which", part: "doc", max: 5 * MB, types: PDF, key: (k) => "docs." + k, none: "Not uploaded" },
    guide: { path: "/api/admin/guide", id: "realm", part: "guide", max: 20 * MB, types: PDF, key: (k) => "realm." + k + ".guide", none: "Not uploaded" },
    logo: { path: "/api/admin/logo", id: "realm", part: "logo", max: 5 * MB, types: PIC, key: (k) => "realm." + k + ".logo", none: "Using the drawing" },
  };
  async function upload(kind, id, file) {
    const K = KINDS[kind];
    checkFile(file, K.max, K.types);
    const body = new FormData();
    body.append(K.id, id);
    body.append(K.part, file);
    setStored(K.key(id), (await call("POST", K.path, body)).url);
  }
  function fileRow(kind, id, name) {
    const K = KINDS[kind];
    const url = stored(K.key(id));
    const safe = /^https?:\/\//.test(url);
    return h("div", { className: "item" },
      h("div", {}, h("strong", {}, name), h("small", {}, url ? (safe ? h("a", { href: url, target: "_blank", rel: "noopener" }, "Open the file") : "Uploaded") : K.none)),
      button(url ? "Replace" : "Upload", async (e) => {
        const btn = e.currentTarget;
        const [file] = await pick(K.types.join(","));
        if (file) run(btn, async () => { await upload(kind, id, file); toast(name + " uploaded."); paintFiles(); }, "Uploading…");
      }, url ? "quiet" : ""),
      url && button("Remove", async (e) => {
        const btn = e.currentTarget;
        if (!(await ask({ title: "Remove " + name + "?", text: "The file is deleted from the website. You would have to upload it again to bring it back.", yes: "Remove" }))) return;
        run(btn, async () => {
          await call("DELETE", K.path + "?" + K.id + "=" + encodeURIComponent(id));
          setStored(K.key(id), "");
          paintFiles();
          toast(name + " removed.");
        });
      }, "quiet danger"));
  }
  function paintFiles() {
    $("formRows").replaceChildren(...FORMS.map(([k, n]) => fileRow("form", k, n)));
    $("guideRows").replaceChildren(...REALMS.map(([k, n]) => fileRow("guide", k, n)));
    $("logoRows").replaceChildren(...REALMS.map(([k, n]) => fileRow("logo", k, n)));
    const hidden = !isOn("guides.open", "on");
    $("guidesHidden").hidden = !hidden;
    $("guidesHidden").textContent = "Study guides are switched off, so visitors can't see these yet. Switch them on under Open and close.";
  }
  // Each file goes to the realm named in its file name; nothing is sent until
  // the matches have been checked.
  $("bulkGuides").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const files = await pick("application/pdf", true);
    if (!files.length) return;
    const match = files.map((f) => {
      const hits = REALMS.filter((r) => f.name.toLowerCase().includes(r[3]));
      return [f, hits.length === 1 ? hits[0] : null];
    });
    const good = match.filter(([, r]) => r);
    const twice = good.find(([, r], i) => good.findIndex((g) => g[1] === r) !== i);
    if (twice) return toast("Two files are for " + twice[1][1] + ". Choose one file per realm.", true);
    if (!good.length) return toast("None of those file names mention a realm. Upload them one at a time instead.", true);
    const lost = match.filter(([, r]) => !r).map(([f]) => f.name);
    if (!(await ask({
      title: "Upload " + plural(good.length, "study guide") + "?",
      text: good.map(([f, r]) => r[1] + ": " + f.name).join("\n") + (lost.length ? "\n\nSkipped, no realm in the name: " + lost.join(", ") : ""),
      yes: "Upload",
    }))) return;
    run(btn, async () => {
      const failed = [];
      for (const [i, [f, r]] of good.entries()) {
        btn.textContent = "Uploading " + (i + 1) + " of " + good.length + "…";
        try { await upload("guide", r[0], f); }
        catch (err) { if (!me) throw err; failed.push(r[1] + " (" + err.message + ")"); }
      }
      paintFiles();
      if (failed.length) throw new Error("Not uploaded: " + failed.join(", "));
      toast(plural(good.length, "study guide") + " uploaded.");
    }, "Uploading…");
  });

  // ------------------------------------------------------------ people and history
  function loadTeam() {
    if (me.owner) loadPeople();
    loadHistory();
  }
  const showPassword = (d) => ask({
    title: "Password for " + d.name,
    text: "Copy it now and send it to them privately. It is not stored, so it can't be shown again.",
    yes: "I've saved it", secret: d.password,
  });
  const USES = { admin: "Full dashboard", registration: "Registration team" };
  async function loadPeople() {
    try {
      const d = await call("GET", "/api/admin/people");
      $("addPerson").disabled = !d.ready;
      $("people").replaceChildren(
        ...(d.people.length ? d.people.map((p) =>
          h("div", { className: "item" },
            h("div", {}, h("strong", {}, p.name), h("small", {}, USES[p.role] + " · signs in at " + (p.role === "admin" ? "/admindashboard" : "/regidash") + " · added " + when(p.created_at))),
            button("New password", async (e) => {
              const btn = e.currentTarget;
              if (!(await ask({ title: "New password for " + p.name + "?", text: "Their old one stops working and they are signed out.", yes: "Make a new one" }))) return;
              run(btn, async () => { await showPassword(await call("POST", "/api/admin/people/" + p.id + "/reset")); loadTeam(); });
            }),
            button("Remove", async (e) => {
              const btn = e.currentTarget;
              if (!(await ask({ title: "Remove " + p.name + "?", text: "Their password stops working and they are signed out straight away.", yes: "Remove" }))) return;
              run(btn, async () => { await call("DELETE", "/api/admin/people/" + p.id); toast(p.name + " removed."); loadTeam(); });
            }, "quiet danger")))
          : [h("p", { className: "soft" }, d.ready ? "Nobody yet. Everyone is using the shared passwords." : d.note)]),
      );
      $("signedIn").replaceChildren(...d.signedIn.map((s) =>
        h("div", { className: "item" }, h("div", {}, h("strong", {}, s.name + (s.you ? " (you)" : "")),
          h("small", {}, s.role + " · since " + when(s.since) + " · last active " + when(s.seen))))));
      $("othersOut").disabled = d.signedIn.length < 2;
    } catch (e) {
      if (me) toast(e.message, true);
    }
  }
  $("addPerson").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const v = await ask({
      title: "Add a person", text: "You get a password to send them.", yes: "Add",
      fields: [{ name: "name", label: "Their name" },
        { name: "role", label: "What they can use", options: [["registration", "Registrations, fees and notes only"], ["admin", "The full dashboard"]] }],
    });
    if (v) run(btn, async () => { await showPassword(await call("POST", "/api/admin/people", v)); loadTeam(); });
  });
  $("othersOut").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!(await ask({ title: "Sign everyone else out?", text: "They can sign in again with their password. Text they have not saved stays on their screen.", yes: "Sign them out" }))) return;
    run(btn, async () => { await call("POST", "/api/admin/sign-out-others"); toast("Everyone else is signed out."); loadTeam(); });
  });

  async function loadHistory() {
    try {
      const d = await call("GET", "/api/admin/activity");
      $("history").replaceChildren(...(d.data.length ? d.data.map(historyRow) : [h("p", { className: "soft" }, d.ready ? "Nothing yet." : d.note)]));
    } catch (e) {
      if (me) toast(e.message, true);
    }
  }
  const short = (v) => (v == null ? "(nothing)" : v === "" ? "(empty)" : v);
  const historyRow = (a) =>
    h("div", { className: "item" },
      h("div", {}, h("strong", {}, a.action + (a.target ? ": " + a.target : "")), h("small", {}, a.who + " · " + when(a.at))),
      a.changes && button("Undo", async (e) => {
        const btn = e.currentTarget;
        if (!(await ask({ title: "Undo this change?", text: "The website goes back to how it was before it.", yes: "Undo" }))) return;
        run(btn, async () => {
          await call("POST", "/api/admin/activity/" + a.id + "/undo");
          await loadContent();
          framed = "";
          toast("Undone. The website is updated.");
          loadHistory();
        });
      }),
      a.changes && h("details", { className: "changes" }, h("summary", {}, "What changed"),
        a.changes.map((c) => h("p", {}, h("strong", {}, c.label), h("br"), h("del", {}, short(c.from)), h("br"), h("ins", {}, short(c.to))))));

  // ------------------------------------------------------------ start
  if (TEAM) {
    document.title = "Registration dashboard | RSIC 2026";
    $("dashName").textContent = $("gateTitle").textContent = "Registration team";
    $("h-text").textContent = "Fees and notes";
    $("textIntro").textContent = "The fees, the registration messages and the registration contact. Edit, then press Save.";
  }
  fetch(URLS.check, { headers: { "X-RSIC-Dash": DASH } })
    .then(async (r) => (r.ok ? unlock(await r.json()) : lock()))
    .catch(lock);
})();
