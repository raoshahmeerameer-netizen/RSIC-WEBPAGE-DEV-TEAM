// The confirmation email page. Signed in by the dashboard's cookie.
(async function () {
  const DASH = { "X-RSIC-Dash": "admin" };
  const $ = (id) => document.getElementById(id);
  const signedIn = await fetch("/api/admin/check", { headers: DASH })
    .then((r) => r.ok)
    .catch(() => false);
  if (!signedIn) {
    $("gate").hidden = false;
    return;
  }
  $("app").hidden = false;
  $("saveBtn").hidden = false;
  $("testBtn").hidden = false;

  // The same Express app serves this page and the API, so a relative
  // path is always right, on the live site and on any local port.
  const request = async (path, options = {}) => {
    const res = await fetch(path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...DASH,
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error("Signed out. Sign in on the dashboard again.");
    }
    if (!res.ok) throw new Error(data.error || "That did not work.");
    return data;
  };

  const say = (text, good) => {
    ["msg", "msg2"].forEach((id) => {
      $(id).textContent = text || "";
      $(id).className = "msg " + (good ? "good" : "bad");
    });
  };

  let groups = [];
  const boxes = new Map();
  // every other word, and the settings the email shares with the site
  const extra = new Map();
  let saved = {};

  const addField = (wrap, key, label, value, opts) => {
    const f = document.createElement("div");
    f.className = "field";
    const l = document.createElement("label");
    l.htmlFor = "x-" + key;
    l.textContent = label + (opts.optional ? " (optional)" : "");
    const input = document.createElement(
      opts.multiline ? "textarea" : "input",
    );
    if (!opts.multiline) input.type = "text";
    input.id = "x-" + key;
    input.value = value;
    if (opts.fallback) input.placeholder = opts.fallback;
    input.addEventListener("input", schedulePreview);
    f.append(l, input);
    wrap.append(f);
    extra.set(key, input);
  };

  const buildNotes = (slots, positions, values) => {
    // "notes" is already the closing paragraphs' box, so not that id
    const wrap = $("specialNotes");
    wrap.replaceChildren();
    for (let i = 1; i <= slots; i++) {
      const sec = document.createElement("div");
      sec.className = "group";
      const head = document.createElement("div");
      head.className = "group-head";
      const title = document.createElement("span");
      title.className = "group-title";
      title.textContent = "Note " + i;
      head.append(title);
      sec.append(head);

      const textKey = "email.confirm.note" + i + ".text";
      addField(sec, textKey, "What it says", values[textKey] || "", {
        multiline: true,
      });

      const atKey = "email.confirm.note" + i + ".at";
      const f = document.createElement("div");
      f.className = "field";
      const l = document.createElement("label");
      l.htmlFor = "x-" + atKey;
      l.textContent = "Where it goes";
      const sel = document.createElement("select");
      sel.id = "x-" + atKey;
      positions.forEach((p) => {
        const o = document.createElement("option");
        o.value = p[0];
        o.textContent = p[1];
        sel.append(o);
      });
      sel.value = values[atKey] || "after_intro";
      if (!sel.value) sel.value = "after_intro";
      sel.addEventListener("change", schedulePreview);
      f.append(l, sel);
      sec.append(f);
      extra.set(atKey, sel);

      wrap.append(sec);
    }
  };

  const buildWording = (wording, shared, links, values) => {
    const wrap = $("wording");
    wrap.replaceChildren();
    wording.forEach((g) => {
      const sec = document.createElement("div");
      sec.className = "group";
      const head = document.createElement("div");
      head.className = "group-head";
      const title = document.createElement("span");
      title.className = "group-title";
      title.textContent = g.title;
      head.append(title);
      sec.append(head);
      g.items.forEach((it) => {
        const key = "email.confirm.w." + it[0];
        addField(sec, key, it[1], values[key] || "", {
          fallback: it[2],
          optional: !!it[3],
        });
      });
      wrap.append(sec);
    });
    $("links").replaceChildren();
    links.forEach((s) => addField($("links"), s[0], s[1], values[s[0]] || "", {}));
    const sharedWrap = $("shared");
    sharedWrap.replaceChildren();
    shared.forEach((s) =>
      addField(sharedWrap, s[0], s[1], values[s[0]] || "", {
        multiline: !!s[2],
      }),
    );
  };

  // The draft the page is showing, in the same shape the server stores.
  const draft = () => ({
    ...Object.fromEntries(
      [...extra.entries()].map(function (pair) {
        return [pair[0], pair[1].value];
      }),
    ),
    "email.confirm.enabled": $("enabled").checked ? "on" : "off",
    "email.confirm.subject": $("subject").value,
    "email.confirm.intro": $("intro").value,
    "email.confirm.notes": $("notes").value,
    "email.confirm.signoff": $("signoff").value,
    "email.confirm.fields": [...boxes.entries()]
      .filter(function (pair) {
        return pair[1].checked;
      })
      .map(function (pair) {
        return pair[0];
      })
      .join(","),
  });

  const buildGroups = (chosen) => {
    const picked = new Set(chosen);
    const wrap = $("groups");
    wrap.replaceChildren();
    groups.forEach((g) => {
      const sec = document.createElement("div");
      sec.className = "group";

      const head = document.createElement("div");
      head.className = "group-head";
      const title = document.createElement("span");
      title.className = "group-title";
      title.textContent = g.title;
      const toggle = document.createElement("button");
      toggle.className = "linkish";
      toggle.type = "button";
      toggle.textContent = "all or none";
      toggle.addEventListener("click", () => {
        const ids = g.fields.map((f) => f[0]);
        const allOn = ids.every((id) => boxes.get(id).checked);
        ids.forEach((id) => (boxes.get(id).checked = !allOn));
        schedulePreview();
      });
      head.append(title, toggle);
      sec.append(head);

      g.fields.forEach((f) => {
        const l = document.createElement("label");
        l.className = "check";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = picked.has(f[0]);
        box.addEventListener("change", schedulePreview);
        const span = document.createElement("span");
        span.textContent = f[1];
        l.append(box, span);
        sec.append(l);
        boxes.set(f[0], box);
      });

      wrap.append(sec);
    });
  };

  let timer = null;
  const schedulePreview = () => {
    clearTimeout(timer);
    timer = setTimeout(refreshPreview, 350);
  };

  let view = "html";
  let last = { html: "", text: "", subject: "" };

  const paint = () => {
    $("previewSubject").textContent = last.subject || "...";
    $("preview").hidden = view !== "html";
    $("previewText").hidden = view !== "text";
    if (view === "html") $("preview").srcdoc = last.html;
    else $("previewText").textContent = last.text;
  };

  const refreshPreview = async () => {
    try {
      last = await request("/api/admin/email-preview", {
        method: "POST",
        body: JSON.stringify({ draft: draft() }),
      });
      paint();
    } catch (err) {
      say(err.message, false);
    }
  };

  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      document
        .querySelectorAll(".tab")
        .forEach((x) => x.classList.toggle("on", x === t));
      view = t.dataset.view;
      paint();
    }),
  );

  ["subject", "intro", "notes", "signoff"].forEach((id) =>
    $(id).addEventListener("input", schedulePreview),
  );
  $("enabled").addEventListener("change", schedulePreview);

  $("saveBtn").addEventListener("click", async () => {
    $("saveBtn").disabled = true;
    say("Saving...", true);
    try {
      // only what changed since the page loaded or last saved, since
      // each setting is its own write
      const now = draft();
      const changed = Object.fromEntries(
        Object.entries(now).filter(function (pair) {
          return saved[pair[0]] !== pair[1];
        }),
      );
      if (Object.keys(changed).length)
        await request("/api/content", {
          method: "PATCH",
          body: JSON.stringify({ updates: changed }),
        });
      saved = now;
      say("Saved. The next approval uses this.", true);
    } catch (err) {
      say(err.message, false);
    }
    $("saveBtn").disabled = false;
  });

  // leaving with changes that were never saved asks first
  addEventListener("beforeunload", (e) => {
    const now = draft();
    if (Object.keys(saved).some((k) => saved[k] !== now[k])) e.preventDefault();
  });

  const sendTest = async () => {
    $("testBtn").disabled = $("testBtn2").disabled = true;
    say("Sending...", true);
    try {
      const r = await request("/api/admin/email-test", {
        method: "POST",
        body: JSON.stringify({ draft: draft() }),
      });
      if (r.ok)
        say("Sent to " + r.to.join(" and ") + ". Check that inbox.", true);
      else say(r.error, false);
    } catch (err) {
      say(err.message, false);
    }
    $("testBtn").disabled = $("testBtn2").disabled = false;
  };
  $("testBtn").addEventListener("click", sendTest);
  $("testBtn2").addEventListener("click", sendTest);

  (async () => {
    try {
      const cfg = await request("/api/admin/email-config");
      groups = cfg.groups || [];
      const v = cfg.values || {};
      $("enabled").checked =
        String(v["email.confirm.enabled"] || "on").toLowerCase() === "on";
      $("subject").value = v["email.confirm.subject"] || "";
      $("intro").value = v["email.confirm.intro"] || "";
      $("notes").value = v["email.confirm.notes"] || "";
      $("signoff").value = v["email.confirm.signoff"] || "";
      buildGroups(cfg.fields || []);
      buildNotes(cfg.noteSlots || 0, cfg.notePositions || [], v);
      buildWording(cfg.wording || [], cfg.shared || [], cfg.links || [], v);
      saved = draft();
      if (cfg.mailUser)
        $("testTo").textContent = cfg.mailUser;
      if (!cfg.mailReady)
        say(
          "Sending is not switched on yet: the mailbox address and password are still missing in Hostinger. Everything here still saves, and the preview works.",
          false,
        );
      await refreshPreview();
    } catch (err) {
      say(err.message, false);
    }
  })();
})();
