/*
 * Online sync for the payment scanner. Uses the existing Supabase project: a
 * "room" is a row in businesses, a room member is an active business_members
 * row, payments live in scanner_entries and screenshots in the private
 * "screenshots" bucket.
 *
 * Provides the same `window.claude.use("db" | "assets" | "user")` interface the
 * scanner (app.js) already talks to, but backed by a shared Supabase "room"
 * instead of this browser's IndexedDB. Active only when config.js has a
 * Supabase URL + key; otherwise local-store.js (single-phone mode) runs.
 *
 * Design:
 *  - Each partner signs in with their own email + password and joins one room.
 *  - Saves go into a local outbox first and are pushed when online, so a
 *    payment can be recorded in a dead-signal shop and syncs later.
 *  - Phones learn about changes via Supabase Realtime (instant), and also poll
 *    a tiny revision counter every ~20 s and on app resume (works on iOS,
 *    where background sockets are dropped).
 */
(() => {
  "use strict";

  const cfg = window.PAYMENT_SCANNER_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) return; // local-store.js handles single-phone mode

  const SYNC_DB = "payment-scanner-sync";
  const LEGACY_DB = "payment-scanner-local";
  const LEGACY_PROFILE_KEY = "payment-scanner-profile";
  const AUTH_KEY = "payment-scanner-auth";
  const BUCKET = "screenshots";
  const POLL_MS = Math.max(5, Number(cfg.pollSeconds) || 20) * 1000; // optional tuning knob
  const ALLOWED_IMAGES = ["image/jpeg", "image/png", "image/webp"];

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
  const money = (amount) => `₹${Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })}`;

  /* ------------------------------------------------------------------ */
  /* The interface app.js waits on. Resolves once signed in + in a room. */
  /* ------------------------------------------------------------------ */
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  window.claude = {
    async use(service) {
      await ready;
      if (service === "db") return dbApi;
      if (service === "assets") return assetApi;
      if (service === "user") return userApi;
      throw new Error(`Unsupported service: ${service}`);
    },
  };

  /* ---------------------------- State -------------------------------- */
  const state = {
    user: null,
    membership: null, // { roomId, role, name, phone, room }
    roomId: "",
    room: null, // { id, name, invite_code, rev }
    rev: null,
    entries: [], // documents from the server
    members: new Map(), // user_id -> { user_id, name, phone, role }
    pending: [], // outbox items for this user + room
    offline: false,
    syncing: false,
    error: "",
    lastSync: 0,
    lastSaveQueued: false,
  };
  const subscriptions = new Set();
  const objectUrls = new Map();
  const inflight = new Map();
  let channel = null;
  let reloading = false;
  let legacy = null;

  const me = () => state.user?.id || "";
  const profile = () => ({
    name: state.members.get(me())?.name || state.membership?.name || state.user?.user_metadata?.name || "",
    phone: state.members.get(me())?.phone || state.membership?.phone || state.user?.user_metadata?.phone || "",
  });

  if (!window.supabase?.createClient) {
    console.error("The Supabase library (vendor/supabase.js) did not load.");
    $("auth-gate").hidden = false;
    say("auth-status", "The sync library did not load. Reload the page; if it keeps happening, re-upload the vendor folder.");
    return;
  }

  /* ------------------------- Supabase client -------------------------- */
  function timeoutFetch(input, init = {}) {
    const url = String(input?.url || input);
    const ms = url.includes("/storage/v1/") ? 90000 : 20000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    if (init.signal) {
      if (init.signal.aborted) controller.abort();
      else init.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      storageKey: AUTH_KEY,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
    global: { fetch: timeoutFetch },
  });

  /** True when a failure looks like "no network / server hiccup" rather than a rejection. */
  function isTransient(error, status) {
    if (!error) return false;
    const code = Number(status ?? error.status ?? error.statusCode);
    if (!code) return true; // no HTTP status at all: offline, timeout, DNS…
    return code === 408 || code === 425 || code === 429 || code >= 500;
  }
  function failure(error, status, fallback = "Could not reach the server.") {
    const transient = isTransient(error, status);
    return Object.assign(
      new Error(transient ? "You appear to be offline." : (error?.message || fallback)),
      { transient },
    );
  }
  function rejection(message) {
    return Object.assign(new Error(message), { transient: false });
  }

  /* --------------------------- Local database ------------------------- */
  let dbPromise;
  function openDb() {
    dbPromise ||= new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("This browser does not support offline storage."));
        return;
      }
      const request = indexedDB.open(SYNC_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("kv", { keyPath: "key" });
        db.createObjectStore("outbox", { keyPath: "id" });
        db.createObjectStore("assets", { keyPath: "id" });
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }
  async function idb(store, mode, make) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      let req;
      try { req = make(tx.objectStore(store)); } catch (error) { reject(error); return; }
      let result;
      req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error || req.error);
    });
  }

  /* ----------------------------- UI helpers --------------------------- */
  function say(id, message, type = "warn") {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.className = `status ${type}`;
    el.hidden = !message;
  }
  const displayStatus = (message, type = "warn") => say("status", message, type);

  function show(which) {
    $("auth-gate").hidden = which !== "auth";
    $("room-gate").hidden = which !== "room";
    $("profile-gate").hidden = which !== "profile";
    $("app").hidden = which !== "app";
  }

  function profileProblem(name, phone) {
    const digits = phone.replace(/\D/g, "");
    if (!name) return "Enter your full name.";
    if (phone && (!/^[+\d().\-\s]+$/.test(phone) || digits.length < 7 || digits.length > 15)) {
      return "Enter a valid mobile number with 7 to 15 digits, or leave it empty.";
    }
    return "";
  }

  function timeAgo(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 10) return "just now";
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    return `${Math.round(s / 3600)} h ago`;
  }

  function createId() {
    if (crypto.randomUUID) return crypto.randomUUID().replaceAll("-", "");
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const normalizeReference = (value) => String(value ?? "").trim().toUpperCase();
  const validIso = (value) => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  };

  /* ---------------------------- Merged view --------------------------- */
  function mergedDocs() {
    const have = new Set(state.entries.map((e) => e.id));
    const waiting = state.pending
      .filter((p) => !have.has(p.docId))
      .map((p) => ({
        ...p.data, id: p.docId, addedBy: p.userId, pending: !p.failed, failed: p.failed || "",
      }));
    return [...waiting, ...state.entries]
      .sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
  }

  function emit() {
    for (const refresh of subscriptions) void refresh();
    renderSync();
    renderRoomPanel();
  }

  function watch(read, next, error, after = () => {}) {
    const refresh = async () => {
      try {
        const value = await read();
        next(value);
        after(value);
      } catch (failureValue) {
        if (error) error(failureValue);
        else console.error("Could not read payments.", failureValue);
      }
    };
    subscriptions.add(refresh);
    void refresh();
    return () => subscriptions.delete(refresh);
  }

  const snapshot = (value) => ({
    exists: value !== undefined,
    data: () => (value === undefined ? undefined : { ...value }),
  });

  /* ---------------------------- Outbox -------------------------------- */
  const outboxPut = (item) => idb("outbox", "readwrite", (s) => s.put(item));
  async function removePending(docId) {
    const item = state.pending.find((p) => p.docId === docId);
    if (!item) return;
    state.pending = state.pending.filter((p) => p.docId !== docId);
    await idb("outbox", "readwrite", (s) => s.delete(item.id)).catch(() => {});
  }
  const deleteLocalAsset = (assetId) =>
    idb("assets", "readwrite", (s) => s.delete(assetId)).catch(() => {});

  async function removeRemoteAssets(assetId) {
    if (!assetId || !state.roomId) return;
    try {
      await sb.storage.from(BUCKET).remove([`${state.roomId}/${assetId}`, `${state.roomId}/${assetId}_t`]);
    } catch { /* best effort */ }
  }

  async function pushItem(item) {
    const { roomId, docId, data } = item;

    if (item.assetId && !item.uploaded) {
      const record = await idb("assets", "readonly", (s) => s.get(item.assetId)).catch(() => null);
      if (record?.blob) {
        const up = await sb.storage.from(BUCKET).upload(`${roomId}/${item.assetId}`, record.blob, {
          contentType: record.blob.type || "image/jpeg", upsert: false,
        });
        const already = up.error && (String(up.error.statusCode) === "409" || /already exists|duplicate/i.test(up.error.message || ""));
        if (up.error && !already) throw failure(up.error, up.error.status ?? up.error.statusCode);
        if (record.thumb) {
          // The small preview is optional: never let it block the payment itself.
          await sb.storage.from(BUCKET).upload(`${roomId}/${item.assetId}_t`, record.thumb, {
            contentType: "image/jpeg", upsert: false,
          }).catch(() => {});
        }
        item.uploaded = true;
        await outboxPut(item);
      } else {
        item.assetId = "";
        data.assetId = "";
      }
    }

    const res = await sb.from("scanner_entries").insert({
      business_id: roomId,
      doc_id: docId,
      amount: data.amount,
      reference_key: item.referenceKey || null,
      added_at: validIso(data.addedAt),
      data,
    });
    if (!res.error) return;

    if (res.error.code === "23505") {
      // Either an earlier attempt of ours succeeded but its reply was lost,
      // or someone else already saved this screenshot / transaction ID.
      const own = await sb.from("scanner_entries").select("added_by")
        .eq("business_id", roomId).eq("doc_id", docId).maybeSingle();
      if (own.error) throw failure(own.error, own.status);
      if (own.data && own.data.added_by === me()) return;
      if (item.uploaded) await removeRemoteAssets(item.assetId);
      if (/scanner_entries_ref_key/.test(res.error.message)) {
        throw rejection(`Transaction ${data.referenceId} is already saved in this room. No second entry was created.`);
      }
      throw rejection("This screenshot is already in the room. No second entry was created.");
    }
    throw failure(res.error, res.status);
  }

  async function runFlush() {
    const outcomes = {};
    const queue = state.pending
      .filter((p) => !p.failed)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const item of queue) {
      try {
        await pushItem(item);
        outcomes[item.docId] = "sent";
        await removePending(item.docId);
        if (item.assetId) await deleteLocalAsset(item.assetId);
        state.offline = false;
      } catch (error) {
        if (error.transient) {
          state.offline = true;
          outcomes[item.docId] = "queued";
          break;
        }
        item.failed = error.message || "Could not sync this payment.";
        await outboxPut(item).catch(() => {});
        outcomes[item.docId] = { rejected: item.failed };
      }
    }
    return outcomes;
  }
  let flushChain = Promise.resolve();
  function flushOutbox() {
    const run = flushChain.then(runFlush, runFlush);
    flushChain = run.catch(() => {});
    return run;
  }

  /* ----------------------------- Syncing ------------------------------ */
  async function fetchEntries() {
    const rows = [];
    const size = 1000;
    for (let from = 0; ; from += size) {
      const res = await sb.from("scanner_entries").select("doc_id, added_by, data")
        .eq("business_id", state.roomId)
        .order("added_at", { ascending: false }).order("doc_id")
        .range(from, from + size - 1);
      if (res.error) throw failure(res.error, res.status);
      rows.push(...res.data);
      if (res.data.length < size) break;
    }
    return rows.map((r) => ({ ...r.data, id: r.doc_id, addedBy: r.added_by }));
  }

  async function fetchMembers() {
    const res = await sb.from("business_members").select("user_id, role")
      .eq("business_id", state.roomId).eq("is_active", true);
    if (res.error) throw failure(res.error, res.status);
    const ids = res.data.map((m) => m.user_id);
    const names = new Map();
    if (ids.length) {
      const prof = await sb.from("profiles").select("id, full_name").in("id", ids);
      if (!prof.error) for (const p of prof.data) names.set(p.id, p.full_name || "");
    }
    return new Map(res.data.map((m) => [m.user_id, {
      user_id: m.user_id, role: m.role, name: names.get(m.user_id) || "", phone: "",
    }]));
  }

  function persistSnapshot() {
    idb("kv", "readwrite", (s) => s.put({
      key: `snap:${me()}:${state.roomId}`,
      value: {
        entries: state.entries,
        members: [...state.members.values()],
        room: state.room,
        at: state.lastSync,
      },
    })).catch(() => {});
  }

  async function runRefresh(force) {
    state.syncing = true;
    renderSync();
    try {
      await flushOutbox();
      const res = await sb.from("businesses").select("id, name")
        .eq("id", state.roomId).maybeSingle();
      if (res.error) throw failure(res.error, res.status);
      if (!res.data) { handleRemoved(); return; }
      const revRes = await sb.from("scanner_sync").select("rev")
        .eq("business_id", state.roomId).maybeSingle();
      if (revRes.error) throw failure(revRes.error, revRes.status);

      const room = { ...res.data, rev: Number(revRes.data?.rev ?? 0) };
      if (force || state.rev === null || room.rev !== state.rev) {
        const [entries, members] = await Promise.all([fetchEntries(), fetchMembers()]);
        state.entries = entries;
        state.members = members;
        state.rev = room.rev;
        const mine = members.get(me());
        if (mine && state.membership) state.membership.role = mine.role;
      }
      state.room = room;
      state.offline = false;
      state.error = "";
      state.lastSync = Date.now();
      persistSnapshot();
    } catch (error) {
      if (error.transient) state.offline = true;
      else state.error = error.message || "Sync problem.";
    } finally {
      state.syncing = false;
      emit();
    }
  }

  let refreshing = null;
  let refreshAgain = false;
  let refreshForce = false;
  function requestRefresh({ force = false } = {}) {
    if (!state.roomId) return Promise.resolve();
    if (refreshing) {
      refreshAgain = true;
      refreshForce ||= force;
      return refreshing;
    }
    refreshing = (async () => {
      let nextForce = force;
      do {
        refreshAgain = false;
        refreshForce = false;
        await runRefresh(nextForce);
        nextForce = refreshForce;
      } while (refreshAgain);
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  function handleRemoved() {
    try { localStorage.removeItem(`ps-membership:${me()}`); } catch { /* ignore */ }
    alert("You are no longer a member of this room.");
    reloading = true;
    location.reload();
  }

  let realtimeOk = false;
  function startRealtime() {
    if (channel) { sb.removeChannel(channel); channel = null; }
    realtimeOk = false;
    channel = sb.channel(`room-${state.roomId}`)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "scanner_sync", filter: `business_id=eq.${state.roomId}`,
      }, (payload) => {
        const next = payload?.new;
        if (!next || Number(next.rev) !== state.rev) void requestRefresh();
      })
      .subscribe((status) => { realtimeOk = status === "SUBSCRIBED"; });
  }

  function startSync() {
    startRealtime();
    setInterval(() => {
      if (!document.hidden) void requestRefresh();
      renderSync();
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (!realtimeOk) startRealtime();
      void requestRefresh();
    });
    window.addEventListener("online", () => { state.offline = false; void requestRefresh(); });
    window.addEventListener("offline", renderSync);
    window.addEventListener("pageshow", (event) => { if (event.persisted) void requestRefresh(); });
    void requestRefresh({ force: true });
  }

  /* ---------------------------- Screenshots ---------------------------- */
  async function makeImages(file) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const render = async (max, quality) => {
        const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      };
      const [full, thumb] = [await render(1800, 0.82), await render(420, 0.7)];
      bitmap.close();
      return {
        full: full && full.size < file.size ? full : file,
        thumb: thumb || null,
      };
    } catch {
      return { full: file, thumb: null };
    }
  }

  async function downloadAsset(id, kind) {
    const base = `${state.roomId}/${id}`;
    if (kind === "thumb") {
      const small = await sb.storage.from(BUCKET).download(`${base}_t`);
      if (!small.error && small.data) return small.data;
    }
    const full = await sb.storage.from(BUCKET).download(base);
    if (full.error || !full.data) {
      throw new Error(isTransient(full.error, full.error?.status)
        ? "You appear to be offline." : "The stored screenshot could not be found.");
    }
    return full.data;
  }

  function assetUrl(id, kind = "full") {
    const key = kind === "thumb" ? `${id}:t` : id;
    if (objectUrls.has(key)) return Promise.resolve(objectUrls.get(key));
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      const record = await idb("assets", "readonly", (s) => s.get(id)).catch(() => null);
      let blob = record ? (kind === "thumb" ? (record.thumb || record.blob) : record.blob) : null;
      blob ||= await downloadAsset(id, kind);
      const url = URL.createObjectURL(blob);
      objectUrls.set(key, url);
      return url;
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  const assetApi = {
    async upload(file) {
      if (!(file instanceof Blob) || !ALLOWED_IMAGES.includes(file.type)) {
        throw new Error("Upload a JPG, PNG, or WEBP payment screenshot.");
      }
      const id = createId();
      const { full, thumb } = await makeImages(file);
      await idb("assets", "readwrite", (s) => s.put({
        id, blob: full, thumb, type: full.type, name: file.name, createdAt: new Date().toISOString(),
      }));
      objectUrls.set(id, URL.createObjectURL(full));
      if (thumb) objectUrls.set(`${id}:t`, URL.createObjectURL(thumb));
      return { id };
    },
    async delete(id) {
      await deleteLocalAsset(id);
      await removeRemoteAssets(id);
      for (const key of [id, `${id}:t`]) {
        const url = objectUrls.get(key);
        if (url) URL.revokeObjectURL(url);
        objectUrls.delete(key);
      }
    },
  };

  /* ------------------------------ Entries ------------------------------ */
  async function saveEntry(docId, data) {
    if (!Number.isFinite(data.amount) || data.amount <= 0) {
      throw new Error("Enter a valid positive payment amount.");
    }
    if (state.pending.some((p) => p.docId === docId)) return;
    const item = {
      id: `${me()}:${state.roomId}:${docId}`,
      userId: me(),
      roomId: state.roomId,
      docId,
      data: { ...data, addedBy: me() },
      assetId: data.assetId || "",
      referenceKey: normalizeReference(data.referenceId),
      createdAt: new Date().toISOString(),
      uploaded: false,
    };
    try {
      await outboxPut(item);
    } catch (error) {
      if (data.assetId) await deleteLocalAsset(data.assetId);
      throw new Error(error?.name === "QuotaExceededError"
        ? "Phone storage is full. Free some space and try again."
        : "This browser could not store the payment. Check browser storage settings.");
    }
    state.pending.push(item);
    emit();

    const outcomes = await Promise.race([
      flushOutbox(),
      new Promise((resolve) => setTimeout(() => resolve({}), 12000)),
    ]);
    const outcome = outcomes[docId];
    if (outcome && outcome.rejected) {
      await removePending(docId);
      if (item.assetId) await deleteLocalAsset(item.assetId);
      emit();
      throw new Error(outcome.rejected);
    }
    state.lastSaveQueued = outcome !== "sent";
    void requestRefresh();
  }

  async function deleteEntry(docId) {
    const waiting = state.pending.find((p) => p.docId === docId);
    if (waiting) {
      await removePending(docId);
      if (waiting.assetId) {
        await deleteLocalAsset(waiting.assetId);
        if (waiting.uploaded) await removeRemoteAssets(waiting.assetId);
      }
      emit();
      return;
    }
    const doc = state.entries.find((e) => e.id === docId);
    const res = await sb.from("scanner_entries").delete()
      .eq("business_id", state.roomId).eq("doc_id", docId).select("doc_id");
    if (res.error) {
      const error = failure(res.error, res.status);
      throw error.transient
        ? new Error("You appear to be offline. Connect to the internet to remove a synced payment.")
        : error;
    }
    if (!res.data?.length) {
      throw new Error("Only the person who added a payment, or the room owner, can remove it.");
    }
    if (doc?.assetId) {
      await removeRemoteAssets(doc.assetId);
      for (const key of [doc.assetId, `${doc.assetId}:t`]) {
        const url = objectUrls.get(key);
        if (url) URL.revokeObjectURL(url);
        objectUrls.delete(key);
      }
    }
    state.entries = state.entries.filter((e) => e.id !== docId);
    emit();
    void requestRefresh();
  }

  async function entryExists(docId) {
    if (mergedDocs().some((d) => d.id === docId)) return true;
    if (!navigator.onLine || state.offline) return false;
    const res = await sb.from("scanner_entries").select("doc_id")
      .eq("business_id", state.roomId).eq("doc_id", docId).maybeSingle();
    return !res.error && !!res.data;
  }

  async function renameRoom() {
    throw new Error("Renaming the room is not supported yet.");
  }

  const dbApi = {
    doc(path) {
      const [collection, id] = path.split("/");
      if (!collection || !id || path.split("/").length !== 2) throw new Error("Invalid storage path.");
      if (collection === "entries") {
        const find = () => mergedDocs().find((d) => d.id === id);
        return {
          get: async () => snapshot((await entryExists(id)) ? (find() || {}) : undefined),
          set: (data) => saveEntry(id, data),
          delete: () => deleteEntry(id),
          onSnapshot: (next, error) => watch(async () => snapshot(find()), next, error),
        };
      }
      if (collection === "meta" && id === "room") {
        const read = () => snapshot(state.room ? { name: state.room.name } : undefined);
        return {
          get: async () => read(),
          set: async (data) => renameRoom(String(data?.name ?? "").trim().slice(0, 60) || "Business spend"),
          delete: async () => {},
          onSnapshot: (next, error) => watch(async () => read(), next, error),
        };
      }
      throw new Error(`Unknown collection: ${collection}`);
    },
    collection(name) {
      if (name !== "entries") throw new Error(`Unknown collection: ${name}`);
      return {
        orderBy() {
          return {
            onSnapshot(next, error) {
              return watch(
                async () => ({ docs: mergedDocs().map((d) => ({ id: d.id, data: () => ({ ...d }) })) }),
                next,
                error,
                (value) => setTimeout(() => renderPaymentSummary(value.docs.map((d) => d.data())), 0),
              );
            },
          };
        },
      };
    },
  };

  const userApi = {
    async id() { return me(); },
    async canEdit() { return state.membership?.role === "owner"; },
    async profiles(ids) {
      return Object.fromEntries(ids.map((id) => [id, { name: state.members.get(id)?.name || "" }]));
    },
  };

  /* ----------------------- Balance + payment table --------------------- */
  function nameOf(id) {
    return state.members.get(id)?.name || (id === me() ? profile().name : "") || "Partner";
  }

  function renderPaymentSummary(entries) {
    const balance = $("balance");
    const rows = $("payment-rows");
    if (!balance || !rows) return;

    if (entries.length === 0) {
      balance.innerHTML = '<p class="empty">No payments yet. Add the first payment to see totals and balances.</p>';
      rows.innerHTML = '<tr><td colspan="5" class="empty">No saved payments</td></tr>';
      return;
    }

    // Everyone in the room takes part in the split, even before they have paid anything.
    const people = new Map();
    for (const m of state.members.values()) people.set(m.user_id, { id: m.user_id, name: m.name || "Partner", cents: 0 });
    let totalCents = 0;
    for (const entry of entries) {
      const cents = Math.round(Number(entry.amount || 0) * 100);
      let person = people.get(entry.addedBy);
      if (!person) {
        person = { id: entry.addedBy, name: nameOf(entry.addedBy), cents: 0 };
        people.set(entry.addedBy, person);
      }
      person.cents += cents;
      totalCents += cents;
    }

    const list = [...people.values()];
    const share = totalCents / list.length;
    const label = (p) => `${esc(p.name)}${p.id === me() ? " (you)" : ""}`;
    const payerRows = list.map((p) => `
      <div class="total-person"><span>${label(p)}</span><strong>${money(p.cents / 100)}</strong></div>`).join("");

    let settlement = '<p class="balance-note">Waiting for your partner to join the room.</p>';
    if (list.length > 1) {
      const owing = list.map((p) => ({ ...p, diff: Math.round(p.cents - share) }));
      const debtors = owing.filter((p) => p.diff < -1).sort((a, b) => a.diff - b.diff);
      const creditors = owing.filter((p) => p.diff > 1).sort((a, b) => b.diff - a.diff);
      const transfers = [];
      let d = 0;
      let c = 0;
      while (d < debtors.length && c < creditors.length) {
        const cents = Math.min(-debtors[d].diff, creditors[c].diff);
        if (cents > 0) {
          transfers.push(`<div class="total-person"><span>${label(debtors[d])} ${debtors[d].id === me() ? "owe" : "owes"} ${label(creditors[c])}</span><strong>${money(cents / 100)}</strong></div>`);
          debtors[d].diff += cents;
          creditors[c].diff -= cents;
        }
        if (debtors[d].diff >= -1) d++;
        if (creditors[c].diff <= 1) c++;
      }
      settlement = transfers.length
        ? `<p class="balance-note"><strong>Overall balance</strong></p>${transfers.join("")}`
        : '<p class="balance-note">Everyone is settled.</p>';
    }

    balance.innerHTML = `
      <div class="totals">
        <div class="total-person"><strong>Overall payments</strong><strong>${money(totalCents / 100)}</strong></div>
        ${payerRows}
        <div class="total-person"><span>Equal share per person</span><strong>${money(share / 100)}</strong></div>
        ${settlement}
      </div>`;

    rows.innerHTML = entries.map((entry) => {
      const dateTime = entry.dateTime || entry.addedAt || entry.date || "";
      const shown = entry.dateTime
        ? new Date(entry.dateTime).toLocaleString()
        : entry.addedAt ? new Date(entry.addedAt).toLocaleString() : entry.date || "";
      const badge = entry.failed
        ? ' <span class="pill warn">not synced</span>'
        : entry.pending ? ' <span class="pill warn">waiting</span>' : "";
      return `
        <tr>
          <td>${esc(entry.from || nameOf(entry.addedBy) || "—")}${badge}</td>
          <td>${esc(entry.to || "—")}</td>
          <td class="num">${money(entry.amount)}</td>
          <td><time datetime="${esc(dateTime)}">${esc(shown || "—")}</time></td>
          <td>${esc(entry.description || "—")}</td>
        </tr>`;
    }).join("");
  }

  /* --------------------------- Sync / room panel ----------------------- */
  function renderSync() {
    const dot = $("sync-dot");
    if (!dot) return;
    const waiting = state.pending.filter((p) => !p.failed).length;
    const failed = state.pending.filter((p) => p.failed);
    const offline = !navigator.onLine || state.offline;
    let cls = "ok";
    let message;
    if (offline) {
      cls = "warn";
      message = waiting
        ? `Offline · ${waiting} payment${waiting > 1 ? "s" : ""} waiting to sync`
        : "Offline · showing the last synced data";
    } else if (state.error) {
      cls = "bad";
      message = state.error;
    } else if (!state.lastSync) {
      cls = "warn";
      message = "Connecting…";
    } else if (waiting) {
      cls = "warn";
      message = `${waiting} payment${waiting > 1 ? "s" : ""} waiting to sync…`;
    } else if (state.syncing) {
      message = "Syncing…";
    } else {
      message = `Synced ${timeAgo(state.lastSync)}`;
    }
    dot.className = `dot ${cls}`;
    $("sync-text").textContent = message;

    const issues = $("sync-issues");
    issues.hidden = failed.length === 0;
    issues.innerHTML = failed.map((p) => `
      <div class="row"><span>${money(p.data.amount)} could not be saved: ${esc(p.failed)}</span>
      <span><button class="link" type="button" data-retry="${esc(p.docId)}">Retry</button>
      <button class="link" type="button" data-discard="${esc(p.docId)}">Discard</button></span></div>`).join("");
  }

  function formatCode(code) {
    return String(code || "").replace(/(.{4})(?=.)/g, "$1-");
  }

  function renderRoomPanel() {
    if (!$("members")) return;
    const rows = [...state.members.values()].map((m) => `
      <div class="row"><span>${esc(m.name || "Partner")}${m.user_id === me() ? " (you)" : ""}
      ${m.role === "owner" ? '<span class="pill">owner</span>' : ""}</span>
      <span class="muted">${esc(m.phone || "")}</span></div>`);
    $("members").innerHTML = rows.join("") || '<p class="muted">Just you so far.</p>';
    $("profile-display").textContent = `${profile().name} · ${profile().phone}`;
  }

  /* ------------------------------ Legacy import ------------------------ */
  async function openLegacy() {
    try {
      if (indexedDB.databases) {
        const list = await indexedDB.databases();
        if (!list.some((d) => d.name === LEGACY_DB)) return null;
      }
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(LEGACY_DB);
        request.onupgradeneeded = () => request.transaction.abort(); // it did not exist: do not create it
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (!db.objectStoreNames.contains("entries")) { db.close(); return null; }
      const rows = await new Promise((resolve, reject) => {
        const request = db.transaction("entries").objectStore("entries").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const asset = (id) => new Promise((resolve) => {
        const request = db.transaction("assets").objectStore("assets").get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      });
      return { rows, asset, close: () => db.close() };
    } catch {
      return null;
    }
  }

  async function checkLegacy() {
    let done = false;
    try { done = localStorage.getItem(`ps-imported:${me()}`) === "1"; } catch { /* ignore */ }
    if (done) return;
    legacy = await openLegacy();
    if (!legacy || legacy.rows.length === 0) { legacy?.close(); legacy = null; return; }
    const box = $("legacy-box");
    box.hidden = false;
    $("legacy-text").textContent =
      `This phone has ${legacy.rows.length} payment${legacy.rows.length > 1 ? "s" : ""} saved from before sync was turned on.`;
  }

  async function importLegacy() {
    if (!legacy) return;
    const button = $("legacy-import");
    button.disabled = true;
    let added = 0;
    let skipped = 0;
    try {
      const known = new Set(mergedDocs().map((d) => d.id));
      const refs = new Set(mergedDocs().map((d) => normalizeReference(d.referenceId)).filter(Boolean));
      for (const row of legacy.rows) {
        const { id, referenceKey: _ignored, ...data } = row;
        const ref = normalizeReference(data.referenceId);
        if (known.has(id) || (ref && refs.has(ref))) { skipped++; continue; }
        let assetId = "";
        if (data.assetId) {
          const stored = await legacy.asset(data.assetId);
          if (stored?.blob) {
            const { full, thumb } = await makeImages(stored.blob);
            await idb("assets", "readwrite", (s) => s.put({
              id: data.assetId, blob: full, thumb, type: full.type, createdAt: new Date().toISOString(),
            }));
            assetId = data.assetId;
          }
        }
        const item = {
          id: `${me()}:${state.roomId}:${id}`,
          userId: me(),
          roomId: state.roomId,
          docId: id,
          data: { ...data, assetId, addedBy: me() },
          assetId,
          referenceKey: ref,
          createdAt: row.addedAt || new Date().toISOString(),
          uploaded: false,
        };
        await outboxPut(item);
        state.pending.push(item);
        known.add(id);
        if (ref) refs.add(ref);
        added++;
      }
      emit();
      await flushOutbox();
      void requestRefresh({ force: true });
      try { localStorage.setItem(`ps-imported:${me()}`, "1"); } catch { /* ignore */ }
      legacy.close();
      legacy = null;
      $("legacy-text").textContent = `Imported ${added} payment${added === 1 ? "" : "s"}${skipped ? ` (${skipped} already in the room)` : ""}.`;
      $("legacy-import").hidden = true;
      $("legacy-skip").hidden = true;
    } catch (error) {
      button.disabled = false;
      $("legacy-text").textContent = `Import stopped: ${error.message}. Nothing was lost; try again.`;
    }
  }

  /* ------------------------------ Gallery ------------------------------ */
  const thumbObserver = "IntersectionObserver" in window
    ? new IntersectionObserver((hits) => {
      for (const hit of hits) {
        if (!hit.isIntersecting) continue;
        thumbObserver.unobserve(hit.target);
        loadThumb(hit.target);
      }
    }, { rootMargin: "300px" })
    : null;

  function loadThumb(button) {
    const image = button.querySelector("img");
    if (!image?.isConnected) return;
    image.dataset.localState = "loading";
    assetUrl(button.dataset.zoom, "thumb").then((url) => {
      if (!image.isConnected) return;
      image.src = url;
      image.dataset.localState = "loaded";
    }).catch(() => {
      image.dataset.localState = "failed";
      image.alt = "Screenshot unavailable";
    });
  }

  function hydrateGallery() {
    for (const button of document.querySelectorAll("#gallery button[data-zoom]")) {
      const image = button.querySelector("img");
      if (!image || image.dataset.localState) continue;
      image.removeAttribute("src"); // do not request the placeholder path
      image.dataset.localState = "queued";
      if (thumbObserver) thumbObserver.observe(button);
      else loadThumb(button);
    }
  }

  /* ------------------------------- Auth UI ----------------------------- */
  let signupMode = false;
  function setAuthMode(signup) {
    signupMode = signup;
    $("auth-title").textContent = signup ? "Create your account" : "Sign in";
    $("auth-submit").textContent = signup ? "Create account" : "Sign in";
    $("auth-toggle").textContent = signup ? "I already have an account" : "Create an account";
    for (const wrapper of document.querySelectorAll("#auth-form .signup-only")) {
      wrapper.hidden = !signup;
      const input = wrapper.querySelector("input");
      input.required = signup && input.id !== "auth-phone";
    }
    $("auth-password").autocomplete = signup ? "new-password" : "current-password";
    say("auth-status", "");
  }

  async function submitAuth(event) {
    event.preventDefault();
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    const button = $("auth-submit");
    say("auth-status", "");
    let name = "";
    let phone = "";
    if (signupMode) {
      name = $("auth-name").value.trim();
      phone = $("auth-phone").value.trim();
      const problem = profileProblem(name, phone);
      if (problem) { say("auth-status", problem); return; }
    }
    button.disabled = true;
    try {
      const result = signupMode
        ? await sb.auth.signUp({ email, password, options: { data: { name, phone, full_name: name } } })
        : await sb.auth.signInWithPassword({ email, password });
      if (result.error) {
        say("auth-status", isTransient(result.error, result.error.status)
          ? "You appear to be offline. Connect to the internet and try again."
          : result.error.message);
        return;
      }
      if (!result.data.session) {
        setAuthMode(false);
        say("auth-status", "Account created. Check your email to confirm it, then sign in.", "ok");
        return;
      }
      state.user = result.data.user;
      await afterAuth();
    } finally {
      button.disabled = false;
    }
  }

  async function fetchMembership() {
    const res = await sb.from("business_members")
      .select("business_id, role, businesses(id, name)")
      .eq("user_id", me()).eq("is_active", true).order("joined_at").limit(1);
    if (res.error) throw failure(res.error, res.status);
    const row = res.data[0];
    if (!row) return null;
    const prof = await sb.from("profiles").select("full_name").eq("id", me()).maybeSingle();
    const meta = state.user?.user_metadata || {};
    return {
      roomId: row.business_id, role: row.role,
      name: prof.data?.full_name || meta.name || "", phone: meta.phone || "",
      room: { ...row.businesses, rev: null },
    };
  }

  const cachedMembership = () => {
    try { return JSON.parse(localStorage.getItem(`ps-membership:${me()}`)); } catch { return null; }
  };

  async function afterAuth() {
    let membership = null;
    try {
      membership = await fetchMembership();
      try {
        if (membership) localStorage.setItem(`ps-membership:${me()}`, JSON.stringify(membership));
      } catch { /* ignore */ }
    } catch (error) {
      if (!error.transient) {
        show("auth");
        say("auth-status", error.message);
        return;
      }
      membership = cachedMembership();
      if (!membership) {
        show("auth");
        say("auth-status", "You appear to be offline. Connect to the internet to sign in.");
        return;
      }
    }
    if (!membership) {
      show("room");
      return;
    }
    await enterApp(membership);
  }

  async function submitRoom(kind, event) {
    event.preventDefault();
    const meta = state.user?.user_metadata || {};
    const legacyProfile = readLegacyProfile();
    const name = meta.name || legacyProfile?.name || "";
    const phone = meta.phone || legacyProfile?.phone || "";
    const buttons = document.querySelectorAll("#room-gate button");
    buttons.forEach((b) => { b.disabled = true; });
    say("room-status", "");
    try {
      let res;
      if (kind === "create") {
        res = await sb.rpc("create_business", { p_name: $("room-name-input").value.trim() || "Business spend" });
      } else {
        const raw = $("invite-input").value.trim();
        const token = (raw.match(/\/join\/([^/?#\s]+)/)?.[1] || raw).trim();
        if (!token) { say("room-status", "Paste the invite code you were sent."); return; }
        const bytes = new TextEncoder().encode(token);
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const tokenHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
        res = await sb.rpc("accept_business_invitation", { p_token_hash: tokenHash });
      }
      if (res.error) {
        say("room-status", isTransient(res.error, res.status)
          ? "You appear to be offline. Connect to the internet and try again." : res.error.message);
        return;
      }
      await afterAuth();
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  }

  function readLegacyProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(LEGACY_PROFILE_KEY));
      return typeof saved?.name === "string" && typeof saved?.phone === "string" ? saved : null;
    } catch { return null; }
  }

  async function signOut() {
    const waiting = state.pending.length;
    if (waiting && !confirm(`${waiting} payment${waiting > 1 ? "s are" : " is"} not synced yet. They stay on this phone and upload next time you sign in. Sign out anyway?`)) return;
    reloading = true;
    try { await sb.auth.signOut({ scope: "local" }); } catch { /* ignore */ }
    location.reload();
  }

  async function submitProfile(event) {
    event.preventDefault();
    const name = $("profile-name").value.trim();
    const phone = $("profile-phone").value.trim();
    const problem = profileProblem(name, phone);
    if (problem) { say("profile-status", problem); return; }
    const res = await sb.from("profiles").update({ full_name: name })
      .eq("id", me()).select("full_name");
    if (res.error) {
      say("profile-status", isTransient(res.error, res.status)
        ? "Connect to the internet to change your details." : res.error.message);
      return;
    }
    sb.auth.updateUser({ data: { name, phone, full_name: name } }).catch(() => {});
    const mine = state.members.get(me()) || { user_id: me(), role: state.membership.role };
    state.members.set(me(), { ...mine, name, phone });
    state.membership = { ...state.membership, name, phone };
    show("app");
    updateReviewDefaults();
    emit();
    void requestRefresh();
  }

  function updateReviewDefaults() {
    const sender = $("from");
    if (sender && !sender.value.trim() && profile().name) sender.value = profile().name;
  }

  /* ----------------------------- App entry ----------------------------- */
  let entered = false;
  async function enterApp(membership) {
    if (entered) return;
    entered = true;
    state.membership = membership;
    state.roomId = membership.roomId;
    state.room = membership.room;
    await loadLocalState();

    const sub = document.querySelector("#app .top .sub");
    if (sub) sub.textContent = "Scan a payment screenshot, confirm the details, and save it. Your partners see it on their own phones.";
    $("room-panel").hidden = false;
    show("app");
    updateReviewDefaults();
    renderRoomPanel();
    renderSync();
    markReady();
    startSync();
    void checkLegacy();
  }

  async function loadLocalState() {
    try {
      const snap = await idb("kv", "readonly", (s) => s.get(`snap:${me()}:${state.roomId}`));
      if (snap?.value) {
        state.entries = snap.value.entries || [];
        state.members = new Map((snap.value.members || []).map((m) => [m.user_id, m]));
        state.room = snap.value.room || state.room;
        state.lastSync = snap.value.at || 0;
      }
    } catch { /* cache is optional */ }
    try {
      const all = await idb("outbox", "readonly", (s) => s.getAll());
      state.pending = all.filter((i) => i.userId === me() && i.roomId === state.roomId);
    } catch { /* ignore */ }
  }

  function storedUser() {
    try {
      const saved = JSON.parse(localStorage.getItem(AUTH_KEY));
      return saved?.user?.id ? saved.user : null;
    } catch { return null; }
  }

  async function boot() {
    setAuthMode(false);

    const legacyProfile = readLegacyProfile();
    if (legacyProfile) {
      $("auth-name").value = legacyProfile.name;
      $("auth-phone").value = legacyProfile.phone;
    }

    $("auth-form").addEventListener("submit", submitAuth);
    $("auth-toggle").addEventListener("click", () => setAuthMode(!signupMode));
    $("create-room-form").addEventListener("submit", (e) => submitRoom("create", e));
    $("join-room-form").addEventListener("submit", (e) => submitRoom("join", e));
    $("room-signout").addEventListener("click", signOut);
    $("sign-out").addEventListener("click", signOut);
    $("make-invite").addEventListener("click", async () => {
      const status = $("invite-status");
      status.textContent = "";
      try {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
        const tokenHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
        const res = await sb.rpc("create_business_invitation", {
          p_business: state.roomId, p_token_hash: tokenHash,
          p_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        });
        if (res.error) throw new Error(res.error.message);
        $("invite-code").value = token;
        $("invite-result").hidden = false;
        status.textContent = "Share this code with your partner. It works once and expires in 7 days.";
      } catch (error) {
        status.textContent = error?.message || "Could not create an invite code.";
      }
    });
    $("copy-invite").addEventListener("click", async () => {
      const code = $("invite-code").value;
      try {
        await navigator.clipboard.writeText(code);
        $("invite-status").textContent = "Code copied.";
      } catch {
        $("invite-code").select();
        $("invite-status").textContent = "Select the code and copy it.";
      }
    });
    $("profile-form").addEventListener("submit", submitProfile);
    $("profile-cancel").addEventListener("click", () => show("app"));
    $("edit-profile").addEventListener("click", () => {
      $("profile-name").value = profile().name;
      $("profile-phone").value = profile().phone;
      say("profile-status", "");
      show("profile");
    });
    $("sync-now").addEventListener("click", () => { void requestRefresh({ force: true }); });
    $("sync-issues").addEventListener("click", async (event) => {
      const retry = event.target.closest("[data-retry]");
      const discard = event.target.closest("[data-discard]");
      if (retry) {
        const item = state.pending.find((p) => p.docId === retry.dataset.retry);
        if (item) { item.failed = ""; await outboxPut(item); emit(); void requestRefresh(); }
      } else if (discard) {
        const item = state.pending.find((p) => p.docId === discard.dataset.discard);
        if (item) {
          await removePending(item.docId);
          if (item.assetId) { await deleteLocalAsset(item.assetId); if (item.uploaded) await removeRemoteAssets(item.assetId); }
          emit();
        }
      }
    });
    $("legacy-import").addEventListener("click", importLegacy);
    $("legacy-skip").addEventListener("click", () => {
      try { localStorage.setItem(`ps-imported:${me()}`, "1"); } catch { /* ignore */ }
      legacy?.close();
      legacy = null;
      $("legacy-box").hidden = true;
    });

    sb.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" && state.user && !reloading) {
        reloading = true;
        location.reload();
      }
    });

    const { data, error } = await sb.auth.getSession();
    let user = data?.session?.user || null;
    if (!user && error && isTransient(error, error.status)) user = storedUser(); // started offline
    if (!user) { show("auth"); return; }
    state.user = user;
    await afterAuth();
  }

  /* ----------------------------- Page extras --------------------------- */
  function configurePwa() {
    const banner = $("pwa-banner");
    const help = $("install-help");
    const installButton = $("install-app");
    const isStandalone = window.navigator.standalone === true
      || window.matchMedia?.("(display-mode: standalone)").matches;
    if (isStandalone) return;

    const isAppleTouchDevice = /iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    help.textContent = isAppleTouchDevice
      ? "On iPhone or iPad in Safari, tap Share, then Add to Home Screen."
      : "Install this app from your browser menu for quick access and offline use.";
    banner.hidden = false;

    if ("serviceWorker" in navigator) {
      const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
      if (window.isSecureContext || localHost) {
        navigator.serviceWorker.register("./service-worker.js", { updateViaCache: "none" })
          .catch((error) => {
            help.textContent = `Offline support could not be enabled: ${error.message}`;
          });
      } else {
        help.textContent = "Open this app over HTTPS to install it and enable offline support.";
      }
    }

    let installPrompt = null;
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      installButton.hidden = false;
      help.textContent = "Install this app for quick access and offline use.";
    });
    installButton.addEventListener("click", async () => {
      if (!installPrompt) return;
      try {
        await installPrompt.prompt();
        await installPrompt.userChoice;
      } catch (error) {
        displayStatus(`The app could not be installed: ${error.message}`);
      } finally {
        installPrompt = null;
        installButton.hidden = true;
      }
    });
    window.addEventListener("appinstalled", () => { banner.hidden = true; installPrompt = null; });
  }

  new MutationObserver(updateReviewDefaults)
    .observe($("review"), { childList: true, subtree: true });
  new MutationObserver(hydrateGallery)
    .observe($("gallery"), { childList: true, subtree: true });

  $("gallery").addEventListener("click", async (event) => {
    const deleteButton = event.target.closest("button[data-del]");
    if (deleteButton) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (deleteButton.dataset.confirm !== "1") {
        deleteButton.dataset.confirm = "1";
        deleteButton.textContent = "Tap again to remove";
        return;
      }
      try {
        await deleteEntry(deleteButton.dataset.del);
        displayStatus("Payment and linked screenshot removed.", "ok");
      } catch (error) {
        displayStatus(`Could not remove this payment: ${error.message}`);
      }
      return;
    }
    const button = event.target.closest("button[data-zoom]");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      $("big").src = await assetUrl(button.dataset.zoom, "full");
      $("lightbox").showModal();
    } catch (error) {
      displayStatus(`Could not open the saved screenshot: ${error.message}`);
    }
  }, true);

  const statusEl = $("status");
  new MutationObserver(() => {
    const text = statusEl.textContent;
    const updated = text.replace(
      "Your friend can see it now.",
      state.lastSaveQueued
        ? "It is saved on this phone and will sync when you are back online."
        : "Your partners can see it now.",
    ).replace("Still connecting to the room…", "Still connecting to the shared room…");
    if (updated !== text) statusEl.textContent = updated;
  }).observe(statusEl, { childList: true, characterData: true, subtree: true });

  const profileSub = document.querySelector("#profile-gate .sub");
  if (profileSub) profileSub.textContent = "Update your name and phone number. Your partners see these in the room.";
  $("profile-cancel").hidden = false;

  configurePwa();
  boot().catch((error) => {
    console.error(error);
    show("auth");
    say("auth-status", `Could not start: ${error.message}`);
  });
})();
