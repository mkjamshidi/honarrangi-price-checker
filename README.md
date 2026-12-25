# پرایس چکر هنر رنگی (شعبه دوم) — متصل به نرم‌افزار دشت

وب‌اپلیکیشن پیش‌رونده (PWA) فارسی و راست‌به‌چپ برای **اسکن بارکد و QR کالا با دوربین موبایل یا بارکدخوان**، استعلام سریع قیمت و موجودی از کدینگ نرم‌افزار دشت (`SRVDASHT` — پورت SQL Server `49900`)، و ویرایش امن قیمت با ثبت تاریخچه تغییرات (Audit Log).

- **آدرس وب‌اپلیکیشن:** `https://price.shoottshoot.com`
- **هاست رابط کاربری:** GitHub Pages (استاتیک — بدون هیچ رمز یا اطلاعات محرمانه)
- **وضعیت فعلی:** **حالت دمو (Demo Mode)** تا زمان اجرای `bridge/discover_dasht_schema.ps1` و راه‌اندازی سرویس Bridge محلی روی `SRVDASHT`.

---

## اصول امنیتی (Zero-Trust)

1. پورت SQL Server (`49900`) **هرگز** مستقیم به اینترنت باز نمی‌شود.
2. هیچ رمز عبور، کلید، توکن یا داده‌ی حسابداری در این مخزن یا مرورگر عمومی ذخیره نمی‌شود.
3. سرویس `bridge/price_bridge.py` به‌صورت پیش‌فرض روی `127.0.0.1:8787` و در حالت **فقط‌خواندنی (`READ_ONLY=true`)** اجرا می‌شود.
4. ویرایش قیمت تا پیش از بررسی کامل جداول/تریگرها (`discover_dasht_schema.ps1`) و گرفتن بکاپ دیتابیس، غیرفعال (`fail-closed`) است.
5. تمام درخواست‌های ویرایش نیازمند هدر `X-Bridge-Token` هستند و در `price_audit.jsonl` (مقدار قبلی، جدید، علت و زمان) ثبت می‌شوند.

---

## مراحل فعال‌سازی روی سرور دشت (`SRVDASHT`)

### ۱. کشف ساختار دیتابیس (فقط‌خواندنی — بدون تغییر داده)
روی `SRVDASHT` داخل PowerShell (با دسترسی Administrator یا کاربر دارای دسترسی خواندن SQL):

```powershell
powershell -ExecutionPolicy Bypass -File .\bridge\discover_dasht_schema.ps1
```

این اسکریپت فقط **ساختار جداول و ستون‌ها (Metadata)** را در `dasht_schema.json` ذخیره می‌کند (بدون هیچ اطلاعات مشتری، فاکتور یا رمز).

### ۲. تنظیم کوئری‌های تأییدشده و بکاپ دیتابیس
پس از بررسی `dasht_schema.json`:
- از دیتابیس دشت **بکاپ کامل** تهیه کنید.
- متغیرهای محیطی سرویس را تنظیم کنید (`BRIDGE_TOKEN`، `DASHT_SQL_DB`، `DASHT_LOOKUP_SQL`، و در صورت تأیید ویرایش، `DASHT_UPDATE_SQL` و `READ_ONLY=false`).

### ۳. اجرای سرویس Bridge محلی
```powershell
$env:BRIDGE_HOST = "127.0.0.1"
$env:BRIDGE_PORT = "8787"
$env:BRIDGE_ALLOWED_ORIGIN = "https://price.shoottshoot.com"
$env:BRIDGE_TOKEN = "<RANDOM-STRONG-TOKEN>"
$env:READ_ONLY = "true"
python .\bridge\price_bridge.py
```

### ۴. اتصال امن به `https://price.shoottshoot.com`
- از طریق **Cloudflare Tunnel (`cloudflared`)** سرویس `http://127.0.0.1:8787` را با HTTPS روی ساب‌دامین `price-api.shoottshoot.com` منتشر کنید (پیشنهاد می‌شود دسترسی آن با Cloudflare Access محدود شود).
- در سایت `https://price.shoottshoot.com` روی آیکون چرخ‌دنده (تنظیمات) بزنید و آدرس `https://price-api.shoottshoot.com` و توکن را وارد و تست اتصال کنید.

---

## ساختار فایل‌ها

- `index.html`, `styles.css`, `app.js`, `manifest.webmanifest` — رابط کاربری PWA
- `bridge/discover_dasht_schema.ps1` — اسکریپت فقط‌خواندنی کشف ساختار SQL Server دشت
- `bridge/price_bridge.py` — API پل ارتباطی سبک (Python stdlib) با پیش‌فرض امن `READ_ONLY=true`
