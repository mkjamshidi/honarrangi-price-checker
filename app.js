(() => {
  const DEFAULT_API_URL = "https://price-api.shoottshoot.com";
  const $ = (id) => document.getElementById(id);

  let stream = null;
  let scanTimer = null;
  let detector = null;
  let currentItem = null;
  let bridgeHealthy = false;
  let bridgeInfo = null;

  let apiUrl = localStorage.getItem("hr_price_api_url") || DEFAULT_API_URL;
  let apiToken = localStorage.getItem("hr_price_api_token") || "";
  let uiReadOnly = localStorage.getItem("hr_price_readonly") !== "false";
  let history = JSON.parse(localStorage.getItem("hr_price_history") || "[]");

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function faNum(n) {
    return Number(n || 0).toLocaleString("fa-IR");
  }
  function fmtToman(n) {
    return `${faNum(n)} تومان`;
  }
  function fmtRial(n) {
    return `${faNum(n)} ریال`;
  }

  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = 1100;
      osc.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
      if (navigator.vibrate) navigator.vibrate(60);
    } catch {}
  }

  function setView(view) {
    const isResult = view === "result";
    $("home-header").classList.toggle("hidden", isResult);
    $("scanner-view").classList.toggle("hidden", isResult);
    $("result-header").classList.toggle("hidden", !isResult);
    $("result-view").classList.toggle("hidden", !isResult);
    if (!isResult) {
      $("edit-form").classList.add("hidden");
      $("barcode-input").focus();
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function updateModeUI() {
    let label = "در حال اتصال...";
    let cls = "badge badge-amber";
    if (bridgeHealthy) {
      label = uiReadOnly ? "زنده (فقط‌خواندنی)" : "متصل به دشت";
      cls = uiReadOnly ? "badge badge-emerald" : "badge badge-sky";
    } else if (bridgeInfo === "offline") {
      label = "عدم اتصال به سرور";
      cls = "badge badge-rose";
    }

    $("mode-badge").className = cls;
    $("mode-badge-text").textContent = label;
    $("mode-badge-result").className = cls;
    $("mode-badge-result-text").textContent = label;

    $("readonly-switch").classList.toggle("active", uiReadOnly);
    $("readonly-switch").setAttribute("aria-checked", String(uiReadOnly));
  }

  function setBanner(kind, html) {
    $("demo-banner").className = `banner banner-${kind}`;
    $("banner-text").innerHTML = html;
    $("demo-banner").classList.remove("hidden");
  }

  function setConnStatus(kind, text, code = "") {
    $("settings-status-box").className = `conn-status conn-${kind}`;
    $("settings-status").textContent = text;
    $("settings-status-code").textContent = code;
  }

  async function checkBridgeHealth() {
    const base = apiUrl.replace(/\/$/, "");
    try {
      const r = await fetch(`${base}/health`, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || "db_error");
      bridgeHealthy = true;
      bridgeInfo = d;
      setBanner(
        "emerald",
        `متصل زنده به دیتابیس دشت (<span class="mono" dir="ltr">${esc(d.db)}</span>) • ${faNum(d.active_items)} کالای فعال • دوره: <strong>${esc(d.fiscal_period)}</strong>`
      );
      updateModeUI();
      return { ok: true, data: d };
    } catch (err) {
      bridgeHealthy = false;
      bridgeInfo = "offline";
      setBanner(
        "rose",
        `ارتباط با سرویس محلی دشت (<span class="mono" dir="ltr">${esc(base)}</span>) موقتاً قطع است: ${esc(err.message)}`
      );
      updateModeUI();
      return { ok: false, error: err.message };
    }
  }

  function renderItemList(container, items, labelMode = "search") {
    if (!items.length) {
      container.innerHTML = `<div class="empty">${labelMode === "search" ? "کالایی با این عبارت پیدا نشد." : "هنوز کالایی اسکن نشده است."}</div>`;
      return;
    }
    container.innerHTML = items.map((h) => {
      const action = h.action || "";
      const st = Number(h.stock || 0);
      const pillCls = action.includes("ویرایش") ? "mini-amber" : (st > 0 ? "mini-emerald" : "mini-sky");
      const pillText = action.includes("ویرایش") ? "ویرایش" : (st > 0 ? `موجود: ${faNum(st)}` : "استعلام");
      return `
        <button type="button" class="history-item" data-code="${esc(h.barcode || h.code)}">
          <div class="history-info">
            <span class="history-name">${esc(h.name)}</span>
            <div class="history-meta">
              <span class="history-code">کد ${esc(h.code)}</span>
              <span class="mini-pill ${pillCls}">${esc(pillText)}</span>
            </div>
          </div>
          <span class="history-price tabular-nums">${esc(fmtToman(h.price_toman))}</span>
        </button>
      `;
    }).join("");
    container.querySelectorAll(".history-item").forEach((el) => {
      el.addEventListener("click", () => lookup(el.dataset.code));
    });
  }

  function renderHistory() {
    renderItemList($("history-list"), history.slice(0, 10), "history");
  }

  function pushHistory(item, action = "استعلام زنده") {
    history = [
      { code: item.code, barcode: item.barcode, name: item.name, price_toman: item.price_toman, stock: Number(item.stock || 0), action },
      ...history.filter((x) => x.code !== item.code || action !== "استعلام زنده")
    ].slice(0, 20);
    localStorage.setItem("hr_price_history", JSON.stringify(history));
    renderHistory();
  }

  function updateDeltaChip() {
    const chip = $("price-delta-chip");
    if (!currentItem) { chip.classList.add("hidden"); return; }
    const oldP = Number(currentItem.price_toman || 0);
    const newP = Number($("new-price-input").value);
    if (!Number.isFinite(newP) || newP < 0) { chip.classList.add("hidden"); return; }
    const diff = newP - oldP;
    if (diff === 0) {
      chip.textContent = "بدون تغییر";
      chip.className = "delta-chip delta-flat";
      return;
    }
    const sign = diff > 0 ? "+" : "−";
    const pct = oldP > 0 ? ` (${sign}${Math.abs((diff / oldP) * 100).toFixed(1).replace(".", "٫")}٪)` : "";
    chip.textContent = `${sign}${faNum(Math.abs(diff))} تومان${pct}`;
    chip.className = `delta-chip ${diff > 0 ? "delta-up" : "delta-down"}`;
  }

  function showItem(item) {
    currentItem = item;
    $("edit-form").classList.add("hidden");
    $("edit-msg").textContent = "";
    $("res-code").textContent = `کد دشت: ${item.code}`;
    $("res-name").textContent = item.name;
    $("res-price").textContent = fmtToman(item.price_toman);
    $("res-price-rial").textContent = fmtRial(item.price_rial ?? Number(item.price_toman || 0) * 10);
    $("res-barcode").textContent = item.barcode || "—";
    $("res-unit").textContent = item.unit || "—";
    $("res-group").textContent = item.group || "کدینگ دشت";
    $("res-updated").textContent = item.updated_at || "—";

    const st = Number(item.stock || 0);
    $("res-stock-text").textContent = st > 0 ? `موجودی: ${faNum(st)} ${item.unit && item.unit !== "—" ? item.unit : ""}`.trim() : "ناموجود / صفر";
    $("res-stock").className = `badge ${st > 0 ? "badge-emerald" : "badge-rose"}`;
    setView("result");
  }

  async function lookup(rawCode) {
    const query = String(rawCode || "").trim();
    if (!query) return;
    $("barcode-input").value = query;
    const base = apiUrl.replace(/\/$/, "");
    const searchWrap = $("search-results");
    searchWrap.classList.add("hidden");

    try {
      // Try exact barcode / Dasht code first
      const res = await fetch(`${base}/api/item?code=${encodeURIComponent(query)}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.item) {
          showItem(data.item);
          pushHistory(data.item, "استعلام زنده");
          return;
        }
      }

      // If not found (or Persian product name entered), run live name/code search
      if (query.length >= 2) {
        const sres = await fetch(`${base}/api/search?q=${encodeURIComponent(query)}`, { cache: "no-store" });
        if (sres.ok) {
          const sd = await sres.json();
          if (sd.items && sd.items.length === 1) {
            showItem(sd.items[0]);
            pushHistory(sd.items[0], "استعلام زنده");
            return;
          }
          if (sd.items && sd.items.length > 1) {
            searchWrap.classList.remove("hidden");
            renderItemList(searchWrap, sd.items, "search");
            return;
          }
        }
      }

      searchWrap.classList.remove("hidden");
      searchWrap.innerHTML = `<div class="empty">کالایی با بارکد / نام «${esc(query)}» در دشت یافت نشد.</div>`;
    } catch (e) {
      alert(`خطا در ارتباط با دیتابیس دشت: ${e.message}`);
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $("scanner-status").textContent = "مرورگر شما اجازه دوربین نمی‌دهد (HTTPS لازم است)";
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      const video = $("video");
      video.srcObject = stream;
      await video.play();
      $("viewfinder").classList.add("scanning");
      $("start-cam-btn").classList.add("hidden");
      $("stop-cam-btn").classList.remove("hidden");

      if ("BarcodeDetector" in window) {
        detector = new BarcodeDetector({ formats: ["qr_code", "ean_13", "ean_8", "code_128", "code_39", "upc_a"] });
        $("scanner-status").textContent = "در حال اسکن... روی بارکد یا QR بگیرید";
        scanTimer = setInterval(async () => {
          try {
            const codes = await detector.detect(video);
            if (codes.length && codes[0].rawValue) {
              const val = codes[0].rawValue;
              beep();
              stopCamera();
              lookup(val);
            }
          } catch {}
        }, 250);
      } else {
        $("scanner-status").textContent = "این مرورگر BarcodeDetector بومی ندارد؛ از Chrome اندروید یا بارکدخوان استفاده کنید.";
      }
    } catch (e) {
      $("scanner-status").textContent = `خطای دوربین: ${e.message}`;
    }
  }

  function stopCamera() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    $("video").srcObject = null;
    $("viewfinder").classList.remove("scanning");
    $("start-cam-btn").classList.remove("hidden");
    $("stop-cam-btn").classList.add("hidden");
    $("scanner-status").textContent = "دوربین را روی بارکد یا QR کالا بگیرید";
  }

  // Events
  $("start-cam-btn").addEventListener("click", startCamera);
  $("stop-cam-btn").addEventListener("click", stopCamera);
  $("back-to-scanner-btn").addEventListener("click", () => setView("scanner"));
  $("lookup-form").addEventListener("submit", (e) => { e.preventDefault(); lookup($("barcode-input").value); });
  document.querySelectorAll("#quick-demo .chip").forEach((b) => b.addEventListener("click", () => lookup(b.dataset.code)));
  $("new-price-input").addEventListener("input", updateDeltaChip);

  $("edit-price-btn").addEventListener("click", () => {
    if (!currentItem) return;
    $("edit-form").classList.remove("hidden");
    $("new-price-input").value = currentItem.price_toman || "";
    $("edit-reason-input").value = "";
    if (uiReadOnly) {
      $("edit-msg").textContent = "حالت فقط‌خواندنی در تنظیمات روشن است؛ برای ثبت قیمت در دشت، آن را خاموش کنید.";
    } else if (!apiToken) {
      $("edit-msg").textContent = "برای ثبت تغییر قیمت در دیتابیس دشت، توکن مدیریت (X-Bridge-Token) را در تنظیمات وارد کنید.";
    } else {
      $("edit-msg").textContent = "تغییر قیمت مستقیم در Sepidar01 ثبت و برای صندوق‌ها همگام می‌شود.";
    }
    updateDeltaChip();
    $("edit-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  $("cancel-edit-btn").addEventListener("click", () => $("edit-form").classList.add("hidden"));

  $("edit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentItem) return;
    const newPrice = Number($("new-price-input").value);
    const reason = $("edit-reason-input").value.trim();

    if (uiReadOnly) {
      $("edit-msg").textContent = "ویرایش قفل است: ابتدا «حالت فقط‌خواندنی» را در تنظیمات خاموش کنید.";
      return;
    }
    if (!apiToken) {
      $("edit-msg").textContent = "برای ویرایش قیمت باید توکن احراز هویت (X-Bridge-Token) را در تنظیمات وارد کنید.";
      return;
    }

    try {
      const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/price`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Token": apiToken },
        body: JSON.stringify({ code: currentItem.code, barcode: currentItem.barcode, new_price_toman: newPrice, reason })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      currentItem.price_toman = data.price_toman ?? newPrice;
      currentItem.price_rial = data.price_rial ?? newPrice * 10;
      currentItem.updated_at = data.updated_at || new Date().toLocaleTimeString("fa-IR");
      showItem(currentItem);
      pushHistory(currentItem, "ویرایش ثبت‌شده");
    } catch (err) {
      $("edit-msg").textContent = `خطا: ${err.message}`;
    }
  });

  $("clear-history-btn").addEventListener("click", () => {
    history = [];
    localStorage.removeItem("hr_price_history");
    renderHistory();
  });

  // Settings modal
  $("settings-btn").addEventListener("click", () => {
    $("api-url-input").value = apiUrl;
    $("api-token-input").value = apiToken;
    $("readonly-switch").classList.toggle("active", uiReadOnly);
    $("readonly-switch").setAttribute("aria-checked", String(uiReadOnly));
    if (bridgeHealthy) {
      setConnStatus("ok", `متصل به ${bridgeInfo.db} (${faNum(bridgeInfo.active_items)} کالا)`, "200 OK");
    } else {
      setConnStatus("idle", "برای بررسی اتصال، دکمه ذخیره و تست را بزنید");
    }
    $("settings-modal").classList.remove("hidden");
  });

  $("close-settings-btn").addEventListener("click", () => $("settings-modal").classList.add("hidden"));
  $("settings-modal").addEventListener("click", (e) => {
    if (e.target === $("settings-modal")) $("settings-modal").classList.add("hidden");
  });

  $("toggle-token-btn").addEventListener("click", () => {
    const inp = $("api-token-input");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $("eye-icon-off").classList.toggle("hidden", show);
    $("eye-icon-on").classList.toggle("hidden", !show);
  });

  $("readonly-switch").addEventListener("click", () => {
    uiReadOnly = !uiReadOnly;
    localStorage.setItem("hr_price_readonly", String(uiReadOnly));
    updateModeUI();
  });

  $("reset-demo-btn").addEventListener("click", async () => {
    apiUrl = DEFAULT_API_URL;
    localStorage.setItem("hr_price_api_url", DEFAULT_API_URL);
    $("api-url-input").value = DEFAULT_API_URL;
    await checkBridgeHealth();
    $("settings-modal").classList.add("hidden");
  });

  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const u = $("api-url-input").value.trim() || DEFAULT_API_URL;
    const t = $("api-token-input").value.trim();
    apiUrl = u;
    apiToken = t;
    localStorage.setItem("hr_price_api_url", u);
    localStorage.setItem("hr_price_api_token", t);
    setConnStatus("idle", "در حال تست اتصال...");
    const result = await checkBridgeHealth();
    if (result.ok) {
      setConnStatus("ok", `متصل شد — ${result.data.db} (${faNum(result.data.active_items)} کالا)`, "200 OK");
      setTimeout(() => $("settings-modal").classList.add("hidden"), 650);
    } else {
      setConnStatus("err", `خطای اتصال: ${result.error}`);
    }
  });

  // Init: immediately connect LIVE to Dasht Bridge
  updateModeUI();
  renderHistory();
  checkBridgeHealth();
  $("barcode-input").focus();
})();
