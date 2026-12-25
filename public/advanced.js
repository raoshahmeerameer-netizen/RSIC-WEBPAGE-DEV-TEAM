// The click-to-edit page. Signed in by the dashboard's cookie.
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

  // The same Express app serves this page and the API, on any port.
  const API = (p) => p;

  const PAGES = [
    ["Home", "/"],
    ["About", "/about"],
    ["Realms", "/realms"],
    ["Experience", "/experience"],
    ["Team", "/team"],
    ["Code of Conduct", "/conduct"],
    ["Updates", "/updates"],
    ["Media", "/media"],
    ["Register", "/register"],
    ["Invitation", "/invitation"],
    ["Privacy policy", "/privacy"],
    ["Terms", "/terms"],
    ["Refunds and cancellation", "/refunds"],
    ["Realm: Project Nexus", "/realms/nexus"],
    ["Realm: Gaia's Exchange", "/realms/gaias-exchange"],
    ["Realm: Cartesian", "/realms/cartesian"],
    ["Realm: Watson Street", "/realms/watson-street"],
    ["Realm: Curie's Chamber", "/realms/curies-chamber"],
    ["Realm: Astral Axiom", "/realms/astral-axiom"],
    ["Realm: Hypatia's Enclave", "/realms/hypatias-enclave"],
    ["Realm: Pterion's Sanctum", "/realms/pterions-sanctum"],
    ["Realm: Joker's Act", "/realms/jokers-act"],
    ["Realm: Athena's Bench", "/realms/athenas-bench"],
    ["Realm: Theseus' Circuit", "/realms/theseus-circuit"],
    ["Team: Khadija Akbar", "/team/khadija-akbar"],
    ["Team: Syeda Sabika Ali", "/team/syeda-sabika-ali"],
    ["Team: Ilma Fatima", "/team/ilma-fatima"],
    ["Team: Alizah Fatima Kazmi", "/team/alizah-fatima-kazmi"],
    ["Team: Zayna Fatima", "/team/zayna-fatima"],
    ["Team: Laveazay Qasim Khan", "/team/laveazay-qasim-khan"],
    ["Team: Hussain Khan", "/team/hussain-khan"],
    ["Team: Meerab Hassan", "/team/meerab-hassan"],
  ];

  let content = {};
  let current = null; // the piece being edited

  // Elements that only ever hold a phrase inside a sentence. An element
  // that carries its own text and nothing but these is edited whole, so
  // "Ten worlds. *One event.*" stays one piece.
  const INLINE = new Set([
    "EM", "I", "B", "STRONG", "SMALL", "SPAN", "A", "CODE", "SUP", "SUB", "U",
  ]);
  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "CANVAS", "SVG", "NOSCRIPT", "IFRAME", "OPTION",
    "INPUT", "TEXTAREA", "SELECT", "TITLE", "IMG", "BR", "HR",
  ]);
  // Parts the site's own script rewrites after load. Editing them would
  // be undone the moment the page runs, so they are left alone.
  const SKIP_INSIDE = [
    ".logo", ".wm", "[data-countdown]", ".countdown-grid", ".hero h1",
    "#peopleList", "#realmTally", "#regStatus", "#delegatesHint",
    "#formsNone", ".lab-pattern", ".glyph", "svg",
    "#regAmount", "button[type=submit]", ".lab-caption",
    "[data-countdown-label]", "[data-early-bird-date]",
    ".early-bird-closed", ".copy-mail",
  ].join(",");

  // The stored form of a piece of text: the words, with *stars* around
  // anything already italic, so saving never drops the pink phrase.
  function toSource(el) {
    let out = "";
    el.childNodes.forEach((n) => {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.tagName === "EM" || n.tagName === "I")
        out += "*" + n.textContent + "*";
      else out += n.textContent;
    });
    return out.replace(/\s+/g, " ").trim();
  }

  // body > tag:nth-of-type(n) > ... . Position based, because these
  // pieces have no name of their own in the database.
  function pathOf(el) {
    const parts = [];
    for (let n = el; n && n.tagName !== "BODY"; n = n.parentElement) {
      let i = 1;
      for (let sib = n.previousElementSibling; sib; sib = sib.previousElementSibling)
        if (sib.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    }
    return "body>" + parts.join(">");
  }

  function pageKey(doc) {
    return (doc.location.pathname || "/").replace(/\/+$/, "") || "/";
  }

  // A piece of text is an element that carries its own words and whose
  // children are only inline dressing. Anything bigger is descended into,
  // so you get the sentence rather than the whole section.
  function collect(doc) {
    const found = [];
    const page = pageKey(doc);

    const walk = (el) => {
      if (!el || SKIP_TAGS.has(el.tagName)) return;

      const kids = [...el.children];
      const ownText = [...el.childNodes].some(
        (n) => n.nodeType === 3 && n.nodeValue.trim(),
      );
      const dressingOnly = kids.every(
        (k) => INLINE.has(k.tagName) && !k.children.length,
      );
      const named = el.dataset && (el.dataset.cms || el.dataset.cmsRich);
      // A sentence holding a named field, like the early bird line with
      // its fee inside, is not one piece: saving it whole would flatten
      // the fee into plain text. Offer the named parts inside instead.
      const holdsNamed = !named && el.querySelector("[data-cms]");

      if (
        (named || (ownText && dressingOnly && !holdsNamed)) &&
        el.textContent.trim()
      ) {
        if (!el.querySelector("br")) {
          const source = toSource(el);
          found.push({
            el,
            kind: named ? "cms" : "auto",
            key:
              named ||
              "auto:" +
                (el.closest(".site-head,.site-foot") ? "*" : page) +
                "::" +
                pathOf(el),
            label: source.slice(0, 60),
            source,
          });
        }
        return; // do not also offer the pieces inside it
      }
      kids.forEach(walk);
    };

    [...doc.body.children].forEach(walk);
    return found.filter((p) => !p.el.closest(SKIP_INSIDE));
  }

  async function loadContent() {
    const r = await fetch(API("/api/content"));
    const d = await r.json();
    content = d.content || {};
  }

  function say(msg, good) {
    const el = $("advMsg");
    el.textContent = msg;
    el.className = "adv-msg " + (good ? "good" : "bad");
  }

  function closeEditor() {
    current = null;
    $("advWrap").classList.remove("editing");
    say("", true);
  }

  function openEditor(piece) {
    current = piece;
    const stored = content[piece.key];
    $("advTitle").textContent =
      piece.kind === "cms" ? "Named field" : "Text on this page";
    $("advKind").textContent =
      piece.kind === "cms"
        ? "Also in the dashboard's Site text tab"
        : piece.key.slice(0, 7) === "auto:*:"
          ? "Header or footer, so this changes on every page"
          : "Tied to where it sits on the page";
    $("advKey").textContent = piece.key;
    // a named field keeps whatever is stored; a picked piece starts from
    // the words already on the page
    $("advValue").value =
      stored != null && stored !== "" ? stored : piece.source;
    $("advReset").hidden = !(piece.kind === "auto" && stored != null);
    $("advWrap").classList.add("editing");
    say("", true);
    $("advValue").focus();
  }

  // The page fills in its saved text and rewrites parts of itself only
  // after load. Reading it before then labels pieces with the wrong key,
  // so wait for its rsic:content signal, plus a beat for the handlers
  // that run after it. If the backend is down the signal never comes.
  function frameSettled(frame) {
    return new Promise((resolve) => {
      const win = frame.contentWindow;
      const later = () => setTimeout(resolve, 300);
      if (!win || win.RSIC_CONTENT) return later();
      const timer = setTimeout(resolve, 4000);
      win.document.addEventListener(
        "rsic:content",
        () => {
          clearTimeout(timer);
          later();
        },
        { once: true },
      );
    });
  }

  async function wireFrame() {
    const frame = $("advFrame");
    await frameSettled(frame);
    const doc = frame.contentDocument;
    if (!doc) return;

    const style = doc.createElement("style");
    style.textContent =
      ".adv-pick{outline:1px dashed rgba(208,118,143,.5);outline-offset:3px;cursor:pointer}" +
      ".adv-pick.adv-auto{outline-color:rgba(127,176,230,.5)}" +
      ".adv-pick:hover{outline:2px solid #d0768f;background:rgba(208,118,143,.12)}" +
      ".adv-pick.adv-auto:hover{outline-color:#7fb0e6;background:rgba(127,176,230,.12)}" +
      ".adv-pick.adv-live{outline:2px solid #e7a3b6}";
    doc.head.appendChild(style);

    const pieces = collect(doc);
    pieces.forEach((p) => {
      p.el.classList.add("adv-pick");
      if (p.kind === "auto") p.el.classList.add("adv-auto");
    });

    doc.addEventListener(
      "click",
      (e) => {
        const el = e.target.closest(".adv-pick");
        if (el || e.target.closest("a")) {
          e.preventDefault();
          e.stopPropagation();
        }
        if (!el) return;
        doc
          .querySelectorAll(".adv-live")
          .forEach((n) => n.classList.remove("adv-live"));
        el.classList.add("adv-live");
        const piece = pieces.find((p) => p.el === el);
        if (piece) openEditor(piece);
      },
      true,
    );

    const named = pieces.filter((p) => p.kind === "cms").length;
    $("advCount").textContent =
      pieces.length +
      " pieces of text here: " +
      named +
      " named, " +
      (pieces.length - named) +
      " picked off the page. Click one to change it.";
  }

  function show(path, btn) {
    document
      .querySelectorAll(".adv-page")
      .forEach((b) => b.classList.toggle("active", b === btn));
    closeEditor();
    $("advFrame").src = path + "?adv=" + Date.now();
  }

  function reloadFrame() {
    const f = $("advFrame");
    f.src = f.src.replace(/([?&]adv=)\d+/, "$1" + Date.now());
  }

  $("advFrame").addEventListener("load", wireFrame);

  $("advPages").replaceChildren(
    ...PAGES.map(([label, path], i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "adv-page" + (i === 0 ? " active" : "");
      b.textContent = label;
      b.addEventListener("click", () => show(path, b));
      return b;
    }),
  );

  $("advCancel").addEventListener("click", closeEditor);

  $("advSave").addEventListener("click", async () => {
    if (!current) return;
    const value = $("advValue").value;
    const piece = current;
    $("advSave").disabled = true;
    say("Saving...", true);
    try {
      const r =
        piece.kind === "cms"
          ? await fetch(API("/api/content"), {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                ...DASH,
              },
              body: JSON.stringify({ updates: { [piece.key]: value } }),
            })
          : await fetch(API("/api/content/auto"), {
              method: "PUT",
              headers: {
                "Content-Type": "application/json",
                ...DASH,
              },
              body: JSON.stringify({
                key: piece.key,
                value,
                label: piece.label,
              }),
            });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Could not save.");
      content[piece.key] = value;
      say("Saved. It is live on the site.", true);
      $("advReset").hidden = piece.kind !== "auto";
      reloadFrame();
    } catch (e) {
      say(e.message, false);
    } finally {
      $("advSave").disabled = false;
    }
  });

  $("advReset").addEventListener("click", async () => {
    if (!current || current.kind !== "auto") return;
    const piece = current;
    $("advReset").disabled = true;
    say("Putting it back...", true);
    try {
      const r = await fetch(
        API("/api/content/auto?key=" + encodeURIComponent(piece.key)),
        { method: "DELETE", headers: DASH },
      );
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Could not reset it.");
      delete content[piece.key];
      $("advValue").value = piece.source;
      $("advReset").hidden = true;
      say("Back to the original wording.", true);
      reloadFrame();
    } catch (e) {
      say(e.message, false);
    } finally {
      $("advReset").disabled = false;
    }
  });

  loadContent().then(() =>
    show("/", document.querySelector(".adv-page")),
  );
})();
