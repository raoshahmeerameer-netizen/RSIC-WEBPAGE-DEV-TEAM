// The PDF and Excel exports. Fetched only when somebody presses one.
window.rsicExport = ({ realmsOf, realmName, refNo, pkr, say }) => {
  // ---------------------------------------------------------- PDF export
  // A printable record of every delegation: the school, the supervisor,
  // the realms and a row per delegate with their photo. The libraries are
  // only fetched the first time somebody exports.
  // Pinned to an exact version and an exact hash. This page holds the
  // sign-in and students' details, so a CDN that served something
  // other than these bytes must not run here: the browser checks the
  // hash and refuses the script if it does not match.
  const PDF_LIBS = [
    [
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
      "sha512-qZvrmS2ekKPF2mSznTQsxqPgnpkI4DNTlrdUmTzrDgektczlKNRRhy5X5AAOnx5S09ydFYWWNSfcEqDTTHgtNA==",
    ],
    [
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.4/jspdf.plugin.autotable.min.js",
      "sha512-PRJxIx+FR3gPzyBBl9cPt62DD7owFXVcfYv0CRNFAcLZeEYfht/PpPNTKHicPs+hQlULFhH2tTWdoxnd1UGu1g==",
    ],
  ];
  let pdfLibs = null;
  const loadScript = ([src, integrity]) =>
    new Promise((ok, bad) => {
      const el = document.createElement("script");
      el.src = src;
      el.integrity = integrity;
      el.crossOrigin = "anonymous";
      el.onload = ok;
      el.onerror = () =>
        bad(
          new Error(
            "The PDF library would not load, or did not match its expected contents.",
          ),
        );
      document.head.appendChild(el);
    });
  // The spreadsheet library, pinned the same way as the PDF ones: an exact
  // version and an exact hash, because this page holds the sign-in
  // and students' details and a CDN serving other bytes must not run.
  const XLSX_LIB = [
    "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
    "sha512-r22gChDnGvBylk90+2e/ycr3RVrDi8DIOkIGNhJlKfuyQM4tIRAI062MaV8sfjQKYVGjOBaZBOA87z+IhZE9DA==",
  ];
  let xlsxLib = null;
  const ensureXlsx = () =>
    (xlsxLib =
      xlsxLib ||
      (async () => {
        await loadScript(XLSX_LIB);
        if (!window.XLSX) throw new Error("The spreadsheet library did not load.");
      })());

  const ensurePdf = () =>
    (pdfLibs =
      pdfLibs ||
      (async () => {
        for (const src of PDF_LIBS) await loadScript(src);
        if (!window.jspdf || !window.jspdf.jsPDF)
          throw new Error("The PDF library did not load.");
      })());

  // Photos live in the private bucket, so they come back through the
  // admin file route. Square them off so a tall photo is not stretched.
  const photoCache = new Map();
  const squarePhoto = (blob, size) =>
    new Promise((done) => {
      const img = new Image();
      const url = URL.createObjectURL(blob);
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const c = document.createElement("canvas");
        c.width = c.height = size;
        const g = c.getContext("2d");
        g.fillStyle = "#0b1d3b";
        g.fillRect(0, 0, size, size);
        g.drawImage(
          img,
          (img.width - side) / 2,
          (img.height - side) / 2,
          side,
          side,
          0,
          0,
          size,
          size,
        );
        URL.revokeObjectURL(url);
        done(c.toDataURL("image/jpeg", 0.8));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        done(null);
      };
      img.src = url;
    });

  async function photoFor(path) {
    if (!path) return null;
    if (photoCache.has(path)) return photoCache.get(path);
    let out = null;
    try {
      const r = await fetch(
        "/api/admin/file?path=" + encodeURIComponent(path),
        { redirect: "follow" },
      );
      if (r.ok) {
        const blob = await r.blob();
        if (blob.type.indexOf("image/") === 0)
          out = await squarePhoto(blob, 260);
      }
    } catch (e) {
      out = null;
    }
    if (out) photoCache.set(path, out);
    return out;
  }

  const initialsOf = (name) =>
    String(name || "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase();

  async function buildPdf(list) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const M = 44;
    const FULL = W - M * 2;

    const NAVY = [4, 11, 26];
    const PANEL = [11, 29, 59];
    const PINK = [208, 118, 143];
    const CREAM = [243, 238, 232];
    const SOFT = [126, 138, 158];
    const INK = [26, 34, 48];
    const RULE = [223, 227, 233];
    const TINT = [246, 247, 249];

    // ---- every photo first, so the drawing pass can stay synchronous
    const wanted = [];
    list.forEach((r) => {
      const h = r.head_delegate || {};
      if (h.photo) wanted.push(h.photo);
      (Array.isArray(r.delegate_list) ? r.delegate_list : []).forEach((d) => {
        if (d && d.photo) wanted.push(d.photo);
      });
    });
    const unique = [...new Set(wanted)];
    // six at a time, so a long list does not wait on one photo after another
    let next = 0;
    const worker = async () => {
      while (next < unique.length) {
        const n = next++;
        await photoFor(unique[n]);
        say("Collecting photos, " + (n + 1) + " of " + unique.length + "…");
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    noPhoto = unique.filter((p) => !photoCache.get(p)).length;
    const pic = (path) => (path ? photoCache.get(path) || null : null);

    // ---- cover
    doc.setFillColor.apply(doc, NAVY);
    doc.rect(0, 0, W, H, "F");
    doc.setFont("times", "bold");
    doc.setFontSize(44);
    doc.setTextColor.apply(doc, CREAM);
    doc.text("RSIC", M, 148);
    doc.setTextColor.apply(doc, PINK);
    doc.text(".", M + doc.getTextWidth("RSIC"), 148);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10.5);
    doc.setTextColor.apply(doc, SOFT);
    doc.text("Ravi Science & Innovation Competition", M, 170);

    doc.setDrawColor.apply(doc, PINK);
    doc.setLineWidth(2);
    doc.line(M, 196, M + 64, 196);

    doc.setFont("times", "bold");
    doc.setFontSize(30);
    doc.setTextColor.apply(doc, CREAM);
    doc.text("Registrations", M, 238);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor.apply(doc, SOFT);
    doc.text("Exported " + new Date().toLocaleString(), M, 258);

    const heads = list.filter((r) => (r.head_delegate || {}).name).length;
    const people = list.reduce((n, r) => n + (Number(r.delegates) || 0), 0);
    const byStatus = {};
    list.forEach((r) => {
      const k = r.status || "Pending";
      byStatus[k] = (byStatus[k] || 0) + 1;
    });

    const darkTable = {
      theme: "grid",
      margin: { left: M, right: M },
      styles: {
        fontSize: 10,
        cellPadding: { top: 8, bottom: 8, left: 12, right: 12 },
        textColor: CREAM,
        fillColor: PANEL,
        lineColor: [28, 52, 90],
        lineWidth: 0.5,
      },
      headStyles: {
        fillColor: PINK,
        textColor: [6, 18, 38],
        fontStyle: "bold",
      },
      columnStyles: { 1: { halign: "right", fontStyle: "bold" } },
    };

    doc.autoTable(
      Object.assign({}, darkTable, {
        startY: 296,
        head: [["At a glance", ""]],
        body: [
          ["Delegations", String(list.length)],
          ["Delegates in total", String(people)],
          ["With a head delegate on file", String(heads)],
        ]
          .concat(Object.keys(byStatus).map((k) => [k, String(byStatus[k])]))
          .concat([
            [
              "Payments received",
              String(list.filter((r) => r.payment_status === "Received").length),
            ],
            [
              "Amount received",
              pkr(
                list
                  .filter((r) => r.payment_status === "Received")
                  .reduce((n, r) => n + (Number(r.amount_due) || 0), 0),
              ),
            ],
            [
              "Amount outstanding",
              pkr(
                list
                  .filter((r) => r.status === "Confirmed" && r.payment_status !== "Received")
                  .reduce((n, r) => n + (Number(r.amount_due) || 0), 0),
              ),
            ],
          ]),
      }),
    );

    const counts = {};
    list.forEach((r) =>
      realmsOf(r).forEach((k) => (counts[k] = (counts[k] || 0) + 1)),
    );
    const realmRows = Object.keys(counts)
      .sort((a, b) => counts[b] - counts[a])
      .map((k) => [realmName(k), String(counts[k])]);
    if (realmRows.length)
      doc.autoTable(
        Object.assign({}, darkTable, {
          startY: doc.lastAutoTable.finalY + 22,
          head: [["Realm", "Delegations"]],
          body: realmRows,
        }),
      );

    // ---- a page per delegation
    const lightTable = {
      theme: "grid",
      margin: { left: M, right: M },
      styles: {
        fontSize: 9.5,
        cellPadding: { top: 6.5, bottom: 6.5, left: 10, right: 10 },
        textColor: INK,
        lineColor: RULE,
        lineWidth: 0.5,
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: PANEL,
        textColor: CREAM,
        fontStyle: "bold",
        fontSize: 9.5,
      },
      alternateRowStyles: { fillColor: TINT },
    };

    const heading = (y, text) => {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor.apply(doc, PINK);
      doc.text(text, M, y);
      return y + 10;
    };

    list.forEach((r) => {
      doc.addPage();
      const h = r.head_delegate || {};
      const others = Array.isArray(r.delegate_list) ? r.delegate_list : [];

      doc.setFillColor.apply(doc, NAVY);
      doc.rect(0, 0, W, 104, "F");
      doc.setFont("times", "bold");
      doc.setFontSize(19);
      doc.setTextColor.apply(doc, CREAM);
      const nameLines = doc.splitTextToSize(
        String(r.school || "Unnamed school"),
        // room for the status badge, which now carries the payment too
        FULL - 190,
      );
      doc.text(nameLines.slice(0, 2), M, 46);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor.apply(doc, SOFT);
      doc.text(
        refNo(r) +
          "   Registered " +
          (r.created_at ? new Date(r.created_at).toLocaleString() : "Not recorded"),
        M,
        nameLines.length > 1 ? 88 : 72,
      );

      const status =
        (r.status || "Pending") +
        (r.status === "Confirmed"
          ? r.payment_status === "Received"
            ? " · Paid"
            : " · Payment pending"
          : "");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      const pw = doc.getTextWidth(status) + 22;
      doc.setFillColor.apply(doc, PINK);
      doc.roundedRect(W - M - pw, 30, pw, 22, 11, 11, "F");
      doc.setTextColor(6, 18, 38);
      doc.text(status, W - M - pw + 11, 45);

      const keys = realmsOf(r);
      doc.autoTable(
        Object.assign({}, lightTable, {
          startY: 128,
          head: [["The school", ""]],
          body: [
            ["School", r.school],
            ["School email", r.school_email],
            ["Team name", r.team_name],
            ["Delegates", r.delegates],
            ["Realms chosen", keys.length],
            ["Amount due", r.amount_due != null ? pkr(r.amount_due) : ""],
            [
              "Fee",
              r.fee_tier === "early" ? "Early bird" : r.fee_tier === "normal" ? "Normal" : "",
            ],
            [
              "Payment",
              r.payment_status === "Received"
                ? "Received" +
                  (r.payment_received_at
                    ? " " + new Date(r.payment_received_at).toLocaleDateString()
                    : "")
                : r.status === "Confirmed"
                  ? "Pending"
                  : "",
            ],
          ].filter((row) => row[1] != null && row[1] !== ""),
          columnStyles: {
            0: { cellWidth: 150, textColor: SOFT },
            1: { fontStyle: "bold" },
          },
        }),
      );

      doc.autoTable(
        Object.assign({}, lightTable, {
          startY: doc.lastAutoTable.finalY + 20,
          head: [["Supervisor", ""]],
          body: [
            ["Name", r.supervisor_name || r.contact_name],
            ["Number", r.supervisor_phone || r.phone],
            ["Email", r.supervisor_email || r.contact_email],
          ].filter((row) => row[1]),
          columnStyles: {
            0: { cellWidth: 150, textColor: SOFT },
            1: { fontStyle: "bold" },
          },
        }),
      );

      if (keys.length) {
        const per = 3;
        const body = [];
        for (let i = 0; i < keys.length; i += per)
          body.push(
            keys
              .slice(i, i + per)
              .map(realmName)
              .concat(new Array(per).fill(""))
              .slice(0, per),
          );
        doc.autoTable(
          Object.assign({}, lightTable, {
            startY: doc.lastAutoTable.finalY + 20,
            head: [[{ content: "Realms", colSpan: per }]],
            body: body,
            styles: Object.assign({}, lightTable.styles, { fontSize: 9 }),
            alternateRowStyles: { fillColor: [255, 255, 255] },
          }),
        );
      }

      // ---- head delegate, photo beside the details
      let y = doc.lastAutoTable.finalY + 26;
      if (y > H - 190) {
        doc.addPage();
        y = 56;
      }
      y = heading(y, "Head delegate");

      const box = 74;
      const img = pic(h.photo);
      doc.setFillColor.apply(doc, PANEL);
      doc.roundedRect(M, y, box, box, 6, 6, "F");
      if (img) doc.addImage(img, "JPEG", M, y, box, box);
      else {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(20);
        doc.setTextColor.apply(doc, PINK);
        doc.text(initialsOf(h.name) || "?", M + box / 2, y + box / 2 + 7, {
          align: "center",
        });
      }

      const headRows = [
        ["Name", h.name],
        ["Email", h.email],
        ["Number", h.phone],
        ["Student CNIC", h.cnic],
        ["Parent CNIC", h.parentCnic],
      ].filter((row) => row[1]);
      if (!headRows.length) {
        // an older registration from before these fields existed
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9.5);
        doc.setTextColor.apply(doc, SOFT);
        doc.text("Not on file.", M + box + 14, y + 18);
      }
      doc.autoTable(
        Object.assign({}, lightTable, {
          startY: y,
          margin: { left: M + box + 14, right: M },
          head: false,
          body: [
            ["Name", h.name],
            ["Email", h.email],
            ["Number", h.phone],
            ["Student CNIC", h.cnic],
            ["Parent CNIC", h.parentCnic],
          ].filter((row) => row[1]),
          styles: Object.assign({}, lightTable.styles, {
            fontSize: 9,
            cellPadding: { top: 4.6, bottom: 4.6, left: 10, right: 10 },
          }),
          columnStyles: {
            0: { cellWidth: 104, textColor: SOFT },
            1: { fontStyle: "bold" },
          },
        }),
      );

      // ---- the rest of the delegation
      if (others.length) {
        let y2 = Math.max(doc.lastAutoTable.finalY, y + box) + 26;
        // rather than splitting the table and leaving a page nearly
        // empty, start it fresh when the whole thing will not fit
        if (y2 + 34 + others.length * 64 > H - 46) {
          doc.addPage();
          y2 = 56;
        }
        y2 = heading(y2, "The other delegates");

        const shots = others.map((d) => pic(d && d.photo));
        doc.autoTable(
          Object.assign({}, lightTable, {
            startY: y2,
            head: [
              ["#", "", "Name", "Email", "Number", "Student CNIC", "Parent CNIC"],
            ],
            body: others.map((d, i) => [
              String(i + 2),
              "",
              (d && d.name) || "",
              (d && d.email) || "",
              (d && d.phone) || "",
              (d && d.cnic) || "",
              (d && d.parentCnic) || "",
            ]),
            styles: Object.assign({}, lightTable.styles, {
              fontSize: 8.5,
              cellPadding: { top: 8, bottom: 8, left: 6, right: 6 },
              valign: "middle",
            }),
            columnStyles: {
              0: { cellWidth: 22, halign: "center", textColor: SOFT },
              1: { cellWidth: 58 },
              2: { cellWidth: 84, fontStyle: "bold" },
              3: { cellWidth: 108 },
              // a CNIC is 15 characters and must not wrap
              4: { cellWidth: 78 },
              5: { cellWidth: 78 },
              6: { cellWidth: 78 },
            },
            didParseCell: (d) => {
              if (d.section === "body") d.cell.styles.minCellHeight = 64;
            },
            didDrawCell: (d) => {
              if (d.section !== "body" || d.column.index !== 1) return;
              const side = 50;
              const x = d.cell.x + (d.cell.width - side) / 2;
              const yy = d.cell.y + (d.cell.height - side) / 2;
              const shot = shots[d.row.index];
              doc.setFillColor.apply(doc, PANEL);
              doc.roundedRect(x, yy, side, side, 5, 5, "F");
              if (shot) doc.addImage(shot, "JPEG", x, yy, side, side);
              else {
                doc.setFont("helvetica", "bold");
                doc.setFontSize(14);
                doc.setTextColor.apply(doc, PINK);
                doc.text(
                  initialsOf(others[d.row.index] && others[d.row.index].name) ||
                    "?",
                  x + side / 2,
                  yy + side / 2 + 5,
                  { align: "center" },
                );
              }
            },
          }),
        );
      }
    });

    // ---- page numbers, skipping the cover
    const pages = doc.internal.getNumberOfPages();
    for (let i = 2; i <= pages; i++) {
      doc.setPage(i);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor.apply(doc, SOFT);
      doc.text("RSIC 2026 \u00b7 Registrations", M, H - 24);
      doc.text(i - 1 + " of " + (pages - 1), W - M, H - 24, {
        align: "right",
      });
    }

    return doc;
  }

  const day = () => new Date().toISOString().slice(0, 10);

  // how many photos are on file but would not load, for the dashboard to say
  let noPhoto = 0;

  async function pdf(rows) {
    await ensurePdf();
    const doc = await buildPdf(rows);
    doc.save("rsic-registrations-" + day() + ".pdf");
    return { noPhoto };
  }

  async function xlsx(rows) {
    await ensureXlsx();

    // One row per PERSON, not per delegation. A delegate used to get
    // their own five columns, so a delegation of seven ran to 48 of
    // them. A person per row fits on a screen and sorts and filters
    // the way a spreadsheet is meant to; filter Role to the head and
    // you have one row per delegation again.
    const head = [
      "No.", "Registered", "Status",
      "Payment", "Amount due (PKR)", "Fee", "Payment received",
      "School", "School email", "Team name",
      "Supervisor", "Supervisor number", "Supervisor email",
      "Delegates", "Realm count", "Realms",
      "Role", "Name", "Email", "Number",
      "Student CNIC", "Parent CNIC", "Photo on file",
    ];

    // Sorts correctly as text, unlike a locale string.
    const stamp = (v) => {
      if (!v) return "";
      const d = new Date(v);
      if (isNaN(d)) return "";
      const pad = (n) => String(n).padStart(2, "0");
      return (
        d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
        " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
      );
    };

    const lines = [];
    rows.forEach((r) => {
      const keys = realmsOf(r);
      const list = Array.isArray(r.delegate_list) ? r.delegate_list : [];
      const delegation = [
        refNo(r), stamp(r.created_at), r.status || "Pending",
        r.payment_status === "Received" ? "Received" : "Pending",
        r.amount_due != null ? r.amount_due : "",
        r.fee_tier === "early" ? "Early bird" : r.fee_tier === "normal" ? "Normal" : "",
        stamp(r.payment_received_at),
        r.school, r.school_email, r.team_name,
        r.supervisor_name || r.contact_name,
        r.supervisor_phone || r.phone,
        r.supervisor_email || r.contact_email,
        r.delegates, keys.length, keys.map(realmName).join(", "),
      ];
      const person = (role, q) => [
        ...delegation, role, q.name, q.email, q.phone,
        q.cnic, q.parentCnic, q.photo ? "Yes" : "No",
      ];
      lines.push(person("Head delegate", r.head_delegate || {}));
      list.forEach((d, i) => lines.push(person("Delegate " + (i + 2), d || {})));
    });

    const table = [head, ...lines].map((row) =>
      row.map((v) => (v == null ? "" : String(v))),
    );
    const sheet = XLSX.utils.aoa_to_sheet(table);

    // Every cell is written as text. Excel then keeps the leading zero
    // on 03001234567, leaves a CNIC alone instead of reading it as a
    // date, and never runs a cell that happens to start with = + - @,
    // which matters because these names come from the public form.
    const last = XLSX.utils.encode_cell({ r: table.length - 1, c: head.length - 1 });
    Object.keys(sheet).forEach((ref) => {
      if (ref[0] === "!") return;
      sheet[ref].t = "s";
    });

    // The sheet opened tightly packed and every column had to be
    // widened by hand, so each one is sized to its own longest value.
    sheet["!cols"] = head.map((title, c) => {
      const longest = table.reduce(
        (n, row) => Math.max(n, (row[c] || "").length),
        title.length,
      );
      return { wch: Math.min(Math.max(longest + 4, 12), 46) };
    });
    // A roomier header and rows that do not need dragging open.
    sheet["!rows"] = table.map((_, i) => ({ hpt: i === 0 ? 30 : 22 }));
    // Sort and filter straight from the header. Freezing the header
    // row is not possible here: SheetJS's free build writes no pane
    // element whatever form you give !freeze, checked against the
    // generated XML, so it was left out rather than left dead.
    sheet["!autofilter"] = { ref: "A1:" + last };

    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Registrations");
    XLSX.writeFile(
      book,
      "rsic-registrations-" + new Date().toISOString().slice(0, 10) + ".xlsx",
    );
    return { noPhoto: 0 };
  }

  return { pdf, xlsx };
};
