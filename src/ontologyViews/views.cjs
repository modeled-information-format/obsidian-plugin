/* Ontology views: render an ontology profile (ontology-profile.schema.json, profileVersion 1) as HTML and SVG.
 *
 * Every render function is pure: profile in, string out, no DOM and no dependency, so the same file runs in Node for
 * tests, in the local page, and in the Obsidian plugin. Colors come only from CSS custom properties (--ov-*), which
 * each host maps to its own theme. bind() adds hover and click to rendered markup; the host supplies open(path).
 * The views that redraw themselves (the atlas card, the Lens) insert markup through setHTML, which a host may replace.
 */
/* global module -- the UMD wrapper exports through CommonJS when it is loaded that way */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OntologyViews = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var PROFILE_VERSION = 1;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(n) { return Number(n || 0).toLocaleString("en-US"); }
  function pct(x) { return Math.round(100 * (x || 0)) + "%"; }
  /** 0..1 intensity for a count, on a log scale against the largest count shown. */
  function level(n, top) { return n ? Math.max(0.15, Math.min(1, Math.log10(n + 1) / Math.log10((top || 1) + 1))) : 0; }

  /** How the views that redraw themselves put markup into an element: parsed as inert HTML, then moved in. The markup
   * is the views' own, with every profile value escaped. A host may replace it. */
  var api = { setHTML: function (el, html) {
    var body = new DOMParser().parseFromString("<body>" + html + "</body>", "text/html").body;
    while (el.firstChild) el.removeChild(el.firstChild);
    while (body.firstChild) el.appendChild(body.firstChild);
  } };

  function check(p) {
    if (!p || p.profileVersion !== PROFILE_VERSION) throw new Error("ontology profile version " + (p && p.profileVersion) + " is not " + PROFILE_VERSION);
    return p;
  }

  /** The headline measures as tiles. */
  function healthTiles(p) {
    check(p);
    var m = p.measures;
    var tiles = [
      [m.typesUsed + " of " + m.typesDefined, "entity types used by a document, note, or entity file", ""],
      [m.relationshipsUsed + " of " + m.relationshipsDefined, "relationship types used at least once", ""],
      [pct(m.relatesToShare), "of " + fmt(m.links) + " links are untyped relates-to", m.relatesToShare > 0.5 ? "ov-warn" : ""],
      [fmt(m.undeclaredLinks), "links the ontology does not declare", m.undeclaredLinks ? "ov-alert" : ""],
    ];
    // A producer that does not split the measure writes neither field, and the tiles are left out.
    if (typeof m.relatesToStated === "number") tiles.push(
      [fmt(m.relatesToStated), "relates-to links whose document states a typed relationship: safe to type", m.relatesToStated ? "ov-warn" : ""],
      [fmt(typeof m.relatesToUnstated === "number" ? m.relatesToUnstated : Math.max(0, (m.relatesToTypable || 0) - m.relatesToStated)),
        "relates-to links where a type is on offer and no document states it: a person must judge", ""]);
    tiles.push(
      [fmt(m.gapsOpen), "ontology gaps open", m.gapsOpen ? "ov-warn" : ""],
      [fmt(m.ledgerAccepted || 0), "ledger additions accepted, " + fmt(m.ledgerReverted || 0) + " reverted, " + fmt(m.ledgerOpen || 0) + " open", ""]);
    return '<div class="ov-tiles">' + tiles.map(function (t) {
      return '<div class="ov-tile ' + t[2] + '"><div class="ov-big">' + esc(t[0]) + '</div><div class="ov-small">' + esc(t[1]) + "</div></div>";
    }).join("") + "</div>";
  }

  /** The share of each relationship type among all links, as one stacked bar. */
  function linkMix(p, opts) {
    check(p);
    var w = (opts && opts.width) || 960, h = 40, total = p.measures.links || 1, x = 0;
    var rels = p.relationships.filter(function (r) { return r.count; }).sort(function (a, b) { return b.count - a.count; });
    var seen = {}, parts = [];
    rels.forEach(function (r, i) {
      if (seen[r.name]) return; seen[r.name] = 1;
      var rw = w * r.count / total;
      var cls = r.name === "relates-to" ? "ov-mix-untyped" : "ov-mix-" + Math.min(i, 6);
      parts.push('<rect class="' + cls + '" x="' + x.toFixed(1) + '" y="0" width="' + rw.toFixed(1) + '" height="' + h + '"><title>' +
        esc(r.name + ": " + fmt(r.count) + " (" + pct(r.count / total) + ")") + "</title></rect>");
      if (rw > 90) parts.push('<text class="ov-mix-label" x="' + (x + 8).toFixed(1) + '" y="25">' + esc(r.name) + "</text>");
      x += rw;
    });
    return '<svg class="ov-mix" viewBox="0 0 ' + w + " " + h + '" width="100%" role="img" aria-label="Link mix by relationship type">' + parts.join("") + "</svg>";
  }

  /** Which types link to which (typed links only), against what the ontology declares. */
  function usageMatrix(p, opts) {
    check(p);
    var limit = (opts && opts.limit) || 22, cs = 30, cell = {}, bad = {}, vol = {};
    var typed = p.pairs.filter(function (q) { return q.rel !== "relates-to" && q.to !== "(untyped)"; });
    typed.forEach(function (q) {
      vol[q.from] = (vol[q.from] || 0) + q.count; vol[q.to] = (vol[q.to] || 0) + q.count;
      var k = q.from + "\u0000" + q.to;
      cell[k] = (cell[k] || 0) + q.count;
      if (q.declared === false) (bad[k] = bad[k] || []).push(q.rel);
    });
    var order = Object.keys(vol).sort(function (a, b) { return vol[b] - vol[a] || (a < b ? -1 : 1); }).slice(0, limit);
    var rels = {}; p.relationships.forEach(function (r) { rels[r.name] = r; });
    function allows(a, b) {
      return Object.keys(rels).some(function (n) {
        var r = rels[n]; if (r.from.indexOf("*") >= 0 || r.to.indexOf("*") >= 0) return false;
        return r.from.indexOf(a) >= 0 && r.to.indexOf(b) >= 0;
      });
    }
    var top = 0; Object.keys(cell).forEach(function (k) { top = Math.max(top, cell[k]); });
    var ox = 190, oy = 150, n = order.length, W = ox + n * cs + 10, H = oy + n * cs + 10, out = [];
    order.forEach(function (t, i) {
      out.push('<text class="ov-axis" x="' + (ox - 8) + '" y="' + (oy + i * cs + 20) + '" text-anchor="end">' + esc(t) + "</text>");
      var x = ox + i * cs + 19;
      out.push('<text class="ov-axis" x="' + x + '" y="' + (oy - 8) + '" transform="rotate(-55 ' + x + " " + (oy - 8) + ')">' + esc(t) + "</text>");
    });
    order.forEach(function (a, i) {
      order.forEach(function (b, j) {
        var k = a + "\u0000" + b, c = cell[k] || 0, x = ox + j * cs, y = oy + i * cs;
        var cls = c ? "ov-cell ov-used" : (allows(a, b) ? "ov-cell ov-declared" : "ov-cell");
        var lv = level(c, top);
        var tip = a + " → " + b + ": " + (c ? fmt(c) + (c === 1 ? " link" : " links") : allows(a, b) ? "declared, unused" : "none");
        if (bad[k]) { cls += " ov-undeclared"; tip += "; not declared: " + bad[k].join(", "); }
        out.push('<rect class="' + cls + '" x="' + (x + 1) + '" y="' + (y + 1) + '" width="' + (cs - 2) + '" height="' + (cs - 2) + '" rx="3"' +
          (c ? ' style="--ov-level:' + lv.toFixed(2) + '"' : "") + ' data-from="' + esc(a) + '" data-to="' + esc(b) + '"' +
          (bad[k] ? ' data-rel="' + esc(bad[k].join(" ")) + '"' : "") + "><title>" + esc(tip) + "</title></rect>");
        if (c) out.push('<text class="ov-cell-n' + (lv > 0.6 ? " ov-on-strong" : "") + '" x="' + (x + cs / 2) + '" y="' + (y + 19) + '" text-anchor="middle">' +
          (c < 1000 ? c : (c / 1000).toFixed(1) + "k") + "</text>");
      });
    });
    return '<svg class="ov-matrix" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" role="img" aria-label="Schema-usage matrix">' + out.join("") + "</svg>";
  }

  /** The undeclared links as a list, each with its files. */
  function undeclaredList(p, opts) {
    check(p);
    var max = (opts && opts.files) || 5;
    if (!p.undeclared.length) return '<p class="ov-muted">Every typed link is one the ontology declares.</p>';
    return '<ul class="ov-undeclared-list">' + p.undeclared.map(function (u) {
      return '<li data-from="' + esc(u.from) + '" data-to="' + esc(u.to) + '"><b>' + esc(u.from + " " + u.rel + " " + u.to) + "</b> " +
        '<span class="ov-muted">' + fmt(u.count) + (u.count === 1 ? " link" : " links") + "</span><ul>" + u.files.slice(0, max).map(function (f) {
          return '<li><a class="ov-open" data-path="' + esc(f) + '" href="#">' + esc(f.split("/").pop().replace(/\.md$/, "")) + "</a></li>";
        }).join("") + (u.files.length > max ? '<li class="ov-muted">and ' + (u.files.length - max) + " more</li>" : "") + "</ul></li>";
    }).join("") + "</ul>";
  }

  /** The relates-to links whose own document states a typed relationship, each with the sentence that states it. */
  function statedList(p, opts) {
    check(p);
    var max = (opts && opts.stated) || 25, list = p.stated || [];
    if (typeof p.measures.relatesToStated !== "number") return '<p class="ov-muted">This profile does not say which relates-to links a document states as typed.</p>';
    if (!list.length) return '<p class="ov-muted">No document states a typed relationship for a link it holds as relates-to.</p>';
    var name = function (f) { return f.split("/").pop().replace(/\.md$/, ""); };
    return '<ul class="ov-stated-list">' + list.slice(0, max).map(function (s) {
      return '<li><a class="ov-open" data-path="' + esc(s.file) + '" href="#">' + esc(name(s.file)) + "</a> <b>" + esc(s.rel) + "</b> " +
        '<a class="ov-open" data-path="' + esc(s.target) + '" href="#">' + esc(name(s.target)) + '</a><br><span class="ov-muted">' + esc(s.evidence) + "</span></li>";
    }).join("") + (list.length > max ? '<li class="ov-muted">and ' + (list.length - max) + " more</li>" : "") + "</ul>";
  }

  /** Types, relationship types, and attributes of the extendable ontologies over their commits. */
  function growth(p, opts) {
    check(p);
    var hs = p.history || [];
    if (hs.length < 2) return '<p class="ov-muted">Not enough history to chart.</p>';
    var W = (opts && opts.width) || 960, H = 220, ox = 20, ow = W - 240, oy = 190, oh = 170;
    var mx = Math.max.apply(null, hs.map(function (h) { return h.attributes; })) || 1;
    var series = [["attributes", "ov-line-a", 1], ["types", "ov-line-t", 4], ["relationships", "ov-line-r", 4]];
    var out = [];
    series.forEach(function (s, k) {
      var pts = hs.map(function (h, i) {
        return (ox + i * ow / (hs.length - 1)).toFixed(0) + "," + (oy - oh * Math.min(1, h[s[0]] * s[2] / mx)).toFixed(0);
      });
      out.push('<polyline class="' + s[1] + '" fill="none" points="' + pts.join(" ") + '"/>');
      out.push('<text class="' + s[1] + '-label" x="' + (ox + ow + 20) + '" y="' + (40 + k * 22) + '">' + esc(hs[hs.length - 1][s[0]] + " " + (s[0] === "types" ? "entity types" : s[0] === "relationships" ? "relationship types" : "attributes")) + "</text>");
    });
    hs.forEach(function (h, i) {
      var x = ox + i * ow / (hs.length - 1);
      out.push('<circle class="ov-tick" cx="' + x.toFixed(0) + '" cy="' + oy + '" r="2.5"><title>' + esc(h.date + " " + (h.commit || "")) + "</title></circle>");
      if (i % 2 === 0 || i === hs.length - 1) out.push('<text class="ov-axis" x="' + x.toFixed(0) + '" y="' + (oy + 18) + '" text-anchor="middle">' + esc(h.date.slice(5)) + "</text>");
    });
    return '<svg class="ov-growth" viewBox="0 0 ' + W + " " + H + '" width="100%" role="img" aria-label="Ontology growth">' + out.join("") + "</svg>";
  }

  /** The health board: tiles, link mix, matrix with its undeclared links, and growth. */
  function healthBoard(p, opts) {
    check(p);
    return '<div class="ov-board">' +
      '<div class="ov-meta">' + esc(p.ontologyId) + " " + esc(p.ontologyVersion) + " · " + fmt(p.measures.files) + " typed files · profile " + esc(p.generatedAt) + "</div>" +
      healthTiles(p) +
      "<h3>Link mix</h3>" + linkMix(p, opts) +
      '<p class="ov-muted">Gray is untyped relates-to. Each typed relationship that replaces one lets the graph answer another question.</p>' +
      "<h3>Which types link to which</h3>" +
      '<p class="ov-muted">Row links to column, typed links only. Shade: links in use. Tinted: declared, unused. Outlined: in use, not declared.</p>' +
      '<div class="ov-scroll">' + usageMatrix(p, opts) + "</div>" +
      "<h3>Links the ontology does not declare</h3>" + undeclaredList(p, opts) +
      "<h3>Relates-to links a document states as typed</h3>" +
      '<p class="ov-muted">Each is a relates-to link whose own document names a typed relationship toward the same target, so typing it adds nothing the document does not say. ' +
      "The other relates-to links with a type on offer are not listed: a type existing for a pair of entity types is not a statement.</p>" + statedList(p, opts) +
      "<h3>Growth</h3>" + growth(p, opts) +
      '<p class="ov-muted">Types and relationship types drawn at four times the attribute scale, at each commit that changed ' +
      esc(p.ontologies.filter(function (o) { return o.extendable; }).map(function (o) { return o.id; }).join(" or ") || "the ontologies") + ".</p>" +
      "</div>";
  }

  // ---------- Atlas: every ontology and type, shaded by use, with a card per type ----------

  /** Ontology ids in layers, the most derived first: each ontology sits one layer above everything it extends. */
  function layers(p) {
    var by = {}, depth = {};
    p.ontologies.forEach(function (o) { by[o.id] = o; });
    function d(id, seen) {
      if (depth[id] != null) return depth[id];
      if (seen[id] || !by[id]) return 0;
      seen[id] = 1;
      var m = 0; (by[id].extends || []).forEach(function (x) { m = Math.max(m, d(x, seen) + 1); });
      return (depth[id] = m);
    }
    p.ontologies.forEach(function (o) { d(o.id, {}); });
    var out = [];
    p.ontologies.forEach(function (o) { (out[depth[o.id]] = out[depth[o.id]] || []).push(o.id); });
    return out.filter(Boolean).reverse();
  }

  function typeIndex(p) { var t = {}; p.types.forEach(function (x) { if (!t[x.name] || x.ontology === p.ontologyId) t[x.name] = x; }); return t; }

  /** The map: one band per ontology, stacked by the extends chain, a tile per type shaded by the files that use it. */
  function atlasMap(p) {
    check(p);
    var top = 0; p.types.forEach(function (t) { top = Math.max(top, t.count.total); });
    var byOnt = {};
    p.types.forEach(function (t) { (byOnt[t.ontology] = byOnt[t.ontology] || []).push(t); });
    var ont = {}; p.ontologies.forEach(function (o) { ont[o.id] = o; });
    var ls = layers(p);
    var html = ls.map(function (layer, i) {
      var bands = layer.map(function (id) {
        var o = ont[id], ts = (byOnt[id] || []).slice().sort(function (a, b) { return b.count.total - a.count.total || (a.name < b.name ? -1 : 1); });
        var used = ts.filter(function (t) { return t.count.total; }).length;
        var head = '<div class="ov-band-head"><b>' + esc(id) + '</b><span class="ov-muted">v' + esc(o.version) + " · " +
          (ts.length ? used + " of " + ts.length + " types used" : "traits and base relationships") + (o.extendable ? "" : " · corpus copy") + "</span></div>";
        var tiles = ts.map(function (t) {
          var n = t.count.total, dup = (t.definedIn || []).length > 1;
          return '<button class="ov-type' + (n ? " ov-used" : " ov-unused") + (n && level(n, top) > 0.7 ? " ov-strong" : "") + (dup ? " ov-dup" : "") + '" data-type="' + esc(t.name) + '" data-ontology="' + esc(id) + '"' +
            (n ? ' style="--ov-level:' + level(n, top).toFixed(2) + '"' : "") + ' title="' + esc(t.name + ": " + fmt(n) + " files" + (dup ? "; also defined in " + t.definedIn.filter(function (x) { return x !== id; }).join(", ") : "")) + '">' +
            '<span class="ov-type-name">' + esc(t.name) + "</span>" + (n ? '<span class="ov-type-n">' + fmt(n) + "</span>" : "") + "</button>";
        }).join("");
        return '<section class="ov-band" data-ontology="' + esc(id) + '">' + head + (ts.length ? '<div class="ov-type-grid">' + tiles + "</div>" : "") + "</section>";
      }).join("");
      return '<div class="ov-layer">' + bands + "</div>" + (i < ls.length - 1 ? '<div class="ov-extends">extends ▼</div>' : "");
    }).join("");
    return '<div class="ov-atlas-map">' + html + "</div>";
  }

  /** Everything about one type: description, attributes and how often they are filled, relationships and their use. */
  function typeCard(p, name) {
    check(p);
    var ti = typeIndex(p)[name];
    if (!ti) return '<div class="ov-card"><p class="ov-muted">No type named ' + esc(name) + ".</p></div>";
    var filesWithAttrs = ti.count.total || 0;
    var attrs = ti.attributes.filter(function (a) { return a.name !== "name" && a.name !== "entity_id"; }).map(function (a) {
      var f = filesWithAttrs ? a.filled / filesWithAttrs : 0;
      return '<tr><td class="' + (a.required ? "ov-req" : "") + '">' + esc(a.name) + (a.required ? " *" : "") + '</td><td><span class="ov-bar-track"><span class="ov-bar-fill" style="width:' +
        (100 * Math.min(1, f)).toFixed(0) + '%"></span></span></td><td class="ov-num">' + (filesWithAttrs ? pct(f) : "—") + "</td></tr>";
    }).join("");
    var rows = [];
    p.relationships.forEach(function (r) {
      var out = r.from.indexOf(name) >= 0, inn = r.to.indexOf(name) >= 0 && r.from.indexOf("*") < 0;
      if (!out && !inn) return;
      var n = 0;
      p.pairs.forEach(function (q) { if (declName(p, q.rel) === r.name && (out ? q.from === name : q.to === name)) n += q.count; });
      var others = out ? r.to : r.from;
      rows.push({ dir: out ? "→" : "←", rel: r.name, others: others, n: n });
    });
    var generic = {};
    p.pairs.forEach(function (q) {
      var r = p.relationships.filter(function (x) { return x.name === q.rel; })[0];
      if (r && (r.from.indexOf("*") >= 0 && r.to.indexOf("*") >= 0) && (q.from === name || q.to === name)) generic[q.rel] = (generic[q.rel] || 0) + q.count;
    });
    Object.keys(generic).forEach(function (g) { rows.push({ dir: "↔", rel: g, others: ["any type"], n: generic[g] }); });
    rows.sort(function (a, b) { return b.n - a.n || (a.rel < b.rel ? -1 : 1); });
    var undeclared = p.undeclared.filter(function (u) { return u.from === name || u.to === name; });
    var rel = rows.map(function (r) {
      return '<tr class="' + (r.n ? "" : "ov-unused-row") + '"><td class="ov-rel">' + r.dir + " <b>" + esc(r.rel) + "</b></td><td>" + r.others.map(function (o) {
        return o === "*" || o === "any type" ? esc(o) : '<a class="ov-type-link" data-type="' + esc(o) + '" href="#">' + esc(o) + "</a>";
      }).join(", ") + '</td><td class="ov-num">' + (r.n ? fmt(r.n) : "unused") + "</td></tr>";
    }).join("");
    var dup = (ti.definedIn || []).length > 1 ? '<p class="ov-note-alert">Defined in ' + esc(ti.definedIn.join(" and ")) + "; the " + esc(ti.ontology) + " definition is shown.</p>" : "";
    return '<div class="ov-card" data-type="' + esc(name) + '">' +
      '<div class="ov-card-head"><h3>' + esc(name) + '</h3><span class="ov-muted">' + esc(ti.ontology) + (ti.base ? " · base " + esc(ti.base) : "") + " · " +
      fmt(ti.count.total) + " files (" + fmt(ti.count.kit || 0) + " documents, " + fmt(ti.count.notes || 0) + " notes, " + fmt(ti.count.entities || 0) + " entity files)</span></div>" +
      '<p>' + esc(ti.description || "") + "</p>" + dup +
      '<div class="ov-card-cols"><div><h4>Attributes and how often files fill them</h4>' +
      (attrs ? '<table class="ov-table">' + attrs + "</table>" : '<p class="ov-muted">No attributes beyond the name.</p>') +
      (attrs ? '<p class="ov-muted">* required</p>' : "") + "</div>" +
      "<div><h4>Relationships, declared and in use</h4>" + (rel ? '<table class="ov-table">' + rel + "</table>" : '<p class="ov-muted">None declared for this type.</p>') +
      (undeclared.length ? '<p class="ov-note-alert">In use, not declared: ' + undeclared.map(function (u) { return esc(u.from + " " + u.rel + " " + u.to) + " (" + fmt(u.count) + ")"; }).join("; ") + "</p>" : "") +
      "</div></div></div>";
  }

  /** The Atlas: search and filter, the map, and a card slot. */
  function atlas(p, opts) {
    check(p);
    var m = p.measures, first = (opts && opts.type) || (p.types.slice().sort(function (a, b) { return b.count.total - a.count.total; })[0] || {}).name;
    return '<div class="ov-atlas">' +
      '<div class="ov-meta">' + esc(p.ontologyId) + " " + esc(p.ontologyVersion) + " · " + p.ontologies.length + " ontologies · " + m.typesUsed + " of " + m.typesDefined +
      " types used · " + fmt(m.files) + " typed files · profile " + esc(p.generatedAt) + "</div>" +
      '<div class="ov-controls"><input class="ov-search" type="search" placeholder="Find a type" aria-label="Find a type">' +
      '<label><input class="ov-used-only" type="checkbox"> Used only</label>' +
      '<span class="ov-legend"><span class="ov-type ov-used" style="--ov-level:0.3">few</span><span class="ov-type ov-used" style="--ov-level:1">many</span>' +
      '<span class="ov-type ov-unused">declared, unused</span><span class="ov-type ov-dup">defined twice</span></span></div>' +
      atlasMap(p) + '<div class="ov-card-slot">' + (first ? typeCard(p, first) : "") + "</div></div>";
  }

  /** Search, filter, and opening a type card, for markup from atlas(). */
  function bindAtlas(el, p) {
    var slot = el.querySelector(".ov-card-slot"), search = el.querySelector(".ov-search"), only = el.querySelector(".ov-used-only");
    function show(name, quiet) {
      if (!slot) return;
      api.setHTML(slot, typeCard(p, name));
      var sel = el.querySelectorAll(".ov-type.ov-selected"); for (var i = 0; i < sel.length; i++) sel[i].classList.remove("ov-selected");
      var on = el.querySelectorAll('.ov-atlas-map .ov-type[data-type="' + name + '"]'); for (var j = 0; j < on.length; j++) on[j].classList.add("ov-selected");
      if (!quiet && slot.scrollIntoView) slot.scrollIntoView({ block: "nearest" });
    }
    function filter() {
      var q = (search && search.value || "").trim().toLowerCase(), u = only && only.checked;
      var tiles = el.querySelectorAll(".ov-atlas-map .ov-type");
      for (var i = 0; i < tiles.length; i++) {
        var t = tiles[i], hide = (q && t.getAttribute("data-type").indexOf(q) < 0) || (u && t.classList.contains("ov-unused"));
        t.classList.toggle("ov-hidden", !!hide);
      }
    }
    function onClick(e) {
      var t = e.target.closest ? e.target.closest(".ov-atlas-map .ov-type[data-type], .ov-type-link[data-type]") : null;
      if (t) { e.preventDefault(); show(t.getAttribute("data-type")); }
    }
    el.addEventListener("click", onClick);
    if (search) search.addEventListener("input", filter);
    if (only) only.addEventListener("change", filter);
    var first = slot && slot.querySelector(".ov-card"); if (first) show(first.getAttribute("data-type"), true);
    return function () { el.removeEventListener("click", onClick); if (search) search.removeEventListener("input", filter); if (only) only.removeEventListener("change", filter); };
  }

  // ---------- Lens: the schema around one type ----------

  /** The types around a center: each with the relationships that join them, how many links each carries, and whether
   * the ontology declares it. Relationships allowed from or to any type ("*") count only where links use them. */
  function neighborhood(p, center) {
    var nb = {}, self = [];
    function add(other, rel, dir, n, declared) {
      if (other === "*" || other === "(untyped)") return;
      if (other === center) {
        var sr = self.filter(function (x) { return x.rel === rel; })[0];
        if (!sr) self.push(sr = { rel: rel, count: 0, declared: declared });
        if (dir === "out") sr.count += n; if (!declared) sr.declared = false; return;
      }
      var e = nb[other] = nb[other] || { type: other, rels: [], count: 0, declared: true };
      var r = e.rels.filter(function (x) { return x.rel === rel && x.dir === dir; })[0];
      if (!r) { r = { rel: rel, dir: dir, count: 0, declared: declared }; e.rels.push(r); }
      r.count += n; e.count += n; if (!declared) { r.declared = false; e.declared = false; }
    }
    p.relationships.forEach(function (r) {
      if (r.name === "relates-to") return;
      if (r.from.indexOf(center) >= 0) r.to.forEach(function (t) { add(t, r.name, "out", 0, true); });
      if (r.to.indexOf(center) >= 0 && r.from.indexOf("*") < 0) r.from.forEach(function (f) { add(f, r.name, "in", 0, true); });
    });
    p.pairs.forEach(function (q) {
      if (q.rel === "relates-to" || q.to === "(untyped)") return;
      if (q.from === center) add(q.to, declName(p, q.rel), "out", q.count, q.declared !== false);
      else if (q.to === center) add(q.from, declName(p, q.rel), "in", q.count, q.declared !== false);
    });
    var list = Object.keys(nb).map(function (k) {
      var e = nb[k]; e.rels.sort(function (a, b) { return b.count - a.count; }); return e;
    }).sort(function (a, b) { return b.count - a.count || (a.type < b.type ? -1 : 1); });
    return { neighbors: list, self: self };
  }

  /** The radial graph: the center type, its neighbors around it, edge width by links in use, dashed when declared and
   * unused, in the alert color when in use and not declared. A neighbor is a button to recenter on it. */
  function lensGraph(p, center, opts) {
    check(p);
    var max = (opts && opts.limit) || 22, W = 760, H = 620, cx = W / 2, cy = H / 2, R = 235;
    var hood = neighborhood(p, center), ns = hood.neighbors.slice(0, max), ti = typeIndex(p);
    var files = function (t) { return ti[t] ? ti[t].count.total : 0; };
    var out = [];
    ns.forEach(function (e, i) {
      var a = -Math.PI / 2 + 2 * Math.PI * i / Math.max(ns.length, 1);
      var x = cx + R * 1.18 * Math.cos(a), y = cy + R * 0.92 * Math.sin(a);
      var cls = !e.declared ? "ov-edge ov-edge-undeclared" : e.count ? "ov-edge ov-edge-used" : "ov-edge ov-edge-unused";
      var w = e.count ? 1.5 + Math.log10(e.count + 1) * 2.4 : 1.2;
      var main = e.rels[0], label = main.rel + (main.dir === "in" ? " ←" : "") + (e.rels.length > 1 ? " +" + (e.rels.length - 1) : "");
      out.push('<line class="' + cls + '" x1="' + cx + '" y1="' + cy + '" x2="' + x.toFixed(0) + '" y2="' + y.toFixed(0) + '" stroke-width="' + w.toFixed(1) + '"><title>' +
        esc(e.rels.map(function (r) { return (r.dir === "out" ? center + " " + r.rel + " " + e.type : e.type + " " + r.rel + " " + center) + ": " + (r.count ? fmt(r.count) : "unused") + (r.declared ? "" : ", not declared"); }).join("\n")) + "</title></line>");
      var mx = cx + (x - cx) * 0.6, my = cy + (y - cy) * 0.6;
      out.push('<text class="ov-edge-label" x="' + mx.toFixed(0) + '" y="' + (my - 3).toFixed(0) + '" text-anchor="middle">' + esc(label) + "</text>");
      var n = files(e.type), r = 9 + Math.log10(n + 1) * 6;
      out.push('<g class="ov-node' + (n ? " ov-used" : " ov-unused") + '" data-type="' + esc(e.type) + '" tabindex="0" role="button" aria-label="' + esc("Center on " + e.type) + '">' +
        '<circle cx="' + x.toFixed(0) + '" cy="' + y.toFixed(0) + '" r="' + r.toFixed(0) + '"' + (n ? ' style="--ov-level:' + level(n, 400).toFixed(2) + '"' : "") + "/>" +
        '<text class="ov-node-label" x="' + x.toFixed(0) + '" y="' + (y + r + 14).toFixed(0) + '" text-anchor="middle">' + esc(e.type) + "</text></g>");
    });
    var cn = files(center);
    out.push('<g class="ov-center"><circle cx="' + cx + '" cy="' + cy + '" r="50"/><text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" class="ov-center-name" style="font-size:' + Math.min(14, 150 / Math.max(center.length, 1)).toFixed(1) + 'px">' + esc(center) +
      '</text><text x="' + cx + '" y="' + (cy + 16) + '" text-anchor="middle" class="ov-center-n">' + fmt(cn) + " files</text></g>");
    var more = hood.neighbors.length > ns.length ? '<p class="ov-muted">' + (hood.neighbors.length - ns.length) + " more neighbors with fewer links are listed in the inspector.</p>" : "";
    return '<svg class="ov-lens" viewBox="0 0 ' + W + " " + H + '" width="100%" role="img" aria-label="' + esc("Schema around " + center) + '">' + out.join("") + "</svg>" + more;
  }

  /** Counts and feedback for the center type, with the host's actions. */
  function lensInspector(p, center, opts) {
    check(p);
    var ti = typeIndex(p)[center], hood = neighborhood(p, center);
    if (!ti) return '<div class="ov-inspector"><p class="ov-muted">No type named ' + esc(center) + ".</p></div>";
    var rt = 0, typed = 0, und = 0;
    p.pairs.forEach(function (q) {
      if (q.from !== center && q.to !== center) return;
      if (q.rel === "relates-to") rt += q.count; else { typed += q.count; if (q.declared === false) und += q.count; }
    });
    var unused = hood.neighbors.filter(function (e) { return !e.count; });
    var gaps = p.gaps.filter(function (g) { return new RegExp("(^|[^a-z-])" + center.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&") + "([^a-z-]|$)").test(g.what); });
    var rows = [["Ontology", ti.ontology], ["Files", fmt(ti.count.total)], ["Neighbors in use", hood.neighbors.filter(function (e) { return e.count; }).length + " of " + hood.neighbors.length],
      ["Typed links", fmt(typed)], ["Untyped relates-to", fmt(rt)]];
    var fb = [];
    if (rt > typed) fb.push(["ov-dot-alert", fmt(rt) + " relates-to links beside " + fmt(typed) + " typed ones"]);
    if (unused.length) fb.push(["ov-dot-warn", unused.length + " declared neighbor" + (unused.length === 1 ? "" : "s") + " never used: " + unused.slice(0, 6).map(function (e) { return e.type; }).join(", ") + (unused.length > 6 ? ", …" : "")]);
    if (und) fb.push(["ov-dot-alert", fmt(und) + " typed links the ontology does not declare"]);
    if ((ti.definedIn || []).length > 1) fb.push(["ov-dot-alert", "Defined in " + ti.definedIn.join(" and ")]);
    gaps.forEach(function (g) { fb.push(["ov-dot-info", "Gap (" + g.action + "): " + g.what]); });
    hood.self.forEach(function (s) { fb.push(["ov-dot-info", center + " " + s.rel + " " + center + ": " + (s.count ? fmt(s.count) : "unused")]); });
    if (!fb.length) fb.push(["ov-dot-ok", "Nothing to flag"]);
    var acts = ((opts && opts.actions) || []).map(function (a) {
      return '<button class="ov-action" data-action="' + esc(a.id) + '" data-type="' + esc(center) + '">' + esc(a.label) + "</button>";
    }).join("");
    var list = hood.neighbors.map(function (e) {
      return '<tr class="' + (e.count ? "" : "ov-unused-row") + '"><td><a class="ov-type-link" data-type="' + esc(e.type) + '" href="#">' + esc(e.type) + "</a></td><td>" +
        e.rels.map(function (r) { return esc((r.dir === "in" ? "← " : "→ ") + r.rel) + (r.declared ? "" : ' <span class="ov-note-alert">not declared</span>'); }).join("<br>") +
        '</td><td class="ov-num">' + (e.count ? fmt(e.count) : "unused") + "</td></tr>";
    }).join("");
    return '<div class="ov-inspector"><h3>' + esc(center) + "</h3>" +
      '<table class="ov-table">' + rows.map(function (r) { return "<tr><td>" + esc(r[0]) + '</td><td class="ov-num"><b>' + esc(r[1]) + "</b></td></tr>"; }).join("") + "</table>" +
      "<h4>Feedback</h4><ul class=\"ov-feedback\">" + fb.map(function (f) { return '<li><span class="ov-dot ' + f[0] + '"></span>' + esc(f[1]) + "</li>"; }).join("") + "</ul>" +
      (acts ? '<h4>Open</h4><div class="ov-actions">' + acts + "</div>" : "") +
      "<h4>Neighbors</h4><table class=\"ov-table\">" + (list || '<tr><td class="ov-muted">None</td></tr>') + "</table></div>";
  }

  /** The Lens: a type picker, the graph, and the inspector. */
  function lens(p, center, opts) {
    check(p);
    var types = p.types.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    center = center || (types.slice().sort(function (a, b) { return b.count.total - a.count.total; })[0] || {}).name;
    var seen = {}, options = types.filter(function (t) { return seen[t.name] ? false : (seen[t.name] = 1); }).map(function (t) {
      return '<option value="' + esc(t.name) + '"' + (t.name === center ? " selected" : "") + ">" + esc(t.name) + (t.count.total ? " (" + fmt(t.count.total) + ")" : "") + "</option>";
    }).join("");
    return '<div class="ov-lens-view" data-type="' + esc(center) + '"><div class="ov-controls"><label>Type <select class="ov-type-select">' + options + "</select></label>" +
      ((opts && opts.follow) ? '<label><input class="ov-follow" type="checkbox"' + (opts.followOn ? " checked" : "") + "> Follow the active note</label>" : "") +
      '<span class="ov-muted">Edge width: links in use. Dashed: declared, unused. Alert color: in use, not declared. Select a type to center on it.</span></div>' +
      '<div class="ov-lens-cols"><div class="ov-lens-graph">' + lensGraph(p, center, opts) + "</div>" + lensInspector(p, center, opts) + "</div></div>";
  }

  /** Recentering and actions for markup from lens(). host.action(id, type) runs an action; host.center(type) is told
   * when the center changes. Returns a function that removes the handlers. */
  function bindLens(el, p, host, opts) {
    function draw(type) {
      api.setHTML(el, lens(p, type, opts));
      if (host && host.center) host.center(type);
    }
    function onClick(e) {
      var act = e.target.closest ? e.target.closest(".ov-action[data-action]") : null;
      if (act) { if (host && host.action) host.action(act.getAttribute("data-action"), act.getAttribute("data-type")); return; }
      var t = e.target.closest ? e.target.closest(".ov-node[data-type], .ov-type-link[data-type]") : null;
      if (t) { e.preventDefault(); draw(t.getAttribute("data-type")); }
    }
    function onKey(e) {
      var t = e.target.closest ? e.target.closest(".ov-node[data-type]") : null;
      if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); draw(t.getAttribute("data-type")); }
    }
    function onChange(e) {
      if (e.target.classList.contains("ov-type-select")) draw(e.target.value);
      else if (e.target.classList.contains("ov-follow") && host && host.follow) host.follow(e.target.checked);
    }
    el.addEventListener("click", onClick); el.addEventListener("keydown", onKey); el.addEventListener("change", onChange);
    return { draw: draw, unbind: function () { el.removeEventListener("click", onClick); el.removeEventListener("keydown", onKey); el.removeEventListener("change", onChange); } };
  }

  // ---------- Mermaid diagrams: the overview and one per ontology, as text ----------

  /** Counts for a scope: "kit" counts documents and entity files and the links documents make; "all" counts notes
   * too. */
  function scoped(scope) {
    var kit = scope === "kit";
    return {
      files: function (t) { return t ? (kit ? (t.count.kit || 0) + (t.count.entities || 0) : t.count.total) : 0; },
      link: function (q) { return kit ? (q.kitCount || 0) : q.count; },
    };
  }
  function mid(name) { return "T_" + String(name).replace(/[^A-Za-z0-9]/g, "_"); }

  /** The declared relationship a link's type resolves to: its own name when the chain declares it, else the name after
   * a namespace prefix (farm:purchased-from resolves to purchased-from) when that is declared, else the name as written. */
  var declNames = typeof WeakMap === "function" ? new WeakMap() : null;
  function declName(p, rel) {
    var names = declNames && declNames.get(p.relationships);
    if (!names) { names = {}; p.relationships.forEach(function (r) { names[r.name] = 1; }); if (declNames) declNames.set(p.relationships, names); }
    if (names[rel]) return rel;
    var i = rel.indexOf(":"), local = i > 0 ? rel.slice(i + 1) : "";
    return local && names[local] ? local : rel;
  }

  /** Text for a Mermaid label, with the characters Mermaid reads as syntax written as its entity codes: a colon in a
   * prefixed name such as farm:purchased-from would otherwise end the label. */
  function mlab(s) {
    return String(s).replace(/[:"<>#;]/g, function (c) { return { ":": "#58;", '"': "#quot;", "<": "#lt;", ">": "#gt;", "#": "#35;", ";": "#59;" }[c]; });
  }

  /** Box colors, written into the diagram so it reads the same in every renderer and theme. A type takes the color
   * of the ontology that defines it, assigned in chain order, most derived first; a type no file uses has a dashed
   * outline. opts.palette replaces the list of [fill, outline] pairs. */
  var MERMAID_PALETTE = [["#FFE1D6", "#E04A1A"], ["#D5EEF1", "#0F7B8A"], ["#E9E0FF", "#7048C8"], ["#FFF0C7", "#B87400"],
    ["#DCE5FB", "#2F5FD0"], ["#FBD9EE", "#B8006F"], ["#E3F1D9", "#4A7A2A"], ["#EEEEEE", "#6B6B6B"]];
  function ontologyColors(p, opts) {
    var pal = (opts && opts.palette) || MERMAID_PALETTE, out = {}, k = 0;
    layers(p).forEach(function (layer) { layer.forEach(function (id) {
      if (p.types.some(function (t) { return t.ontology === id; })) out[id] = pal[Math.min(k++, pal.length - 1)];
    }); });
    return out;
  }
  function mstyle(id, ontology, n, colors) {
    var c = colors[ontology] || ["#EEEEEE", "#6B6B6B"];
    return "    style " + id + " fill:" + c[0] + ",stroke:" + c[1] + ",stroke-width:2px,color:#1E1E1E" + (n ? "" : ",stroke-dasharray:5 4");
  }

  /** The legend: one box per ontology in its color, with how many of its types are in use, joined by what each
   * extends. */
  function mermaidLegend(p, opts) {
    check(p);
    var sc = scoped(opts && opts.scope), ti = typeIndex(p), colors = ontologyColors(p, opts), out = ["classDiagram", "    direction LR"], st = [];
    Object.keys(colors).forEach(function (id) {
      var ts = p.types.filter(function (t) { return t.ontology === id && ti[t.name] === t; });
      var used = ts.filter(function (t) { return sc.files(t); }).length;
      out.push("    class " + mid("ontology " + id) + '["' + mlab(id + " \u00b7 " + used + " of " + ts.length + " types in use") + '"]');
      st.push(mstyle(mid("ontology " + id), id, 1, colors));
    });
    p.ontologies.forEach(function (o) {
      if (!colors[o.id]) return;
      o.extends.forEach(function (x) { if (colors[x]) out.push("    " + mid("ontology " + o.id) + " --|> " + mid("ontology " + x) + " : extends"); });
    });
    return out.concat(st).join("\n");
  }

  /** The overview: every type with a typed link in use, types with the same links merged into one box, edges labeled
   * with their counts, dashed when the ontology does not declare them. Returns { mermaid, alone }: alone lists the
   * types in use that have no typed link. */
  function mermaidOverview(p, opts) {
    check(p);
    var sc = scoped(opts && opts.scope), ti = typeIndex(p), edges = [];
    p.pairs.forEach(function (q) {
      if (q.rel === "relates-to" || q.to === "(untyped)" || q.from === "(untyped)") return;
      var n = sc.link(q); if (n) edges.push({ from: q.from, rel: q.rel, to: q.to, n: n, declared: q.declared !== false });
    });
    var sig = {};
    edges.forEach(function (e) {
      (sig[e.from] = sig[e.from] || []).push("out " + e.rel + " " + (e.to === e.from ? "(self)" : e.to));
      if (e.to !== e.from) (sig[e.to] = sig[e.to] || []).push("in " + e.rel + " " + e.from);
    });
    var groups = {}, of = {};
    Object.keys(sig).sort().forEach(function (t) {
      var k = (ti[t] ? ti[t].ontology : "") + "|" + sig[t].sort().join("|"); (groups[k] = groups[k] || []).push(t);
    });
    Object.keys(groups).forEach(function (k) { groups[k].forEach(function (t) { of[t] = groups[k][0]; }); });
    var members = {};
    Object.keys(of).forEach(function (t) { (members[of[t]] = members[of[t]] || []).push(t); });
    var ids = Object.keys(members).sort(function (a, b) {
      var na = members[a].reduce(function (s, t) { return s + sc.files(ti[t]); }, 0), nb = members[b].reduce(function (s, t) { return s + sc.files(ti[t]); }, 0);
      return nb - na || (a < b ? -1 : 1);
    });
    var out = ["classDiagram", "    direction LR"], styles = [], colors = ontologyColors(p, opts);
    ids.forEach(function (g) {
      var ms = members[g].sort(function (a, b) { return sc.files(ti[b]) - sc.files(ti[a]) || (a < b ? -1 : 1); });
      var n = ms.reduce(function (s, t) { return s + sc.files(ti[t]); }, 0);
      out.push("    class " + mid(g) + '["' + mlab(ms.join(", ") + " · " + fmt(n)) + '"]');
      styles.push(mstyle(mid(g), ti[g] ? ti[g].ontology : "", n, colors));
    });
    var agg = {};
    edges.forEach(function (e) {
      var k = [of[e.from], e.rel, of[e.to], e.declared].join("\u0000");
      agg[k] = agg[k] || { from: of[e.from], rel: e.rel, to: of[e.to], declared: e.declared, n: 0 }; agg[k].n += e.n;
    });
    Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (a, b) { return b.n - a.n || (a.rel < b.rel ? -1 : 1); }).forEach(function (e) {
      out.push("    " + mid(e.from) + (e.declared ? " --> " : " ..> ") + mid(e.to) + " : " + mlab(e.rel + " " + fmt(e.n) + (e.declared ? "" : ", not declared")));
    });
    var alone = p.types.filter(function (t) { return sc.files(t) && !of[t.name] && ti[t.name] === t; })
      .sort(function (a, b) { return sc.files(b) - sc.files(a) || (a.name < b.name ? -1 : 1); })
      .map(function (t) { return t.name + " · " + fmt(sc.files(t)); });
    return { mermaid: out.concat(styles).join("\n"), alone: alone };
  }

  /** The declared edges a per-ontology diagram draws. A relationship in use draws only its pairs in use; one with no
   * pair in use draws its pairs dashed, up to three. What is left out is returned so the caption can name it. */
  function ontologyEdges(p, id, opts) {
    var sc = scoped(opts && opts.scope), pc = {}, edges = [], hidden = [];
    p.pairs.forEach(function (q) { var k = q.from + "\u0000" + declName(p, q.rel) + "\u0000" + q.to; pc[k] = (pc[k] || 0) + sc.link(q); });
    var rels = p.relationships.filter(function (r) { return r.ontology === id; });
    rels.forEach(function (r) {
      var all = [];
      r.from.forEach(function (f) { r.to.forEach(function (t) {
        if (f === "*" || t === "*") return;
        all.push({ from: f, rel: r.name, to: t, n: pc[f + "\u0000" + r.name + "\u0000" + t] || 0 });
      }); });
      var used = all.filter(function (e) { return e.n; });
      if (used.length) { edges = edges.concat(used); if (all.length > used.length) hidden.push({ rel: r.name, pairs: all.length - used.length, inUse: true }); }
      else if (all.length <= 3) edges = edges.concat(all);
      else hidden.push({ rel: r.name, pairs: all.length, inUse: false });
    });
    return { rels: rels, edges: edges, hidden: hidden };
  }

  /** One ontology: every type it defines, and the relationships it defines between named types (see ontologyEdges), labeled with the
   * links in use or dashed and marked unused, plus links in use with its relationships that it does not declare. A
   * type from another ontology shows that ontology's name. */
  function mermaidOntology(p, id, opts) {
    check(p);
    var sc = scoped(opts && opts.scope), ti = typeIndex(p), nodes = {}, out = ["classDiagram", "    direction LR"], lines = [], colors = ontologyColors(p, opts);
    var mine = p.types.filter(function (t) { return t.ontology === id; });
    function node(name) {
      if (nodes[name]) return mid(name);
      var t = mine.filter(function (x) { return x.name === name; })[0], label;
      if (t) label = name + " · " + (ti[name] === t ? fmt(sc.files(t)) : "shadowed");
      else label = name + " (" + (ti[name] ? ti[name].ontology : "?") + ") · " + fmt(sc.files(ti[name]));
      nodes[name] = { label: label, n: t ? (ti[name] === t ? sc.files(t) : 0) : sc.files(ti[name]), ontology: t ? id : (ti[name] ? ti[name].ontology : "") }; return mid(name);
    }
    mine.forEach(function (t) { node(t.name); });
    var plan = ontologyEdges(p, id, opts), relNames = {};
    plan.rels.forEach(function (r) { relNames[r.name] = 1; });
    plan.edges.forEach(function (e) {
      lines.push("    " + node(e.from) + (e.n ? " --> " : " ..> ") + node(e.to) + " : " + mlab(e.rel + " " + (e.n ? fmt(e.n) : "unused")));
    });
    p.pairs.forEach(function (q) {
      if (!relNames[declName(p, q.rel)] || q.declared !== false || q.to === "(untyped)") return;
      var n = sc.link(q); if (!n) return;
      lines.push("    " + node(q.from) + " ..> " + node(q.to) + " : " + mlab(q.rel + " " + fmt(n) + ", not declared"));
    });
    Object.keys(nodes).forEach(function (k) { out.push("    class " + mid(k) + '["' + mlab(nodes[k].label) + '"]'); });
    return out.concat(lines, Object.keys(nodes).map(function (k) { return mstyle(mid(k), nodes[k].ontology, nodes[k].n, colors); })).join("\n");
  }

  /** Every diagram as Markdown: the overview, then one section per ontology with types or relationships, most
   * derived first. opts.scope as for scoped(); opts.level is the heading level, 3 by default. */
  function diagramsMarkdown(p, opts) {
    check(p);
    var h = new Array(((opts && opts.level) || 3) + 1).join("#"), ov = mermaidOverview(p, opts), out = [];
    var what = opts && opts.scope === "kit" ? "documents and entity files, and the links documents make" : "documents, notes, and entity files, and the links they make";
    out.push(h + " Legend", "", "Each type takes the color of the ontology that defines it. The arrows show which ontology extends which. A dashed outline marks a type no file uses.", "", "```mermaid", mermaidLegend(p, opts), "```", "");
    out.push(h + " Overview", "", "Types with a typed link in use. Types from the same ontology with the same links share a box. Counts are " + what + ".", "", "```mermaid", ov.mermaid, "```", "");
    if (ov.alone.length) out.push("In use with no typed link: " + ov.alone.join(", ") + ".", "");
    var byId = {}; p.ontologies.forEach(function (o) { byId[o.id] = o; });
    layers(p).forEach(function (layer) { layer.forEach(function (id) {
      var o = byId[id], nt = p.types.filter(function (t) { return t.ontology === id; }).length;
      var nr = p.relationships.filter(function (r) { return r.ontology === id && r.from.some(function (x) { return x !== "*"; }) && r.to.some(function (x) { return x !== "*"; }); }).length;
      if (!nt && !nr) return;
      out.push(h + " " + id + " " + o.version, "", nt + " entity type" + (nt === 1 ? "" : "s") + " and " + nr + " relationship" + (nr === 1 ? "" : "s") + " between named types." +
        (o.extends.length ? " Extends " + o.extends.join(", ") + "." : ""), "", "```mermaid", mermaidOntology(p, id, opts), "```", "");
      var hid = ontologyEdges(p, id, opts).hidden;
      var unusedAll = hid.filter(function (x) { return !x.inUse; }), unusedSome = hid.filter(function (x) { return x.inUse; });
      if (unusedAll.length) out.push("Declared with no link in use, not drawn: " + unusedAll.map(function (x) { return x.rel + " (" + x.pairs + " pairs)"; }).join(", ") + ".", "");
      if (unusedSome.length) out.push("Declared pairs not in use, not drawn: " + unusedSome.map(function (x) { return x.rel + " " + x.pairs; }).join(", ") + ".", "");
    }); });
    return out.join("\n");
  }

  /** Hover and click for markup rendered by the functions above. Returns a function that removes the handlers. */
  function bind(el, p, host) {
    function onClick(e) {
      var a = e.target.closest ? e.target.closest(".ov-open") : null;
      if (a) { e.preventDefault(); if (host && host.open) host.open(a.getAttribute("data-path")); return; }
      var c = e.target.closest ? e.target.closest(".ov-undeclared[data-from]") : null;
      if (c) {
        var li = el.querySelector('.ov-undeclared-list > li[data-from="' + c.getAttribute("data-from") + '"][data-to="' + c.getAttribute("data-to") + '"]');
        if (li) { li.scrollIntoView({ block: "center" }); li.classList.add("ov-flash"); window.setTimeout(function () { li.classList.remove("ov-flash"); }, 1200); }
      }
    }
    el.addEventListener("click", onClick);
    return function () { el.removeEventListener("click", onClick); };
  }

  /** Default stylesheet; hosts set the --ov-* variables to their theme. */
  var CSS = [
    ".ov-board{font:14px/1.45 var(--ov-font,system-ui,sans-serif);color:var(--ov-text);}",
    ".ov-board h3{margin:22px 0 6px;font-size:16px;}",
    ".ov-meta,.ov-muted{color:var(--ov-muted);font-size:12.5px;}",
    ".ov-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:10px;}",
    ".ov-tile{background:var(--ov-panel);border:1px solid var(--ov-rule);border-radius:10px;padding:10px 12px;}",
    ".ov-big{font-size:26px;font-weight:700;}.ov-small{color:var(--ov-muted);font-size:12.5px;}",
    ".ov-tile.ov-warn .ov-big{color:var(--ov-warn);}.ov-tile.ov-alert .ov-big{color:var(--ov-alert);}",
    ".ov-mix-untyped{fill:var(--ov-untyped);}.ov-mix-0,.ov-mix-1{fill:var(--ov-c1);}.ov-mix-2{fill:var(--ov-c2);}.ov-mix-3{fill:var(--ov-c3);}",
    ".ov-mix-4{fill:var(--ov-c4);}.ov-mix-5{fill:var(--ov-c5);}.ov-mix-6{fill:var(--ov-rule);}",
    ".ov-mix-label{fill:var(--ov-on-strong);font:600 12px var(--ov-font,system-ui,sans-serif);}",
    ".ov-scroll{overflow-x:auto;}",
    ".ov-axis{fill:var(--ov-text);font:12px var(--ov-font,system-ui,sans-serif);}",
    ".ov-cell{fill:var(--ov-bg);stroke:var(--ov-rule);}.ov-cell.ov-declared{fill:var(--ov-declared);}",
    ".ov-cell.ov-used{fill:var(--ov-c1);fill-opacity:var(--ov-level,1);}",
    ".ov-cell.ov-undeclared{stroke:var(--ov-alert);stroke-width:3;cursor:pointer;}",
    ".ov-cell-n{fill:var(--ov-text);font:600 10.5px var(--ov-font,system-ui,sans-serif);pointer-events:none;}.ov-cell-n.ov-on-strong{fill:var(--ov-on-strong);}",
    ".ov-stated-list{padding-left:18px;}.ov-stated-list li{margin:0 0 6px;}",
    ".ov-undeclared-list{padding-left:18px;}.ov-undeclared-list ul{margin:2px 0 6px;}.ov-flash{background:var(--ov-declared);}",
    ".ov-open{color:var(--ov-link);}",
    ".ov-line-a{stroke:var(--ov-c1);stroke-width:3;}.ov-line-t{stroke:var(--ov-alert);stroke-width:3;}.ov-line-r{stroke:var(--ov-c4);stroke-width:3;}",
    ".ov-line-a-label{fill:var(--ov-c1);font-weight:700;}.ov-line-t-label{fill:var(--ov-alert);font-weight:700;}.ov-line-r-label{fill:var(--ov-c4);font-weight:700;}",
    ".ov-tick{fill:var(--ov-muted);}",
    ".ov-atlas{font:14px/1.45 var(--ov-font,system-ui,sans-serif);color:var(--ov-text);}",
    ".ov-controls{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:10px 0;}",
    ".ov-search{padding:4px 8px;border:1px solid var(--ov-rule);border-radius:6px;background:var(--ov-bg);color:var(--ov-text);}",
    ".ov-legend{display:flex;gap:6px;flex-wrap:wrap;}.ov-legend .ov-type{cursor:default;padding:2px 8px;font-size:12px;}",
    ".ov-layer{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;}",
    ".ov-band{background:var(--ov-panel);border:1px solid var(--ov-rule);border-radius:12px;padding:10px 12px;}",
    ".ov-band-head{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;}",
    ".ov-extends{text-align:center;color:var(--ov-muted);font-size:12px;font-weight:600;margin:6px 0;}",
    ".ov-type-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;}",
    ".ov-type{display:flex;justify-content:space-between;gap:6px;align-items:center;font:inherit;font-size:13px;text-align:left;cursor:pointer;",
    "  border-radius:7px;padding:5px 8px;border:1.5px solid var(--ov-c1);background:var(--ov-bg);color:var(--ov-text);position:relative;overflow:hidden;}",
    ".ov-type.ov-used{background:color-mix(in srgb,var(--ov-c1) calc(var(--ov-level,1)*100%),var(--ov-bg));font-weight:600;}",
    ".ov-type.ov-used .ov-type-n{font-weight:700;}",
    ".ov-type.ov-strong{color:var(--ov-on-strong);}",
    ".ov-type.ov-unused{border:1.5px dashed var(--ov-muted);color:var(--ov-muted);background:transparent;}",
    ".ov-type.ov-dup{box-shadow:inset 0 0 0 2px var(--ov-alert);}",
    ".ov-type.ov-selected{outline:3px solid var(--ov-link);outline-offset:1px;}",
    ".ov-type.ov-hidden{display:none;}",
    ".ov-type-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    ".ov-card{margin-top:16px;border:1px solid var(--ov-rule);border-radius:12px;padding:12px 16px;background:var(--ov-bg);}",
    ".ov-card-head{display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;}.ov-card-head h3{margin:0;font-size:20px;}",
    ".ov-card h4{margin:10px 0 4px;font-size:14px;}",
    ".ov-card-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px;}",
    ".ov-table{border-collapse:collapse;width:100%;}.ov-table td{padding:3px 6px;border-bottom:1px solid var(--ov-rule);vertical-align:top;}",
    ".ov-num{text-align:right;white-space:nowrap;}.ov-req{font-weight:700;}.ov-rel{white-space:nowrap;}",
    ".ov-bar-track{display:inline-block;width:100%;min-width:80px;height:10px;border-radius:5px;background:var(--ov-panel);border:1px solid var(--ov-rule);}",
    ".ov-bar-fill{display:block;height:100%;border-radius:5px;background:var(--ov-c1);}",
    ".ov-unused-row{color:var(--ov-muted);}.ov-type-link{color:var(--ov-link);}",
    ".ov-note-alert{color:var(--ov-alert);font-size:13px;}",
    ".ov-lens-view{font:14px/1.45 var(--ov-font,system-ui,sans-serif);color:var(--ov-text);}",
    ".ov-type-select{padding:3px 6px;border:1px solid var(--ov-rule);border-radius:6px;background:var(--ov-bg);color:var(--ov-text);font:inherit;}",
    ".ov-lens-cols{display:grid;grid-template-columns:minmax(0,3fr) minmax(260px,2fr);gap:18px;align-items:start;}",
    "@media (max-width:820px){.ov-lens-cols{grid-template-columns:1fr;}}",
    ".ov-lens-graph{background:var(--ov-panel);border:1px solid var(--ov-rule);border-radius:12px;padding:6px;}",
    ".ov-edge-used{stroke:var(--ov-c1);stroke-opacity:.8;}",
    ".ov-edge-unused{stroke:var(--ov-muted);stroke-dasharray:5 5;}",
    ".ov-edge-undeclared{stroke:var(--ov-alert);}",
    ".ov-edge-label{fill:var(--ov-muted);font:11px var(--ov-font,system-ui,sans-serif);paint-order:stroke;stroke:var(--ov-panel);stroke-width:3px;}",
    ".ov-node{cursor:pointer;}.ov-node circle{stroke:var(--ov-c1);stroke-width:1.5;fill:var(--ov-bg);}",
    ".ov-node.ov-used circle{fill:color-mix(in srgb,var(--ov-c1) calc(var(--ov-level,1)*100%),var(--ov-bg));}",
    ".ov-node.ov-unused circle{stroke:var(--ov-muted);stroke-dasharray:4 3;}",
    ".ov-node:hover circle,.ov-node:focus circle{stroke:var(--ov-link);stroke-width:3;}.ov-node:focus{outline:none;}",
    ".ov-node-label{fill:var(--ov-text);font:600 12px var(--ov-font,system-ui,sans-serif);paint-order:stroke;stroke:var(--ov-panel);stroke-width:3px;}",
    ".ov-node.ov-unused .ov-node-label{fill:var(--ov-muted);font-weight:400;}",
    ".ov-center circle{fill:var(--ov-link);}",
    ".ov-center-name{fill:var(--ov-on-strong);font:700 14px var(--ov-font,system-ui,sans-serif);}.ov-center-n{fill:var(--ov-on-strong);font:11px var(--ov-font,system-ui,sans-serif);}",
    ".ov-inspector h3{margin:4px 0 6px;font-size:20px;}.ov-inspector h4{margin:12px 0 4px;font-size:14px;}",
    ".ov-feedback{list-style:none;padding:0;margin:0;}.ov-feedback li{display:flex;gap:8px;align-items:baseline;margin:3px 0;}",
    ".ov-dot{flex:none;display:inline-block;width:9px;height:9px;border-radius:50%;}",
    ".ov-dot-alert{background:var(--ov-alert);}.ov-dot-warn{background:var(--ov-warn);}.ov-dot-info{background:var(--ov-c5);}.ov-dot-ok{background:var(--ov-c4);}",
    ".ov-actions{display:flex;flex-wrap:wrap;gap:6px;}",
    ".ov-action{font:inherit;font-size:12.5px;padding:3px 10px;border:1px solid var(--ov-rule);border-radius:6px;background:var(--ov-panel);color:var(--ov-text);cursor:pointer;}",
    ".ov-action:hover{border-color:var(--ov-link);}",
  ].join("\n");

  api.PROFILE_VERSION = PROFILE_VERSION;
  return Object.assign(api, { PROFILE_VERSION: PROFILE_VERSION, healthTiles: healthTiles, linkMix: linkMix, usageMatrix: usageMatrix,
    undeclaredList: undeclaredList, statedList: statedList, growth: growth, healthBoard: healthBoard, bind: bind,
    layers: layers, atlasMap: atlasMap, typeCard: typeCard, atlas: atlas, bindAtlas: bindAtlas,
    neighborhood: neighborhood, lensGraph: lensGraph, lensInspector: lensInspector, lens: lens, bindLens: bindLens,
    mermaidOverview: mermaidOverview, mermaidLegend: mermaidLegend, mermaidOntology: mermaidOntology, diagramsMarkdown: diagramsMarkdown, CSS: CSS, esc: esc });
});
