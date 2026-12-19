/* ocr-refine.js
 * Safety layer on top of the on-device OCR parser in app.js.
 *
 * Fixes the misreads seen on real PhonePe / GPay screenshots:
 *  - the rupee sign read as a digit ("₹320" -> "3320")
 *  - a UPI ID's local part used as the receiver name
 *  - UPI ID digits misread on one line (4 -> 2): majority vote over every occurrence
 *  - dates without a year ("December 19 at 1:39 PM")
 *  - payment app / bank left empty
 *
 * Nothing is guessed silently: when the amount cannot be proven, it is left
 * empty so the person has to tap the right one before saving.
 */
(function (root) {
  "use strict";

  var MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  var MONTH_RE = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  var TIME_RE = "(\\d{1,2}):(\\d{2})(?::\\d{2})?\\s*([ap])?\\.?m?\\.?";
  // Characters the OCR commonly produces for the rupee sign.
  var GLYPH = "[₹~%¥=*•]|(?:rs\\.?|inr)|[tTzZxXfFrR]";
  // First digits the rupee sign is most often confused with.
  var RISKY_FIRST_DIGITS = "12378";

  var KNOWN_HANDLES = ["ybl", "ibl", "axl", "oksbi", "okaxis", "okhdfcbank", "okicici", "paytm", "ptsbi", "pthdfc",
    "ptyes", "apl", "upi", "sbi", "icici", "hdfcbank", "axisbank", "freecharge", "airtel", "jio", "postbank", "ikwik",
    "fbl", "abfspay", "pingpay", "yapl", "idfcbank", "kotak", "pnb", "boi", "cnrb", "unionbank", "barodampay", "indus"];

  function lines(text) {
    return String(text || "").replace(/\r/g, "").split("\n").map(function (l) { return l.trim(); });
  }

  /* ---------- UPI IDs ---------- */
  function collapse(s) { return s.toLowerCase().replace(/[il1|]/g, "l"); }

  function normaliseHandle(h) {
    var low = h.replace(/I/g, "l").toLowerCase();
    if (KNOWN_HANDLES.indexOf(low) >= 0) return low;
    var c = collapse(h);
    for (var i = 0; i < KNOWN_HANDLES.length; i++) {
      if (collapse(KNOWN_HANDLES[i]) === c) return KNOWN_HANDLES[i];
    }
    // One character off a known handle ("ypbl", "ypl", "yb" -> "ybl"): snap only if unambiguous.
    var near = KNOWN_HANDLES.filter(function (k) { return k.length >= 3 && editDistanceAtMostOne(c, collapse(k)); });
    return near.length === 1 ? near[0] : low;
  }

  function findVpas(text) {
    var out = [];
    var all = lines(text);
    var re = /([A-Za-z0-9][A-Za-z0-9._-]{1,})@([A-Za-z]{2,})/g;
    function prevNonEmpty(li) {
      for (var k = li - 1; k >= 0 && k >= li - 3; k--) if (all[k]) return all[k];
      return "";
    }
    for (var li = 0; li < all.length; li++) {
      var m;
      re.lastIndex = 0;
      while ((m = re.exec(all[li])) !== null) {
        var local = m[1].toLowerCase();
        var before = all[li].slice(0, m.index);
        var prev = prevNonEmpty(li);
        out.push({
          id: local + "@" + normaliseHandle(m[2]),
          local: local,
          line: li,
          afterPaidTo: /\b(paid\s+to|payment\s+to|sent\s+to|to)\b\s*:?\s*$/i.test(prev) || /\b(paid\s+to|payment\s+to|sent\s+to)\b\s*:?/i.test(before),
          afterFrom: /\b(from|paid\s+by|debited\s+from)\b\s*:?\s*$/i.test(prev) || /\b(from|paid\s+by|debited\s+from)\b\s*:?/i.test(before)
        });
      }
    }
    return out;
  }

  function editDistanceAtMostOne(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++;
      else if (a.length < b.length) j++;
      else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  // Majority vote over every occurrence. Occurrences one character apart vote together.
  function voteIds(vpas) {
    if (!vpas.length) return undefined;
    var clusters = [];
    vpas.forEach(function (v) {
      var home = null;
      for (var i = 0; i < clusters.length; i++) {
        if (editDistanceAtMostOne(clusters[i].key, v.id)) { home = clusters[i]; break; }
      }
      if (!home) { home = { key: v.id, items: [], exact: {} }; clusters.push(home); }
      home.items.push(v);
      // An occurrence under the "Paid to" label is the most reliable one: it breaks ties.
      home.exact[v.id] = (home.exact[v.id] || 0) + 10 + (v.afterPaidTo ? 5 : 0);
    });
    clusters.sort(function (a, b) {
      var ap = a.items.some(function (x) { return x.afterPaidTo; }) ? 1 : 0;
      var bp = b.items.some(function (x) { return x.afterPaidTo; }) ? 1 : 0;
      return b.items.length - a.items.length || bp - ap;
    });
    var best = clusters[0];
    var pick = Object.keys(best.exact).sort(function (a, b) { return best.exact[b] - best.exact[a]; })[0];
    return { id: pick, votes: best.items.length, total: vpas.length, unanimous: Object.keys(best.exact).length === 1 };
  }

  // An ID that cannot be right as read: unknown handle, or an all-digit local part that is not a 10-digit mobile number.
  function implausibleId(id) {
    var parts = String(id).split("@");
    if (KNOWN_HANDLES.indexOf(parts[1]) < 0) return true;
    return /^\d+$/.test(parts[0]) && !/^[6-9]\d{9}$/.test(parts[0]);
  }

  /* ---------- names ---------- */
  var STOP = /\b(help|payment|successful|completed|paid|sent|google|pay|phonepe|paytm|transaction|pending|failed|balance|cashback|share|done|again|view|more|past|method|reference|upi|bank|earned|check|received|details|you|from|to)\b/i;

  function cleanName(s) {
    return String(s || "").replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9.)]+$/, "").replace(/\s+/g, " ").trim();
  }

  function looksLikeName(s) {
    if (!s || s.length < 4 || s.length > 45) return false;
    var letters = (s.match(/[A-Za-z]/g) || []).length;
    if (letters < 4) return false;
    if (/\d/.test(s) || /@/.test(s)) return false;
    if (letters / s.replace(/\s/g, "").length < 0.8) return false;
    if (STOP.test(s)) return false;
    return true;
  }

  function nameBeforeFirstVpa(text, vpas) {
    if (!vpas.length) return undefined;
    var all = lines(text);
    var first = Math.min.apply(null, vpas.map(function (v) { return v.line; }));
    if (first > 14) return undefined;
    for (var i = first - 1, seen = 0; i >= 0 && seen < 5; i--) {
      if (!all[i]) continue;
      seen++;
      var c = cleanName(all[i]);
      if (looksLikeName(c)) return c;
    }
    return undefined;
  }

  /* ---------- amounts ---------- */
  function toNumber(intPart, frac) {
    var n = Number(String(intPart).replace(/,/g, "") + (frac ? "." + frac : ""));
    return isFinite(n) && n > 0 && n < 1e8 ? n : undefined;
  }

  var SYMBOL_BEFORE = new RegExp("(?:[₹~%¥=*•]|\\brs\\.?|\\binr|(?:^|[^A-Za-z])[tTzZxXfFrR])\\s*[:\\-]?\\s*$", "i");

  function collectAmounts(text) {
    var found = [];
    var numRe = /(\d{1,3}(?:,\d{2,3})+|\d{1,7})(?:\.(\d{1,2}))?/;
    lines(text).forEach(function (line, idx) {
      if (/\b(?:balance|cashback|earned|fees?|charges?|reference|id|ref)\b/i.test(line)) return;
      // "You Sent %320", "Paid ₹320", "Amount 320"
      var label = /\b(?:you\s+(?:sent|paid)|paid|sent|amount)\b\s*[:\-]?\s*(.*)$/i.exec(line);
      if (label) {
        var rest = label[1];
        var m = numRe.exec(rest);
        if (m && /^[^\w]{0,2}[A-Za-z]?\s*$/.test(rest.slice(0, m.index))) {
          var v = toNumber(m[1], m[2]);
          if (v !== undefined) found.push({ value: v, symbol: SYMBOL_BEFORE.test(rest.slice(0, m.index)), line: idx });
        }
      }
      // a line that is only an amount: "₹320", "~320", "3320", "7320 4"
      var s = /^([^\d]{0,6}?)\s*(\d{1,3}(?:,\d{2,3})+|\d{1,7})(?:\.(\d{1,2}))?(?:\s+\S{1,2})?\W{0,3}$/.exec(line);
      if (s && /[A-Za-z]{3,}/.test(s[1].replace(/rs|inr/gi, ""))) s = null;
      if (s) {
        var w = toNumber(s[2], s[3]);
        if (w !== undefined) found.push({ value: w, symbol: SYMBOL_BEFORE.test(s[1]), line: idx });
      }
    });
    return found;
  }

  function decideAmount(text, old) {
    var seen = collectAmounts(text);
    var values = {};
    function add(v, symbol) {
      var k = String(v);
      values[k] = values[k] || { value: v, count: 0, symbol: false };
      values[k].count++;
      if (symbol) values[k].symbol = true;
    }
    seen.forEach(function (c) { add(c.value, c.symbol); });
    if (!seen.length) {
      (old.amountCandidates || []).forEach(function (v) { add(v, false); });
      if (old.amount !== undefined && !values[String(old.amount)]) add(old.amount, false);
    }

    var list = Object.keys(values).map(function (k) { return values[k]; });
    if (!list.length) return { amount: undefined, candidates: [], confidence: undefined };

    // The rupee sign read as a leading digit shows up as the same number twice:
    // 3320 beside 320. The shorter one is the real amount.
    var dropped = [];
    list.forEach(function (c) {
      var s = String(Math.round(c.value));
      if (Number.isInteger(c.value) && s.length >= 3 && RISKY_FIRST_DIGITS.indexOf(s[0]) >= 0) {
        var stripped = Number(s.slice(1));
        if (stripped > 0 && values[String(stripped)]) dropped.push({ big: c, small: values[String(stripped)] });
      }
    });
    // Two different leading digits over the same tail (3320 and 7320) also point at the tail.
    var tails = {};
    list.forEach(function (c) {
      var t = String(Math.round(c.value));
      if (Number.isInteger(c.value) && t.length >= 3 && RISKY_FIRST_DIGITS.indexOf(t[0]) >= 0) {
        (tails[t.slice(1)] = tails[t.slice(1)] || []).push(c);
      }
    });
    Object.keys(tails).forEach(function (t) {
      var group = tails[t];
      var firsts = {};
      group.forEach(function (c) { firsts[String(Math.round(c.value))[0]] = 1; });
      if (Object.keys(firsts).length >= 2 && Number(t) > 0 && !values[t]) {
        values[t] = { value: Number(t), count: 0, symbol: true, corroborated: true };
        list.push(values[t]);
        group.forEach(function (c) { dropped.push({ big: c, small: values[t] }); });
      }
    });
    dropped.forEach(function (d) { d.small.count += d.big.count; d.small.symbol = true; d.small.corroborated = true; d.big.removed = true; });
    var kept = list.filter(function (c) { return !c.removed; });
    var candidates = kept.map(function (c) { return c.value; });
    dropped.forEach(function (d) { if (candidates.indexOf(d.big.value) < 0) candidates.push(d.big.value); });

    if (kept.length === 1) {
      var only = kept[0];
      var digits = String(Math.round(only.value));
      var suspicious = !only.symbol && Number.isInteger(only.value) && digits.length >= 3 && RISKY_FIRST_DIGITS.indexOf(digits[0]) >= 0;
      if (suspicious) {
        // No rupee sign was read at all and the number starts with a digit the sign is
        // often mistaken for. Do not choose for the person.
        var alt = Number(digits.slice(1));
        var cands = [only.value];
        if (alt > 0 && cands.indexOf(alt) < 0) cands.push(alt);
        return { amount: undefined, candidates: cands, confidence: undefined };
      }
      var sure = (only.symbol && only.count >= 2) || only.corroborated;
      return { amount: only.value, candidates: candidates, confidence: sure ? "high" : "medium" };
    }
    // Several different amounts: let the person choose (balance, cashback and the like
    // were already filtered out above).
    return { amount: undefined, candidates: candidates, confidence: undefined };
  }

  /* ---------- dates ---------- */
  function monthNumber(s) { return MONTHS.indexOf(String(s).slice(0, 3).toLowerCase()) + 1; }

  function pad(n) { return String(n).padStart(2, "0"); }

  function parseTime(s) {
    var m = new RegExp(TIME_RE, "i").exec(s || "");
    if (!m) return [0, 0];
    var h = Number(m[1]), min = Number(m[2]), ap = m[3] && m[3].toLowerCase();
    if (h > 23 || min > 59) return [0, 0];
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
    return [h, min];
  }

  function parseDate(text, now) {
    var all = lines(text);
    var yearHint = {};
    all.forEach(function (l) {
      var h = new RegExp("\\b(" + MONTH_RE + ")\\b\\.?\\s*['’‘`]\\s*(\\d{2})\\b", "i").exec(l);
      if (h) yearHint[monthNumber(h[1])] = 2000 + Number(h[2]);
    });
    var cands = [];
    all.forEach(function (l, idx) {
      var m, month, day, year;
      var dm = new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+(" + MONTH_RE + ")\\b\\.?,?(?:\\s+(\\d{4}))?", "i").exec(l);
      var md = new RegExp("\\b(" + MONTH_RE + ")\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*['’‘`])(?:,?\\s+(\\d{4}))?", "i").exec(l);
      if (dm && (!md || dm.index <= md.index)) { day = Number(dm[1]); month = monthNumber(dm[2]); year = dm[3] && Number(dm[3]); m = dm; }
      else if (md) { month = monthNumber(md[1]); day = Number(md[2]); year = md[3] && Number(md[3]); m = md; }
      if (!m) return;
      var timeText = l.slice(m.index + m[0].length) || "";
      if (!new RegExp(TIME_RE, "i").test(timeText)) timeText = (all[idx + 1] || "") + " " + (all[idx - 1] || "");
      cands.push({ day: day, month: month, year: year, time: parseTime(timeText), hasTime: new RegExp(TIME_RE, "i").test(timeText) });
    });
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c.month < 1 || c.month > 12 || c.day < 1 || c.day > 31) continue;
      var year = c.year || yearHint[c.month];
      if (!year) {
        year = now.getFullYear();
        if (new Date(year, c.month - 1, c.day) - now > 36 * 3600 * 1000) year -= 1;
      }
      var d = new Date(Date.UTC(year, c.month - 1, c.day));
      if (d.getUTCMonth() !== c.month - 1 || d.getUTCDate() !== c.day) continue;
      return year + "-" + pad(c.month) + "-" + pad(c.day) + "T" + pad(c.time[0]) + ":" + pad(c.time[1]) + ":00";
    }
    return undefined;
  }

  /* ---------- app and bank ---------- */
  function detectApp(text, old) {
    var t = String(text || "").toLowerCase();
    if (old.source && old.source !== "unknown") return old.source;
    if (/phonepe/.test(t)) return "phonepe";
    if (/upi reference id/.test(t) && /(past transactions|pay again|payment method|view more)/.test(t)) return "phonepe";
    if (/paytm/.test(t)) return "paytm";
    if (/google\s?pay|g\s?pay/.test(t)) return "gpay";
    return "unknown";
  }

  function findBank(text) {
    var all = lines(text);
    for (var i = 0; i < all.length; i++) {
      if (!/payment\s+method|paid\s+from|debited\s+from\s+bank/i.test(all[i])) continue;
      for (var j = i; j <= i + 3 && j < all.length; j++) {
        var m = /(?:^|\s)([A-Z][A-Za-z]{3,}(?:\s+[A-Z][A-Za-z]+)?)\s+(\d{4})\b/.exec(all[j]);
        if (m && !STOP.test(m[1])) return m[1] + " " + m[2];
      }
    }
    return undefined;
  }

  var APP_NAMES = { gpay: "Google Pay", phonepe: "PhonePe", paytm: "Paytm", whatsapp: "WhatsApp", bank: "Bank application" };

  /* ---------- reference id ---------- */
  function fixReference(ref) {
    if (!ref) return ref;
    var r = String(ref);
    if (/^[0-9OoIlSB]{12}$/.test(r) && (r.match(/\d/g) || []).length >= 10) {
      r = r.replace(/[Oo]/g, "0").replace(/[Il]/g, "1").replace(/S/g, "5").replace(/B/g, "8");
    }
    return r;
  }

  /* ---------- public: refine one pass ---------- */
  function refine(text, parsed, nowOverride) {
    var now = nowOverride || new Date();
    var p = Object.assign({}, parsed);
    p.missing = [];

    var amt = decideAmount(text, parsed);
    p.amount = amt.amount;
    p.amountCandidates = amt.candidates;
    p.amountConfidence = amt.confidence;

    var vpas = findVpas(text);
    var receiverVpas = vpas.filter(function (v) { return !v.afterFrom; });
    var vote = voteIds(receiverVpas.length ? receiverVpas : vpas);
    if (vote) { p.upiId = vote.id; p.upiVotes = vote.votes; }

    var paidTo = cleanName(parsed.paidTo);
    var vpaLocals = vpas.map(function (v) { return v.local; });
    var isIdLike = !paidTo || !looksLikeName(paidTo) || vpaLocals.some(function (l) { return paidTo.toLowerCase().indexOf(l.slice(-6)) >= 0; });
    if (isIdLike) {
      var header = nameBeforeFirstVpa(text, receiverVpas.length ? receiverVpas : vpas);
      p.paidTo = header || undefined;
    } else {
      p.paidTo = paidTo;
    }

    p.referenceId = fixReference(parsed.referenceId);

    if (!parsed.paidAt) p.paidAt = parseDate(text, now);

    p.source = detectApp(text, parsed);
    var bank = findBank(text);
    if (!parsed.bankOrApp || parsed.bankOrApp === APP_NAMES[p.source]) {
      var appName = APP_NAMES[p.source];
      p.bankOrApp = appName ? (bank ? appName + " · " + bank : appName) : parsed.bankOrApp;
    }
    if (p.paidTo && (!parsed.purpose || /^payment to/i.test(parsed.purpose))) p.purpose = parsed.purpose;

    if (p.amount === undefined) p.missing.push(p.amountCandidates.length > 1 ? "amount (multiple candidates)" : p.amountCandidates.length === 1 ? "amount (please confirm)" : "amount");
    ["status", "referenceId", "paidAt", "paidTo", "paidBy", "upiId", "bankOrApp"].forEach(function (k) {
      if (p[k] === undefined) p.missing.push(k);
    });
    if (p.upiId && vote && (!vote.unanimous || vote.votes < 2 || implausibleId(p.upiId))) p.missing.push("upiId (please check)");
    return p;
  }

  /* ---------- public: combine several passes ---------- */
  function mostCommon(values) {
    var count = {};
    values.filter(Boolean).forEach(function (v) { count[v] = (count[v] || 0) + 1; });
    var keys = Object.keys(count);
    if (!keys.length) return undefined;
    keys.sort(function (a, b) { return count[b] - count[a]; });
    return keys[0];
  }

  function vote(passes, merged) {
    var m = Object.assign({}, merged);
    var ids = voteIds(passes.filter(function (p) { return p.upiId; }).map(function (p) { return { id: p.upiId, local: p.upiId.split("@")[0], line: 0 }; }));
    if (ids) { m.upiId = ids.id; m.upiUnsure = !ids.unanimous || ids.votes < 2 || implausibleId(ids.id); }
    var ref = mostCommon(passes.map(function (p) { return /^\d{12}$/.test(p.referenceId || "") ? p.referenceId : undefined; })) ||
      mostCommon(passes.map(function (p) { return p.referenceId; }));
    if (ref) m.referenceId = ref;
    var names = mostCommon(passes.map(function (p) { return p.paidTo; }));
    if (names) m.paidTo = names;
    var amounts = passes.filter(function (p) { return p.amount !== undefined; }).map(function (p) { return p.amount; });
    var common = mostCommon(amounts.map(String));
    var distinct = Array.from(new Set(amounts.map(String)));
    // Accept when every pass that found an amount agrees, or when the only dissenters are the
    // same number with an extra leading digit (3320 vs 320: the rupee sign read as a digit).
    var dissent = distinct.filter(function (d) { return d !== common; });
    var onlyGlyphDigits = dissent.length > 0 && dissent.every(function (d) { return d.length === common.length + 1 && d.slice(1) === common && RISKY_FIRST_DIGITS.indexOf(d[0]) >= 0; });
    if (common && (distinct.length === 1 || onlyGlyphDigits)) {
      m.amount = Number(common);
      m.amountConfidence = "high";
      m.amountCandidates = Array.from(new Set([m.amount].concat(m.amountCandidates || [])));
    }
    m.missing = [];
    if (m.amount === undefined) m.missing.push((m.amountCandidates || []).length > 1 ? "amount (multiple candidates)" : "amount");
    ["status", "referenceId", "paidAt", "paidTo", "paidBy", "upiId", "bankOrApp"].forEach(function (k) {
      if (m[k] === undefined) m.missing.push(k);
    });
    if (m.upiId && m.upiUnsure) m.missing.push("upiId (please check)");
    return m;
  }

  // Stop scanning only when the result is proven, not just plausible.
  function agree(passes) {
    var last = passes[passes.length - 1];
    if (last.amount === undefined || !/^\d{12}$/.test(last.referenceId || "")) return false;
    if (last.amountConfidence === "high" && last.upiId && last.upiVotes >= 2) return true;
    for (var i = 0; i < passes.length - 1; i++) {
      var o = passes[i];
      if (o.amount === last.amount && o.referenceId === last.referenceId && (!o.upiId || !last.upiId || o.upiId === last.upiId)) return true;
    }
    return false;
  }

  var api = { refine: refine, vote: vote, agree: agree, _internal: { findVpas: findVpas, voteIds: voteIds, parseDate: parseDate, decideAmount: decideAmount } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.ScanParse = api;
})(typeof window !== "undefined" ? window : globalThis);
