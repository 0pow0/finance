// 本月预算 — Scriptable 小组件
// 直接从 SimpleFIN Bridge 读所有信用卡的本月交易，显示：还剩多少、花了多少、每张卡各多少。
// 第一次在 Scriptable 里点运行：粘贴 SimpleFIN 的 Setup Token（或 Access URL）、填月预算。
// 这些只存在这台 iPhone 的钥匙串里，脚本里没有任何账号信息。

const K = { url: "bm_simplefin_access", skip: "bm_skip", budget: "bm_budget" };
const DAYS_BACK = 45;              // 只算本月，但多读几天，才认得出哪两个账户是同一张卡
const CACHE_MIN = 90;              // SimpleFIN 每个 token 一天约 24 次请求，90 分钟一次足够
const GREEN = new Color("#03642B"), WELL = new Color("#FFFFFF", 0.22), YELLOW = new Color("#EFDD71"), CORAL = new Color("#FF9E80"), WHITE = Color.white(), GRAY = new Color("#FFFFFF", 0.75);
const fm = FileManager.local(), CACHE = fm.joinPath(fm.documentsDirectory(), "bm_cache3.json");
const money = v => (v < 0 ? "-" : "") + "$" + Math.round(Math.abs(v)).toLocaleString("en-US");
const now = new Date(), monthStart = new Date(now.getFullYear(), now.getMonth(), 1), monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1), monthKey = now.getFullYear() * 12 + now.getMonth();
const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
const kget = k => Keychain.contains(k) ? Keychain.get(k) : null;

async function ask(title, message, placeholder, secure, value = "") {
  const a = new Alert(); a.title = title; a.message = message;
  secure ? a.addSecureTextField(placeholder, value) : a.addTextField(placeholder, value);
  a.addAction("好"); a.addCancelAction("取消");
  return (await a.presentAlert()) === -1 ? null : a.textFieldValue(0).trim();
}

async function fetchSF(start) {
  const m = (kget(K.url) || "").match(/^(https:\/\/)([^:\/]+):([^@]+)@(.+?)\/?$/);
  if (!m) throw new Error("还没设置 SimpleFIN");
  const r = new Request(m[1] + m[4] + "/accounts?pending=1&start-date=" + Math.floor(start.getTime() / 1000));
  r.headers = { Authorization: "Basic " + Data.fromString(decodeURIComponent(m[2]) + ":" + decodeURIComponent(m[3])).toBase64String() };
  r.timeoutInterval = 30;
  const j = await r.loadJSON();
  if (r.response.statusCode >= 400 || !j || !Array.isArray(j.accounts)) throw new Error("SimpleFIN 出错 " + r.response.statusCode);
  return j;
}

// Base64 解码（也接受 URL 安全写法和缺了 = 的写法）。不是 Base64 就返回 null
function b64decode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "", bits = 0, val = 0;
  for (const c of s) {
    const i = A.indexOf(c); if (i < 0) return null;
    val = (val << 6) | i; bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((val >> bits) & 255); val &= (1 << bits) - 1; }
  }
  return out;
}

