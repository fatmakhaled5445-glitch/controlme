# ControlMe — MVP

نظام إدارة وتحكم عن بُعد في أجهزة Android وWindows من Controller واحد
(Android / Windows / Web Dashboard)، مبني على Supabase.

## المكونات

| المكون | المسار | التقنية |
|---|---|---|
| المعمارية والبروتوكول | `docs/ARCHITECTURE.md` ، `backend/protocol.md` | — |
| Backend | `backend/supabase/` | Supabase Auth + PostgreSQL + RLS + Edge Function |
| Android Agent | `android/` | Kotlin + Jetpack Compose، minSdk 26 |
| Windows Agent | `windows/` | C# + .NET 8 + WPF |
| Web Dashboard | لوحة ControlMe (Artifact) | كل الأقسام الـ 13 المطلوبة، عربي RTL، Dark/Light |

## تدفق الأمر (الحقيقي، وليس شكلياً)

Controller → Edge Function `command-engine` → جدول `commands` بحالة `pending`
→ Agent يسحب الأمر (Polling كل 5 ثوانٍ Windows / 15 ثانية Android، + FCM للتنبيه)
→ Agent يرسل Ack `delivered` ثم `executing` ثم `success` أو `failed` بعد التنفيذ الفعلي
→ Dashboard لا تعرض التطبيق "مقفلاً" إلا بعد وصول `success`.

الحالات: `pending → delivered → executing → success | failed`، و `expired` للأوامر القديمة.

## التشغيل — Backend

```bash
supabase link --project-ref <REF>
supabase db push        # يطبّق backend/supabase/schema.sql (9 جداول + RLS)
supabase functions deploy command-engine
supabase secrets set SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=...
```

ثم فعّل Realtime على جدول `commands`، وجدول `expire_stale_commands()` عبر pg_cron،
وأنشئ مشروع Firebase للـ FCM.

اختبار سريع بالـ curl موجود في `backend/README.md` (إنشاء أمر → Poll → Ack).

## التشغيل — Android

1. افتح `android/` في Android Studio.
2. ضع `google-services.json` (لـ FCM) في `app/`.
3. في `local.properties`:
   ```
   supabase.url=https://<REF>.supabase.co
   supabase.anon.key=<ANON_KEY>
   ```
4. امنح صلاحية Usage Access وAccessibility من داخل التطبيق.
5. شغّل على جهاز حقيقي (minSdk 26).

## التشغيل — Windows

على جهاز Windows مع .NET 8 SDK:

```powershell
cd windows
dotnet build
# انسخ src/ControlMe.Agent/appsettings.example.json إلى appsettings.json وعبّئه
dotnet run --project src/ControlMe.Agent
```

ملاحظة: المشروع Windows-only ولا يُبنى على Linux (WPF + Registry).

## Dashboard

اللوحة تبدأ فارغة وتنتظر ربط أجهزة حقيقية. ربط جهاز يكون برمز مؤقت
(10 دقائق) ولا يكتمل إلا بموافقة صاحب الجهاز. في الإعدادات يوجد خيار
"محاكاة الوكيل المحلي" — عند إيقافه تبقى الأوامر `pending` حتى يؤكدها
وكيل Android/Windows حقيقي متصل بنفس الـ Backend.

## قيود صريحة (MVP)

- **Android بدون Device Owner:** قفل التطبيقات بأفضل جهد متاح عبر
  UsageStats + Accessibility. أمر `LOCK_DEVICE` على Android بدون Device Owner
  يفشل بكود `ENFORCEMENT_UNAVAILABLE` — لا نجاح وهمي.
  الـ Device Owner يتطلب إعداداً رسمياً (QR / `dpm`) ومساره متروك TODO صريح.
- **Windows بدون Admin:** الحظر عبر مراقبة عمليات (قد يظهر التطبيق لحظة قبل إغلاقه).
  AppLocker يتطلب Admin واختياراً صريحاً.
- **مشاركة الشاشة والتحكم بالماوس/الكيبورد:** مستحيلة بدون موافقة صريحة
  على الجهاز نفسه، ويمكن إلغاؤها في أي وقت. لا مراقبة خفية، ولا وصول
  للملفات والرسائل الخاصة.
- **حقن الإدخال على Windows:** مُغلق حتى تتوصل قناة WebRTC، والـ P/Invoke موجود
  لكنه غير مستخدم حتى ذلك الحين.
- **لم يُختبر بعد على أجهزة حقيقية:** الكود لم يُترجم في هذه البيئة
  (لا Android SDK ولا dotnet على Linux). الخطوة التالية هي بناء Android
  في Android Studio وWindows على جهاز Windows، ثم اختبار دورة الأمر كاملة.
