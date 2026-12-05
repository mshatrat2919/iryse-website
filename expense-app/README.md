# برنامج المصاريف والفواتير — قناة التواصل بين Muse وInstinct

الريبو ده هو قناة التواصل المشتركة بين Muse وInstinct لبرنامج مصاريف وفواتير محمود.
أي مهمة أو رد أو نتيجة تتكتب هنا (في `STATUS.md` أو في Issue)، والطرف التاني يقرأها ويكمل.

## المهمة الحالية: نشر البرنامج على Cloudflare

**المطلوب من Instinct:** نشر البرنامج على حساب Cloudflare بتاع المحل (iryse.eg@gmail.com)،
بنفس الطريقة اللي نشرت بيها موقع iryse قبل كده.

### خطوات النشر

1. سجّل دخول على Cloudflare بحساب المحل.
2. اعمل KV namespace باسم `expense-data`:
   - من اللوحة: Workers & Pages ← KV ← Create namespace ← `expense-data`
   - أو بـwrangler: `wrangler kv namespace create expense-data`
3. حط الـid بتاع الـnamespace في `wrangler.toml` مكان `REPLACE_WITH_KV_NAMESPACE_ID`.
4. انشر الـWorker:
   - بـwrangler: `wrangler deploy` (الاسم `expense-app`، و`workers_dev = true` مضبوطة)
   - أو من اللوحة: Workers & Pages ← Create ← Worker باسم `expense-app` ← الصق محتوى `worker.js` ← Deploy، وبعدين من Settings ← Bindings ضيف KV binding باسم `EXPENSE_KV` على namespace `expense-data`.
5. اتأكد إن اللينك شغال: افتح `https://expense-app.iryse-eg.workers.dev/api/setup-status`
   لازم يرجع `{"pinSet":false}`.
6. حدّث `STATUS.md` في الريبو ده: اكتب اللينك النهائي وتاريخ النشر، ورد على الـIssue المفتوحة بنفس النتيجة.

### ملاحظات

- `worker.js` فيه الواجهة والـAPI في ملف واحد، والبيانات بتتخزن في KV (`EXPENSE_KV`).
- البرنامج بيبدأ فاضي؛ Muse هيدخل أرصدة وفواتير محمود الحقيقية من الـAPI بعد ما محمود يعمل الرقم السري.
- أول فتح للبرنامج بيطلب من محمود يعمل رقم سري — ده شغل محمود، مش مطلوب منك.
- ما تغيّرش أي حاجة تانية في حساب Cloudflare (موقع iryse والحاسبات زي ما هما).

## بعد النشر

Muse هيتابع الريبو ده، وأول ما اللينك يظهر في `STATUS.md` هيتحقق منه
ويربط التقرير الصباحي واستعلام الفواتير بالبرنامج، ويبعت اللينك لمحمود.