async function setupAccess() {
  const v = await ask("SimpleFIN", "粘贴 Setup Token（在 bridge.simplefin.org 新建一个）或 Access URL。只存在这台 iPhone 的钥匙串里。", "Setup Token / Access URL", true);
  if (!v) return false;
  let access = v.replace(/\s+/g, "").replace(/^["'“”]+|["'“”]+$/g, "");
  if (!/^https:\/\//.test(access)) {        // Setup Token：换成 Access URL（每个 token 只能换一次）
    const claimUrl = b64decode(access);
    if (!claimUrl || !/^https:\/\//.test(claimUrl)) throw new Error("这不像 Setup Token：解码后不是网址。请重新复制完整的一串，不要带别的字");
    const claim = new Request(claimUrl); claim.method = "POST";
    access = (await claim.loadString()).trim();
    if (claim.response.statusCode >= 400 || !/^https:\/\//.test(access)) throw new Error("Setup Token 已经用过或失效（" + claim.response.statusCode + "），请在 SimpleFIN 新建一个");
  }
  Keychain.set(K.url, access);
  return true;
}

// 新卡会自动算进来。这里只记「不算」的卡，要和账本 Settings → Bank import 里的 Not imported 一致
async function chooseAccounts() {
  const data = await fetchSF(new Date(Date.now() - 3 * 86400000)), skip = [];
  for (const acc of data.accounts.filter(isCardAccount)) {
    const q = new Alert(); q.title = "算进预算吗？";
    q.message = [acc.org && acc.org.name, acc.name].filter(Boolean).join(" · ");
    q.addAction("算"); q.addCancelAction("不算");
    if ((await q.presentAlert()) === -1) skip.push(acc.id);
  }
  Keychain.set(K.skip, JSON.stringify(skip));
  if (fm.fileExists(CACHE)) fm.remove(CACHE);
}

// ==== 计算规则：和账本完全一样，改这里必须同时改账本（finance 仓库的 bankview.test.ts 会检查） ====
const PAYMENT = /payment|autopay|thank you|pymt|online transfer/i;  // 还卡款不算花销
const NOT_A_CARD = /checking|chk\b|ckg\b|savings|\bsav\b|money market|\bmma\b|brokerage|invest|retire|\bira\b|401|\bhsa\b|\bcd\b|certificate|deposit|mortgage|auto loan|student loan/i;
const BANKS = ["chase", "american express", "amex", "citi", "capital one", "discover", "wells fargo", "bank of america", "us bank", "barclays", "apple card"];
const cents = s => Math.round(parseFloat(s) * 100) || 0;            // 都用美分算，最后再除以 100
const day = t => new Date(t * 1000).setHours(0, 0, 0, 0);
const loginOf = acc => String((acc.org || {}).name ?? (acc.org || {}).domain ?? "");
const digitsOf = acc => ((acc.name || "").match(/(?:^|\D)(\d{4,5})\)?\s*$/) || [])[1];   // 卡号后几位
const boughtOn = t => day(+t.transacted_at || +t.posted), postedOn = t => day(+t.posted || +t.transacted_at);
const postedOf = acc => (acc.transactions || []).filter(t => !t.pending && cents(t.amount));
function isCardAccount(acc) { return (acc.currency || "USD") === "USD" && !NOT_A_CARD.test(acc.name || ""); }
function bankOf(acc) {
  const login = loginOf(acc).toLowerCase(), known = BANKS.find(b => login.includes(b));
  return known ? known.replace("amex", "american express") : login.replace(/\b(bank|n\.?a\.?|card services|financial|credit card)\b/g, "").trim().split(/\s+/)[0];
}
// xs 里有、ys 里没有的交易。购买日、入账日、金额都一样，就是同一笔；一样的两笔还是两笔
function missing(xs, ys) {
  const key = t => [boughtOn(t), postedOn(t), cents(t.amount)].join("|"), left = {};
  for (const y of ys) left[key(y)] = (left[key(y)] || 0) + 1;
  return xs.filter(x => !(left[key(x)]-- > 0));
}
// 两个账户其实是同一张卡：重新连接过，或者同一个登录连了两遍。只比两边都有交易的那段日子
function isSameCard(x, y) {
  if (bankOf(x) !== bankOf(y)) return false;
  const lists = [x, y].map(postedOf), days = lists.map(l => l.map(postedOn));
  const from = Math.max(...days.map(d => Math.min(...d))), to = Math.min(...days.map(d => Math.max(...d)));
  const most = Math.max(...days.map(d => d.filter(t => t >= from && t <= to).length)), same = lists[0].length - missing(...lists).length;
  const [name, other] = [x, y].map(acc => (acc.name || "").trim().toLowerCase()), number = !!digitsOf(x) && digitsOf(x) === digitsOf(y);
  const sameBalance = !!cents(x.balance) && cents(x.balance) === cents(y.balance);
  return (number && same >= most * 0.6) || (same >= 5 && same >= most * 0.9) || ((number || name === other) && same === most && same >= (sameBalance ? 1 : 3));
}
// 每张卡一组，数据最新的连接排最前
function cardsOf(accounts) {
  let cards = [];
  for (const acc of accounts) {
    const its = cards.filter(c => c.some(x => isSameCard(x, acc)));
    cards = [...cards.filter(c => !its.includes(c)), [...its.flat(), acc]];
  }
  const asOf = acc => +acc["balance-date"] || Date.now() / 1000;
  return cards.map(c => c.sort((a, b) => asOf(b) - asOf(a)));
}
// 一张卡的交易：以最新的连接为准，旧连接只补上它没有的已入账交易
function txnsOf([newest, ...older]) {
  return older.reduce((all, acc) => [...all, ...missing(postedOf(acc), all.filter(t => !t.pending))], newest.transactions || []);
}
function summarize(data, skip, monthStart, monthEnd) {
  const rows = []; let spent = 0, pending = 0, n = 0;
  for (const card of cardsOf(data.accounts.filter(acc => isCardAccount(acc) && !skip.includes(acc.id)))) {
    const row = { name: card[0].name, login: loginOf(card[0]), spent: 0, n: 0 };
    for (const t of txnsOf(card)) {
      const spend = -cents(t.amount), when = new Date((+t.transacted_at || +t.posted || Date.now() / 1000) * 1000);
      if (!spend || when < monthStart || when >= monthEnd) continue;
      if (spend < 0 && PAYMENT.test((t.description || "") + " " + (t.payee || ""))) continue;
      row.spent += spend; row.n++;   // 消费为正，退款为负
      if (t.pending) pending += spend;
    }
    spent += row.spent; n += row.n; if (row.n) rows.push(row);
  }
  // 两个人有同名的卡：前面加上两个银行登录名里不一样的字（多半是人名）
  const words = r => r.login.split(/\s+/), title = r => {
    const others = rows.filter(o => o !== r && o.name === r.name).flatMap(words);
    return [others.length ? words(r).filter(x => !others.includes(x)).join(" ") : "", r.name].filter(Boolean).join(" · ");
  };
  return { spent: spent / 100, pending: pending / 100, n, cards: rows.map(r => [title(r), r.spent / 100]).sort((a, b) => b[1] - a[1]), warn: (data.errors || []).length > 0 };
}
// ==== 计算规则结束 ====

async function getData() {
  const skip = JSON.parse(kget(K.skip) || "[]");
  let cache = fm.fileExists(CACHE) ? JSON.parse(fm.readString(CACHE)) : null;
  const fresh = cache && cache.month === monthKey && Date.now() - cache.at < CACHE_MIN * 60000;
  if (!fresh) {
    try { cache = { at: Date.now(), month: monthKey, ...summarize(await fetchSF(new Date(Date.now() - DAYS_BACK * 86400000)), skip, monthStart, monthEnd) }; fm.writeString(CACHE, JSON.stringify(cache)); }
    catch (e) { if (!cache || cache.month !== monthKey) throw e; cache.stale = true; }
  }
  return cache;
}

function bar(frac, w, h, color) {
  const d = new DrawContext(); d.size = new Size(w, h); d.opaque = false; d.respectScreenScale = true;
  const p = new Path(); p.addRoundedRect(new Rect(0, 0, w, h), h / 2, h / 2); d.addPath(p); d.setFillColor(WELL); d.fillPath();
  if (frac > 0) { const q = new Path(); q.addRoundedRect(new Rect(0, 0, Math.max(h, w * Math.min(frac, 1)), h), h / 2, h / 2); d.addPath(q); d.setFillColor(color); d.fillPath(); }
  return d.getImage();
}
// 圆体字：有就用，没有就退回系统字体
const font = (size, bold) => { const f = bold ? Font.boldRoundedSystemFont : Font.regularRoundedSystemFont; return typeof f === "function" ? f(size) : bold ? Font.boldSystemFont(size) : Font.systemFont(size); };
const txt = (stack, s, size, color = WHITE, bold = false) => { const t = stack.addText(s); t.font = font(size, bold); t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = 0.6; return t; };

function build(family, d, budget) {
  const left = budget - d.spent, over = budget > 0 && left < 0, frac = budget > 0 ? d.spent / budget : 0;
  const pace = budget > 0 && d.spent / now.getDate() * daysInMonth > budget, perDay = left > 0 ? left / (daysInMonth - now.getDate() + 1) : 0;
  const label = !budget ? "本月已花" : over ? "本月超支" : "本月还剩", value = !budget ? money(d.spent) : money(Math.abs(left));
  const w = new ListWidget(); w.refreshAfterDate = new Date(Date.now() + 30 * 60000);
  if (family === "accessoryInline") { w.addText(label + " " + value); return w; }
  if (family === "accessoryCircular") {
    const s = w.addStack(); s.layoutVertically(); s.centerAlignContent();
    const a = s.addText(over ? "超" : "剩"); a.font = Font.systemFont(11);
    const b = s.addText(value); b.font = Font.boldSystemFont(13); b.minimumScaleFactor = 0.5; return w;
  }
  if (family === "accessoryRectangular") {
    const a = w.addText(label); a.font = Font.semiboldSystemFont(14);
    const b = w.addText(value); b.font = Font.boldSystemFont(16);
    const c = w.addText(budget ? "已花 " + money(d.spent) + " / " + money(budget) : "已花 " + money(d.spent)); c.font = Font.systemFont(12); c.textOpacity = 0.7; return w;
  }
  w.backgroundColor = GREEN; w.setPadding(16, 16, 16, 16);
  const small = family === "small", medium = family === "medium", barW = small || medium ? 130 : 290;
  const row = w.addStack(); row.layoutHorizontally(); row.topAlignContent();
  const L = row.addStack(); L.layoutVertically();
  txt(L, label, 13, GRAY); txt(L, value, small ? 28 : 34, over ? CORAL : WHITE, true);
  L.addSpacer(8); L.addImage(bar(frac, barW, 10, over ? CORAL : pace ? YELLOW : WHITE)).imageSize = new Size(barW, 10);
  L.addSpacer(6); txt(L, budget ? "已花 " + money(d.spent) + " / " + money(budget) : "打开脚本填预算", 12, GRAY);
  if (d.pending && !small) txt(L, "其中未入账 " + money(d.pending), 12, GRAY);
  if (budget && !small) txt(L, (over ? "已经超支" : pace ? "照这速度会超" : "节奏正常") + (perDay && !medium ? " · 每天还能花 " + money(perDay) : ""), 12, over ? CORAL : YELLOW);
  const cards = d.cards.slice(0, medium ? 3 : small ? 0 : 8);
  if (cards.length) {
    let box;
    if (medium) { row.addSpacer(14); box = row.addStack(); } else { w.addSpacer(14); box = w.addStack(); }
    box.layoutVertically(); txt(box, "各张卡", 13, GRAY); box.addSpacer(4);
    for (const [name, v] of cards) { const r = box.addStack(); r.layoutHorizontally(); txt(r, name, 13, WHITE, true); r.addSpacer(); txt(r, money(v), 13); box.addSpacer(3); }
  }
  w.addSpacer();
  if (d.stale || d.warn || !small) {
    const f = txt(w, (d.stale ? "没连上，显示的是 " : d.warn ? "SimpleFIN 有提示，更新于 " : "更新于 ") + new Date(d.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }), 10, GRAY);
    f.textOpacity = 0.8;
  }
  return w;
}

function message(s) {
  const w = new ListWidget(); w.backgroundColor = GREEN; txt(w, "本月预算", 13, GRAY); w.addSpacer(6);
  const t = w.addText(s); t.font = font(14, false); t.textColor = WHITE; return w;
}

async function main() {
  const family = config.widgetFamily || "medium", param = parseFloat(args.widgetParameter);
  if (config.runsInApp) {
    const menu = new Alert(); menu.title = "本月预算";
    ["预览", "设置 SimpleFIN", "选哪些卡不算", "设置月预算"].forEach(x => menu.addAction(x)); menu.addCancelAction("关闭");
    const i = await menu.presentAlert();
    if (i === -1) return Script.complete();
    if (i === 1 || (i === 0 && !kget(K.url))) { if (await setupAccess() && fm.fileExists(CACHE)) fm.remove(CACHE); }
    if (i === 2) await chooseAccounts();
    if (i === 3 || (i === 0 && !kget(K.budget))) {
      const b = await ask("每月预算", "美元，例如 5000", "5000", false, kget(K.budget) || "");
      if (b !== null) Keychain.set(K.budget, String(parseFloat(b) || 0));
    }
  }
  const budget = param > 0 ? param : parseFloat(kget(K.budget)) || 0;
  let w;
  if (!kget(K.url)) w = message("在 Scriptable 里运行一次这个脚本来设置");
  else { try { w = build(family, await getData(), budget); } catch (e) { w = message("读不到数据：" + e.message); } }
  if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
  Script.complete();
}
await main();
