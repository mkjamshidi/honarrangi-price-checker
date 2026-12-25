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
  let history = JSON.parse(localStorage.getItem("hr_price_history") || "[]");

  function fmtToman(n) {
    return `${Number(n || 0).toLocaleString("fa-IR")} تومان`;
  }
  function fmtRial(n) {
    return `${(Number(n || 0) * 10).toLocaleString("fa-IR")} ریال`;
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

  function updateModeUI() {
    const live = Boolean(apiUrl);
    $("mode-badge").textContent = live ? "متصل به Bridge" : "حالت دمو";
    $("mode-badge").className = `pill ${live ? "pill-ok" : "pill-warn"}`;
    $("demo-banner").classList.toggle("hidden", live);
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function renderHistory() {
    const wrap = $("history-list");
    if (!history.length) {
      wrap.innerHTML = `<div class="empty">هنوز کالایی اسکن نشده است.</div>`;
      return;
    }
    wrap.innerHTML = history.slice(0, 10).map((h) => `
      <div class="history-item" data-code="${esc(h.barcode || h.code)}">
        <div>
          <strong>${esc(h.name)}</strong>
          <div class="muted small" dir="ltr">${esc(h.code)} • ${esc(h.action || "استعلام")}</div>
        </div>
        <span style="color:var(--emerald);font-weight:700">${esc(fmtToman(h.price_toman))}</span>
      </div>
    `).join("");
    wrap.querySelectorAll(".history-item").forEach((el) => {
      el.addEventListener("click", () => lookup(el.dataset.code));
    });
  }

  function pushHistory(item, action = "استعلام") {
    history = [{ code: item.code, barcode: item.barcode, name: item.name, price_toman: item.price_toman, action }, ...history.filter((x) => x.code !== item.code || action !== "استعلام")].slice(0, 20);
    localStorage.setItem("hr_price_history", JSON.stringify(history));
    renderHistory();
  }

  function showItem(item) {
    currentItem = item;
    $("result-card").classList.remove("hidden");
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
    $("res-stock").textContent = st > 0 ? `موجودی: ${st}` : "ناموجود";
    $("res-stock").className = `pill ${st > 0 ? "pill-ok" : "pill-bad"}`;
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
      $("start-cam-btn").classList.add("hidden");
      $("stop-cam-btn").classList.remove("hidden");

      if ("BarcodeDetector" in window) {
        detector = new BarcodeDetector({ formats: ["qr_code", "ean_13", "ean_8", "code_128", "code_39", "upc_a"] });
        $("scanner-status").textContent = "دوربین فعال است — روی بارکد یا QR بگیرید";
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
        $("scanner-status").textContent = "این مرورگر BarcodeDetector بومی ندارد؛ از Chrome اندروید یا بارکدخوان/ورود دستی استفاده کنید.";
      }
    } catch (e) {
      $("scanner-status").textContent = `خطای دوربین: ${e.message}`;
    }
  }

  function stopCamera() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    $("video").srcObject = null;
    $("start-cam-btn").classList.remove("hidden");
    $("stop-cam-btn").classList.add("hidden");
    $("scanner-status").textContent = "برای شروع اسکن بارکد یا QR دکمه زیر را بزنید";
  }

  $("start-cam-btn").addEventListener("click", startCamera);
  $("stop-cam-btn").addEventListener("click", stopCamera);
  $("lookup-form").addEventListener("submit", (e) => { e.preventDefault(); lookup($("barcode-input").value); });
  document.querySelectorAll("#quick-demo .chip").forEach((b) => b.addEventListener("click", () => lookup(b.dataset.code)));

  $("edit-price-btn").addEventListener("click", () => {
    if (!currentItem) return;
    $("edit-form").classList.remove("hidden");
    $("new-price-input").value = currentItem.price_toman || "";
    $("edit-reason-input").value = "";
    $("edit-msg").textContent = apiUrl ? "" : "حالت دمو فعال است: قیمت فقط روی مرورگر نمایش داده می‌شود و در دشت ثبت نمی‌شود.";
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

  $("clear-history-btn").addEventListener("click", () => { history = []; localStorage.removeItem("hr_price_history"); renderHistory(); });

  $("settings-btn").addEventListener("click", () => {
    $("api-url-input").value = apiUrl;
    $("api-token-input").value = apiToken;
    $("settings-status").textContent = "";
    $("settings-modal").classList.remove("hidden");
  });
  $("close-settings-btn").addEventListener("click", () => $("settings-modal").classList.add("hidden"));
  $("reset-demo-btn").addEventListener("click", () => {
    apiUrl = ""; apiToken = "";
    localStorage.removeItem("hr_price_api_url");
    localStorage.removeItem("hr_price_api_token");
    updateModeUI();
    $("settings-modal").classList.add("hidden");
  });
  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const u = $("api-url-input").value.trim();
    const t = $("api-token-input").value.trim();
    if (!u) return;
    $("settings-status").textContent = "در حال تست اتصال...";
    try {
      const r = await fetch(`${u.replace(/\/$/, "")}/health`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      apiUrl = u; apiToken = t;
      localStorage.setItem("hr_price_api_url", u);
      localStorage.setItem("hr_price_api_token", t);
      updateModeUI();
      $("settings-status").textContent = "اتصال برقرار شد!";
      setTimeout(() => $("settings-modal").classList.add("hidden"), 600);
    } catch (err) {
      $("settings-status").textContent = `خطای اتصال: ${err.message}`;
    }
  });

  updateModeUI();
  renderHistory();
  $("barcode-input").focus();
})();
