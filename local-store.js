(() => {
  // Online sync is configured: cloud-store.js takes over, this phone-only store stays idle.
  const syncConfig = window.PAYMENT_SCANNER_CONFIG || {};
  if (syncConfig.supabaseUrl && syncConfig.supabaseAnonKey) return;

  const PROFILE_KEY = "payment-scanner-profile";
  const DB_NAME = "payment-scanner-local";
  const DB_VERSION = 1;
  const USER_ID = "local-user";
  const subscriptions = new Set();
  const objectUrls = new Map();
  let databasePromise;
  let profile = null;
  let channel = null;

  const element = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
  const money = (amount) => `₹${Number(amount || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  function showProfileMessage(message, type = "warn") {
    const status = element("profile-status");
    status.textContent = message;
    status.className = `status ${type}`;
    status.hidden = !message;
  }

  function showApp() {
    element("profile-gate").hidden = true;
    element("app").hidden = false;
    element("profile-display").textContent = `${profile.name} · ${profile.phone}`;
  }

  function openProfileEditor() {
    element("profile-name").value = profile?.name ?? "";
    element("profile-phone").value = profile?.phone ?? "";
    element("profile-gate").hidden = false;
    element("app").hidden = true;
    showProfileMessage("");
  }

  function readProfile() {
    try {
      const saved = localStorage.getItem(PROFILE_KEY);
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      return typeof parsed?.name === "string" && typeof parsed?.phone === "string"
        ? parsed
        : null;
    } catch (error) {
      showProfileMessage(`Could not read the saved profile: ${error.message}`);
      return null;
    }
  }

  function storageError(error) {
    if (error?.name === "ConstraintError") {
      return new Error("This payment or its Transaction ID / UTR has already been saved.");
    }
    if (error?.name === "QuotaExceededError") {
      return new Error("Browser storage is full. Remove old screenshots or free device storage and try again.");
    }
    return error instanceof Error ? error : new Error("Browser storage could not complete the request.");
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("This browser does not support local payment storage."));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("entries")) {
          const entries = db.createObjectStore("entries", { keyPath: "id" });
          entries.createIndex("referenceKey", "referenceKey", { unique: true });
        }
        if (!db.objectStoreNames.contains("assets")) {
          db.createObjectStore("assets", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(storageError(request.error));
      request.onblocked = () => displayStatus("Close other payment-scanner tabs to finish updating local storage.");
    });
    return databasePromise;
  }

  async function requestStore(storeName, mode, createRequest) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      let transaction;
      let request;
      try {
        transaction = db.transaction(storeName, mode);
        request = createRequest(transaction.objectStore(storeName));
      } catch (error) {
        reject(storageError(error));
        return;
      }

      let result;
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(storageError(request.error));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(storageError(transaction.error));
      transaction.onabort = () => reject(storageError(transaction.error || request.error));
    });
  }

  function publishChange() {
    refreshSubscriptions();
    channel?.postMessage("changed");
  }

  function refreshSubscriptions() {
    for (const refresh of subscriptions) void refresh();
  }

  function snapshot(value) {
    return {
      exists: value !== undefined,
      data: () => value === undefined ? undefined : { ...value },
    };
  }

  function normalizeReference(value) {
    return String(value ?? "").trim().toUpperCase();
  }

  async function saveEntry(id, data) {
    if (!Number.isFinite(data.amount) || data.amount <= 0) {
      throw new Error("Enter a valid positive payment amount.");
    }
    const referenceKey = normalizeReference(data.referenceId);
    const entry = { ...data, id };
    if (referenceKey) entry.referenceKey = referenceKey;
    else delete entry.referenceKey;

    try {
      await requestStore("entries", "readwrite", (store) => store.add(entry));
    } catch (error) {
      const failure = storageError(error);
      if (data.assetId) {
        try {
          await deleteAsset(data.assetId);
        } catch (cleanupError) {
          throw new Error(`${failure.message} The uploaded screenshot could not be cleaned up: ${storageError(cleanupError).message}`);
        }
      }
      throw failure;
    }
    publishChange();
  }

  async function readAsset(id) {
    const asset = await requestStore("assets", "readonly", (store) => store.get(id));
    if (!asset?.blob) throw new Error("The stored screenshot could not be found.");
    return asset.blob;
  }

  async function assetUrl(id) {
    if (objectUrls.has(id)) return objectUrls.get(id);
    const blob = await readAsset(id);
    const url = URL.createObjectURL(blob);
    objectUrls.set(id, url);
    return url;
  }

  async function deleteAsset(id) {
    await requestStore("assets", "readwrite", (store) => store.delete(id));
    const url = objectUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    objectUrls.delete(id);
  }

  async function deleteEntry(id) {
    const db = await openDatabase();
    let assetId;
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(["entries", "assets"], "readwrite");
      const entries = transaction.objectStore("entries");
      const request = entries.get(id);
      request.onsuccess = () => {
        assetId = request.result?.assetId;
        entries.delete(id);
        if (assetId) transaction.objectStore("assets").delete(assetId);
      };
      request.onerror = () => reject(storageError(request.error));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(storageError(transaction.error));
      transaction.onabort = () => reject(storageError(transaction.error || request.error));
    });
    if (assetId) {
      const url = objectUrls.get(assetId);
      if (url) URL.revokeObjectURL(url);
      objectUrls.delete(assetId);
    }
    publishChange();
  }

  function createId() {
    if (crypto.randomUUID) return crypto.randomUUID().replaceAll("-", "");
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  const assetApi = {
    async upload(file) {
      if (!(file instanceof Blob) || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        throw new Error("Upload a JPG, PNG, or WEBP payment screenshot.");
      }
      const id = createId();
      await requestStore("assets", "readwrite", (store) => store.put({
        id,
        blob: file,
        type: file.type,
        name: file.name,
        createdAt: new Date().toISOString(),
      }));
      objectUrls.set(id, URL.createObjectURL(file));
      return { id };
    },
    delete: deleteAsset,
  };

  function watch(read, next, error, afterNext = () => {}) {
    const refresh = async () => {
      try {
        const value = await read();
        next(value);
        afterNext(value);
      } catch (failure) {
        if (error) error(storageError(failure));
        else console.error("Could not read local payment storage.", failure);
      }
    };
    subscriptions.add(refresh);
    void refresh();
    return () => subscriptions.delete(refresh);
  }

  function docApi(path) {
    const [collection, id] = path.split("/", 2);
    if (!collection || !id || path.split("/").length !== 2) {
      throw new Error("Invalid local storage path.");
    }

    const storeName = collection === "entries" ? "entries" : "meta";
    return {
      get: async () => snapshot(await requestStore(storeName, "readonly", (store) => store.get(id))),
      set: async (data) => {
        if (collection === "entries") {
          await saveEntry(id, data);
          return;
        }
        await requestStore("meta", "readwrite", (store) => store.put({ ...data, id }));
        publishChange();
      },
      delete: async () => {
        if (collection === "entries") {
          await deleteEntry(id);
          return;
        }
        await requestStore(storeName, "readwrite", (store) => store.delete(id));
        publishChange();
      },
      onSnapshot: (next, error) => watch(
        async () => snapshot(await requestStore(storeName, "readonly", (store) => store.get(id))),
        next,
        error,
      ),
    };
  }

  const databaseApi = {
    doc: docApi,
    collection(name) {
      if (name !== "entries") throw new Error(`Unknown local collection: ${name}`);
      return {
        orderBy() {
          return {
            onSnapshot(next, error) {
              return watch(
                async () => {
                  const rows = await requestStore("entries", "readonly", (store) => store.getAll());
                  rows.sort((left, right) => String(right.addedAt).localeCompare(String(left.addedAt)));
                  return { docs: rows.map((row) => ({ id: row.id, data: () => ({ ...row }) })) };
                },
                next,
                error,
                (value) => setTimeout(
                  () => renderPaymentSummary(value.docs.map((doc) => doc.data())),
                  0,
                ),
              );
            },
          };
        },
      };
    },
  };

  const userApi = {
    async id() {
      return USER_ID;
    },
    async canEdit() {
      return true;
    },
    async profiles(ids) {
      return Object.fromEntries(ids.map((id) => [id, { name: id === USER_ID ? profile?.name : "" }]));
    },
  };

  function renderPaymentSummary(entries) {
    const balance = element("balance");
    const paymentRows = element("payment-rows");
    if (!balance || !paymentRows) return;

    if (entries.length === 0) {
      balance.innerHTML = '<p class="empty">No payments yet. Add the first payment to see totals and balances.</p>';
      paymentRows.innerHTML = '<tr><td colspan="5" class="empty">No saved payments</td></tr>';
      return;
    }

    const totals = new Map();
    let totalCents = 0;
    for (const entry of entries) {
      const payer = String(entry.from || profile?.name || "Unknown payer").trim();
      const key = payer.toLocaleLowerCase();
      const existing = totals.get(key) || { name: payer, cents: 0 };
      existing.cents += Math.round(Number(entry.amount || 0) * 100);
      totals.set(key, existing);
      totalCents += Math.round(Number(entry.amount || 0) * 100);
    }

    const people = [...totals.values()];
    const share = totalCents / people.length;
    const total = money(totalCents / 100);
    const payerRows = people.map(({ name, cents }) => `
      <div class="total-person"><span>${escapeHtml(name)}</span><strong>${money(cents / 100)}</strong></div>
    `).join("");

    let settlement = '<p class="balance-note">Add a payment from another payer to calculate a shared balance.</p>';
    if (people.length > 1) {
      const balances = people.map(({ name, cents }) => ({
        name,
        cents: Math.round(cents - share),
      }));
      const debtors = balances.filter((person) => person.cents < -1).sort((a, b) => a.cents - b.cents);
      const creditors = balances.filter((person) => person.cents > 1).sort((a, b) => b.cents - a.cents);
      const transfers = [];
      let debtorIndex = 0;
      let creditorIndex = 0;
      while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
        const debtor = debtors[debtorIndex];
        const creditor = creditors[creditorIndex];
        const cents = Math.min(-debtor.cents, creditor.cents);
        if (cents > 0) {
          transfers.push(`<div class="total-person"><span>${escapeHtml(debtor.name)} owes ${escapeHtml(creditor.name)}</span><strong>${money(cents / 100)}</strong></div>`);
          debtor.cents += cents;
          creditor.cents -= cents;
        }
        if (debtor.cents >= -1) debtorIndex++;
        if (creditor.cents <= 1) creditorIndex++;
      }
      settlement = transfers.length
        ? `<p class="balance-note"><strong>Overall balance</strong></p>${transfers.join("")}`
        : '<p class="balance-note">Everyone is settled.</p>';
    }

    balance.innerHTML = `
      <div class="totals">
        <div class="total-person"><strong>Overall payments</strong><strong>${total}</strong></div>
        ${payerRows}
        <div class="total-person"><span>Equal share per payer</span><strong>${money(share / 100)}</strong></div>
        ${settlement}
      </div>
    `;

    paymentRows.innerHTML = entries.map((entry) => {
      const dateTime = entry.dateTime || entry.addedAt || entry.date || "";
      const displayDate = entry.dateTime
        ? new Date(entry.dateTime).toLocaleString()
        : entry.addedAt
          ? new Date(entry.addedAt).toLocaleString()
        : entry.date || "";
      return `
        <tr>
          <td>${escapeHtml(entry.from || profile?.name || "—")}</td>
          <td>${escapeHtml(entry.to || "—")}</td>
          <td class="num">${money(entry.amount)}</td>
          <td><time datetime="${escapeHtml(dateTime)}">${escapeHtml(displayDate || "—")}</time></td>
          <td>${escapeHtml(entry.description || "—")}</td>
        </tr>
      `;
    }).join("");
  }

  function displayStatus(message, type = "warn") {
    const status = element("status");
    status.textContent = message;
    status.className = `status ${type}`;
    status.hidden = !message;
  }

  function hydrateGallery() {
    for (const button of document.querySelectorAll("#gallery button[data-zoom]")) {
      const image = button.querySelector("img");
      if (!image || image.dataset.localState) continue;
      image.dataset.localState = "loading";
      void assetUrl(button.dataset.zoom).then((url) => {
        if (!image.isConnected) return;
        image.src = url;
        image.dataset.localState = "loaded";
      }).catch((error) => {
        image.dataset.localState = "failed";
        image.alt = "Screenshot unavailable";
        displayStatus(`Could not load a saved screenshot: ${storageError(error).message}`);
      });
    }
  }

  function updateReviewDefaults() {
    const sender = element("from");
    if (sender && !sender.value.trim() && profile?.name) sender.value = profile.name;
  }

  async function handleProfileSubmit(event) {
    event.preventDefault();
    const name = element("profile-name").value.trim();
    const phone = element("profile-phone").value.trim();
    const digits = phone.replace(/\D/g, "");
    if (!name) {
      showProfileMessage("Enter your full name.");
      return;
    }
    if (!/^[+\d().\-\s]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
      showProfileMessage("Enter a valid mobile number with 7 to 15 digits.");
      return;
    }

    const savedProfile = { name, phone };
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(savedProfile));
    } catch (error) {
      showProfileMessage(`Could not save your profile in this browser: ${error.message}`);
      return;
    }

    profile = savedProfile;
    showProfile();
    publishChange();
  }

  function showProfile() {
    showApp();
    updateReviewDefaults();
  }

  function initializeProfile() {
    profile = readProfile();
    element("profile-form").addEventListener("submit", handleProfileSubmit);
    element("edit-profile").addEventListener("click", openProfileEditor);
    if (profile) {
      element("profile-name").value = profile.name;
      element("profile-phone").value = profile.phone;
      showProfile();
    } else {
      element("profile-gate").hidden = false;
      element("app").hidden = true;
    }
  }

  function configurePwa() {
    const banner = element("pwa-banner");
    const help = element("install-help");
    const installButton = element("install-app");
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
            displayStatus(`Offline support could not be enabled: ${error.message}`);
          });
      } else {
        help.textContent = "Open this app over HTTPS to install it and enable offline support.";
      }
    } else {
      help.textContent = "This browser does not support offline app installation.";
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
    window.addEventListener("appinstalled", () => {
      banner.hidden = true;
      installPrompt = null;
    });
  }

  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel(DB_NAME);
    channel.onmessage = refreshSubscriptions;
  }

  const review = element("review");
  new MutationObserver(updateReviewDefaults).observe(review, { childList: true, subtree: true });
  const gallery = element("gallery");
  new MutationObserver(hydrateGallery).observe(gallery, { childList: true, subtree: true });
  gallery.addEventListener("click", async (event) => {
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
        displayStatus(`Could not remove this payment: ${storageError(error).message}`);
      }
      return;
    }

    const button = event.target.closest("button[data-zoom]");
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      element("big").src = await assetUrl(button.dataset.zoom);
      element("lightbox").showModal();
    } catch (error) {
      displayStatus(`Could not open the saved screenshot: ${storageError(error).message}`);
    }
  }, true);

  const status = element("status");
  new MutationObserver(() => {
    const updatedText = status.textContent.replace(
      "Your friend can see it now.",
      "It is stored in this browser.",
    ).replace(
      "Still connecting to the room…",
      "Still loading saved payments…",
    ).replace(
      "Could not load the room. Check your connection and reopen the page.",
      "Could not load saved payments from this browser. Check browser storage and refresh.",
    );
    if (updatedText !== status.textContent) status.textContent = updatedText;
  }).observe(status, { childList: true, characterData: true, subtree: true });

  // Keep the scanner's existing storage interface while backing it only with browser storage.
  window.claude = {
    async use(service) {
      if (service === "db") return databaseApi;
      if (service === "assets") return assetApi;
      if (service === "user") return userApi;
      throw new Error(`Unsupported local service: ${service}`);
    },
  };

  configurePwa();
  initializeProfile();
})();
