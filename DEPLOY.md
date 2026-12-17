# ControlMe — دليل النشر خطوة بخطوة

النظام مش ملف واحد بيترفع في مكان واحد. هو 3 أجزاء، كل جزء بيتنشر في مكانه،
وكلهم بيتصلوا ببعض عن طريق Supabase.

## الترتيب الصح

```
1) Supabase (الأساس)  →  2) Dashboard  →  3) Windows Agent  →  4) Android Agent
```

من غير خطوة 1، باقي الأجزاء ملهاش حاجة تتصل بيها.

---

## 1) الـ Backend على Supabase — مجاني

### أ) اعمل مشروع
1. افتح https://supabase.com وسجّل دخول (بـ GitHub أو بالإيميل).
2. New Project → اختار اسم `controlme` → اختار Region قريبة (مثلاً Frankfurt) →
   اكتب Database Password واحفظه.
3. استنى 2-3 دقائق لحد ما المشروع يجهز.

### ب) خد البيانات دي من Settings → API
- **Project URL:** `https://<REF>.supabase.co`
- **anon public key**
- **service_role key** (سرّي — لا يتحط في أي تطبيق، بس في Supabase Secrets)

### ج) طبّق قاعدة البيانات (من غير أوامر)
1. من لوحة Supabase: SQL Editor → New query.
2. انسخ كل محتوى ملف `backend/supabase/schema.sql` والصقه وشغّل Run.
3. لازم يتنفذ من غير خطأ — ده بينشئ 9 جداول + سياسات RLS.

### د) فعّل Realtime
Database → Replication → فعّل جدول `commands` (عشان الأوامر توصل لحظياً).

### هـ) انشر الـ Edge Function
دي الخطوة الوحيدة اللي محتاجة أوامر على الكمبيوتر:

```bash
npm install -g supabase
supabase login
cd controlme/backend
supabase link --project-ref <REF>
supabase functions deploy command-engine
supabase secrets set SUPABASE_URL=https://<REF>.supabase.co
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

### و) اختبار سريع
من `backend/README.md` — ابعت أمر PING بـ curl وتأكد إنه بيرجع `201`
وبعدين بيتعمل له Ack ويرجع `200`.

---

## 2) الـ Dashboard

اللوحة مبنية وجاهزة عندي كـ Artifact، لكنها حالياً في وضع تجريبي محلي.
عشان تشتغل حقيقي:
1. افتح إعدادات اللوحة.
2. حط **Project URL** و **anon key** بتوع Supabase.
3. اقفل "محاكاة الوكيل المحلي".
4. من ساعتها أي أمر هيبقى `pending` لحد ما وكيل حقيقي يأكده.

لو عاوزة اللوحة تبقى موقع عام على الإنترنت (مش بس هنا)، دي خطوة منفصلة
بنشر نسخة منها على Vercel — قوليلي وأنا أجهزها.

---

## 3) برنامج Windows

على جهاز Windows فيه .NET 8 SDK:

```powershell
cd windows
dotnet build
# انسخ src/ControlMe.Agent/appsettings.example.json إلى appsettings.json
# وحط فيه Supabase URL + anon key + Device ID
dotnet run --project src/ControlMe.Agent
```

ولنسخة للتوزيع:

```powershell
dotnet publish src/ControlMe.Agent -c Release -r win-x64 --self-contained -o publish
```

الملف الناتج `ControlMe.Agent.exe` يتثبت على أي جهاز Windows عاوزة تديريه.
مش محتاج Admin للتشغيل العادي، لكن منع البرامج بقوة (AppLocker) محتاج Admin.

---

## 4) تطبيق Android

على جهاز فيه Android Studio:

1. افتح مجلد `android/`.
2. حط ملف `google-services.json` من مشروع Firebase في `app/` (عشان FCM).
3. في `local.properties`:
   ```
   supabase.url=https://<REF>.supabase.co
   supabase.anon.key=<ANON_KEY>
   ```
4. Build → Build APK → ثبّت الـ APK على الموبايل (Sideload للـ MVP).
5. من داخل التطبيق: امنح Usage Access + Accessibility.
6. نشر على Google Play خطوة لاحقة، مش مطلوبة للتجربة.

---

## الخلاصة

| الجزء | فين يتنشر | التكلفة | الوقت التقريبي |
|---|---|---|---|
| Supabase Backend | supabase.com | مجاني (Free tier يكفي MVP) | 15-20 دقيقة |
| Dashboard | هنا حالياً / Vercel لاحقاً | مجاني | 5 دقائق إعداد |
| Windows Agent | جهاز Windows | مجاني | 10 دقائق |
| Android Agent | جهاز Android + Android Studio | مجاني | 20-30 دقيقة |

أول حاجة تعمليها: حساب Supabase ومشروع جديد، وبعدها ابعتيلي الـ Project URL
والـ anon key (مش الـ service_role) وأنا أربط لك اللوحة بيه وأتأكد إنها شغالة.
