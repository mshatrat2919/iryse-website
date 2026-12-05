// برنامج المصاريف والفواتير — API (Cloudflare Pages Functions + KV)
// البيانات كلها في مفتاح واحد: data
// الحماية: رقم سري (PIN) يختاره محمود أول مرة، ويُرسل في ترويسة x-pin

const DATA_KEY = "data";
const PIN_KEY = "pin";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function todayCairo() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function fmtEGP(piasters) {
  const v = (piasters || 0) / 100;
  return v.toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

async function loadData(env) {
  const raw = await env.EXPENSE_KV.get(DATA_KEY);
  if (raw) return JSON.parse(raw);
  return seedData();
}

async function saveData(env, data) {
  await env.EXPENSE_KV.put(DATA_KEY, JSON.stringify(data));
}

function seedData() {
  return {
    opening: { bank: 0, cash: 0 },
    transactions: [],
    bills: [
      { id: 1, name: "غاز بتروتريد", month: "2026-12", amount: null, status: "not_issued", paidDate: null, dueDate: null, note: "قيد المتابعة", lastCheckedAt: null, lastCheckNote: "", isNew: false },
      { id: 2, name: "كهرباء", month: "2026-12", amount: null, status: "not_issued", paidDate: null, dueDate: null, note: "قيد المتابعة", lastCheckedAt: null, lastCheckNote: "", isNew: false },
      { id: 3, name: "مياه", month: "2026-12", amount: null, status: "not_issued", paidDate: null, dueDate: null, note: "قيد المتابعة", lastCheckedAt: null, lastCheckNote: "", isNew: false },
    ],
    reports: {},
    checkRequested: false,
    nextTxId: 1,
    nextBillId: 4,
  };
}

function balances(data) {
  let bank = data.opening.bank, cash = data.opening.cash;
  for (const t of data.transactions) {
    if (t.type === "expense") { if (t.account === "bank") bank -= t.amount; else cash -= t.amount; }
    else if (t.type === "income") { if (t.account === "bank") bank += t.amount; else cash += t.amount; }
    else if (t.type === "transfer") {
      if (t.account === "bank" && t.to === "cash") { bank -= t.amount; cash += t.amount; }
      else if (t.account === "cash" && t.to === "bank") { cash -= t.amount; bank += t.amount; }
    }
  }
  return { bank, cash, total: bank + cash };
}

function billUrgency(b, today) {
  if (b.status === "paid") return "paid";
  if (b.status === "not_issued") return "not_issued";
  if (b.dueDate && b.dueDate < today) return "overdue";
  if (b.dueDate && b.dueDate <= addDays(today, 5)) return "due_soon";
  return "due";
}

function openBills(data, today) {
  return data.bills
    .filter((b) => b.status !== "paid")
    .map((b) => ({ ...b, urgency: billUrgency(b, today) }))
    .sort((a, b2) => (a.dueDate || "9999") < (b2.dueDate || "9999") ? -1 : 1);
}

function morningReport(data, dateStr) {
  const yesterday = addDays(dateStr, -1);
  const yItems = data.transactions.filter((t) => t.date === yesterday && t.type === "expense");
  const yTotal = yItems.reduce((s, t) => s + t.amount, 0);
  const bal = balances(data);
  const open = openBills(data, dateStr);
  const lines = [];
  lines.push("☀️ تقرير الصباح — المصاريف والفواتير");
  if (yItems.length === 0) {
    lines.push(`مصاريف أمس (${yesterday}): لا توجد مصاريف مسجلة.`);
  } else {
    lines.push(`مصاريف أمس (${yesterday}): ${fmtEGP(yTotal)} جنيه`);
    for (const t of yItems) lines.push(`• ${t.category}${t.note ? " — " + t.note : ""}: ${fmtEGP(t.amount)} جنيه`);
  }
  lines.push(`الرصيد الحالي: بنك ${fmtEGP(bal.bank)} جنيه + كاش ${fmtEGP(bal.cash)} جنيه = ${fmtEGP(bal.total)} جنيه`);
  if (open.length) {
    lines.push("الفواتير:");
    for (const b of open) {
      if (b.status === "not_issued") lines.push(`• ${b.name} (${b.month}): لم تصدر بعد`);
      else if (b.urgency === "overdue") lines.push(`• ${b.name} (${b.month}): ${fmtEGP(b.amount)} جنيه — متأخرة! آخر ميعاد كان ${b.dueDate}`);
      else if (b.urgency === "due_soon") lines.push(`• ${b.name} (${b.month}): ${fmtEGP(b.amount)} جنيه — آخر ميعاد ${b.dueDate}`);
      else lines.push(`• ${b.name} (${b.month}): ${fmtEGP(b.amount)} جنيه${b.dueDate ? " — آخر ميعاد " + b.dueDate : ""}`);
      if (b.isNew) lines.push("  ⚠️ فاتورة جديدة صدرت");
    }
  } else {
    lines.push("الفواتير: لا توجد فواتير مستحقة.");
  }
  return { date: dateStr, text: lines.join("\n"), balances: bal, yesterday, yesterdayTotal: yTotal, openBills: open };
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\//, "");
  const method = request.method;

  if (!env.EXPENSE_KV) return json({ error: "KV غير مربوط" }, 500);

  const savedPin = await env.EXPENSE_KV.get(PIN_KEY);

  // حالة الإعداد: هل تم تعيين رقم سري؟
  if (path === "setup-status") return json({ pinSet: !!savedPin });

  if (path === "setup" && method === "POST") {
    if (savedPin) return json({ error: "الرقم السري مضبوط بالفعل" }, 400);
    const body = await request.json().catch(() => ({}));
    const pin = String(body.pin || "");
    if (!/^\d{4,8}$/.test(pin)) return json({ error: "الرقم السري لازم يكون من 4 لـ 8 أرقام" }, 400);
    await env.EXPENSE_KV.put(PIN_KEY, pin);
    const data = await loadData(env);
    await saveData(env, data);
    return json({ ok: true });
  }

  if (!savedPin) return json({ error: "لسه ما اتضبطش الرقم السري" }, 401);
  if (request.headers.get("x-pin") !== savedPin) return json({ error: "رقم سري غلط" }, 401);

  const data = await loadData(env);
  const today = todayCairo();

  if (path === "overview" && method === "GET") {
    const bal = balances(data);
    const month = today.slice(0, 7);
    const sum = (arr) => arr.reduce((s, t) => s + t.amount, 0);
    const owed = data.bills.filter((b) => b.status === "due").reduce((s, b) => s + (b.amount || 0), 0);
    return json({
      balances: bal,
      opening: data.opening,
      totalOwed: owed,
      todayExpenses: sum(data.transactions.filter((t) => t.date === today && t.type === "expense")),
      monthExpenses: sum(data.transactions.filter((t) => t.date.startsWith(month) && t.type === "expense")),
      monthIncome: sum(data.transactions.filter((t) => t.date.startsWith(month) && t.type === "income")),
      openBills: openBills(data, today),
      recent: [...data.transactions].sort((a, b) => b.id - a.id).slice(0, 10),
      checkRequested: data.checkRequested,
    });
  }

  if (path === "transactions" && method === "GET") {
    const month = url.searchParams.get("month");
    let list = [...data.transactions].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
    if (month) list = list.filter((t) => t.date.startsWith(month));
    return json({ transactions: list });
  }

  if (path === "transactions" && method === "POST") {
    const b = await request.json().catch(() => ({}));
    const amount = Math.round(Number(b.amount) * 100);
    if (!amount || amount <= 0) return json({ error: "المبلغ مش صح" }, 400);
    const tx = {
      id: data.nextTxId++,
      date: b.date || today,
      type: ["expense", "income", "transfer"].includes(b.type) ? b.type : "expense",
      account: b.account === "cash" ? "cash" : "bank",
      to: b.type === "transfer" ? (b.account === "cash" ? "bank" : "cash") : undefined,
      amount,
      category: String(b.category || "أخرى").slice(0, 40),
      note: String(b.note || "").slice(0, 120),
    };
    data.transactions.push(tx);
    await saveData(env, data);
    return json({ ok: true, transaction: tx, balances: balances(data) });
  }

  const txMatch = path.match(/^transactions\/(\d+)$/);
  if (txMatch && method === "PUT") {
    const id = Number(txMatch[1]);
    const tx = data.transactions.find((t) => t.id === id);
    if (!tx) return json({ error: "الحركة مش موجودة" }, 404);
    const b = await request.json().catch(() => ({}));
    if (b.amount !== undefined) tx.amount = Math.round(Number(b.amount) * 100);
    if (b.date) tx.date = b.date;
    if (b.category) tx.category = String(b.category).slice(0, 40);
    if (b.note !== undefined) tx.note = String(b.note).slice(0, 120);
    if (b.account) tx.account = b.account === "cash" ? "cash" : "bank";
    await saveData(env, data);
    return json({ ok: true, transaction: tx, balances: balances(data) });
  }
  if (txMatch && method === "DELETE") {
    const id = Number(txMatch[1]);
    data.transactions = data.transactions.filter((t) => t.id !== id);
    await saveData(env, data);
    return json({ ok: true, balances: balances(data) });
  }

  if (path === "bills" && method === "GET") {
    return json({ bills: data.bills.map((b) => ({ ...b, urgency: billUrgency(b, today) })), checkRequested: data.checkRequested });
  }

  if (path === "bills" && method === "POST") {
    const b = await request.json().catch(() => ({}));
    const bill = {
      id: data.nextBillId++,
      name: String(b.name || "فاتورة").slice(0, 40),
      month: b.month || today.slice(0, 7),
      amount: b.amount === null || b.amount === undefined || b.amount === "" ? null : Math.round(Number(b.amount) * 100),
      status: ["due", "paid", "not_issued"].includes(b.status) ? b.status : "due",
      paidDate: null,
      dueDate: b.dueDate || null,
      note: String(b.note || "").slice(0, 120),
      lastCheckedAt: null, lastCheckNote: "", isNew: false,
    };
    data.bills.push(bill);
    await saveData(env, data);
    return json({ ok: true, bill });
  }

  const billMatch = path.match(/^bills\/(\d+)$/);
  if (billMatch && method === "PUT") {
    const bill = data.bills.find((x) => x.id === Number(billMatch[1]));
    if (!bill) return json({ error: "الفاتورة مش موجودة" }, 404);
    const b = await request.json().catch(() => ({}));
    if (b.name) bill.name = String(b.name).slice(0, 40);
    if (b.month) bill.month = b.month;
    if (b.amount !== undefined) bill.amount = b.amount === null || b.amount === "" ? null : Math.round(Number(b.amount) * 100);
    if (b.dueDate !== undefined) bill.dueDate = b.dueDate || null;
    if (b.note !== undefined) bill.note = String(b.note).slice(0, 120);
    if (b.status) bill.status = b.status;
    await saveData(env, data);
    return json({ ok: true, bill });
  }
  if (billMatch && method === "DELETE") {
    data.bills = data.bills.filter((x) => x.id !== Number(billMatch[1]));
    await saveData(env, data);
    return json({ ok: true });
  }

  const paidMatch = path.match(/^bills\/(\d+)\/paid$/);
  if (paidMatch && method === "POST") {
    const bill = data.bills.find((x) => x.id === Number(paidMatch[1]));
    if (!bill) return json({ error: "الفاتورة مش موجودة" }, 404);
    const b = await request.json().catch(() => ({}));
    bill.status = "paid";
    bill.paidDate = b.date || today;
    bill.isNew = false;
    if (b.recordExpense && bill.amount) {
      data.transactions.push({
        id: data.nextTxId++, date: bill.paidDate, type: "expense",
        account: b.account === "cash" ? "cash" : "bank",
        amount: bill.amount, category: "فواتير",
        note: `فاتورة ${bill.name} — ${bill.month}`,
      });
    }
    await saveData(env, data);
    return json({ ok: true, bill, balances: balances(data) });
  }

  if (path === "check-request" && method === "POST") {
    data.checkRequested = true;
    await saveData(env, data);
    return json({ ok: true });
  }

  // نتائج استعلام مواقع الشركات — يكتبها المساعد بعد الاستعلام
  if (path === "bill-check-results" && method === "POST") {
    const b = await request.json().catch(() => ({}));
    const results = Array.isArray(b.results) ? b.results : [];
    const nowIso = new Date().toISOString();
    for (const r of results) {
      let bill = data.bills.find((x) => x.name === r.name && x.month === r.month);
      if (!bill) {
        bill = { id: data.nextBillId++, name: r.name, month: r.month, amount: null, status: "not_issued", paidDate: null, dueDate: null, note: "", lastCheckedAt: null, lastCheckNote: "", isNew: false };
        data.bills.push(bill);
      }
      bill.lastCheckedAt = nowIso;
      bill.lastCheckNote = String(r.note || "").slice(0, 200);
      if (r.ok) {
        if (r.amount !== undefined && r.amount !== null) bill.amount = Math.round(Number(r.amount) * 100);
        if (r.dueDate !== undefined) bill.dueDate = r.dueDate;
        if (r.status === "due" && bill.status === "not_issued") bill.isNew = true;
        if (r.status) bill.status = r.status;
        if (r.status === "paid") bill.isNew = false;
      }
    }
    data.checkRequested = false;
    await saveData(env, data);
    return json({ ok: true, bills: data.bills.map((x) => ({ ...x, urgency: billUrgency(x, today) })) });
  }

  if (path === "reports/daily" && method === "GET") {
    const date = url.searchParams.get("date") || today;
    const items = data.transactions.filter((t) => t.date === date);
    return json({
      date,
      expenses: items.filter((t) => t.type === "expense").reduce((s, t) => s + t.amount, 0),
      income: items.filter((t) => t.type === "income").reduce((s, t) => s + t.amount, 0),
      items,
      balances: balances(data),
    });
  }

  if (path === "reports/monthly" && method === "GET") {
    const month = url.searchParams.get("month") || today.slice(0, 7);
    const items = data.transactions.filter((t) => t.date.startsWith(month));
    const byCat = {};
    const byDay = {};
    for (const t of items) {
      if (t.type === "expense") {
        byCat[t.category] = (byCat[t.category] || 0) + t.amount;
        byDay[t.date] = (byDay[t.date] || 0) + t.amount;
      }
    }
    return json({
      month,
      expenses: items.filter((t) => t.type === "expense").reduce((s, t) => s + t.amount, 0),
      income: items.filter((t) => t.type === "income").reduce((s, t) => s + t.amount, 0),
      byCategory: byCat,
      byDay,
      bills: data.bills.filter((x) => x.month === month),
    });
  }

  if (path === "morning-report" && method === "GET") {
    const stored = data.reports[today];
    if (stored) return json({ ...stored, stored: true });
    return json({ ...morningReport(data, today), stored: false });
  }

  if (path === "morning-report/generate" && method === "POST") {
    const report = morningReport(data, today);
    data.reports[today] = report;
    // الفواتير الجديدة ظهرت في التقرير — إلغاء علم "جديدة" بعد التوليد
    for (const b of data.bills) b.isNew = false;
    await saveData(env, data);
    return json({ ...report, stored: true });
  }

  if (path === "morning-reports" && method === "GET") {
    const list = Object.values(data.reports).sort((a, b) => (a.date < b.date ? 1 : -1));
    return json({ reports: list });
  }

  if (path === "opening-balance" && method === "POST") {
    const b = await request.json().catch(() => ({}));
    if (b.account === "bank" || b.account === "cash") {
      data.opening[b.account] = Math.round(Number(b.amount) * 100);
      await saveData(env, data);
      return json({ ok: true, balances: balances(data) });
    }
    return json({ error: "حساب غير معروف" }, 400);
  }

  return json({ error: "مسار غير معروف" }, 404);
}


const HTML = "<!DOCTYPE html>\n<html lang=\"ar\" dir=\"rtl\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>برنامج المصاريف والفواتير</title>\n<meta name=\"theme-color\" content=\"#28172E\">\n<style>\n  :root{\n    --plum:#431D4E; --dark:#28172E; --mauve:#5A3863; --wine:#952D47;\n    --copper:#C0684F; --nude:#DA936F; --beige:#DABCAE; --off:#F2F8F6;\n    --ok:#2e7d4f; --warn:#b8860b; --bad:#b02a2a;\n  }\n  *{box-sizing:border-box}\n  body{margin:0;font-family:\"Segoe UI\",Tahoma,Arial,sans-serif;background:var(--dark);color:var(--off)}\n  header{background:linear-gradient(135deg,var(--plum),var(--wine));padding:18px 16px 12px;text-align:center}\n  header h1{margin:0;font-size:22px}\n  header p{margin:4px 0 0;color:var(--beige);font-size:13px}\n  main{padding:14px;max-width:560px;margin:0 auto}\n  .card{background:#372040;border:1px solid #4a2b55;border-radius:14px;padding:14px;margin-bottom:12px}\n  .card h2{margin:0 0 10px;font-size:16px;color:var(--nude)}\n  .row{display:flex;gap:10px}\n  .stat{flex:1;background:#2b1933;border-radius:10px;padding:10px;text-align:center}\n  .stat .v{font-size:19px;font-weight:bold}\n  .stat .l{font-size:12px;color:var(--beige)}\n  .big{font-size:26px;font-weight:bold;text-align:center;margin:6px 0}\n  nav.tabs{display:flex;gap:6px;margin-bottom:12px;position:sticky;top:0;background:var(--dark);padding:6px 0;z-index:5}\n  nav.tabs button{flex:1;padding:10px 4px;border-radius:10px;border:1px solid #4a2b55;background:#372040;color:var(--off);font-size:14px;cursor:pointer}\n  nav.tabs button.active{background:var(--wine);border-color:var(--wine)}\n  label{display:block;font-size:13px;color:var(--beige);margin:8px 0 4px}\n  input,select,textarea{width:100%;padding:10px;border-radius:9px;border:1px solid #5a3863;background:#241428;color:var(--off);font-size:15px}\n  button.primary{width:100%;padding:12px;margin-top:12px;border:none;border-radius:10px;background:var(--wine);color:#fff;font-size:16px;cursor:pointer}\n  button.ghost{padding:8px 10px;border-radius:8px;border:1px solid #5a3863;background:transparent;color:var(--off);cursor:pointer;font-size:13px}\n  button.small{padding:5px 8px;font-size:12px}\n  .item{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid #4a2b55}\n  .item:last-child{border-bottom:none}\n  .item .meta{font-size:12px;color:var(--beige)}\n  .amt{font-weight:bold;white-space:nowrap}\n  .exp{color:#ff9d9d}.inc{color:#8fe3ae}.trn{color:var(--nude)}\n  .badge{font-size:11px;padding:2px 7px;border-radius:20px;white-space:nowrap}\n  .b-paid{background:#1d3a28;color:#8fe3ae}.b-due{background:#3a341d;color:#ffd97a}\n  .b-overdue{background:#3a1d1d;color:#ff9d9d}.b-soon{background:#3a2a1d;color:#ffb37a}\n  .b-not{background:#2b2b3a;color:#b9b9d9}.b-new{background:var(--wine);color:#fff}\n  .alert{border:1px solid var(--warn);background:#33290f;border-radius:10px;padding:10px;margin-bottom:10px;font-size:14px}\n  .alert.bad{border-color:var(--bad);background:#331414}\n  pre.report{white-space:pre-wrap;font-family:inherit;background:#241428;border-radius:10px;padding:12px;font-size:14px;line-height:1.7}\n  .hidden{display:none}\n  .muted{color:var(--beige);font-size:13px}\n  #pinScreen{max-width:380px;margin:40px auto;padding:16px}\n  .center{text-align:center}\n  table{width:100%;border-collapse:collapse;font-size:14px}\n  td,th{padding:6px 4px;border-bottom:1px solid #4a2b55;text-align:right}\n</style>\n</head>\n<body>\n<header>\n  <h1>💰 برنامج المصاريف والفواتير</h1>\n  <p>سجّل مصاريفك، تابع فواتيرك، وتقريرك الصباحي بيوصلك كل يوم</p>\n</header>\n\n<div id=\"pinScreen\" class=\"hidden\">\n  <div class=\"card\">\n    <h2 id=\"pinTitle\">الرقم السري</h2>\n    <p class=\"muted\" id=\"pinHint\">ادخل الرقم السري عشان تفتح البرنامج.</p>\n    <input id=\"pinInput\" type=\"password\" inputmode=\"numeric\" placeholder=\"••••\">\n    <button class=\"primary\" id=\"pinBtn\">فتح البرنامج</button>\n    <p class=\"muted center\" id=\"pinErr\"></p>\n  </div>\n</div>\n\n<main id=\"app\" class=\"hidden\">\n  <nav class=\"tabs\">\n    <button data-tab=\"home\" class=\"active\">الرئيسية</button>\n    <button data-tab=\"tx\">المصاريف</button>\n    <button data-tab=\"bills\">الفواتير</button>\n    <button data-tab=\"reports\">التقارير</button>\n  </nav>\n\n  <section id=\"tab-home\">\n    <div id=\"homeAlerts\"></div>\n    <div class=\"card\">\n      <h2>الرصيد الحالي</h2>\n      <div class=\"big\" id=\"balTotal\">—</div>\n      <div class=\"row\">\n        <div class=\"stat\"><div class=\"v\" id=\"balBank\">—</div><div class=\"l\">🏦 بنك</div></div>\n        <div class=\"stat\"><div class=\"v\" id=\"balCash\">—</div><div class=\"l\">💵 كاش</div></div>\n      </div>\n      <div class=\"row\" style=\"margin-top:10px\">\n        <div class=\"stat\"><div class=\"v\" id=\"todayExp\">—</div><div class=\"l\">مصاريف النهاردة</div></div>\n        <div class=\"stat\"><div class=\"v\" id=\"monthExp\">—</div><div class=\"l\">مصاريف الشهر</div></div>\n        <div class=\"stat\"><div class=\"v\" id=\"owed\">—</div><div class=\"l\">فواتير مستحقة</div></div>\n      </div>\n    </div>\n    <div class=\"card\">\n      <h2>أقرب فاتورة</h2>\n      <div id=\"nextBill\" class=\"muted\">—</div>\n    </div>\n    <div class=\"card\">\n      <h2>آخر الحركات</h2>\n      <div id=\"recentList\"></div>\n    </div>\n  </section>\n\n  <section id=\"tab-tx\" class=\"hidden\">\n    <div class=\"card\">\n      <h2 id=\"txFormTitle\">تسجيل حركة جديدة</h2>\n      <label>النوع</label>\n      <select id=\"txType\">\n        <option value=\"expense\">مصروف</option>\n        <option value=\"income\">دخل</option>\n        <option value=\"transfer\">تحويل بنك ↔ كاش</option>\n      </select>\n      <label>المبلغ (جنيه)</label>\n      <input id=\"txAmount\" type=\"number\" step=\"0.01\" min=\"0\" placeholder=\"0.00\">\n      <label id=\"txAccountLabel\">من حساب</label>\n      <select id=\"txAccount\">\n        <option value=\"bank\">🏦 بنك</option>\n        <option value=\"cash\">💵 كاش</option>\n      </select>\n      <label>البند</label>\n      <select id=\"txCategory\">\n        <option>أكل وشرب</option><option>مواصلات</option><option>فواتير</option>\n        <option>بيت</option><option>صحة</option><option>شغل</option>\n        <option>تحويل</option><option>أخرى</option>\n      </select>\n      <label>ملاحظة</label>\n      <input id=\"txNote\" type=\"text\" placeholder=\"اكتب ملاحظة (اختياري)\">\n      <label>التاريخ</label>\n      <input id=\"txDate\" type=\"date\">\n      <button class=\"primary\" id=\"txSave\">سجّل</button>\n      <button class=\"ghost hidden\" id=\"txCancel\" style=\"width:100%;margin-top:8px\">إلغاء التعديل</button>\n    </div>\n    <div class=\"card\">\n      <h2>حركات الشهر</h2>\n      <input id=\"txMonth\" type=\"month\">\n      <div id=\"txList\" style=\"margin-top:8px\"></div>\n    </div>\n  </section>\n\n  <section id=\"tab-bills\" class=\"hidden\">\n    <div class=\"card\">\n      <h2>استعلام الفواتير</h2>\n      <p class=\"muted\">البرنامج بيستعلم تلقائيًا من مواقع الشركات الرسمية أيام 3 و15 من كل شهر. لو عايز استعلام دلوقتي دوس الزر، وهيتنفذ في أقرب وقت.</p>\n      <button class=\"primary\" id=\"checkNow\">🔍 استعلم الآن</button>\n      <p class=\"muted center\" id=\"checkMsg\"></p>\n    </div>\n    <div class=\"card\">\n      <h2>الفواتير</h2>\n      <div id=\"billList\"></div>\n    </div>\n    <div class=\"card\">\n      <h2>إضافة فاتورة</h2>\n      <label>اسم الفاتورة</label>\n      <input id=\"billName\" type=\"text\" placeholder=\"مثال: كهرباء\">\n      <label>الشهر</label>\n      <input id=\"billMonth\" type=\"month\">\n      <label>المبلغ (جنيه) — سيبه فاضي لو لسه ما صدرتش</label>\n      <input id=\"billAmount\" type=\"number\" step=\"0.01\" min=\"0\">\n      <label>آخر ميعاد للدفع</label>\n      <input id=\"billDue\" type=\"date\">\n      <button class=\"primary\" id=\"billAdd\">أضف الفاتورة</button>\n    </div>\n  </section>\n\n  <section id=\"tab-reports\" class=\"hidden\">\n    <div class=\"card\">\n      <h2>☀️ تقرير النهاردة الصباحي</h2>\n      <pre class=\"report\" id=\"morningText\">—</pre>\n      <button class=\"ghost\" id=\"genReport\" style=\"width:100%\">ولّد تقرير النهاردة</button>\n    </div>\n    <div class=\"card\">\n      <h2>تقرير شهري</h2>\n      <input id=\"repMonth\" type=\"month\">\n      <div id=\"monthlyReport\" style=\"margin-top:8px\"></div>\n    </div>\n    <div class=\"card\">\n      <h2>تقارير صباحية سابقة</h2>\n      <div id=\"pastReports\"></div>\n    </div>\n  </section>\n</main>\n\n<script>\nconst $ = (id) => document.getElementById(id);\nlet PIN = sessionStorage.getItem(\"pin\") || \"\";\nlet editingTx = null;\n\nfunction fmt(p){ const v=(p||0)/100; return v.toLocaleString(\"en-US\",{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2}); }\nfunction todayStr(){ return new Intl.DateTimeFormat(\"en-CA\",{timeZone:\"Africa/Cairo\"}).format(new Date()); }\n\nasync function api(path, opts={}){\n  const r = await fetch(\"/api/\"+path, {\n    method: opts.method||\"GET\",\n    headers: {\"content-type\":\"application/json\",\"x-pin\":PIN},\n    body: opts.body?JSON.stringify(opts.body):undefined\n  });\n  const data = await r.json().catch(()=>({}));\n  if(!r.ok) throw new Error(data.error||\"حصلت مشكلة\");\n  return data;\n}\n\nasync function init(){\n  const st = await fetch(\"/api/setup-status\").then(r=>r.json()).catch(()=>({pinSet:false}));\n  if(!st.pinSet){\n    $(\"pinTitle\").textContent = \"اعمل رقم سري للبرنامج\";\n    $(\"pinHint\").textContent = \"اختار رقم سري من 4 لـ 8 أرقام، هتستخدمه كل مرة تفتح البرنامج. وبعد ما تعمله، قوله لمساعدك في الشات عشان يقدر يبعتلك التقرير الصباحي.\";\n    $(\"pinBtn\").textContent = \"حفظ الرقم السري وفتح البرنامج\";\n    $(\"pinScreen\").classList.remove(\"hidden\");\n    $(\"pinBtn\").onclick = async ()=>{\n      const pin = $(\"pinInput\").value.trim();\n      try{\n        const r = await fetch(\"/api/setup\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({pin})});\n        const d = await r.json();\n        if(!r.ok) throw new Error(d.error||\"مشكلة\");\n        PIN = pin; sessionStorage.setItem(\"pin\",pin);\n        openApp();\n      }catch(e){ $(\"pinErr\").textContent = e.message; }\n    };\n    return;\n  }\n  if(PIN){ try{ await api(\"overview\"); openApp(); return; }catch(e){ PIN=\"\"; } }\n  $(\"pinScreen\").classList.remove(\"hidden\");\n  $(\"pinBtn\").onclick = async ()=>{\n    PIN = $(\"pinInput\").value.trim();\n    try{ await api(\"overview\"); sessionStorage.setItem(\"pin\",PIN); openApp(); }\n    catch(e){ $(\"pinErr\").textContent = e.message; }\n  };\n}\n\nfunction openApp(){\n  $(\"pinScreen\").classList.add(\"hidden\");\n  $(\"app\").classList.remove(\"hidden\");\n  const t = todayStr();\n  $(\"txDate\").value = t;\n  $(\"txMonth\").value = t.slice(0,7);\n  $(\"billMonth\").value = t.slice(0,7);\n  $(\"repMonth\").value = t.slice(0,7);\n  loadHome(); loadTx(); loadBills(); loadReports();\n}\n\ndocument.querySelectorAll(\"nav.tabs button\").forEach(btn=>{\n  btn.onclick = ()=>{\n    document.querySelectorAll(\"nav.tabs button\").forEach(b=>b.classList.remove(\"active\"));\n    btn.classList.add(\"active\");\n    [\"home\",\"tx\",\"bills\",\"reports\"].forEach(t=>$(\"tab-\"+t).classList.toggle(\"hidden\", t!==btn.dataset.tab));\n  };\n});\n\nfunction txRow(t, withActions){\n  const cls = t.type===\"expense\"?\"exp\":t.type===\"income\"?\"inc\":\"trn\";\n  const sign = t.type===\"expense\"?\"−\":t.type===\"income\"?\"+\":\"⇄\";\n  const acc = t.type===\"transfer\" ? (t.account===\"bank\"?\"بنك ← كاش\":\"كاش ← بنك\") : (t.account===\"bank\"?\"بنك\":\"كاش\");\n  return `<div class=\"item\"><div>\n      <div>${t.category}${t.note?` <span class=\"meta\">— ${t.note}</span>`:\"\"}</div>\n      <div class=\"meta\">${t.date} · ${acc}</div>\n    </div>\n    <div style=\"text-align:left\">\n      <div class=\"amt ${cls}\">${sign} ${fmt(t.amount)}</div>\n      ${withActions?`<button class=\"ghost small\" onclick=\"editTx(${t.id})\">تعديل</button> <button class=\"ghost small\" onclick=\"delTx(${t.id})\">حذف</button>`:\"\"}\n    </div></div>`;\n}\n\nasync function loadHome(){\n  const o = await api(\"overview\");\n  $(\"balTotal\").textContent = fmt(o.balances.total)+\" جنيه\";\n  $(\"balBank\").textContent = fmt(o.balances.bank);\n  $(\"balCash\").textContent = fmt(o.balances.cash);\n  $(\"todayExp\").textContent = fmt(o.todayExpenses);\n  $(\"monthExp\").textContent = fmt(o.monthExpenses);\n  $(\"owed\").textContent = fmt(o.totalOwed);\n  const alerts = [];\n  for(const b of o.openBills){\n    if(b.urgency===\"overdue\") alerts.push(`<div class=\"alert bad\">⛔ فاتورة ${b.name} (${b.month}) متأخرة: ${fmt(b.amount)} جنيه — آخر ميعاد كان ${b.dueDate}</div>`);\n    else if(b.urgency===\"due_soon\") alerts.push(`<div class=\"alert\">⏰ فاتورة ${b.name} (${b.month}) قربت تستحق: ${fmt(b.amount)} جنيه — آخر ميعاد ${b.dueDate}</div>`);\n    else if(b.isNew) alerts.push(`<div class=\"alert\">⚠️ فاتورة جديدة: ${b.name} (${b.month}) ${fmt(b.amount)} جنيه</div>`);\n  }\n  $(\"homeAlerts\").innerHTML = alerts.join(\"\");\n  const next = o.openBills.find(b=>b.status===\"due\");\n  $(\"nextBill\").innerHTML = next\n    ? `${next.name} (${next.month}): <b>${fmt(next.amount)} جنيه</b>${next.dueDate?` — آخر ميعاد ${next.dueDate}`:\"\"}`\n    : \"مفيش فواتير مستحقة دلوقتي 🎉\";\n  $(\"recentList\").innerHTML = o.recent.length? o.recent.map(t=>txRow(t,false)).join(\"\") : `<p class=\"muted\">لسه مفيش حركات.</p>`;\n}\n\nlet allTx = [];\nasync function loadTx(){\n  const m = $(\"txMonth\").value;\n  const d = await api(\"transactions?month=\"+m);\n  allTx = d.transactions;\n  $(\"txList\").innerHTML = allTx.length? allTx.map(t=>txRow(t,true)).join(\"\") : `<p class=\"muted\">مفيش حركات في الشهر ده.</p>`;\n}\n$(\"txMonth\").onchange = loadTx;\n$(\"txType\").onchange = ()=>{ $(\"txAccountLabel\").textContent = $(\"txType\").value===\"transfer\" ? \"التحويل من\" : \"من حساب\"; };\n\n$(\"txSave\").onclick = async ()=>{\n  const body = {\n    type: $(\"txType\").value,\n    amount: Number($(\"txAmount\").value),\n    account: $(\"txAccount\").value,\n    category: $(\"txCategory\").value,\n    note: $(\"txNote\").value,\n    date: $(\"txDate\").value || todayStr()\n  };\n  if(!body.amount || body.amount<=0){ alert(\"اكتب مبلغ صح\"); return; }\n  try{\n    if(editingTx) await api(\"transactions/\"+editingTx,{method:\"PUT\",body});\n    else await api(\"transactions\",{method:\"POST\",body});\n    editingTx = null;\n    $(\"txFormTitle\").textContent = \"تسجيل حركة جديدة\";\n    $(\"txSave\").textContent = \"سجّل\";\n    $(\"txCancel\").classList.add(\"hidden\");\n    $(\"txAmount\").value=\"\"; $(\"txNote\").value=\"\";\n    loadTx(); loadHome(); loadReports();\n  }catch(e){ alert(e.message); }\n};\n$(\"txCancel\").onclick = ()=>{ editingTx=null; $(\"txFormTitle\").textContent=\"تسجيل حركة جديدة\"; $(\"txSave\").textContent=\"سجّل\"; $(\"txCancel\").classList.add(\"hidden\"); };\n\nwindow.editTx = (id)=>{\n  const t = allTx.find(x=>x.id===id); if(!t) return;\n  editingTx = id;\n  $(\"txType\").value=t.type; $(\"txAmount\").value=t.amount/100; $(\"txAccount\").value=t.account;\n  $(\"txCategory\").value=t.category; $(\"txNote\").value=t.note||\"\"; $(\"txDate\").value=t.date;\n  $(\"txFormTitle\").textContent=\"تعديل حركة\"; $(\"txSave\").textContent=\"حفظ التعديل\";\n  $(\"txCancel\").classList.remove(\"hidden\");\n  window.scrollTo({top:0,behavior:\"smooth\"});\n};\nwindow.delTx = async (id)=>{\n  if(!confirm(\"متأكد إنك عايز تحذف الحركة دي؟\")) return;\n  await api(\"transactions/\"+id,{method:\"DELETE\"});\n  loadTx(); loadHome(); loadReports();\n};\n\nfunction billBadge(b){\n  if(b.status===\"paid\") return `<span class=\"badge b-paid\">مدفوعة</span>`;\n  if(b.status===\"not_issued\") return `<span class=\"badge b-not\">لسه ما صدرتش</span>`;\n  if(b.urgency===\"overdue\") return `<span class=\"badge b-overdue\">متأخرة</span>`;\n  if(b.urgency===\"due_soon\") return `<span class=\"badge b-soon\">قربت تستحق</span>`;\n  return `<span class=\"badge b-due\">مستحقة</span>`;\n}\n\nasync function loadBills(){\n  const d = await api(\"bills\");\n  $(\"checkMsg\").textContent = d.checkRequested ? \"طلب الاستعلام اتسجل — هيتنفذ في أقرب وقت.\" : \"\";\n  $(\"billList\").innerHTML = d.bills.length? d.bills.map(b=>`\n    <div class=\"item\"><div>\n      <div>${b.name} <span class=\"meta\">(${b.month})</span> ${billBadge(b)} ${b.isNew?`<span class=\"badge b-new\">جديدة</span>`:\"\"}</div>\n      <div class=\"meta\">${b.amount!==null&&b.amount!==undefined?fmt(b.amount)+\" جنيه\":\"المبلغ لسه مش معروف\"}${b.dueDate?` · آخر ميعاد ${b.dueDate}`:\"\"}${b.paidDate?` · اتدفعت ${b.paidDate}`:\"\"}</div>\n      ${b.lastCheckedAt?`<div class=\"meta\">آخر استعلام: ${b.lastCheckedAt.slice(0,10)}${b.lastCheckNote?` — ${b.lastCheckNote}`:\"\"}</div>`:\"\"}\n      ${b.note?`<div class=\"meta\">${b.note}</div>`:\"\"}\n    </div>\n    <div style=\"text-align:left\">\n      ${b.status!==\"paid\"?`<button class=\"ghost small\" onclick=\"payBill(${b.id})\">علّمها مدفوعة</button>`:\"\"}\n      <button class=\"ghost small\" onclick=\"delBill(${b.id})\">حذف</button>\n    </div></div>`).join(\"\") : `<p class=\"muted\">مفيش فواتير متسجلة.</p>`;\n}\n\nwindow.payBill = async (id)=>{\n  const rec = confirm(\"تسجّل الدفع كمصروف من البنك كمان؟\\nموافق = أيوه، إلغاء = تعليم مدفوعة بس\");\n  await api(\"bills/\"+id+\"/paid\",{method:\"POST\",body:{recordExpense:rec,account:\"bank\"}});\n  loadBills(); loadHome(); loadReports();\n};\nwindow.delBill = async (id)=>{\n  if(!confirm(\"متأكد إنك عايز تحذف الفاتورة دي؟\")) return;\n  await api(\"bills/\"+id,{method:\"DELETE\"});\n  loadBills(); loadHome();\n};\n$(\"billAdd\").onclick = async ()=>{\n  const amt = $(\"billAmount\").value;\n  await api(\"bills\",{method:\"POST\",body:{\n    name:$(\"billName\").value||\"فاتورة\",\n    month:$(\"billMonth\").value,\n    amount: amt===\"\"?null:Number(amt),\n    status: amt===\"\"?\"not_issued\":\"due\",\n    dueDate:$(\"billDue\").value||null\n  }});\n  $(\"billName\").value=\"\"; $(\"billAmount\").value=\"\"; $(\"billDue\").value=\"\";\n  loadBills(); loadHome();\n};\n$(\"checkNow\").onclick = async ()=>{\n  await api(\"check-request\",{method:\"POST\",body:{}});\n  $(\"checkMsg\").textContent = \"طلب الاستعلام اتسجل — هيتنفذ في أقرب وقت وهيوصلك النتيجة.\";\n};\n\nasync function loadReports(){\n  const mr = await api(\"morning-report\");\n  $(\"morningText\").textContent = mr.text;\n  const m = $(\"repMonth\").value;\n  const rep = await api(\"reports/monthly?month=\"+m);\n  const cats = Object.entries(rep.byCategory).sort((a,b)=>b[1]-a[1]);\n  $(\"monthlyReport\").innerHTML = `\n    <div class=\"row\">\n      <div class=\"stat\"><div class=\"v\">${fmt(rep.expenses)}</div><div class=\"l\">مصاريف الشهر</div></div>\n      <div class=\"stat\"><div class=\"v\">${fmt(rep.income)}</div><div class=\"l\">دخل الشهر</div></div>\n      <div class=\"stat\"><div class=\"v\">${fmt(rep.income-rep.expenses)}</div><div class=\"l\">الصافي</div></div>\n    </div>\n    ${cats.length?`<table><tr><th>البند</th><th>المبلغ</th></tr>${cats.map(([c,v])=>`<tr><td>${c}</td><td>${fmt(v)} جنيه</td></tr>`).join(\"\")}</table>`:`<p class=\"muted\">مفيش مصاريف في الشهر ده.</p>`}`;\n  const past = await api(\"morning-reports\");\n  $(\"pastReports\").innerHTML = past.reports.length? past.reports.map(r=>`<pre class=\"report\">${r.text}</pre>`).join(\"\") : `<p class=\"muted\">لسه مفيش تقارير محفوظة.</p>`;\n}\n$(\"repMonth\").onchange = loadReports;\n$(\"genReport\").onclick = async ()=>{\n  const r = await api(\"morning-report/generate\",{method:\"POST\",body:{}});\n  $(\"morningText\").textContent = r.text;\n  loadReports();\n};\n\ninit();\n</script>\n</body>\n</html>\n";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env);
    return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};
