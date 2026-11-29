# 🚀 نشر «غرفة التحقيق» برابط ثابت — خطوة خطوة

الخادم **صفر اعتماديات** (لا `npm install`) ومستقل: يقدّم اللعبة والحسابات والمتصدرين من **الرابط نفسه**. أي منصة تشغّل Node.js تعمل فوراً و**بدون أي تعديل في اللعبة**.

اختر الوضع حسب رغبتك:

| الوضع | أين تُحفظ القاعدة؟ | متى تختاره؟ |
|---|---|---|
| 💾 **محلي** (افتراضي) | `db.json` على نفس الجهاز (+ `.bak` تلقائي) | تشغيل سريع على هاتفك/جهازك |
| ☁️ **Turso سحابي** | قاعدة SQLite موزّعة مجانية في turso.tech | نشر عام، انتقال بين الأجهزة، لا تضيع البيانات أبداً ولو احترق الهاتف |

التبديل بينهما = متغيران بيئيا فقط: `TURSO_URL` و `TURSO_TOKEN` — **لا يتغير أي سطر في اللعبة**.

---

## ★ الطريق الذهبي الموصى به: Turso + Railway (رابط ثابت، مجاني بالكامل، بلا هاتف ولا نطاق)

1. أنشئ حساباً سحابياً مجانياً في **[turso.tech](https://turso.tech)** (دخول بـ GitHub) — ثم في لوحة التحكم **Dashboard ← Create Database** ← اسمها مثلاً `taq`.
2. من داخل القاعدة: تبويب **Connect** ← ستجد الرابط `libsql://taq-اسمك.turso.io` (هذا هو TURSO_URL) وفي **Tokens** اضغط **Generate Token** (هذا هو TURSO_TOKEN).
3. ارفع مجلد `taq-deploy` كمستودع GitHub (من المتصفح: New repository ← upload files).
4. ادخل **railway.app** ← سجّل بحساب GitHub ← **New Project ← Deploy from GitHub repo** ← اختر المستودع.
5. إعدادات المشروع ← **Start Command**: `node server/server.js` (وبدون Build command).
6. تبويب **Variables** أضف:
   ```
   TURSO_URL=libsql://taq-اسمك.turso.io
   TURSO_TOKEN=التوكن-الذي-نسخ
   TAQ_ADMIN_PASSWORD=كلمة-مرور-قوية-جديدة
   ```
   (Railway يضبط `PORT` تلقائياً والخادم يقرأه.)
7. انشر — خلال ~دقيقتين تحصل على رابط ثابت مثل `https://taq-production.up.railway.app` — **شاركه على واتساب وانتهى**. الجداول تُنشأ تلقائياً عند أول تشغيل.
- الفرق الجوهري: بخلا db.json، بياناتك تعيش في Turso — أي إعادة نشر أو نقل استضافة لا تضيع شيئاً، والنسخ الاحتياطي = زر «تصدير» في `/admin`.

---

## ب) Termux على أندرويد (ما طلبته — مع Turso سحابي)

### 1) التجهيز (مرة واحدة)
حمّل **Termux** و **Termux:Boot** من **F-Droid** (لا من Play Store). ثم:
```bash
pkg update && pkg upgrade -y
pkg install nodejs curl unzip
termux-setup-storage     # امنح الإذن للملفات
```

### 2) انسخ حزمة اللعبة
انقل `taq-deploy.zip` لمجلد التنزيلات في الهاتف، ثم:
```bash
mkdir -p ~/taq && cd ~/taq
cp ~/storage/downloads/taq-deploy.zip .
unzip taq-deploy.zip
cd taq-deploy
```

### 3) أنشئ قاعدة Turso (من متصفح الهاتف — الأسهل)
1. **turso.tech** ← دخول بـ GitHub ← **Dashboard ← Create Database** ← الاسم `taq` ← Create.
2. داخل القاعدة: **Connect** ← انسخ `libsql://taq-اسمك.turso.io`.
3. **Tokens** ← **Generate Token** ← انسخه (يبدأ غالباً بـ `eyJ…`).
- لا حاجة لأي أوامر SQL — **الخادم ينشئ الجداول كاملة بنفسه عند أول تشغيل**.

### 4) شغّل الخادم بقاعدة Turso
```bash
cd ~/taq/taq-deploy
export TURSO_URL="libsql://taq-اسمك.turso.io"
export TURSO_TOKEN="التوكن-الذي-نسخت"
export TAQ_ADMIN_PASSWORD="كلمة-مرور-قوية"
node server/server.js
```
افتح **http://localhost:8080** — اللعبة + التسجيل + المتصدرون + `/admin` — وكل البيانات تُحفظ في Turso ☁️.

### 5) اجعله يعمل دائماً (24/7) + إقلاع تلقائي
```bash
termux-wake-lock
nohup node server/server.js > taq.log 2>&1 &
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/start-taq.sh << 'EOF'
#!/bin/sh
termux-wake-lock
export TURSO_URL="libsql://taq-اسمك.turso.io"
export TURSO_TOKEN="التوكن"
export TAQ_ADMIN_PASSWORD="كلمة-المرور"
node /data/data/com.termux/files/home/taq/taq-deploy/server/server.js >> /data/data/com.termux/files/home/taq/taq.log 2>&1
EOF
chmod +x ~/.termux/boot/start-taq.sh
```
عطّل تحسين البطارية لـ Termux (الإعدادات ← التطبيقات ← Termux ← البطارية ← غير مقيّد). أعد تشغيل الهاتف — يبدأ وحده.

### 6) الرابط العام الثابت من الهاتف
أندرويد خلف NAT و IP متغير — فتح المنفذ مباشرة لا يكفي. أسهل حل **مجاني بدائمة كاملة** هو Railway مع نفس متغيرات Turso (الخطوة ب أعلاه تُلغي الحاجة للهاتف أصلاً). أما للإبقاء على الهاتف كمصدر: نفق **Cloudflare مُسمّى** (يحتاج نطاقاً ~1$/سنة و حساب Cloudflare مجاني):
```bash
curl -L -o cloudflared.tgz https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.tar.gz
tar -xzf cloudflared.tgz && chmod +x cloudflared
./cloudflared login                 # يفتح المتصفح ← سجّل واختر النطاق
./cloudflared tunnel create taq
./cloudflared tunnel route dns taq taq.نطاقك.com
nohup ./cloudflared tunnel run --url http://localhost:8080 taq >> taq.log 2>&1 &
```
→ رابط دائم `https://taq.نطاقك.com` بـ HTTPS مجاني. (بدون نطاق لا يوجد نفق مجاني برابط ثابت — فقط عشوائي `*.trycloudflare.com` يتغير عند كل إعادة، للتجربة فقط.)

---

## ج) Turso CLI (بديل عن متصفح الهاتف)
```bash
curl -sSfL https://get.tur.so/install.sh | bash   # الأداة الرسمية (Go binary)
turso auth signup        # يفتح المتصفح — سجّل بـ GitHub
turso db create taq      # أنشئ القاعدة
turso db show taq --http-url    # ← TURSO_URL
turso db tokens create taq      # ← TURSO_TOKEN
```

---

## د) Render (ثابت ومجاني لكن «ينام»)
render.com ← Web Service ← اربط repo ← Start: `node server/server.js` ← Variables كما في الخطوة (أ/6). الرابط ثابت لكن بعد 15 دقيقة خمول ينام الخادم (أول فتح ~30–60 ثانية). مع Turso لا تضيع البيانات أثناء نومه.

## هـ) Oracle Cloud Free Tier + duckdns.org (أقوى مجاني للأبد)
1. cloud.oracle.com ← Always Free VM (ARM Ubuntu) ← scp للملفات.
2. `sudo apt install nodejs` ← `TURSO_URL=… TURSO_TOKEN=… node taq-deploy/server/server.js &`
3. duckdns.org ← subdomain مجاني مثل `taq.duckdns.org` ← IP السيرفر ← cron كل 5 دقائق يحدّث IP → رابط دائم مجاني دائماً.

---

## و) بعد النشر — الأمان والنسخ الاحتياطي
1. **غيّر كلمة مرور الإدارة فوراً** من متغير `TAQ_ADMIN_PASSWORD` (الافتراضية `2026!` عامة).
2. لوحة الإدارة `/admin` (دخول `nor`): تصدير نسخة احتياطية JSON كاملة بيدك بضغطة زر (تصلح مع أي منصة — حتى مع Turso).
3. لا تشارك `TURSO_TOKEN` — أي من لديه يقرأ ويغيّر القاعدة. لتدويره: ولّد توكن جديداً من لوحة Turso/CLI واحذف القديم من متغيرات البيئة.
4. الرسائل واللاعبون والنقاط تتنقل **كاملة** بين الأجهزة: نفس الحساب من أي هاتف/كمبيوتر يرى نفس التقدم لأنه محفوظ في Turso وليس في جهاز معيّن.

## ز) ملاحظات
- **PeerJS**: وساطة اللاعبين بالوسيط العام المجاني (0.peerjs.com) — يعمل فوراً. للاستضافة الذاتية: `npx peerjs --port 9000` على نفس الخادم وعدّل `PEER_OPTS` في اللعبة (توثيق PeerJS).
- سلّم النسخ: `taq-deploy.zip` يحوي كل شيء — لا تحتاج `npm install` في أي من المسارات السابقة.
- إن أرسلت لي `TURSO_URL` + `TURSO_TOKEN` أتحقق من الاتصال الحقيقي من جهتي فوراً (ربما أسألك أن تجعل القاعدة للاختبار أولاً ثم تُدوّر التوكن).
