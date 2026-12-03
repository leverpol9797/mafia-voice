# معماری

این سند تصمیم‌های اصلی، مرزهای ماژول‌ها و مسیر داده (به‌خصوص صدا) را توضیح می‌دهد.

## نمای کلی

```mermaid
flowchart TB
    subgraph Browser["مرورگر"]
        P["صفحه‌ی بازیکن /play"]
        N["پنل راوی /narrator"]
        H["صفحه‌ی اصلی /"]
        T["تست صدا /audio-test"]
        CAP["getUserMedia → AudioWorklet (PCM f32)"]
        ENC["AudioEncoder Opus<br/>یا PCM16 downsample"]
        PLAY["jitter buffer + AudioBufferSource"]
    end

    subgraph Node["Node.js (یک سرویس، یک replica)"]
        S["HTTP server"]
        W["ws /ws"]
        R["Room"]
        E["Engine (خالص)"]
        V["buildView (فیلترشده)"]
        A["channelFor / canHear"]
        F[("DATA_DIR/rooms.json")]
    end

    H --> S
    P --> W
    N --> W
    T --> W
    CAP --> ENC --> W
    W --> A
    A --> PLAY
    W --> R
    R --> E
    R --> V
    V --> W
    R --> F
```

## ماژول‌ها

| مسیر | مسئولیت | وابستگی |
| --- | --- | --- |
| `src/engine/types.ts` | انواع وضعیت، تنظیمات، نتیجه‌ی شب، رویدادها | — |
| `src/engine/roles.ts` | تعریف نقش‌ها، پریست‌ها، `defaultSettings`، اعتبارسنجی | types |
| `src/engine/game.ts` | کل قواعد: شب، مذاکره، تیر، درمان، استعلام، رأی، دفاعیه، برد | types, roles |
| `src/server/room.ts` | چرخه‌ی اتاق، اعضای متصل، تایمر، دستورات راوی، رله‌ی صدا، snapshot | engine, view, audio |
| `src/server/view.ts` | ساخت state مخصوص هر بیننده (بازیکن / راوی) | engine, audio |
| `src/server/audio.ts` | هدر فریم، `channelFor`، `canHear` | engine types |
| `src/server/rooms.ts` | مدیریت اتاق‌ها، load/save، پاک‌سازی | room |
| `src/index.ts` | HTTP، فایل استاتیک، `/health`، `/stats`، upgrade به WS | rooms |

موتور بازی هیچ وابستگی به شبکه یا فایل ندارد؛ به همین دلیل تست‌های قواعد سریع و قطعی‌اند (`rng` قابل تزریق است).

## مدل state و فیلتر کردن

`Game.state` منبع حقیقت است و هرگز مستقیم برای بازیکن فرستاده نمی‌شود. `buildView` برای هر اتصال یک شیء جدا می‌سازد:

- **بازیکن** فقط نقش خودش، هم‌تیمی‌های مافیا، `canSpeak`، نتیجه‌ی خصوصی خودش و اطلاعات عمومی را می‌بیند.
- **راوی** همه‌چیز را می‌بیند: نقش‌ها، اکشن‌های شب، رأی‌های خام، سهمیه‌ی استعلام، لیست بیدار شدن، لاگ.
- `nightStep` فقط برای راوی فرستاده می‌شود؛ بازیکن از `you.nightTurn` می‌فهمد نوبتش است.
- نقش بازیکنان فقط در پایان بازی (یا با `revealRoles`) عمومی می‌شود.

## چرخه‌ی پیام

```mermaid
sequenceDiagram
    participant P as بازیکن
    participant S as سرور
    participant G as Engine

    P->>S: player.join {code,name,token?}
    S->>S: ساخت/بازیابی عضو، seat، token
    S-->>P: hello {playerId,seat,token}
    S-->>P: state (view فیلترشده)
    P->>S: game.action {kind,value}
    S->>G: setMafiaTarget / setDoctorTargets / ...
    S-->>P: state جدید (یا error)
    P->>S: narrator.cmd (فقط راوی)
    S->>G: beginNight / resolveNight / startVoting / ...
    S-->>P: broadcast state + notice
```

