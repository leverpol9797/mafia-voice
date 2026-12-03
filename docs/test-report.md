# گزارش تست

آخرین اجرا: ۲۰۲۶-۱۲-۰۳ — Node 22، ویندوز/لینوکس CI محلی

## تست واحد (Vitest)

```bash
npm test
```

```
✓ tests/engine.test.ts (26 tests)
✓ tests/audio.test.ts  ( 9 tests)
✓ tests/auth.test.ts   ( 5 tests)
Test Files  3 passed (3)
     Tests 40 passed (40)
```

### پوشش قواعد (`tests/engine.test.ts`)

- ساخت بازی، تعداد نقش‌ها، حداقل مافیا، آستانه‌ی پویا
- رئیس: منفی برای کارآگاه
- مذاکره: موفق روی زره‌پوش (زره می‌شکند)، ناموفق روی دکتر، مصرف یک‌باره، لغو تیر مافیا
- تک‌تیرانداز: مافیا، رئیس (بی‌اثر و بدون اعلام)، شهروند (خودش خارج)، درمان بی‌اثر روی تیر تک‌تیرانداز
- تیر مافیا: درمان، زره، دو هدف دکتر در دو شب اول، سقف خوددرمانی
- خبرنگار: بیدار نشدن قبل از مذاکره و بیدار شدن از شب مذاکره
- رأی و دفاعیه: آستانه، کاندیداها، زره‌پوش و اعلام شکستن زره
- شرط برد: تساوی مافیا/شهر، مذاکره‌شده به‌عنوان مافیا، نبود مافیا
- استعلام صبح: بدون خارج‌شده باز نمی‌شود؛ با خارج‌شده باز و سهمیه مصرف می‌شود
- snapshot: round-trip کامل JSON
- فیلتر state: بازیکن نقش دیگران را نمی‌بیند، راوی God View کامل دارد
- فیلتر state: در لابی بازیکن زنده است و نقش‌ها را نمی‌بیند؛ راوی پیش‌نمایش و تنظیمات دارد

### پوشش هویت (`tests/auth.test.ts`)

- مقایسه‌ی constant-time کلید راوی؛ طول متفاوت؛ رشته‌ی خالی؛ حالت بدون محدودیت

### پوشش صدا (`tests/audio.test.ts`)

- هدر ۱۰ بایتی، magic، codec، seq/ts
- فریم بزرگ‌تر از حد مجاز رد می‌شود
- `channelFor` در فازها و کانال خصوصی
- عدم نشت: شهروند صدای مافیا را نمی‌شنود؛ مافیا هم‌تیمی و راوی را می‌شنود
- مرده‌ها فقط در صورت فعال بودن کانال مرده‌ها

## شبیه‌سازی end-to-end

```bash
npm run build
DATA_DIR=./data PORT=3000 npm start &
npx tsx bots/simulate.ts          # ۶ نفره
PLAYERS=10 npx tsx bots/simulate.ts
```

نتیجه‌ی اجرای ۱۰ نفره:

```
[sim] 10 players joined
[sim] game started — night 1
[sim] audio: citizen leaked=0 mafiaReceived=5,5
[sim] night 1 resolved — deaths: 1
[sim] vote closed — phase=defense candidates=1
...
[sim] night 5 resolved — deaths: 1
[sim] reconnect: ok
[sim] done — winner=mafia phase=ended
```

- بازی کامل تا پایان (شب/روز/رأی/دفاعیه/حرف آخر/برد) بدون خطا.
- در هر شب، ۵ فریم صدای مافیا ارسال شد: **۰ فریم به شهروند رسید** و هم‌تیمی‌ها هر ۵ فریم را گرفتند.
- اتصال مجدد با توکن: موفق.

## تست بار صدا

```
[bench] players=10 mafiaSpeakers=3 listeners=7 15s @50fps
[bench] frames sent=2215 delivered=4430 bytes=302.8KB
[bench] throughput=286 frames/s egress=160 kbps
[bench] server cpu=5.4% rss=71.7MB
```

جزئیات در [`audio-spike.md`](audio-spike.md).

## بررسی مرورگر

- صفحه‌ی اصلی، پنل راوی و صفحه‌ی بازیکن در Chromium 156 (headless) بارگذاری و اسکرین‌شات شدند.
- فونت Vazirmatn به‌صورت محلی سرو می‌شود (بدون CDN) و RTL درست رندر می‌شود.
- `AudioEncoder`/`AudioDecoder` در Chromium موجود است؛ صفحه‌ی `/audio-test` وضعیت را نشان می‌دهد.
- تست میکروفون واقعی و iOS نیاز به دستگاه فیزیکی دارد و در این محیط انجام نشده است (در محدودیت‌ها ذکر شده).

## آنچه پوشش داده نشده

- تست E2E مرورگری با Playwright در CI
- تست iOS/Safari واقعی
- تست ۱۵ بازیکن با شبکه‌ی واقعی و تأخیر بالا
- تست‌های امنیتی نفوذ (rate limit توزیع‌شده، origin، احراز هویت)
