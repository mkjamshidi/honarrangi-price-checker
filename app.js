(() => {
  const DEFAULT_API_URL = "https://honarrangi.shoottshoot.com";
  const $ = (id) => document.getElementById(id);

  let stream = null;
  let scanTimer = null;
  let detector = null;
  let html5Qr = null;
  let torchOn = false;
  let zoomLevel = 1;
  let maxZoom = 1;
  let roiCanvas = null;
  let roiCtx = null;
  let searchTimer = null;
  let searchSeq = 0;
  let currentItem = null;
  let bridgeHealthy = false;
  let bridgeInfo = null;
  let tokenVerified = false;

  let storedUrl = localStorage.getItem("hr_price_api_url") || "";
  if (storedUrl.includes("price-api.shoottshoot.com")) {
    storedUrl = DEFAULT_API_URL;
    localStorage.setItem("hr_price_api_url", DEFAULT_API_URL);
  }
  let apiUrl = storedUrl || DEFAULT_API_URL;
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
  function canEditPrices() {
    return Boolean(bridgeHealthy && tokenVerified && !uiReadOnly);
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
      $("edit-price-btn").classList.toggle("hidden", !canEditPrices());
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function updateModeUI() {
    let label = "در حال اتصال...";
    let cls = "badge badge-amber";
    if (bridgeHealthy) {
      if (canEditPrices()) {
        label = "مدیریت (ویرایش باز)";
        cls = "badge badge-sky";
      } else {
        label = "استعلام زنده";
        cls = "badge badge-emerald";
      }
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

    // Strictly hide price-edit controls for public users (no verified token or Read-Only ON)
    $("edit-price-btn").classList.toggle("hidden", !canEditPrices());
    if (!canEditPrices()) {
      $("edit-form").classList.add("hidden");
    }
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

  async function verifyAdminToken() {
    if (!apiToken) {
      tokenVerified = false;
      updateModeUI();
      return false;
    }
    const base = apiUrl.replace(/\/$/, "");
    try {
      const r = await fetch(`${base}/api/auth/check`, {
        headers: { "X-Bridge-Token": apiToken },
        cache: "no-store"
      });
      if (!r.ok) {
        tokenVerified = false;
        updateModeUI();
        return false;
      }
      const d = await r.json();
      tokenVerified = Boolean(d.ok && d.can_edit);
      updateModeUI();
      return tokenVerified;
    } catch {
      tokenVerified = false;
      updateModeUI();
      return false;
    }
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
      await verifyAdminToken();
      setBanner(
        "emerald",
        `متصل زنده به دیتابیس دشت (<span class="mono" dir="ltr">${esc(d.db)}</span>) • ${faNum(d.active_items)} کالای فعال • دوره: <strong>${esc(d.fiscal_period)}</strong>`
      );
      updateModeUI();
      return { ok: true, data: d };
    } catch (err) {
      bridgeHealthy = false;
      tokenVerified = false;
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
      const pillText = action.includes("ویرایش") ? "ویرایش" : (st > 0 ? `موجود: ${faNum(st)}` : "ناموجود");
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

  function hideSearchResults() {
    $("search-results-wrap").classList.add("hidden");
    $("search-results").innerHTML = "";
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

  async function runNameSearch(rawQuery) {
    const q = String(rawQuery || "").trim();
    if (q.length < 2) { hideSearchResults(); return; }
    const mySeq = ++searchSeq;
    const base = apiUrl.replace(/\/$/, "");
    $("search-results-wrap").classList.remove("hidden");
    $("search-results-title").textContent = "در حال جستجو...";

    try {
      const sres = await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`, { cache: "no-store" });
      if (mySeq !== searchSeq) return;
      if (!sres.ok) throw new Error(`HTTP ${sres.status}`);
      const sd = await sres.json();
      const list = sd.items || [];
      $("search-results-title").textContent = `نتایج جستجو (${faNum(list.length)})`;
      renderItemList($("search-results"), list, "search");
    } catch (e) {
      if (mySeq !== searchSeq) return;
      $("search-results-title").textContent = "خطای جستجو";
      $("search-results").innerHTML = `<div class="empty">خطا در جستجو: ${esc(e.message)}</div>`;
    }
  }

  async function lookup(rawCode) {
    const query = String(rawCode || "").trim();
    if (!query) return;
    $("barcode-input").value = query;
    const base = apiUrl.replace(/\/$/, "");
    const looksNumeric = /^[0-9A-Za-z\-]+$/.test(query);

    try {
      if (looksNumeric) {
        const res = await fetch(`${base}/api/item?code=${encodeURIComponent(query)}`, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (data.item) {
            hideSearchResults();
            showItem(data.item);
            pushHistory(data.item, "استعلام زنده");
            return;
          }
        }
      }

      if (query.length >= 2) {
        const mySeq = ++searchSeq;
        const sres = await fetch(`${base}/api/search?q=${encodeURIComponent(query)}`, { cache: "no-store" });
        if (mySeq !== searchSeq) return;
        if (sres.ok) {
          const sd = await sres.json();
          const list = sd.items || [];
          if (list.length === 1 && looksNumeric) {
            hideSearchResults();
            showItem(list[0]);
            pushHistory(list[0], "استعلام زنده");
            return;
          }
          $("search-results-wrap").classList.remove("hidden");
          $("search-results-title").textContent = `نتایج جستجو (${faNum(list.length)})`;
          renderItemList($("search-results"), list, "search");
          return;
        }
      }

      $("search-results-wrap").classList.remove("hidden");
      $("search-results-title").textContent = "نتایج جستجو (۰)";
      $("search-results").innerHTML = `<div class="empty">کالایی با بارکد / نام «${esc(query)}» در دشت یافت نشد.</div>`;
    } catch (e) {
      alert(`خطا در ارتباط با دیتابیس دشت: ${e.message}`);
    }
  }

  function faToLatin(str) {
    const fa = "۰۱۲۳۴۵۶۷۸۹", ar = "٠١٢٣٤٥٦٧٨٩";
    return String(str || "").replace(/[۰-۹]/g, (d) => fa.indexOf(d)).replace(/[٠-٩]/g, (d) => ar.indexOf(d));
  }

  async function onBarcodeDecoded(rawVal) {
    const val = faToLatin(String(rawVal || "").trim());
    if (!val) return;
    beep();
    await stopCamera();
    lookup(val);
  }

  function setScanStatus(msg, show = true) {
    const el = $("scanner-status");
    el.textContent = msg;
    el.classList.toggle("hidden", !show || !msg);
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanStatus("مرورگر اجازه دوربین نمی‌دهد (HTTPS لازم است) — از «اسکن از عکس» استفاده کنید.", true);
      return;
    }
    await stopCamera();
    torchOn = false;
    zoomLevel = 1;
    maxZoom = 1;
    $("torch-btn").classList.remove("active");
    $("zoom-btn").classList.remove("active");
    $("zoom-btn").textContent = "1×";

    // 1. Prefer native BarcodeDetector on Chrome/Android/Samsung Internet with FULL HD + continuous autofocus + dual-pass center ROI crop
    if ("BarcodeDetector" in window) {
      try {
        const supported = typeof BarcodeDetector.getSupportedFormats === "function"
          ? await BarcodeDetector.getSupportedFormats()
          : ["qr_code", "ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e", "itf", "codabar"];
        const wanted = ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "data_matrix"];
        const formats = wanted.filter((f) => supported.includes(f));
        detector = new BarcodeDetector({ formats: formats.length ? formats : undefined });

        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            focusMode: { ideal: "continuous" }
          },
          audio: false
        });

        const video = $("video");
        video.srcObject = stream;
        await video.play();
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === "function") {
          const caps = track.getCapabilities();
          if (caps.focusMode && caps.focusMode.includes("continuous")) {
            try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch {}
          }
          if (caps.torch) {
            $("torch-btn").classList.remove("hidden");
          }
          if (caps.zoom && caps.zoom.max > 1.2) {
            maxZoom = Math.min(caps.zoom.max, 3);
            $("zoom-btn").classList.remove("hidden");
            // Auto gentle 1.4x zoom on phones makes small barcodes fill frame without losing focus!
            if (maxZoom >= 1.5) {
              try {
                await track.applyConstraints({ advanced: [{ zoom: 1.5 }] });
                zoomLevel = 1.5;
                $("zoom-btn").textContent = "1.5×";
                $("zoom-btn").classList.add("active");
              } catch {}
            }
          }
        }

        if (!roiCanvas) {
          roiCanvas = document.createElement("canvas");
          roiCtx = roiCanvas.getContext("2d", { willReadFrequently: true });
        }

        $("viewfinder").classList.add("scanning");
        $("start-cam-btn").classList.add("hidden");
        $("stop-cam-btn").classList.remove("hidden");
        setScanStatus("بارکد را کمی با فاصله و صاف داخل کادر بگیرید (اگر کوچک است دکمه زوم یا «اسکن از عکس» را بزنید)", true);

        let busy = false;
        let tick = 0;
        scanTimer = setInterval(async () => {
          if (busy || !detector || video.readyState < 2) return;
          busy = true;
          tick++;
          try {
            // Pass A: full HD frame
            let codes = await detector.detect(video);
            // Pass B (every alternate tick): zoomed center crop (makes tiny glossy bag barcodes readable!)
            if ((!codes || !codes.length) && tick % 2 === 0 && video.videoWidth >= 640) {
              const cw = Math.round(video.videoWidth * 0.62);
              const ch = Math.round(video.videoHeight * 0.45);
              const sx = Math.round((video.videoWidth - cw) / 2);
              const sy = Math.round((video.videoHeight - ch) / 2);
              roiCanvas.width = Math.min(1280, cw * 2);
              roiCanvas.height = Math.round(roiCanvas.width * ch / cw);
              roiCtx.drawImage(video, sx, sy, cw, ch, 0, 0, roiCanvas.width, roiCanvas.height);
              codes = await detector.detect(roiCanvas);
            }
            if (codes && codes.length && codes[0].rawValue) {
              await onBarcodeDecoded(codes[0].rawValue);
            }
          } catch {}
          busy = false;
        }, 150);
        return;
      } catch {
        await stopCamera();
      }
    }

    // 2. Universal fallback for iOS Safari / Firefox / older Android (Html5Qrcode / ZXing)
    if (typeof window.Html5Qrcode === "function") {
      try {
        $("qr-reader-fallback").classList.remove("hidden");
        $("viewfinder").classList.add("scanning");
        $("start-cam-btn").classList.add("hidden");
        $("stop-cam-btn").classList.remove("hidden");
        setScanStatus("در حال اسکن (سازگار با آیفون و اندروید) — بارکد را صاف داخل کادر بگیرید", true);

        html5Qr = new window.Html5Qrcode("qr-reader-fallback");
        const formatsToSupport = window.Html5QrcodeSupportedFormats ? [
          window.Html5QrcodeSupportedFormats.EAN_13,
          window.Html5QrcodeSupportedFormats.EAN_8,
          window.Html5QrcodeSupportedFormats.UPC_A,
          window.Html5QrcodeSupportedFormats.UPC_E,
          window.Html5QrcodeSupportedFormats.CODE_128,
          window.Html5QrcodeSupportedFormats.CODE_39,
          window.Html5QrcodeSupportedFormats.CODE_93,
          window.Html5QrcodeSupportedFormats.ITF,
          window.Html5QrcodeSupportedFormats.CODABAR,
          window.Html5QrcodeSupportedFormats.QR_CODE,
          window.Html5QrcodeSupportedFormats.DATA_MATRIX
        ].filter((x) => x !== undefined) : undefined;

        await html5Qr.start(
          { facingMode: "environment" },
          { fps: 14, qrbox: { width: 270, height: 160 }, formatsToSupport },
          async (decodedText) => { await onBarcodeDecoded(decodedText); },
          () => {}
        );
        return;
      } catch (e) {
        await stopCamera();
        setScanStatus(`خطای دوربین: ${e.message || e} — از دکمه «اسکن از عکس» استفاده کنید.`, true);
        return;
      }
    }

    setScanStatus("کتابخانه اسکن بارگذاری نشد؛ از «اسکن از عکس» یا جستجوی دستی استفاده کنید.", true);
  }

  async function stopCamera() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
    if (html5Qr) {
      try { await html5Qr.stop(); } catch {}
      try { html5Qr.clear(); } catch {}
      html5Qr = null;
    }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    $("video").srcObject = null;
    $("qr-reader-fallback").classList.add("hidden");
    $("torch-btn").classList.add("hidden");
    $("torch-btn").classList.remove("active");
    $("zoom-btn").classList.add("hidden");
    $("zoom-btn").classList.remove("active");
    $("zoom-btn").textContent = "1×";
    torchOn = false;
    zoomLevel = 1;
    $("viewfinder").classList.remove("scanning");
    $("start-cam-btn").classList.remove("hidden");
    $("stop-cam-btn").classList.add("hidden");
    setScanStatus("", false);
  }

  async function toggleZoom() {
    if (!stream || maxZoom <= 1.2) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    const next = zoomLevel < 1.4 ? 1.5 : (zoomLevel < 2.1 && maxZoom >= 2.2 ? 2.2 : 1);
    try {
      await track.applyConstraints({ advanced: [{ zoom: next }] });
      zoomLevel = next;
      $("zoom-btn").textContent = `${next}×`;
      $("zoom-btn").classList.toggle("active", next > 1);
    } catch {}
  }

  async function toggleTorch() {
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    torchOn = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      $("torch-btn").classList.toggle("active", torchOn);
    } catch {
      torchOn = false;
    }
  }

  async function scanFromPhotoFile(file) {
    if (!file) return;
    setScanStatus("در حال خواندن بارکد از تصویر...", true);
    try {
      // Try native BarcodeDetector first on full-res photo
      if ("BarcodeDetector" in window) {
        const bmp = await createImageBitmap(file);
        const det = new BarcodeDetector();
        const codes = await det.detect(bmp);
        if (codes.length && codes[0].rawValue) {
          await onBarcodeDecoded(codes[0].rawValue);
          return;
        }
      }
      // Fallback: Html5Qrcode file scanner (works on iOS Safari & desktop!)
      if (typeof window.Html5Qrcode === "function") {
        const fqr = new window.Html5Qrcode("qr-file-scratch");
        const decoded = await fqr.scanFile(file, false);
        try { fqr.clear(); } catch {}
        if (decoded) {
          await onBarcodeDecoded(decoded);
          return;
        }
      }
      setScanStatus("بارکدی در عکس پیدا نشد؛ نزدیک‌تر، مستقیم و با نور بیشتر عکس بگیرید.", true);
    } catch {
      setScanStatus("بارکدی در عکس پیدا نشد؛ نزدیک‌تر، مستقیم و با نور بیشتر عکس بگیرید.", true);
    }
  }

  // Events
  $("start-cam-btn").addEventListener("click", startCamera);
  $("stop-cam-btn").addEventListener("click", stopCamera);
  $("torch-btn").addEventListener("click", toggleTorch);
  $("zoom-btn").addEventListener("click", toggleZoom);
  $("photo-file-input").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (f) scanFromPhotoFile(f);
  });
  $("back-to-scanner-btn").addEventListener("click", () => setView("scanner"));
  $("clear-search-btn").addEventListener("click", hideSearchResults);
  $("lookup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    lookup($("barcode-input").value);
  });

  // Live debounced search-as-you-type for Persian product names
  $("barcode-input").addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    const val = $("barcode-input").value.trim();
    if (!val) { hideSearchResults(); return; }
    if (val.length < 2) return;
    searchTimer = setTimeout(() => runNameSearch(val), 280);
  });

  document.querySelectorAll("#quick-demo .chip").forEach((b) => b.addEventListener("click", () => lookup(b.dataset.code)));
  $("new-price-input").addEventListener("input", updateDeltaChip);

  $("edit-price-btn").addEventListener("click", () => {
    if (!currentItem || !canEditPrices()) return;
    $("edit-form").classList.remove("hidden");
    $("new-price-input").value = currentItem.price_toman || "";
    $("edit-reason-input").value = "";
    $("edit-msg").textContent = "تغییر قیمت مستقیم در Sepidar01 ثبت و برای صندوق‌ها همگام می‌شود.";
    updateDeltaChip();
    $("edit-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  $("cancel-edit-btn").addEventListener("click", () => $("edit-form").classList.add("hidden"));

  $("edit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentItem || !canEditPrices()) return;
    const newPrice = Number($("new-price-input").value);
    const reason = $("edit-reason-input").value.trim();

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
      const modeTxt = canEditPrices() ? "دسترسی ویرایش مدیریت فعال" : "حالت عمومی / فقط‌خواندنی";
      setConnStatus("ok", `متصل به ${bridgeInfo.db} — ${modeTxt}`, "200 OK");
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
    apiToken = "";
    tokenVerified = false;
    uiReadOnly = true;
    localStorage.setItem("hr_price_api_url", DEFAULT_API_URL);
    localStorage.removeItem("hr_price_api_token");
    localStorage.setItem("hr_price_readonly", "true");
    $("api-url-input").value = DEFAULT_API_URL;
    $("api-token-input").value = "";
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
    if (t) localStorage.setItem("hr_price_api_token", t);
    else localStorage.removeItem("hr_price_api_token");

    setConnStatus("idle", "در حال بررسی اتصال و مجوز ویرایش...");
    const result = await checkBridgeHealth();
    if (!result.ok) {
      setConnStatus("err", `خطای اتصال: ${result.error}`);
      return;
    }
    if (t && !tokenVerified) {
      setConnStatus("err", "اتصال برقرار است، اما توکن ویرایش نامعتبر است (فقط استعلام مجاز است)", "401");
      return;
    }
    if (tokenVerified && !uiReadOnly) {
      setConnStatus("ok", "اتصال برقرار شد — مجوز ویرایش قیمت فعال است", "200 OK");
    } else if (tokenVerified && uiReadOnly) {
      setConnStatus("ok", "توکن تأیید شد — برای ویرایش، کلید فقط‌خواندنی را خاموش کنید", "200 OK");
    } else {
      setConnStatus("ok", `متصل به ${result.data.db} (حالت استعلام عمومی)`, "200 OK");
    }
    setTimeout(() => $("settings-modal").classList.add("hidden"), 700);
  });

  // Init
  updateModeUI();
  renderHistory();
  checkBridgeHealth();
  $("barcode-input").focus();
})();
