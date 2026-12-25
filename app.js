(() => {
  const DEMO_ITEMS = {
    "6260123456789": { code: "10012", barcode: "6260123456789", name: "رنگ اکریلیک هنری ۵۰ میلی‌لیتر (نمونه)", price_toman: 185000, stock: 24, unit: "عدد", group: "رنگ هنری", updated_at: "حالت دمو" },
    "10045": { code: "10045", barcode: "6260987654321", name: "قلم‌مو تخت شماره ۸ (نمونه)", price_toman: 92000, stock: 15, unit: "عدد", group: "قلم‌مو", updated_at: "حالت دمو" },
    "HR-QR-204": { code: "20400", barcode: "HR-QR-204", name: "بوم نقاشی ۵۰×۷۰ دیپ (نمونه)", price_toman: 420000, stock: 8, unit: "تخته", group: "بوم", updated_at: "حالت دمو" }
  };

  const $ = (id) => document.getElementById(id);
  let stream = null;
  let scanTimer = null;
  let detector = null;
  let currentItem = null;
  let apiUrl = localStorage.getItem("hr_price_api_url") || "";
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
    return `${faNum(Number(n || 0) * 10)} ریال`;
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
    const live = Boolean(apiUrl);
    const label = live ? (uiReadOnly ? "متصل (فقط‌خواندنی)" : "متصل به دشت") : "حالت دمو";
    const cls = live ? (uiReadOnly ? "badge badge-amber" : "badge badge-emerald") : "badge badge-amber";

    $("mode-badge").className = cls;
    $("mode-badge-text").textContent = label;
    $("mode-badge-result").className = cls;
    $("mode-badge-result-text").textContent = label;
    $("demo-banner").classList.toggle("hidden", live);

    $("readonly-switch").classList.toggle("active", uiReadOnly);
    $("readonly-switch").setAttribute("aria-checked", String(uiReadOnly));
  }

  function setConnStatus(kind, text, code = "") {
    $("settings-status-box").className = `conn-status conn-${kind}`;
    $("settings-status").textContent = text;
    $("settings-status-code").textContent = code;
  }

  function renderHistory() {
    const wrap = $("history-list");
    if (!history.length) {
      wrap.innerHTML = `<div class="empty">هنوز کالایی اسکن نشده است.</div>`;
      return;
    }
    wrap.innerHTML = history.slice(0, 10).map((h) => {
      const action = h.action || "استعلام";
      const pillCls = action.includes("ویرایش") ? "mini-amber" : (h.stock > 0 ? "mini-emerald" : "mini-sky");
      const pillText = action.includes("ویرایش") ? "ویرایش" : (h.stock > 0 ? "موجود" : "استعلام");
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
    wrap.querySelectorAll(".history-item").forEach((el) => {
      el.addEventListener("click", () => lookup(el.dataset.code));
    });
  }

  function pushHistory(item, action = "استعلام") {
    history = [
      { code: item.code, barcode: item.barcode, name: item.name, price_toman: item.price_toman, stock: Number(item.stock || 0), action },
      ...history.filter((x) => x.code !== item.code || action !== "استعلام")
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
    $("res-price-rial").textContent = fmtRial(item.price_toman);
    $("res-barcode").textContent = item.barcode || "—";
    $("res-unit").textContent = item.unit || "—";
    $("res-group").textContent = item.group || "—";
    $("res-updated").textContent = item.updated_at || "—";

    const st = Number(item.stock || 0);
    $("res-stock-text").textContent = st > 0 ? `موجودی: ${faNum(st)} ${item.unit && item.unit !== "—" ? item.unit : ""}`.trim() : "ناموجود";
    $("res-stock").className = `badge ${st > 0 ? "badge-emerald" : "badge-rose"}`;
    setView("result");
  }

  async function lookup(rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) return;
    $("barcode-input").value = code;

    if (!apiUrl) {
      const found = DEMO_ITEMS[code] || Object.values(DEMO_ITEMS).find((x) => x.code === code || x.barcode === code);
      if (found) {
        showItem({ ...found });
        pushHistory(found, "استعلام (دمو)");
      } else {
        showItem({ code, barcode: code, name: "کالا در داده نمونه نیست (حالت دمو)", price_toman: 0, stock: 0, unit: "—", group: "Demo", updated_at: "متصل به دشت نیست" });
      }
      return;
    }

    try {
      const headers = apiToken ? { "X-Bridge-Token": apiToken } : {};
      const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/item?code=${encodeURIComponent(code)}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.item) throw new Error("کالا پیدا نشد");
      showItem(data.item);
      pushHistory(data.item, "استعلام زنده");
    } catch (e) {
      alert(`خطا در دریافت اطلاعات از دشت: ${e.message}`);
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
    if (!apiUrl) {
      $("edit-msg").textContent = "حالت دمو فعال است: قیمت فقط روی مرورگر تغییر می‌کند و در دشت ثبت نمی‌شود.";
    } else if (uiReadOnly) {
      $("edit-msg").textContent = "حالت فقط‌خواندنی در تنظیمات روشن است؛ برای ثبت قیمت، آن را خاموش کنید.";
    } else {
      $("edit-msg").textContent = "";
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

    if (!apiUrl) {
      currentItem.price_toman = newPrice;
      currentItem.updated_at = "ویرایش دمو (ذخیره نشده در دشت)";
      if (DEMO_ITEMS[currentItem.barcode]) DEMO_ITEMS[currentItem.barcode].price_toman = newPrice;
      showItem(currentItem);
      pushHistory(currentItem, "ویرایش (دمو)");
      return;
    }

    if (uiReadOnly) {
      $("edit-msg").textContent = "ویرایش قفل است: ابتدا «حالت فقط‌خواندنی» را در تنظیمات غیرفعال کنید.";
      return;
    }

    if (!apiToken) {
      $("edit-msg").textContent = "برای ویرایش قیمت باید توکن احراز هویت را در تنظیمات وارد کنید.";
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
      currentItem.price_toman = newPrice;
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
    if (apiUrl) {
      setConnStatus("idle", "متصل به آدرس ذخیره‌شده — برای بررسی مجدد تست کنید");
    } else {
      setConnStatus("idle", "برای اتصال، آدرس HTTPS سرویس Bridge را وارد و تست کنید");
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

  $("reset-demo-btn").addEventListener("click", () => {
    apiUrl = "";
    apiToken = "";
    uiReadOnly = true;
    localStorage.removeItem("hr_price_api_url");
    localStorage.removeItem("hr_price_api_token");
    localStorage.setItem("hr_price_readonly", "true");
    updateModeUI();
    $("settings-modal").classList.add("hidden");
  });

  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const u = $("api-url-input").value.trim();
    const t = $("api-token-input").value.trim();
    if (!u) {
      setConnStatus("err", "آدرس API سرویس Bridge را وارد کنید");
      return;
    }
    setConnStatus("idle", "در حال تست اتصال...");
    try {
      const r = await fetch(`${u.replace(/\/$/, "")}/health`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      apiUrl = u;
      apiToken = t;
      localStorage.setItem("hr_price_api_url", u);
      localStorage.setItem("hr_price_api_token", t);
      updateModeUI();
      setConnStatus("ok", "اتصال برقرار شد — Bridge محلی دشت پاسخگو است", "200 OK");
      setTimeout(() => $("settings-modal").classList.add("hidden"), 700);
    } catch (err) {
      setConnStatus("err", `خطای اتصال: ${err.message}`);
    }
  });

  // Init
  updateModeUI();
  renderHistory();
  $("barcode-input").focus();
})();