- پیام‌های JSON با `zod` اعتبارسنجی می‌شوند (`protocol.ts`).
- هر اتصال حداکثر یک عضو/راوی است؛ پیام‌های بعدی به همان `Room` مسیر می‌روند.
- `ping/pong` برای RTT و heartbeat استفاده می‌شود؛ کلاینت در قطعی به‌صورت خودکار تلاش می‌کند.

## مسیریابی صدا

هر فریم ورودی:

1. طول و magic بررسی می‌شود (`0xA1`)، حداکثر ۱۴۰۰ بایت.
2. صندلی گوینده از هدر خوانده می‌شود و با `client.seat` تطبیق داده می‌شود؛ اختلاف = دور ریختن.
3. محدودیت نرخ (۱۰۰ فریم بر ثانیه) اعمال می‌شود.
4. `channelFor(routingView, speakerId)` کانال گوینده را می‌دهد: `none | public | mafia | private | dead`.
5. برای هر گیرنده، `canHear(routingView, listenerId, speakerId)` تصمیم می‌گیرد. فقط در صورت `true` فریم فوروارد می‌شود.
6. اگر `socket.bufferedAmount` گیرنده از ۲۵۶KB بیشتر باشد، فریم برای او drop می‌شود (backpressure isolation).

```mermaid
flowchart LR
    IN["فریم ورودی"] --> CHK{"هدر/نرخ/صندلی معتبر؟"}
    CHK -- نه --> DROP["drop"]
    CHK -- بله --> CH["channelFor"]
    CH --> LOOP{"برای هر گیرنده"}
    LOOP --> HEAR{"canHear؟"}
    HEAR -- نه --> SKIP["رد"]
    HEAR -- بله --> BP{"بافر < 256KB؟"}
    BP -- نه --> SKIP
    BP -- بله --> OUT["ارسال باینری"]
```

کانال‌ها:

| فاز | گوینده‌ی مجاز | شنونده‌ها |
| --- | --- | --- |
| `night` (گام مافیا) | مافیاهای زنده | مافیا + راوی |
| `night` (سایر گام‌ها) | راوی (کانال خصوصی) | راوی + هدف(های) خصوصی |
| `day` | نفر نوبت / چلنجر | همه‌ی زنده‌ها |
| `defense` / `last_words` | کاندیدای فعلی | همه‌ی زنده‌ها |
| `ended` | — | کانال مرده‌ها (در صورت فعال بودن) |

> نکته: در شب، شهروندان هیچ فریمی از مافیا دریافت نمی‌کنند؛ این در تست واحد و شبیه‌سازی end-to-end بررسی شده است.

## ذخیره‌سازی و بازیابی

- هر تغییر مهم (`onDirty`) یک save با debounce را زمان‌بندی می‌کند.
- snapshot شامل اعضا، توکن‌ها، نقش‌ها، وضعیت موتور، تنظیمات، تایمر و لاگ است.
- نوشتن اتمیک است: `rooms.json.tmp` → `rename`.
- در boot، اتاق‌ها بازسازی می‌شوند؛ بازیکنان با توکن ذخیره‌شده دوباره وصل می‌شوند.
- اتاق بدون کلاینت پس از ۳۰ دقیقه بی‌استفاده حذف می‌شود؛ سقف اتاق‌ها با `MAX_ROOMS` کنترل می‌شود.

## اتصال مجدد

1. کلاینت `player.join` با `token` (یا `resume`) می‌فرستد.
2. سرور عضو را با همان `id`/`seat` پیدا می‌کند، اتصال قبلی را جایگزین می‌کند و state کامل می‌فرستد.
3. اگر بازی در جریان باشد، نقش و وضعیت حفظ می‌شود؛ هیچ اکشنی تکرار نمی‌شود.

## تصمیم‌های آگاهانه

- **بدون دیتابیس**: حجم state کوچک است و یک فایل snapshot برای بازی دوستانه کافی است.
- **بدون decode صدا در سرور**: هزینه‌ی CPU و مسائل حریم خصوصی حذف می‌شود؛ سرور فقط بایت جابه‌جا می‌کند.
- **بدون WebRTC mesh**: با ۱۰ بازیکن، mesh یعنی ۴۵ اتصال همتا و کیفیت غیرقابل پیش‌بینی؛ رله‌ی ساده قابل‌کنترل‌تر است.
- **یک replica**: Volume و state در حافظه با چند replica سازگار نیست. مسیر مقیاس در نقشه‌ی راه آمده است.
