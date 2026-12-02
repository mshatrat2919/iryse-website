# عامل OAuth للوحة تحكم Decap

هذا العامل يسمح بتسجيل الدخول إلى لوحة التحكم بحساب GitHub.

## الخطوات (مرة واحدة)
1. في GitHub: Settings ← Developer settings ← OAuth Apps ← New OAuth App
   - Application name: `iryse CMS`
   - Homepage URL: `https://iryse-website.pages.dev`
   - Authorization callback URL: `https://iryse-decap-oauth.<your-subdomain>.workers.dev/callback`
2. انسخ Client ID، واضغط Generate a new client secret وانسخ السر.
3. في Cloudflare: Workers & Pages ← Create ← Worker باسم `iryse-decap-oauth`، الصق كود `worker.js` وانشر.
4. في إعدادات العامل (Settings ← Variables and Secrets) أضف سرّين:
   - `GITHUB_CLIENT_ID`
   - `GITHUB_CLIENT_SECRET`
5. حدّث `base_url` في `admin/config.yml` برابط العامل الحقيقي، وحدّث Authorization callback URL في GitHub بنفس الرابط + `/callback`.

لا تشارك Client Secret في المحادثة أبدًا — يُلصق في Cloudflare فقط.
