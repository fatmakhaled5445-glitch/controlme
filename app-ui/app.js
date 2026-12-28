(function () {
  "use strict";
  const $ = (s, r) => (r || document).querySelector(s), app = $("#app"), layer = $("#layer");
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const { native, add, patch, del, iso, today, ago, t } = CM;
  const LOCK_URL = "controlme-dashboard.vercel.app/lock", SITE = "controlme-dashboard.vercel.app/download";

  // ---- small helpers ------------------------------------------------------------
  const P = { down: '<path d="M6 9l6 6 6-6"/>',
    home: '<path d="M4 11l8-7 8 7v9H4z"/>', alarm: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M4 5l3-2.5M20 5l-3-2.500"/>',
    gym: '<path d="M7 7v10M17 7v10M4 9.500v5M20 9.500v5M7 12h10"/>', food: '<path d="M7 3v7a2.500 2.500 0 0 1-5 0V3M4.500 12.500V21M18 3c-2.500 1.500-3.500 4-3.500 7.500H18V3zM18 10.500V21"/>',
    usage: '<path d="M5 20v-7M12 20V5M19 20v-10"/>', lock: '<rect x="5" y="11" width="14" height="9.500" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    back: '<path d="M9 5l7 7-7 7"/>', chk: '<path d="M5 12.500l4.500 4.500L19 7.500"/>', dots: '<path d="M12 5.500v.01M12 12v.01M12 18.500v.01"/>',
    list: '<path d="M4 7l1.500 1.500L8.500 5.500M4 16l1.500 1.500 3-3M12 7h8M12 16h8"/>',
    phone: '<rect x="6" y="2.500" width="12" height="19" rx="3"/><path d="M11 18.500h2"/>', pc: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19.500h20"/>',
    devs: '<rect x="2" y="5" width="13" height="10" rx="2"/><rect x="16" y="8" width="6" height="12" rx="1.500"/><path d="M5 19h7"/>',
    gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.200"/><circle cx="9" cy="17" r="2.200"/>',
  };
  const ic = (n, s, w) => `<svg width="${s || 24}" height="${s || 24}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${n === "dots" ? 3 : w || 1.9}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
  const DAYS = [[6, "س", "السبت"], [7, "ح", "الأحد"], [1, "ن", "الاتنين"], [2, "ث", "التلات"], [3, "ر", "الأربع"], [4, "خ", "الخميس"], [5, "ج", "الجمعة"]]; // ISO
  const isoDow = (d) => (d.getDay() + 6) % 7 + 1, js = (isoD) => isoD % 7;
  const at = (day) => new Date(day + "T12:00:00");
  const nice = (d) => d.toLocaleDateString("ar-EG-u-nu-latn", { weekday: "long", day: "numeric", month: "long" });
  const clock = (h, m) => `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "ص" : "م"}`;
  const hm = (s) => { const [h, m] = String(s).split(":").map(Number); return clock(h, m); };
  const dur = (s) => { s = Math.round(s); if (s < 60) return "0د"; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + "س" : "") + (h && m ? " " : "") + (m ? m + "د" : ""); };
  const many = (n, one, two, few, lots) => n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${lots || one}`;
  function when(ts) {
    const d = new Date(ts), days = Math.round((at(iso(d)) - at(today())) / 864e5);
    const c = clock(d.getHours(), d.getMinutes());
    return (days === 0 ? "النهارده" : days === 1 ? "بكرة" : days === -1 ? "امبارح" : d.toLocaleDateString("ar-EG-u-nu-latn", { weekday: "long", ...(Math.abs(days) > 6 ? { day: "numeric", month: "long" } : {}) })) + " " + c;
  }

  // ---- state ----------------------------------------------------------------------
  let info = { platform: "web", version: "" }, st = { linked: false, perms: [], locks: [] }, mine = [], page = "home", stack = [], ui = {}, icons = {}, ring = null, updateTo = "";
  const isPc = () => info.platform === "windows";
  const go = (p, keepStack) => { if (!keepStack) { if (["home", "alarm", "gym", "food", "usage"].includes(p)) stack = p === "home" ? [] : ["home"]; else stack.push(page); } if ((page === "train") !== (p === "train")) native("keepOn", { on: p === "train" }); page = p; ui = {}; closeSheet(); render(); const m = $("main"); if (m) m.scrollTop = 0; refreshNative(); if (p === "usage") loadLog(); };
  const back = () => { go(stack.pop() || "home", true); };
  let toastTimer;
  function toast(text, action, fn) {
    clearTimeout(toastTimer); let e = $(".toast"); if (e) e.remove();
    e = document.createElement("div"); e.className = "toast"; e.setAttribute("role", "status"); e.textContent = text;
    if (action) { const b = document.createElement("button"); b.textContent = action; b.onclick = () => { e.remove(); fn(); }; e.append(b); }
    document.body.append(e); toastTimer = setTimeout(() => e.remove(), action ? 6000 : 3200);
  }

  // ---- pages ------------------------------------------------------------------------
  const head = (title, sub, right) => `<div class="head"><div class="row" style="min-width:0">${stack.length && !["home", "alarm", "gym", "food", "usage"].includes(page) ? `<button class="sq ${["week", "train", "progress", "shop"].includes(page) ? "" : "narrow"}" data-do="back" aria-label="رجوع">${ic("back")}</button>` : ""}<div class="col"><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div></div>${right || ""}</div>`;
  const plus = (act, label) => `<button class="sq teal" data-do="${act}" aria-label="${label}">${ic("plus", 24, 2.2)}</button>`;
  const need = () => (st.perms || []).filter((p) => !p.ok && !p.optional);

  // -- tasks --
  const DOW = (n) => DAYS.find((d) => js(d[0]) === n)[2];
  const dueName = (d) => d === today() ? "النهارده" : d === ago(-1) ? "بكرة" : d === ago(1) ? "امبارح" : Math.abs(at(d) - at(today())) < 6.5 * 864e5 ? DOW(at(d).getDay()) : at(d).toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long" });
  const mm = (m) => clock(Math.floor(m / 60), m % 60);
  const repName = (r) => r === "day" ? "كل يوم" : r ? "كل " + DOW(+r.slice(2)) : "";
  const isLate = (x) => !!x.due && (x.due < today() || (x.due === today() && x.remind_min != null && x.remind_min < new Date().getHours() * 60 + new Date().getMinutes()));
  // Pinned first, then what has an hour today, then the rest as it was written.
  const byTask = (a, b) => (a.sort || 0) - (b.sort || 0) || (a.due && a.due < today() ? 0 : 1) - (b.due && b.due < today() ? 0 : 1) || (a.remind_min == null ? 1441 : a.remind_min) - (b.remind_min == null ? 1441 : b.remind_min) || (a.created_at < b.created_at ? -1 : 1);
  const forDay = (x) => !x.due || x.due <= today();
  function taskRow(x, noDay) {
    const meta = x.done ? "" : [x.due && !noDay && x.due !== today() ? `<span class="${x.due < today() ? "late" : ""}">${x.due < today() ? "من " : ""}${dueName(x.due)}</span>` : "", x.remind_min != null ? `<span class="${x.due === today() && isLate(x) ? "late" : ""}">${mm(x.remind_min)}</span>` : "", x.repeat ? `<span>${repName(x.repeat)}</span>` : ""].join("");
    return `<div class="task ${x.done ? "done" : ""}"><button class="row grow" style="min-height:50px" role="checkbox" aria-checked="${!!x.done}" data-do="task" data-id="${x.id}"><span class="box ${x.done ? "on" : ""}">${ic("chk", 16, 3.2)}</span><span class="col grow"><span class="t">${esc(x.title)}</span>${meta ? `<span class="meta">${meta}</span>` : ""}</span></button><button class="more" data-do="taskEdit" data-id="${x.id}" aria-label="تعديل ${esc(x.title)}">${ic("dots", 20)}</button></div>`;
  }
  function tasks() {
    const open = t("tasks").filter((x) => !x.done), tm = ago(-1), done = doneToday(), late = open.filter((x) => x.due && x.due < today()).sort(byTask);
    const box = (title, l, extra, noDay) => l.length ? `<section class="card" style="padding-bottom:8px"><div class="between" style="padding-bottom:4px"><h2>${title}</h2>${extra || ""}</div>${l.map((x) => taskRow(x, noDay)).join("")}</section>` : "";
    return `<div class="wrap">${head("المهام", open.length ? "باقي " + open.length : "", plus("taskNew", "مهمة جديدة"))}
      ${box("متأخر", late, `<button class="link" data-do="lateToday">هاتهم للنهارده</button>`)}
      ${box("النهارده", open.filter((x) => !x.due || x.due === today()).sort(byTask))}
      ${box("بكرة", open.filter((x) => x.due === tm).sort(byTask), "", 1)}
      ${box("بعدين", open.filter((x) => x.due > tm).sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : byTask(a, b)))}
      ${box("خلصت النهارده", done)}
      ${open.length || done.length ? "" : `<div class="card empty">اكتبها زي ما بتقولها:<br>«بكرة الساعة 5 أكلم أحمد»</div>`}</div>`;
  }
  // Everything starts empty. Four taps and the week has a shape.
  function startCard() {
    if (CM.lsGet("mh:start") === "off" || !CM.x.at) return "";
    const l = [["planNew", "تمرين جاهز", t("fit_workout_exercises").length], ["foodFill", "أكل الأسبوع", t("fit_meals").length], ["alarmNew", "منبّه الصبح", t("alarms").length], ["goal", "هدف للشاشة", !!goal()]], left = l.filter((x) => !x[2]);
    if (left.length < 2) return "";
    return `<section class="card fire stack wide"><div class="between"><h2>ابدأ في دقيقة</h2><button class="link" style="color:#fff" data-do="startOff">مش دلوقتي</button></div><div class="g2">${l.map(([a, n, ok]) => `<button class="btn white" data-do="${a}" ${ok ? "disabled" : ""}>${ok ? ic("chk", 18, 3) : ""}${n}</button>`).join("")}</div></section>`;
  }
  function tasksCard() {
    const list = t("tasks").filter((x) => x.done ? x.done_at && iso(new Date(x.done_at)) === today() : forDay(x)).sort((a, b) => a.done - b.done || byTask(a, b)), more = t("tasks").filter((x) => !x.done && !forDay(x)).length;
    const left = list.filter((x) => !x.done).length;
    return `<section class="card" style="padding-bottom:8px"><div class="between" style="padding-bottom:6px"><h2>مهام النهارده</h2><span class="sub">${left ? "باقي " + left : list.length ? "خلصت كله" : ""}</span></div>
      ${list.map((x) => taskRow(x)).join("")}
      <div class="between"><button class="link row" data-do="taskNew" style="min-height:50px">${ic("plus", 26, 2.2)}ضيف مهمة</button><button class="link" data-do="go" data-to="tasks">${more ? `الجاي (${more})` : "كل المهام"}</button></div></section>`;
  }
  function home() {
    const h = new Date().getHours(), n = nextAlarm(), g = gym(today()), f = foods(today()), u = usageOf(0, "all");
    const pc = need();
    return `<div class="wrap home">${head(h < 12 ? "صباح الخير" : "مساء الخير", nice(new Date()), `<div class="row"><button class="sq" data-do="go" data-to="devices" aria-label="أجهزتي">${ic("devs")}</button><button class="sq" data-do="go" data-to="settings" aria-label="الإعدادات">${ic("gear")}</button></div>`)}
      ${updateCard()}
      ${quietDevs().map((d) => `<button class="card tight between warn wide" data-do="go" data-to="devices"><span class="col"><b>«${esc(d.name)}» ما بعتش أرقام من يومين</b><span class="sub">افتح محاميحو عليه</span></span></button>`).join("")}
      ${eveningNow() ? `<button class="card fire between wide" data-do="go" data-to="evening"><span class="col"><b style="font-size:18px">يومك خلص</b><span class="sub">شوف عملت إيه ورتّب بكرة</span></span>${ic("chk", 26, 2.4)}</button>` : ""}
      ${pc.length ? `<button class="card tight between warn wide" data-do="go" data-to="settings"><span class="col"><b>${pc.some((x) => x.key === "usage") ? "حساب الاستخدام واقف" : "التطبيق محتاج إذن"}</b><span class="sub">ناقص ${pc.map((x) => esc(x.title)).join("، ")}</span></span><span class="link row">كمّل</span></button>` : ""}
      ${startCard()}
      ${tasksCard()}
      <div class="stack"><button class="card fire row" data-do="noteNew" data-mic="1" style="padding:16px 18px"><span class="sq" style="border-radius:50%;background:#fff;color:#4B3BD0">${ic("mic", 24, 2)}</span><span class="col"><b style="font-size:17px">قول فكرة</b><span class="sub">اتكلم وهي بتتكتب لوحدها</span></span></button>
      <button class="card tight between" data-do="go" data-to="alarm"><span class="col"><span class="small">المنبّه الجاي</span><b style="font-size:20px">${n ? when(n.at) : "مفيش منبّه"}</b></span><span class="sub" style="color:var(--pinkink);font-weight:600">${n ? MISSION[n.a.mission][0] : "اضبط واحد"}</span></button>
      <div class="g3"><button class="mini" data-do="go" data-to="gym"><span class="small">التمرين</span><b>${esc(g.title || (g.list.length ? "النهارده" : "راحة"))}</b><span class="small">${g.list.length ? `${g.full} من ${g.list.length}` : "مفيش تمرين"}</span></button>
      <button class="mini" data-do="go" data-to="food"><span class="small">الأكل</span><b>${many(f.list.filter((x) => x.log).length, "وجبة", "وجبتين", "وجبات") .replace(/^0 .*/, "لسه")}</b><span class="small">${f.list.length ? "من " + f.list.length : "ضيف أكلك"}</span></button>
      <button class="mini" data-do="go" data-to="usage"><span class="small">الشاشة</span><b>${dur(u.total)}</b><span class="small">${goal() ? (goal().minutes * 60 > u.total ? "فاضل " + dur(goal().minutes * 60 - u.total) : "عديت الهدف") : "كل أجهزتك"}</span></button></div>
      <button class="card tight between" data-do="go" data-to="notes"><b>النوت</b><span class="sub">${t("notes").length || ""}</span></button></div></div>`;
  }

  // -- the end of the day --
  const pref = () => ({ evening_on: true, evening_min: 1320, goal_on: true, water_on: false, water_cups: 8, rest_sec: 60, ...[...t("user_prefs")].sort((a, b) => a.created_at < b.created_at ? 1 : -1)[0] });
  const setPref = (c) => { const p = pref(); if (p.id) patch("user_prefs", p.id, c); else { const { id, created_at, ...all } = p; add("user_prefs", { ...all, ...c }); } };
  const eveningNow = () => { const p = pref(), d = new Date(), m = d.getHours() * 60 + d.getMinutes(); return p.evening_on && m >= p.evening_min && CM.lsGet("mh:evening") !== today(); };
  const quietDevs = () => (CM.x.devices || []).filter((d) => d.id !== st.device_id && d.last_seen_at && Date.now() - Date.parse(d.last_seen_at) > 1728e5 && Date.now() - Date.parse(d.last_seen_at) < 12096e5);
  const openTasks = (tomorrow) => t("tasks").filter((x) => !x.done && (!x.due || x.due <= (tomorrow ? ago(-1) : today()))).sort(byTask);
  const doneToday = () => t("tasks").filter((x) => x.done && x.done_at && iso(new Date(x.done_at)) === today());
  function evening() {
    const left = openTasks(1), done = doneToday(), g = goal(), u = usageOf(0, "all"), n = nextAlarm(), gy = gym(today()), f = foods(today()).list.filter((x) => x.log).length, first = left[0] && (left[0].sort || 0) < 0 ? left[0].id : "";
    return `<div class="wrap">${head("يومك خلص", nice(new Date()))}
      <section class="card stack"><h2>${done.length ? `خلصت ${many(done.length, "مهمة", "مهمتين", "مهام", "مهمة")}` : "النهارده"}</h2>${done.map((x) => `<div class="row">${`<span class="box on">${ic("chk", 16, 3.2)}</span>`}<span style="overflow-wrap:anywhere">${esc(x.title)}</span></div>`).join("")}
        <div class="kpis"><div><b>${dur(u.total)}</b><span class="small">${g ? (u.total <= g.minutes * 60 ? "شاشة، جوه الهدف" : "شاشة، عديت الهدف") : "شاشة"}</span></div>${gy.list.length ? `<div><b>${gy.full} من ${gy.list.length}</b><span class="small">تمرين</span></div>` : ""}${f ? `<div><b>${f}</b><span class="small">${f === 1 ? "وجبة" : "وجبات"}</span></div>` : ""}</div></section>
      ${left.length ? `<section class="card stack"><div class="col"><h2>هيستناك بكرة</h2><span class="sub">دوس على أهم حاجة تبقى أول حاجة</span></div>${left.map((x) => `<div class="task"><button class="row grow" style="min-height:50px" role="radio" aria-checked="${x.id === first}" data-do="firstTask" data-id="${x.id}"><span class="box round ${x.id === first ? "on" : ""}" style="width:26px;height:26px">${ic("chk", 14, 3.2)}</span><span class="t">${esc(x.title)}</span>${x.remind_min != null ? `<span class="sub">${mm(x.remind_min)}</span>` : ""}${x.id === first ? '<span class="sub">أول حاجة</span>' : ""}</button><button class="more" data-do="taskEdit" data-id="${x.id}" aria-label="تعديل ${esc(x.title)}">${ic("dots", 20)}</button></div>`).join("")}<button class="link row" data-do="taskNew" data-due="1">${ic("plus", 26, 2.2)}ضيف مهمة لبكرة</button></section>` : `<section class="card stack"><h2>بكرة فاضي</h2><button class="link row" data-do="taskNew" data-due="1">${ic("plus", 26, 2.2)}ضيف مهمة لبكرة</button></section>`}
      <button class="card tight between ${n ? "" : "warn"}" data-do="go" data-to="alarm"><span class="col"><span class="small">المنبّه</span><b style="font-size:20px">${n ? when(n.at) : "مفيش منبّه"}</b></span><span class="link row">${n ? "غيّره" : "اضبط واحد"}</span></button>
      <button class="btn" data-do="dayDone">تمام، تصبح على خير</button></div>`;
  }

  // -- one-tap update --
  let upd = null; // {pct} | {text}
  function updateCard() {
    if (!updateTo) return "";
    const can = CM.hasNative && updateFile;
    return `<section class="card tight stack wide" style="gap:8px"><div class="between"><span class="col"><b>فيه نسخة أحدث: ${esc(updateTo)}</b>${upd && upd.text ? `<span class="sub" role="status">${upd.text}</span>` : ""}</span>${upd && upd.pct != null ? `<b role="status">${upd.pct}%</b>` : can ? `<button class="pill on" data-do="update">حدّث</button>` : `<button class="link" data-do="updateSite">نزّلها</button>`}</div>${upd && upd.pct != null ? `<div class="bar"><i style="width:${upd.pct}%"></i></div>` : upd && upd.site ? `<button class="link" data-do="updateSite">نزّلها من الموقع</button>` : ""}</section>`;
  }

  // -- notes --
  function notes() {
    const list = [...t("notes")].sort((a, b) => (b.pinned - a.pinned) || (a.updated_at < b.updated_at ? 1 : -1));
    return `<div class="wrap">${head("نوت", "اتكلم أو اكتب", plus("noteNew", "نوت جديدة"))}
      <button class="card fire stack" data-do="noteNew" data-mic="1" style="align-items:center;padding:24px"><span class="mic">${ic("mic", 38, 2)}</span><span style="font-weight:600">دوس واتكلم</span></button>
      <button class="btn soft" data-do="noteNew">اكتب بالكيبورد</button>
      ${list.length > 4 ? `<input class="in" type="search" data-find placeholder="دوّر في النوت" aria-label="دوّر في النوت" value="${esc(ui.q || "")}">` : ""}
      ${list.map((n) => `<button class="card" data-do="noteEdit" data-id="${n.id}" data-text="${esc((n.title + " " + n.body).toLowerCase())}" ${ui.q && !(n.title + " " + n.body).toLowerCase().includes(ui.q.toLowerCase()) ? "hidden" : ""}><div class="between"><h2 style="font-size:17px">${esc(n.title || String(n.body).split("\n")[0].slice(0, 40) || "نوت")}</h2><span class="small" style="flex:none">${n.pinned ? "مثبتة" : when(n.updated_at || n.created_at).replace(/ \d.*/, "")}</span></div>${n.title || String(n.body).length > 40 ? `<p style="margin-top:4px;color:var(--ink2);line-height:1.8;overflow-wrap:anywhere;white-space:pre-line">${esc(String(n.body).slice(0, 220))}</p>` : ""}</button>`).join("") || '<div class="empty">أول نوت هتظهر هنا</div>'}</div>`;
  }

  // -- alarms --
  const MISSION = { math: ["حل 3 مسائل", "يحل مسائل", "3 مسائل حساب"], photo: ["صوّر حاجة", "يصوّر حاجة", "زي حوض الحمام"], shake: ["هز الموبايل", "يهز الموبايل", "30 مرة"], type: ["اكتب جملة", "يكتب جملة", "من غير غلط"], none: ["من غير مهمة", "من غير مهمة", "زرار وبس"] };
  function nextRing(a, from) {
    const now = new Date(from || Date.now());
    for (let i = 0; i < 8; i++) {
      const d = new Date(now); d.setDate(d.getDate() + i); d.setHours(a.hour, a.minute, 0, 0);
      if (d > now && (!a.days.length || a.days.includes(isoDow(d)))) return d.getTime();
    }
    return null;
  }
  const nextAlarm = () => t("alarms").filter((a) => a.enabled && (a.on_phone || a.on_pc)).map((a) => ({ a, at: nextRing(a) })).filter((x) => x.at).sort((x, y) => x.at - y.at)[0];
  const daysText = (d) => !d.length ? "مرة واحدة" : d.length === 7 ? "كل يوم" : DAYS.filter((x) => d.includes(x[0])).map((x) => x[2]).join("، ");
  function alarm() {
    const n = nextAlarm(); let sub = "مفيش منبّه شغال";
    if (n) { const m = Math.max(1, Math.round((n.at - Date.now()) / 6e4)); sub = "الجاي بعد " + (m < 60 ? many(m, "دقيقة", "دقيقتين", "دقايق", "دقيقة") : m < 1440 ? many(Math.floor(m / 60), "ساعة", "ساعتين", "ساعات", "ساعة") : many(Math.floor(m / 1440), "يوم", "يومين", "أيام", "يوم")); }
    const list = [...t("alarms")].sort((a, b) => a.hour * 60 + a.minute - b.hour * 60 - b.minute);
    const p = (st.perms || []).find((x) => x.key === "alarm" && !x.ok);
    return `<div class="wrap">${head("المنبّه", sub, plus("alarmNew", "منبّه جديد"))}
      ${p ? `<button class="card tight between warn" data-do="perm" data-key="alarm"><span class="col"><b>المنبّه محتاج إذن</b><span class="sub">من غيره ممكن ميرنش في ميعاده</span></span><span class="link row">افتحه</span></button>` : ""}
      ${list.map((a) => `<div class="card between"><button class="col grow" data-do="alarmEdit" data-id="${a.id}"><span style="font-size:36px;font-weight:700;line-height:1.25">${clock(a.hour, a.minute).replace(/ (.)$/, ' <span style="font-size:18px;font-weight:500">$1</span>')}</span><span class="sub">${a.label ? esc(a.label) + "، " : ""}${daysText(a.days)}${a.on_pc ? (a.on_phone ? "، الموبايل واللابتوب" : "، اللابتوب") : ""}</span><span style="font-size:14px;font-weight:600;color:var(--pinkink)">${MISSION[a.mission][0]}</span></button><button class="sw" role="switch" aria-checked="${!!a.enabled}" aria-label="منبه ${clock(a.hour, a.minute)}" data-do="alarmToggle" data-id="${a.id}"><span></span></button></div>`).join("") || `<div class="card empty">اضبط أول منبّه. مش هيقف غير لما تحل مسألة أو تصوّر حاجة.</div>`}
      ${list.length ? `<button class="btn soft" data-do="alarmTest">جرّب المنبّه دلوقتي</button>` : `<button class="btn" data-do="alarmNew">اضبط منبّه</button>`}</div>`;
  }
  // Native only needs what rings here; pending = the server has not seen it yet.
  function pushAlarms() { native("alarms.set", { alarms: t("alarms").filter((a) => isPc() ? a.on_pc : a.on_phone), pending: CM.pending > 0 }); }

  // -- workouts --
  const plan = () => t("fit_workout_plans")[0];
  function gym(day) {
    const wd = at(day).getDay(), p = plan(), d = p && t("fit_workout_days").find((x) => x.plan_id === p.id && x.weekday === wd);
    const s = t("fit_workout_sessions").find((x) => x.day === day), sets = s ? t("fit_session_sets").filter((x) => x.session_id === s.id && x.done) : [];
    const list = d ? t("fit_workout_exercises").filter((x) => x.workout_day_id === d.id).map((e) => ({ e, n: sets.filter((x) => x.exercise_name === e.name_cache).length, of: e.sets || 1 })) : [];
    return { d, s, sets, list, title: d && d.title, full: list.filter((x) => x.n >= x.of).length };
  }
  const exSub = (e) => [e.weight ? `وزن ${+e.weight} كجم` : "", e.duration_sec ? `${e.duration_sec} ثانية` : "", e.reps ? many(e.reps, "عدّة", "عدّتين", "عدّات", "عدّة") : ""].filter(Boolean).join("، ") || many(e.sets || 1, "مجموعة", "مجموعتين", "مجموعات", "مجموعة");
  function weekDays() { const back = isoDow(new Date()) === 6 ? 0 : isoDow(new Date()) === 7 ? 1 : isoDow(new Date()) + 1; return DAYS.map((d, i) => { const x = new Date(); x.setHours(12); x.setDate(x.getDate() - back + i); return { iso: iso(x), n: d[1], full: d[2] }; }); }
  function gymPage() {
    const day = ui.day || today(), g = gym(day), isToday = day === today();
    const any = t("fit_workout_exercises").length, month = t("fit_workout_sessions").filter((x) => x.finished_at && x.day.slice(0, 7) === today().slice(0, 7)).length, over = g.s && g.s.finished_at;
    if (!any) return `<div class="wrap">${head("التمرين", "", plus("exNew", "تمرين جديد"))}<section class="card fire stack"><div class="col" style="gap:4px"><h2>خطة جاهزة</h2><span class="sub">اختار هتتمرن فين وأنهي أيام، والباقي علينا</span></div><button class="btn white" data-do="planNew">اعمل خطتي</button></section><button class="btn soft" data-do="exNew">أكتب تماريني بنفسي</button></div>`;
    return `<div class="wrap">${head("التمرين", (isToday ? "النهارده" : at(day).toLocaleDateString("ar-EG", { weekday: "long" })) + (g.title ? ": " + esc(g.title) : ""), plus("exNew", "تمرين جديد"))}
      <div class="card days">${weekDays().map((d) => { const x = gym(d.iso); return `<button class="wd ${x.list.length ? "plan" : ""} ${x.sets.length ? "ok" : ""} ${d.iso === day ? "sel" : ""}" data-do="gymDay" data-day="${d.iso}" aria-label="${d.full}${x.sets.length ? "، اتمرنت" : ""}"><span class="small">${d.n}</span><i>${ic("chk", 16, 3)}</i></button>`; }).join("")}</div>
      ${isToday && g.list.length && !over ? `<button class="btn" data-do="train">${g.sets.length ? "كمّل التمرين" : "ابدأ التمرين"}</button>` : ""}
      ${g.list.map(({ e, n, of }) => `<div class="card tight between"><button class="col grow" data-do="exEdit" data-id="${e.id}" style="min-height:48px;justify-content:center"><b style="font-size:17px">${esc(e.name_cache)}</b><span class="sub">${exSub(e)}</span></button><button class="count ${n >= of ? "full" : ""}" data-do="set" data-id="${e.id}" ${isToday ? "" : "disabled"} aria-label="${esc(e.name_cache)} ${n} من ${of}"><span dir="ltr">${n} / ${of}</span></button></div>`).join("") || `<div class="card empty">مفيش تمارين في اليوم ده</div>`}
      ${g.list.length && isToday && (over || g.sets.length) ? `<button class="btn ${over ? "" : "soft"}" data-do="gymDone" ${over ? "disabled" : ""}>${over ? "تمام، خلصت تمرين النهارده" : "خلصت التمرين"}</button>` : ""}
      <button class="card tight between" data-do="go" data-to="progress"><span class="col"><b>تقدمك</b><span class="sub">${month ? `اتمرنت ${many(month, "مرة", "مرتين", "مرات")} الشهر ده` : "أوزانك وعدد تمريناتك"}</span></span><span class="link row">شوف</span></button>
      <div class="g2"><button class="btn soft" data-do="dayName">${g.title ? "اسم اليوم" : "سمّي اليوم"}</button><button class="btn soft" data-do="planNew">خطة جديدة</button></div></div>`;
  }
  function dayRow(weekday) {
    const p = plan() || add("fit_workout_plans", { name: "تمريني", status: "active" });
    return t("fit_workout_days").find((x) => x.plan_id === p.id && x.weekday === weekday) || add("fit_workout_days", { plan_id: p.id, weekday, kind: "workout" });
  }
  function session() {
    const g = gym(today());
    return g.s || add("fit_workout_sessions", { day: today(), plan_id: plan() ? plan().id : null, workout_day_id: g.d ? g.d.id : null, started_at: new Date().toISOString() });
  }

  // -- working out, one exercise at a time --
  let rest = null, tick = 0; // {until, go: "rest" | "hold", total, e}
  const lastTime = (name, sid) => { const l = t("fit_session_sets").filter((x) => x.exercise_name === name && x.done && x.session_id !== sid); if (!l.length) return null; const s = l.sort((a, b) => a.created_at < b.created_at ? 1 : -1)[0].session_id; return l.filter((x) => x.session_id === s).sort((a, b) => (+b.actual_weight || 0) - (+a.actual_weight || 0) || (b.actual_reps || 0) - (a.actual_reps || 0))[0]; };
  function beep() {
    try { const c = beep.c = beep.c || new (window.AudioContext || window.webkitAudioContext)(); c.resume(); [0, .25, .5].forEach((s) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = s === .5 ? 1040 : 780; g.gain.setValueAtTime(.35, c.currentTime + s); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + s + .2); o.connect(g).connect(c.destination); o.start(c.currentTime + s); o.stop(c.currentTime + s + .22); }); } catch { /* silent */ }
    try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch { /* no motor */ }
  }
  // A sound is only allowed after a tap: open it on the tap, use it later.
  const beepReady = () => { try { beep.c = beep.c || new (window.AudioContext || window.webkitAudioContext)(); beep.c.resume(); } catch { /* silent */ } };
  const mss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  function runTimer() {
    clearInterval(tick);
    tick = setInterval(() => {
      if (!rest) return clearInterval(tick); const s = Math.ceil((rest.until - Date.now()) / 1000), el = $("[data-left]"); if (s > 0) { if (el) el.textContent = mss(s); return; }
      const r = rest; rest = null; clearInterval(tick); beep(); if (r.go === "hold") logSet(r.e); else if (page === "train" && !layer.firstChild) render();
    }, 200);
  }
  function train() {
    const g = gym(today()), i = Math.min(ui.i == null ? Math.max(0, g.list.findIndex((x) => x.n < x.of)) : ui.i, g.list.length - 1), x = g.list[i], all = g.list.every((q) => q.n >= q.of);
    if (!x) return gymPage();
    const top = `${head("التمرين", `${i + 1} من ${g.list.length}`, `<button class="btn soft" style="width:auto;min-height:48px" data-do="gymDone">إنهاء</button>`)}<div class="dash" aria-hidden="true">${g.list.map((q, k) => `<i class="${q.n >= q.of ? "on" : k === i ? "now" : ""}"></i>`).join("")}</div>`;
    if (rest) { const s = Math.max(1, Math.ceil((rest.until - Date.now()) / 1000)), nx = rest.go === "hold" ? null : x;
      return `<div class="wrap">${top}<section class="card rest"><h2>${rest.go === "hold" ? esc(rest.e.name_cache) : "راحة"}</h2><div class="big" data-left role="timer">${mss(s)}</div>${nx ? `<div class="sub">بعدها: ${esc(nx.e.name_cache)}، مجموعة ${Math.min(nx.n + 1, nx.of)}</div>` : ""}<div class="g2" style="width:100%">${rest.go === "hold" ? "" : `<button class="btn soft" data-do="restMore">+15 ثانية</button>`}<button class="btn" data-do="restSkip" ${rest.go === "hold" ? 'style="grid-column:1/-1"' : ""}>${rest.go === "hold" ? "كفاية كده" : "يلا"}</button></div></section></div>`; }
    if (all && ui.i == null) return `<div class="wrap">${top}<section class="card fire rest"><h2 style="font-size:24px">خلصت كل التمارين</h2><div class="sub">${g.sets.length} مجموعة${g.s && g.s.started_at ? ` في ${dur(Math.max(60, (Date.now() - new Date(g.s.started_at)) / 1000))}` : ""}</div><button class="btn white" data-do="gymDone">خلصت التمرين</button></section></div>`;
    const e = x.e, l = lastTime(e.name_cache, g.s && g.s.id), did = g.sets.filter((q) => q.exercise_name === e.name_cache).sort((a, b) => b.set_index - a.set_index)[0], v = ui.v && ui.v.id === e.id ? ui.v : (ui.v = { id: e.id, w: +(did ? did.actual_weight : l && l.actual_weight || e.weight) || 0, r: (did && did.actual_reps) || e.reps || 0 });
    const step = (k, val, unit, by) => `<div class="step"><button data-do="step" data-k="${k}" data-n="${-by}" aria-label="قلّل ${unit}">−</button><b>${val}<span>${unit}</span></b><button data-do="step" data-k="${k}" data-n="${by}" aria-label="زوّد ${unit}">+</button></div>`, full = x.n >= x.of;
    return `<div class="wrap">${top}<section class="card stack"><div class="col" style="gap:6px"><h1>${esc(e.name_cache)}</h1>${Life.how(e.name_cache) ? `<p style="line-height:1.8;color:var(--ink2)">${Life.how(e.name_cache)}</p>` : ""}</div>
      <div class="between"><b style="font-size:18px">${full ? "خلصت مجموعاته" : `مجموعة ${x.n + 1} من ${x.of}`}</b>${l && (l.actual_weight || l.actual_reps) ? `<span class="sub">آخر مرة: ${[l.actual_weight ? +l.actual_weight + " كجم" : "", l.actual_reps ? many(l.actual_reps, "عدّة", "عدّتين", "عدّات", "عدّة") : ""].filter(Boolean).join("، ")}</span>` : ""}</div>
      ${e.duration_sec ? "" : `<div class="g2">${step("w", v.w, "كجم", 2.5)}${step("r", v.r, "عدّة", 1)}</div>`}
      ${full ? `<button class="btn" data-do="exGo" data-n="${i + 1 < g.list.length ? i + 1 : ""}">${i + 1 < g.list.length ? "التمرين اللي بعده" : "تمام"}</button>` : e.duration_sec ? `<button class="btn" data-do="hold" data-id="${e.id}">ابدأ ${e.duration_sec >= 120 ? Math.round(e.duration_sec / 60) + " دقايق" : e.duration_sec + " ثانية"}</button><button class="btn soft" data-do="setDone" data-id="${e.id}">عملتها</button>` : `<button class="btn" data-do="setDone" data-id="${e.id}">خلصت المجموعة</button>`}</section>
      <div class="g2"><button class="btn soft" data-do="exGo" data-n="${i - 1}" ${i ? "" : "disabled"}>اللي قبله</button><button class="btn soft" data-do="exGo" data-n="${i + 1}" ${i + 1 < g.list.length ? "" : "disabled"}>اللي بعده</button></div>
      <button class="link" style="text-align:center" data-do="restLen">الراحة بين المجموعات: ${pref().rest_sec} ثانية</button></div>`;
  }
  function logSet(e, v) {
    const g = gym(today()), x = g.list.find((q) => q.e.id === e.id); if (!x) return;
    add("fit_session_sets", { session_id: session().id, exercise_name: e.name_cache, set_index: x.n + 1, planned_reps: e.reps || null, actual_reps: v ? v.r || null : e.reps || null, planned_weight: e.weight || null, actual_weight: v ? v.w || null : e.weight || null, done: true });
    // A heavier weight is the new starting point.
    if (v && v.w && v.w !== +e.weight) patch("fit_workout_exercises", e.id, { weight: v.w });
    ui.i = null; const left = gym(today()).list.some((q) => q.n < q.of); if (left && page === "train") { rest = { go: "rest", until: Date.now() + pref().rest_sec * 1000 }; runTimer(); } render();
  }
  function progress() {
    const byId = new Map(t("fit_workout_sessions").map((x) => [x.id, x.day])), pr = Life.progress(t("fit_session_sets").filter((x) => x.done && byId.has(x.session_id)).map((x) => ({ ...x, day: byId.get(x.session_id) }))), days = new Set(t("fit_workout_sessions").filter((x) => x.finished_at || t("fit_session_sets").some((q) => q.session_id === x.id)).map((x) => x.day));
    const wk = weekDays()[0].iso, inWeek = (k) => [...days].filter((d) => d >= Life.plus(wk, -7 * k) && d < Life.plus(wk, 7 - 7 * k)).length, weeks = Array.from({ length: 8 }, (_, i) => inWeek(7 - i)), max = Math.max(3, ...weeks);
    return `<div class="wrap">${head("تقدمك", "آخر شهرين")}
      <section class="card stack"><div class="between"><h2>التمرينات في الأسبوع</h2><span class="sub">الأسبوع ده ${weeks[7]}</span></div><div class="week" style="height:110px">${weeks.map((n, i) => `<button class="${i === 7 ? "on" : ""}" tabindex="-1" aria-label="${n}"><span class="small">${n || ""}</span><i style="height:${n / max * 74 + 4}px"></i></button>`).join("")}</div></section>
      ${pr.map((x) => { const u = x.key === "w" ? "كجم" : "عدّة", up = x.best - x.first; return `<section class="card tight between"><span class="col grow"><b style="font-size:17px">${esc(x.name)}</b><span class="sub">أحسن حاجة ${x.best} ${u}${up > 0 ? `، زدت ${+up.toFixed(2)}` : ""}</span></span><span class="spark" style="width:110px" aria-hidden="true">${x.list.slice(-6).map((q) => `<i style="height:${Math.max(12, q[x.key] / x.best * 100)}%"></i>`).join("")}</span></section>`; }).join("") || `<div class="card empty">أول ما تتمرن وتسجل أوزانك، هتشوف هنا بتزيد قد إيه</div>`}</div>`;
  }

  // -- food --
  const MEAL = { breakfast: "الفطار", snack_am: "سناك", lunch: "الغدا", snack_pm: "سناك", dinner: "العشا", custom: "سناك" }, ORDER = ["breakfast", "snack_am", "lunch", "snack_pm", "custom", "dinner"];
  function foods(day) {
    const wd = at(day).getDay(), logs = t("fit_food_logs").filter((x) => x.day === day), used = new Set();
    const list = t("fit_meals").filter((m) => m.weekday == null || m.weekday === wd).map((m) => { const log = logs.find((l) => !used.has(l.id) && l.name === m.name && l.meal_category === m.category); if (log) used.add(log.id); return { m, log, name: m.name, cat: m.category }; });
    logs.filter((l) => !used.has(l.id)).forEach((log) => list.push({ log, name: log.name, cat: log.meal_category }));
    return { list: list.sort((a, b) => ORDER.indexOf(a.cat) - ORDER.indexOf(b.cat)) };
  }
  function food() {
    const f = foods(today()), w = t("fit_water_logs").filter((x) => x.day === today()), of = pref().water_cups, cups = Math.min(of, Math.round(w.reduce((a, x) => a + x.ml, 0) / 250)), buy = t("shop_items").filter((x) => !x.done).length;
    return `<div class="wrap">${head("الأكل", "وجبات النهارده", plus("mealNew", "وجبة جديدة"))}
      ${f.list.map((x) => `<div class="card tight row"><button class="row grow" role="checkbox" aria-checked="${!!x.log}" data-do="meal" data-id="${x.m ? x.m.id : ""}" data-log="${x.log ? x.log.id : ""}" style="min-height:48px"><span class="box round ${x.log ? "on" : ""}">${ic("chk", 18, 3)}</span><span class="col grow"><span class="small">${MEAL[x.cat]}</span><b style="font-size:17px;overflow-wrap:anywhere">${esc(x.name)}</b></span></button>${x.m ? `<button class="more" data-do="mealEdit" data-id="${x.m.id}" aria-label="تعديل ${esc(x.name)}">${ic("dots", 20)}</button>` : ""}</div>`).join("") || (t("fit_meals").length ? `<div class="card empty">مفيش وجبات النهارده</div>` : `<section class="card fire stack"><div class="col" style="gap:4px"><h2>أسبوع أكل جاهز</h2><span class="sub">فطار وغدا وعشا، وتغيّر اللي مش عاجبك</span></div><button class="btn white" data-do="foodFill">املالي الأسبوع</button></section>`)}
      <section class="card stack"><div class="between"><h2>المياه</h2><button class="link" data-do="water">${cups} من ${of} كوبايات</button></div><div class="cups">${Array.from({ length: of }, (_, i) => `<button class="cup ${i < cups ? "on" : ""}" data-do="cup" data-n="${i + 1}" aria-label="كوباية ${i + 1}"></button>`).join("")}</div>
        <div class="between"><span>فكّرني أشرب</span><button class="sw" role="switch" aria-checked="${!!pref().water_on}" aria-label="فكّرني أشرب" data-do="waterOn"><span></span></button></div></section>
      <div class="g2"><button class="btn soft" data-do="go" data-to="week">أكل الأسبوع</button><button class="btn soft" data-do="go" data-to="shop">المشتريات${buy ? ` (${buy})` : ""}</button></div></div>`;
  }
  function week() {
    const wd = ui.wd == null ? new Date().getDay() : ui.wd, list = t("fit_meals").filter((m) => m.weekday == null || m.weekday === wd).sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));
    return `<div class="wrap">${head("أكل الأسبوع", "", plus("mealNew", "وجبة جديدة"))}<div class="card days">${DAYS.map((d) => `<button class="day ${js(d[0]) === wd ? "on" : ""}" data-do="weekDay" data-n="${js(d[0])}" aria-label="${d[2]}">${d[1]}</button>`).join("")}</div>
      ${list.map((m) => `<button class="card tight between" data-do="mealEdit" data-id="${m.id}"><span class="col"><span class="small">${MEAL[m.category]}</span><b style="font-size:17px">${esc(m.name)}</b></span><span class="small">${m.weekday == null ? "كل يوم" : ""}</span></button>`).join("") || '<div class="card empty">اليوم ده لسه فاضي</div>'}
      ${list.some((m) => m.weekday != null) ? `<button class="btn soft" data-do="dayCopy">انسخ اليوم ده ليوم تاني</button>` : ""}
      ${Life.fillWeek(t("fit_meals")).length ? `<button class="btn soft" data-do="foodFill">املا الفاضي بأكل جاهز</button>` : `<button class="btn soft" data-do="shopFill">طلّع المشتريات</button>`}</div>`;
  }
  function shop() {
    const l = [...t("shop_items")].sort((a, b) => a.done - b.done || (a.created_at < b.created_at ? -1 : 1)), done = l.filter((x) => x.done).length;
    return `<div class="wrap">${head("المشتريات", l.length ? `باقي ${l.length - done}` : "", plus("shopNew", "حاجة جديدة"))}
      ${l.length ? `<section class="card" style="padding-block:8px">${l.map((x) => `<div class="task ${x.done ? "done" : ""}"><button class="row grow" style="min-height:50px" role="checkbox" aria-checked="${!!x.done}" data-do="buy" data-id="${x.id}"><span class="box ${x.done ? "on" : ""}">${ic("chk", 16, 3.2)}</span><span class="t">${esc(x.name)}</span></button></div>`).join("")}</section>` : `<div class="card empty">هات اللي محتاجه لأكل الأسبوع، أو ضيف بنفسك</div>`}
      ${t("fit_meals").length ? `<button class="btn ${l.length ? "soft" : ""}" data-do="shopFill">هات من أكل الأسبوع</button>` : ""}
      <div class="g2">${l.length - done ? `<button class="btn soft" data-do="shopShare">ابعتها لحد</button>` : ""}${done ? `<button class="btn soft" data-do="shopClear">شيل اللي اتشترى</button>` : ""}</div></div>`;
  }

  // -- statistics --
  // Our own numbers come straight from this device; the others from the server.
  const src = () => ({ me: st.device_id, devices: CM.x.devices || (st.device_id ? [{ id: st.device_id }] : []), usage: (CM.x.usage || []).concat(CM.old.usage), stats: (CM.x.stats || []).concat(CM.old.stats), mine });
  const span = (from, n) => Array.from({ length: n }, (_, i) => ago(from + n - 1 - i));
  const usageOf = (n, who) => Stats.build(src(), [ago(n)], who);
  const icon = (a) => icons[a.key] ? `<img class="ico" alt="" src="data:image/png;base64,${icons[a.key]}">` : `<span class="ico" aria-hidden="true">${esc(String(a.label).trim()[0] || "؟")}</span>`;
  const letter = (x) => `<span class="ico" aria-hidden="true">${esc(x[0].toUpperCase())}</span>`;
  const RANGE = { day: 1, week: 7, month: 30 };
  let log = { can: true, on: true, days: [] }; // sites and window titles; they never leave this device
  const period = () => { const k = ui.range || "day", n = RANGE[k], from = k === "day" ? ui.ago || 0 : 0; return { k, n, from, days: span(from, n), who: ui.who || "all" }; };
  const dayName = (n) => n === 0 ? "النهارده" : n === 1 ? "امبارح" : nice(at(ago(n)));
  const sec = (s) => s < 60 ? Math.round(s) + "ث" : dur(s);
  async function loadIcons() {
    const p = period(), want = Stats.build(src(), p.days, p.who).apps.slice(0, ui.all ? 60 : 12).filter((a) => !(a.key in icons)); if (!want.length) return;
    want.forEach((a) => { icons[a.key] = ""; });
    const r = await native("icons", { keys: want.map((a) => a.key) }) || {};
    for (const a of want) if (/^[A-Za-z0-9+/=]+$/.test(r[a.key] || "")) icons[a.key] = r[a.key];
    const rest = want.filter((a) => !icons[a.key]);
    if (rest.length) { const q = await CM.api("GET", `/rest/v1/app_icons?select=app_key,png&app_key=in.(${rest.map((a) => encodeURIComponent('"' + a.key.replace(/["\\]/g, "") + '"')).join(",")})`); if (q.ok) q.data.forEach((x) => { if (/^[A-Za-z0-9+/=]+$/.test(x.png)) icons[x.app_key] = x.png; }); }
    if (page === "usage" && !layer.firstChild) render();
  }
  async function loadLog() { const r = await native("sites", { days: 30 }); if (!r || !r.days) return; log = r; if (page === "usage" && !layer.firstChild) render(); }
  // Vertical bars, one per day. Tapping one opens that day.
  function dayBars(list, picked) {
    const max = Math.max(1800, ...list.map((x) => x.s)), thin = list.length > 10;
    return `<div class="week ${thin ? "thin" : ""}">${list.map((x) => { const d = at(x.day), n = Math.round((at(today()) - d) / 864e5), w = DAYS.find((k) => k[0] === isoDow(d)); return `<button class="${n === picked ? "on" : ""}" data-do="ago" data-n="${n}" aria-label="${n < 2 ? dayName(n) : w[2] + " " + d.getDate()} ${dur(x.s)}">${thin ? "" : `<span class="small" style="font-size:11px">${x.s >= 3600 ? Math.floor(x.s / 3600) + "س" : x.s >= 60 ? Math.floor(x.s / 60) + "د" : ""}</span>`}<i style="height:${Math.round(x.s / max * 84) + 4}px"></i>${thin ? `<span class="small" style="font-size:10px">${d.getDate() % 5 === 0 ? d.getDate() : "&nbsp;"}</span>` : `<span class="small">${w[1]}</span>`}</button>`; }).join("")}</div>`;
  }
  function hoursCard(u, one) {
    const max = Math.max(...u.hourly), top = u.hourly.indexOf(max), h = ui.hour == null ? top : ui.hour; if (max < 60) return "";
    return `<section class="card stack"><div class="between"><h2>ساعات اليوم</h2><span class="sub">${ui.hour == null ? "أكتر ساعة " : ""}${clock(h, 0).replace(":00", "")}: ${dur(u.hourly[h])}${one ? "" : " إجمالي"}</span></div>
      <div class="hours">${u.hourly.map((v, i) => `<button class="${i === h ? "on" : ""}" data-do="hour" data-n="${i}" aria-label="${clock(i, 0)} ${dur(v)}"><i style="height:${Math.max(3, v / max * 100)}%"></i></button>`).join("")}</div><div class="axis"><span>12 ص</span><span>6 ص</span><span>12 م</span><span>6 م</span><span>12 ص</span></div></section>`;
  }
  const browsers = (a) => Stats.groupOf(a.key, a.label)[0] === "web";
  // The sites a browser opened, under that browser. They are kept on the
  // device that saw them, so another device's are not here to show.
  const unfolded = new Set(), fullList = new Set(), isIn = (set, a) => [...a.keys].some((k) => set.has(k)); // the same browser has another key on each device
  const sitesOf = (a, p) => p.who === "all" || p.who === st.device_id ? Stats.sites(log.days, p.days, a.keys).filter((x) => x.site) : [];
  function siteLines(a, p, all) {
    const list = sitesOf(a, p), show = all ? list : list.slice(0, 8), away = Object.keys(a.devs).some((d) => d !== st.device_id);
    if (!list.length && (p.who !== "all" && p.who !== st.device_id || !(st.device_id in a.devs))) return `<div class="sub">المواقع بتتحفظ على الجهاز اللي فتحها بس. افتح محاميحو عليه وهتلاقيها</div>`;
    const stop = !log.on ? `<div class="between"><span class="sub">تسجيل المواقع مقفول</span><button type="button" class="pill on" data-do="sitesOn">شغّله</button></div>`
      : !log.can ? `<div class="between"><span class="sub">عشان المواقع تظهر، فعّل محاميحو في «إمكانية الوصول»</span><button type="button" class="pill on" data-do="perm" data-key="sites">افتح</button></div>` : "";
    if (!list.length) return stop || `<div class="sub">مفيش مواقع متسجلة في الوقت ده</div>`;
    return `${stop}<div>${show.map((x) => `<button type="button" class="line" data-do="site" data-k="${esc(x.site)}" data-id="${esc(a.key)}">${letter(x.site)}<span class="col grow"><b class="n" dir="ltr">${esc(x.site)}</b><span class="sub">${many(x.visits || 1, "مرة", "مرتين", "مرات")}${x.pages.length ? "، " + many(x.pages.length, "صفحة", "صفحتين", "صفحات") : ""}</span></span><b>${sec(x.sec)}</b></button>`).join("")}</div>${list.length > show.length ? `<button type="button" class="link" data-do="allSites" data-id="${esc(a.key)}">كل المواقع (${list.length})</button>` : ""}${away ? `<div class="small">مواقع الجهاز ده بس</div>` : ""}`;
  }
  function appRow(a, max, p) {
    const web = CM.hasNative && browsers(a), n = web ? sitesOf(a, p).length : 0, open = web && isIn(unfolded, a), bar = `<span class="bar"><i style="width:${Math.max(2, a.sec / max * 100)}%"></i></span>`;
    const facts = [a.opens ? `فتحته ${many(a.opens, "مرة", "مرتين", "مرات")}` : "", n ? many(n, "موقع", "موقعين", "مواقع", "موقع") : web && st.device_id in a.devs && (!log.on || !log.can) ? "المواقع مش متسجلة" : ""].filter(Boolean).join("، ");
    const row = `<span class="row">${icon(a)}<span class="col grow"><b class="n" dir="auto">${esc(a.label)}</b>${facts ? `<span class="sub">${facts}</span>` : ""}</span><b>${sec(a.sec)}</b></span>`;
    if (!web) return `<button class="app" data-do="app" data-id="${esc(a.key)}">${row}${bar}</button>`;
    return `<div class="app"><div class="row"><button class="grow" data-do="app" data-id="${esc(a.key)}">${row}</button><button class="fold" data-do="unfold" data-id="${esc(a.key)}" aria-expanded="${open}" aria-label="مواقع ${esc(a.label)}">${ic("down")}</button></div>${bar}${open ? `<div class="under stack">${siteLines(a, p, isIn(fullList, a))}</div>` : ""}</div>`;
  }
  function usage() {
    const p = period(), s = src(), u = Stats.build(s, p.days, p.who), one = p.k === "day", devs = CM.x.devices || [], off = need().find((x) => x.key === "usage"), locks = lockRows().length;
    const before = Stats.build(s, span(p.from + p.n, p.n), p.who).total, shown = one ? span(p.from <= 6 ? 0 : p.from - 3, 7) : p.days, all = Stats.build(s, shown, p.who);
    const time = (ms) => { const d = new Date(ms); return clock(d.getHours(), d.getMinutes()); };
    const kpis = [[u.unlocks, "مرة فتحت الجهاز"], [u.opens, "مرة فتحت تطبيق"], [u.apps.length, "تطبيق"], ...(one ? [[u.first ? time(u.first) : "", "أول استخدام"], [u.last ? time(u.last) : "", "آخر استخدام"]] : [[u.active ? dur(u.total / u.active) : 0, "متوسط اليوم"]]), [u.blocked, "محاولة فتح المقفول"]].filter((x) => x[0]);
    const old = one ? (p.from ? "اليوم اللي قبله" : "امبارح كله") : p.k === "week" ? "الـ7 أيام اللي قبلهم" : "الـ30 يوم اللي قبلهم";
    const list = u.apps.filter((a, i) => i < (ui.all ? 200 : 8) || CM.hasNative && browsers(a) && sitesOf(a, p).length), devSec = devs.map((d) => [d, u.apps.reduce((a, x) => a + (x.devs[d.id] || 0), 0)]).filter((x) => x[1] >= 60);
    return `<div class="wrap stats">${head("التحليلات", ui.view ? "كل أجهزتك" : one ? dayName(p.from) : p.k === "week" ? "آخر 7 أيام" : "آخر 30 يوم", `<button class="sq" data-do="go" data-to="devices" aria-label="أجهزتي">${ic("devs")}</button>`)}
      ${off ? `<button class="card between warn wide" data-do="perm" data-key="usage"><span class="col"><b>الموبايل ده مش بيتحسب</b><span class="sub">فعّل «بيانات الاستخدام»</span></span><span class="link row">افتحه</span></button>` : ""}
      <div class="seg wide" role="group" aria-label="القسم">${[["", "الأرقام"], ["habits", "عاداتك"]].map(([k, l]) => `<button class="${(ui.view || "") === k ? "on" : ""}" aria-pressed="${(ui.view || "") === k}" data-do="view" data-id="${k}">${l}</button>`).join("")}</div>
      ${ui.view === "habits" ? habits() + "</div>" : `<div class="stack wide"><div class="seg" role="group" aria-label="المدة">${[["day", "يوم"], ["week", "7 أيام"], ["month", "30 يوم"]].map(([k, l]) => `<button class="${p.k === k ? "on" : ""}" aria-pressed="${p.k === k}" data-do="range" data-id="${k}">${l}</button>`).join("")}</div>
      ${devs.length > 1 ? `<div class="pills" role="group" aria-label="الجهاز">${[["all", "كل الأجهزة"], ...devs.map((d) => [d.id, d.name])].map(([k, l]) => `<button class="pill ${p.who === k ? "on" : ""}" aria-pressed="${p.who === k}" data-do="who" data-id="${k}">${esc(l)}</button>`).join("")}</div>` : ""}</div>
      <section class="card stack"><div><div data-total style="font-size:44px;font-weight:700;line-height:1.3">${sec(u.total)}</div><div class="sub">${before >= 60 ? `${old}: ${dur(before)}` : "طول ما الجهاز مفتوح"}</div></div>
        ${u.total ? `<div class="kpis">${kpis.map(([v, l]) => `<div><b>${v}</b><span class="small">${l}</span></div>`).join("")}</div>` : `<div class="sub">لسه مفيش أرقام للوقت ده</div>`}</section>
      <section class="card stack"><h2>${one ? "الأيام" : "كل يوم"}</h2>${dayBars(shown.map((d) => ({ day: d, s: all.perDay[d] })), one ? p.from : -1)}</section>
      ${hoursCard(u, one)}
      ${u.groups.length ? `<section class="card stack"><h2>وقتك راح في إيه</h2>${u.groups.map((g) => `<div class="app"><div class="between"><span>${g.l}</span><span>${dur(g.sec)} <span class="sub">${Math.round(g.sec / u.total * 100)}%</span></span></div><div class="bar"><i style="width:${Math.max(2, g.sec / u.groups[0].sec * 100)}%"></i></div></div>`).join("")}</section>` : ""}
      ${u.apps.length ? `<section class="card stack"><h2>التطبيقات</h2>${list.map((a) => appRow(a, u.apps[0].sec, p)).join("")}${u.apps.length > list.length ? `<button class="link" data-do="allApps">كل التطبيقات (${u.apps.length})</button>` : ""}</section>` : ""}
      ${devSec.length > 1 ? `<section class="card stack"><h2>الأجهزة</h2>${devSec.map(([d, v]) => `<div class="between"><span class="row">${ic(d.platform === "windows" ? "pc" : "phone")}${esc(d.name)}</span><b>${dur(v)}</b></div>`).join("")}</section>` : ""}
      <button class="card tight between wide" data-do="go" data-to="locked"><b>التطبيقات المقفولة</b><b style="color:var(--pinkink)">${locks || ""}</b></button></div>`}`;
  }
  // -- habits --
  const goal = () => [...t("usage_goals")].sort((a, b) => a.created_at < b.created_at ? 1 : -1)[0];
  const spoken = (min) => { const m = ((Math.round(min) % 1440) + 1440) % 1440; return clock(Math.floor(m / 60), m % 60); };
  const yes = (n) => Array.from({ length: n }, (_, i) => ago(i + 1)); // whole days, newest first
  function goalCard() {
    const g = goal(), days = yes(45), all = Stats.build(src(), [today(), ...days], "all"), have = days.slice(0, 7).filter((d) => all.perDay[d] >= 60), mean = Insights.avg(have.map((d) => all.perDay[d]));
    if (!g) return `<section class="card fire stack wide"><div class="col" style="gap:4px"><h2>هدف لليوم</h2><div class="sub" style="line-height:1.8">حدد عاوز تقعد على أجهزتك قد إيه في اليوم.${have.length >= 3 ? ` متوسطك ${dur(mean)}.` : ""}</div></div><button class="btn white" data-do="goal">حدد الهدف</button></section>`;
    const lim = g.minutes * 60, now = all.perDay[today()], left = lim - now, n = Insights.streak(all.perDay, days, lim);
    return `<section class="card stack wide"><div class="between"><h2>هدف اليوم</h2><button class="link" data-do="goal">${dur(lim)}، غيّره</button></div><div><div style="font-size:34px;font-weight:700;line-height:1.3">${left > 0 ? `فاضلك ${sec(left)}` : `عديت الهدف${left > -60 ? "" : " بـ " + dur(-left)}`}</div><div class="sub">استخدمت ${sec(now)} من ${dur(lim)}</div></div>
      <div class="bar${left > 0 ? "" : " over"}"><i style="width:${Math.min(100, Math.max(2, now / lim * 100))}%"></i></div>
      <div class="days">${[...days.slice(0, 6)].reverse().concat(today()).map((d) => { const v = all.perDay[d], ok = v >= 60 && v <= lim, l = DAYS.find((k) => k[0] === isoDow(at(d))), last = d === today(); return `<span class="wd ${last ? "plan" : ok ? "ok" : ""}" role="img" aria-label="${l[2]}: ${last ? "النهارده" : v < 60 ? "مفيش أرقام" : ok ? "جوه الهدف" : "عدّى الهدف"}"><i>${ok && !last ? ic("chk", 16, 3.2) : v > lim ? '<b style="color:var(--pinkink)">×</b>' : ""}</i><span class="small">${l[1]}</span></span>`; }).join("")}</div>
      <div class="sub">${n ? `${n === 1 ? "يوم واحد" : n === 2 ? "يومين" : n <= 10 ? n + " أيام" : n + " يوم"} ورا بعض جوه الهدف` : "كمّل النهارده جوه الهدف وابدأ سلسلة"}</div></section>`;
  }
  function weekCard(wait) {
    const d = yes(14), s = src(), w = Insights.week(Stats.build(s, d.slice(0, 7), "all"), Stats.build(s, d.slice(7), "all"), d.slice(0, 7));
    if (w.have != null) { wait.push(["ملخص الأسبوع", "محتاج أسبوعين أرقام"]); return ""; }
    const diff = w.avg - w.was, flat = Math.abs(diff) < 300;
    return `<section class="card stack"><h2>ملخص الأسبوع</h2><div><div style="font-size:24px;font-weight:700">${flat ? "زي الأسبوع اللي قبله" : `${diff < 0 ? "أقل" : "أكتر"} بـ ${dur(Math.abs(diff))} في اليوم`}</div><div class="sub">متوسطك ${dur(w.avg)}، وكان ${dur(w.was)}</div></div>
      ${w.up ? `<div class="between"><span>أكتر تطبيق زاد</span><span style="text-align:left"><b dir="auto">${esc(w.up.label)}</b> <span class="sub">+${dur(w.up.more)} في اليوم</span></span></div>` : ""}
      ${w.best ? `<div class="between"><span>أحسن يوم</span><span><b>${DAYS.find((k) => k[0] === isoDow(at(w.best)))[2]}</b> <span class="sub">${dur(w.bestSec)}</span></span></div>` : ""}</section>`;
  }
  const fact = (v, l) => `<div class="between"><span>${l}</span><b>${v}</b></div>`;
  function habits() {
    const wait = [], rows = CM.x.habits || [], days = yes(7), w = days.map((d) => Insights.whole(rows, d)).filter(Boolean), now = Insights.whole(rows, today()), y = w.find((x) => x.day === ago(1)), s = src(), wk = Stats.build(s, days, "all"), cards = [];
    // night and morning
    const night = days.map((d) => { const u = Stats.build(s, [d], "all"); return u.total >= 60 ? u.hourly.slice(0, 4).reduce((a, b) => a + b, 0) : null; }).filter((x) => x != null), lateNow = Stats.build(s, [today()], "all").hourly.slice(0, 4).reduce((a, b) => a + b, 0), after = w.concat(now || []).map((x) => x.after).filter((x) => x != null);
    if (now || y) cards.push(`<section class="card stack"><h2>قبل النوم وأول ما تصحى</h2>${y ? fact(spoken(y.last), "آخر استخدام امبارح بالليل") : ""}${lateNow >= 60 ? fact(dur(lateNow), "بعد نص الليل امبارح") : ""}${now ? fact(spoken(now.wake), "أول استخدام النهارده") : ""}${now && now.after != null ? fact(now.after < 1 ? "على طول" : `بعد ${dur(now.after * 60)}`, "مسكته بعد المنبّه") : ""}
      ${w.length >= 3 ? `<div class="sub">متوسط الأسبوع: آخر استخدام ${spoken(Insights.avg(w.map((x) => x.last)))}، وأول استخدام ${spoken(Insights.avg(w.map((x) => x.wake)))}${night.length && Insights.avg(night) >= 60 ? `، وبعد نص الليل ${dur(Insights.avg(night))}` : ""}${after.length >= 3 ? `، ومسكته بعد المنبّه بـ ${dur(Math.max(60, Insights.avg(after) * 60))}` : ""}.</div>` : ""}</section>`);
    else wait.push(["قبل النوم وأول ما تصحى", "محتاج يوم كامل"]);
    // quick looks
    const q = w.concat(now || []).filter((x) => x.unl);
    if (q.length) {
      const first = {}; q.forEach((x) => Object.entries(x.first).forEach(([k, n]) => { first[k] = (first[k] || 0) + n; })); const top = Object.entries(first).sort((a, b) => b[1] - a[1]).slice(0, 3), un = q.reduce((a, x) => a + x.unl, 0), qk = q.reduce((a, x) => a + x.quick, 0);
      cards.push(`<section class="card stack"><h2>فتح من غير داعي</h2><div><div style="font-size:24px;font-weight:700">${now && now.unl ? `${many(now.quick, "مرة", "مرتين", "مرات").replace(/^0 .*/, "ولا مرة")} النهارده` : `${Math.round(qk / q.length)} في اليوم`}</div><div class="sub">فتحت الموبايل وقفلته في أقل من نص دقيقة. في الأسبوع: ${qk} من ${un} (${Math.round(qk / un * 100)}%)</div></div>${top.length ? `<div class="col" style="gap:8px"><span class="sub">أول حاجة بتفتحها</span>${top.map(([k, n]) => `<div class="between"><b dir="auto">${esc(k)}</b><span>${many(n, "مرة", "مرتين", "مرات")}</span></div>`).join("")}</div>` : ""}</section>`);
    } else if ((CM.x.devices || []).some((d) => d.platform !== "windows")) wait.push(["فتح من غير داعي", "بيتحسب من الموبايل"]);
    // pauses
    const ps = w.concat(now || []).reduce((a, x) => { if (x.pause) { a.asked += x.pause.asked; a.left += x.pause.left; Object.entries(x.pause.why).forEach(([k, n]) => { a.why[k] = (a.why[k] || 0) + n; }); } return a; }, { asked: 0, left: 0, why: {} }), pw = Object.entries(ps.why).sort((a, b) => b[1] - a[1])[0];
    if (ps.asked) cards.push(`<section class="card stack"><h2>الوقفة قبل ما تفتح</h2><div><div style="font-size:24px;font-weight:700">رجعت ${many(ps.left, "مرة", "مرتين", "مرات").replace(/^0 .*/, "ولا مرة")} من ${ps.asked}</div><div class="sub">في الأسبوع${pw ? `. أكتر سبب قلته: ${esc(pw[0])}` : ""}</div></div></section>`);
    // focus
    const f = now && Insights.focus(now), best = w.map((x) => ({ d: x.day, f: Insights.focus(x) })).filter((x) => x.f).sort((a, b) => b.f.min - a.f.min)[0], calm = Insights.calm(w, wk.hourly);
    if (f || best) cards.push(`<section class="card stack"><h2>أطول فترة تركيز</h2><div class="sub">من غير سوشيال ميديا ولا ألعاب</div>${f ? fact(dur(f.min * 60), `النهارده، من ${spoken(f.from)} لـ ${spoken(f.to)}`) : ""}${best ? fact(dur(best.f.min * 60), `أحسن يوم في الأسبوع، ${DAYS.find((k) => k[0] === isoDow(at(best.d)))[2]}`) : ""}${calm ? fact(`${clock(calm.h, 0).replace(":00", "")} لـ ${clock((calm.h + 2) % 24, 0).replace(":00", "")}`, "أهدى ساعتين في يومك") : ""}</section>`);
    else wait.push(["أطول فترة تركيز", "محتاج يوم كامل"]);
    // screen time against the rest of the day
    const d30 = yes(30), u30 = Stats.build(s, d30, "all"), done = {}, gymOn = {}; new Set([...(CM.old.tasks || []), ...t("tasks").filter((x) => x.done && x.done_at)].map((x) => x.done_at)).forEach((x) => { const d = iso(new Date(x)); done[d] = (done[d] || 0) + 1; }); [...(CM.old.gym || []), ...t("fit_workout_sessions")].forEach((x) => { if (x.finished_at) gymOn[x.day] = 1; });
    const l = Insights.link(u30.perDay, d30, done, gymOn);
    if (l.lo && !l.nothing) cards.push(`<section class="card stack"><h2>الشاشة وباقي يومك</h2><div class="kpis" style="grid-template-columns:1.2fr 1fr 1fr"><span></span><b style="font-size:15px">أيام قليلة</b><b style="font-size:15px">أيام كتيرة</b><span class="sub">الشاشة</span><span>${dur(l.lo.use)}</span><span>${dur(l.hi.use)}</span><span class="sub">مهام في اليوم</span><span>${l.lo.tasks.toFixed(1)}</span><span>${l.hi.tasks.toFixed(1)}</span><span class="sub">أيام تمرين</span><span>${l.lo.gym} من ${l.n}</span><span>${l.hi.gym} من ${l.n}</span></div><div class="sub" style="line-height:1.8">${l.tasks > 0 || l.gym > 0 ? `لما الشاشة بتقل، ${l.tasks > 0 && l.gym > 0 ? "بتخلص مهام وبتتمرن أكتر" : l.tasks > 0 ? "بتخلص مهام أكتر" : "بتتمرن أكتر"}. ممكن يكون فيه سبب تاني كمان.` : l.tasks < 0 || l.gym < 0 ? "الأيام اللي شاشتها أكتر عملت فيها أكتر. يمكن كان شغل." : "مفيش فرق واضح بينهم."}</div></section>`);
    else wait.push(["الشاشة وباقي يومك", l.nothing ? "علّم على مهامك وتمرينك لما تخلصهم" : `محتاج 14 يوم أرقام، عندك ${l.have}`]);
    // what locking did
    const live = (CM.x.rules || []).filter((r) => ["block", "lock"].includes(r.action) && !(r.schedule && r.schedule.until) && r.created_at).map((r) => ({ device_id: r.device_id, key: r.package_name || r.app_id, label: r.app_label || r.package_name || r.app_id, at: r.created_at })).concat((CM.x.limits || []).filter((x) => x.created_at).map((x) => ({ device_id: x.device_id, key: x.app_key, label: x.app_label || x.app_key, at: x.created_at })));
    const lk = Insights.locks(s.usage, live, today(), (x) => iso(new Date(x)));
    if (lk.list.length) cards.push(`<section class="card stack"><h2>القفل عمل إيه</h2>${lk.saved >= 60 ? `<div style="font-size:24px;font-weight:700">وفّر ${dur(lk.saved)} في اليوم</div>` : `<div class="sub">لسه ما قللش الوقت</div>`}${lk.list.slice(0, 6).map((x) => `<div class="between"><b dir="auto">${esc(x.label)}</b><span><span class="sub">كان</span> ${dur(x.before)} <span class="sub">وبقى</span> ${sec(x.after)}</span></div>`).join("")}</section>`);
    else wait.push(["القفل عمل إيه", lk.wait ? "بيظهر بعد 3 أيام من القفل" : "بيظهر لما تطبيق يتقفل على طول أو بوقت"]);
    return `${goalCard()}${weekCard(wait)}${cards.join("")}${wait.length ? `<section class="card stack"><h2>لسه بيجمع أرقام</h2>${wait.map(([a, b]) => `<div class="col"><b>${a}</b><span class="sub">${b}</span></div>`).join("")}</section>` : ""}`;
  }
  // Boils the last days down to one small row a day. Runs on every device for itself.
  let habitsAt = 0;
  async function saveHabits(open) {
    if (!CM.hasNative || !CM.session || !st.device_id || !CM.x.at || Date.now() - habitsAt < (open === 1 ? 6e4 : 6e5) || !(CM.x.devices || []).some((d) => d.id === st.device_id)) return; habitsAt = Date.now();
    const tl = await native("timeline", { days: 7 }); if (!tl || !tl.segs || !tl.segs.length) { habitsAt -= 57e4; return; }
    const had = new Map((CM.x.habits || []).filter((x) => x.device_id === st.device_id).map((x) => [x.day, x.data])), out = [];
    // The oldest day may already be half forgotten by the phone: leave it out.
    for (let i = 0; i < 6; i++) { const day = ago(i), old = had.get(day); if (old && old.done) continue; const d = Insights.digest(tl, day, tl.now || Date.now()); if (d && JSON.stringify(d) !== JSON.stringify(old)) out.push({ device_id: st.device_id, day, data: d }); }
    if (!out.length) return;
    const r = await CM.api("POST", "/rest/v1/day_insights?on_conflict=device_id,day", out, "resolution=merge-duplicates,return=minimal"); if (!r.ok) { habitsAt = 0; return; }
    CM.x.habits = (CM.x.habits || []).filter((x) => !out.some((o) => o.device_id === x.device_id && o.day === x.day)).concat(out); if (page === "usage" && !layer.firstChild && !ring) render();
  }
  const pageLines = (list) => list.map((x) => `<div class="line"><span class="grow" dir="auto" style="overflow-wrap:anywhere;padding:8px 0">${esc(x.t)}</span><b style="flex:none">${sec(x.sec)}</b></div>`).join("");
  function appSheet(key) {
    const p = period(), u = Stats.build(src(), p.days, p.who), a = u.apps.find((x) => x.key === key); if (!a) return;
    const here = p.who === "all" || p.who === st.device_id, web = browsers(a), logged = here ? Stats.sites(log.days, p.days, a.keys) : [], devs = CM.x.devices || [];
    const sites = logged.filter((x) => x.site), titles = logged.filter((x) => !x.site).flatMap((x) => x.pages), used = Object.keys(a.devs), names = used.map((id) => (devs.find((d) => d.id === id) || {}).name).filter(Boolean);
    const facts = [[dur(a.sec), "الوقت"], [a.opens, "مرة فتحته"], [a.opens > 1 ? sec(a.sec / a.opens) : 0, "في المرة"], [Math.round(a.sec / u.total * 100) + "%", "من وقتك"], [a.blocked, "محاولة وهو مقفول"]].filter((x) => x[0]);
    sheet(`<div class="row">${icon(a)}<h2 class="grow" dir="auto" style="text-align:right">${esc(a.label)}</h2></div><div class="kpis">${facts.map(([v, l]) => `<div><b>${v}</b><span class="small">${l}</span></div>`).join("")}</div>
      ${names.length > 1 ? `<div class="card">${used.map((id) => { const d = devs.find((q) => q.id === id); return d ? `<div class="between"><span>${esc(d.name)}</span><b>${sec(a.devs[id])}</b></div>` : ""; }).join("")}</div>` : names.length ? `<div class="sub">على ${esc(names[0])}</div>` : ""}
      ${sites.length ? `<h2>المواقع</h2><div class="card tight">${sites.map((x) => `<button type="button" class="line" data-do="site" data-k="${esc(x.site)}" data-id="${esc(a.key)}"><b class="n grow" dir="ltr">${esc(x.site)}</b><b>${sec(x.sec)}</b></button>`).join("")}</div>` : web && here && CM.hasNative && log.on && !log.can ? `<button type="button" class="card between warn" data-do="perm" data-key="sites"><span class="sub">فعّل محاميحو في «إمكانية الوصول» عشان المواقع تظهر</span><span class="link row">افتح</span></button>` : ""}
      ${titles.length ? `<h2>فتحت فيه إيه</h2><div class="card tight">${pageLines(titles.slice(0, 60))}</div>` : ""}${`<div class="between"><span class="col grow"><b>وقفة قبل ما يفتح</b><span class="sub">10 ثواني وسؤال</span></span><button type="button" class="sw" role="switch" aria-checked="${!!pauseOf(a.keys)}" aria-label="وقفة قبل ما يفتح" data-do="pauseApp" data-id="${esc(a.key)}"><span></span></button></div>`}<button class="btn soft">تمام</button>`); submit = closeSheet;
  }
  const pauseOf = (keys) => t("app_pauses").find((x) => x.keys.some((k) => keys.has(k)));
  const addPause = (a) => add("app_pauses", { label: String(a.label).slice(0, 80), keys: [...a.keys].slice(0, 20) });
  function siteSheet(name, key) {
    const p = period(), a = Stats.build(src(), p.days, p.who).apps.find((q) => q.key === key), x = a && sitesOf(a, p).find((q) => q.site === name); if (!x) return;
    sheet(`<h2 dir="ltr" style="text-align:right;overflow-wrap:anywhere">${esc(x.site)}</h2><div class="kpis"><div><b>${sec(x.sec)}</b><span class="small">الوقت</span></div><div><b>${x.visits || 1}</b><span class="small">مرة فتحته</span></div></div><div class="sub">من ${esc(a.label)}</div>${x.pages.length ? `<h2>الصفحات</h2><div class="card tight">${pageLines(x.pages.slice(0, 100))}</div>` : ""}<button class="btn soft">تمام</button>`); submit = closeSheet;
  }

  // -- locks --
  function lockRows() {
    const devs = CM.x.devices || [], out = new Map(), pl = (id) => (devs.find((d) => d.id === id) || {}).platform === "windows" ? "اللابتوب" : "الموبايل";
    const put = (name, text, dev, key) => { const k = name.toLowerCase() + text, o = out.get(k); if (o) o.on.add(dev); else out.set(k, { name, text, on: new Set([dev]), key }); };
    (CM.x.rules || []).filter((r) => ["block", "lock"].includes(r.action) && !(r.schedule && r.schedule.until && Date.parse(r.schedule.until) < Date.now())).forEach((r) => {
      const s = r.schedule; let text = "على طول";
      if (s && s.until) text = "لحد " + when(Date.parse(s.until)).replace("النهارده ", "");
      else if (s && s.start && s.end) text = `${s.days && s.days.length < 7 ? DAYS.filter((d) => s.days.includes(d[0])).map((d) => d[2]).join("، ") : "كل يوم"} من ${hm(s.start)} لـ ${hm(s.end)}`;
      put(r.app_label || r.package_name || r.app_id, text, pl(r.device_id), r.package_name || r.app_id);
    });
    (CM.x.limits || []).forEach((l) => put(l.app_label || l.app_key, `${dur(l.daily_minutes * 60)} في اليوم`, pl(l.device_id), l.app_key));
    return [...out.values()];
  }
  function locked() {
    const p = CM.x.partner, rows = lockRows(), name = p && esc(p.name || "الشخص ده");
    const card = p ? `<section class="card fire stack"><div class="col" style="gap:4px"><h2>مين بيقفلك؟</h2><b>${name}، من موقع الويب</b><div class="sub" style="line-height:1.8">بيشوف أسماء التطبيقات ويقفلها. مش بيشوف مهامك ولا النوت ولا المواقع اللي بتفتحها.</div></div>
        <div class="between"><span class="col grow"><b>يشوف تحليلاتي</b><span class="sub">وقت كل تطبيق وساعات اليوم، من غير المواقع</span></span><button class="sw" role="switch" aria-checked="${!!p.share_stats}" aria-label="يشوف تحليلاتي" data-do="shareStats"><span></span></button></div>
        ${p.ends_at ? `<div style="font-weight:600">الإلغاء هيتنفذ ${when(Date.parse(p.ends_at))}</div><button class="btn white" data-do="keepPartner">ارجع في الإلغاء</button>` : `<button class="btn white" data-do="endPartner">إلغاء صلاحية ${name}</button>`}</section>
        <div class="sub" style="text-align:center;line-height:1.8">الفتح من عند ${name}. ولو لغيت صلاحيته، الإلغاء بيتنفذ بعد 24 ساعة.</div>`
      : `<section class="card fire stack"><div class="col" style="gap:4px"><h2>مين هيقفلك؟</h2><div class="sub" style="line-height:1.8">اختار حد تثق فيه. هيقفل التطبيقات من الموقع، ومش هتقدر تفتحها غير من عنده.</div></div><button class="btn white" data-do="invite">ادعي حد</button></section>`;
    return `<div class="wrap">${head("التطبيقات المقفولة", "على كل أجهزتك")}
      ${rows.map((r) => `<div class="card tight row"><span class="sq" style="width:44px;height:44px;background:var(--soft);color:var(--pinkink)">${ic("lock", 22, 2)}</span><span class="col grow"><b dir="auto" style="font-size:17px;text-align:right">${esc(r.name)}</b><span class="sub">${esc(r.text)}، ${[...r.on].join(" و")}</span></span>${p ? "" : `<button class="link" data-do="unlock" data-key="${esc(r.key)}">افتح</button>`}</div>`).join("") || '<div class="card empty">مفيش حاجة مقفولة</div>'}${card}
      <section class="card stack"><div class="between"><div class="col"><h2>وقفة قبل ما تفتح</h2><span class="sub">10 ثواني وسؤال: عاوز تفتحه ليه؟ أخف من القفل</span></div>${plus("pauseNew", "تطبيق جديد بوقفة")}</div>${t("app_pauses").map((x) => `<div class="between"><b dir="auto" style="overflow-wrap:anywhere">${esc(x.label)}</b><button class="link" style="color:var(--pinkink)" data-do="pauseDel" data-id="${x.id}" aria-label="شيل ${esc(x.label)}">شيله</button></div>`).join("")}</section></div>`;
  }

  // -- devices, settings --
  function devices() {
    const list = CM.x.devices || [];
    return `<div class="wrap">${head("أجهزتي", "الأجهزة اللي عليها حسابك بس")}
      ${list.map((d) => { const here = d.id === st.device_id, s = here && mine[0] && mine[0].day === today() ? mine[0].apps.reduce((a, x) => a + x.seconds, 0) : (CM.x.usage || []).filter((u) => u.device_id === d.id && u.day === today()).reduce((a, u) => a + u.seconds, 0), on = here || Date.now() - Date.parse(d.last_seen_at) < 3e5; return `<button class="card tight row" data-do="device" data-id="${d.id}"><span class="sq" style="background:var(--sel);color:var(--teal)">${ic(d.platform === "windows" ? "pc" : "phone")}</span><span class="col grow"><b style="font-size:17px">${esc(d.name)}${here ? " (ده)" : ""}</b><span class="sub">${s ? dur(s) + " النهارده" : on ? "متصل" : d.last_seen_at ? "آخر مرة " + when(d.last_seen_at) : "لسه ما اتصلش"}</span></span></button>`; }).join("") || '<div class="card empty">لسه بنحمّل أجهزتك</div>'}
      <section class="card stack"><h2>ضيف جهاز</h2><div style="line-height:1.9;color:var(--ink2)">1. نزّل محاميحو على الجهاز التاني من<br><b dir="ltr">${SITE}</b><br>2. ادخل بنفس الإيميل:<br><b dir="ltr" style="overflow-wrap:anywhere">${esc(CM.session.email)}</b><br>وهيظهر هنا لوحده.</div></section></div>`;
  }
  function settings() {
    const perms = st.perms || [];
    return `<div class="wrap">${head("الإعدادات")}
      ${perms.length ? `<section class="card stack"><h2>الأذونات</h2>${perms.map((p) => `<div class="between"><span class="col grow"><b>${esc(p.title)}</b><span class="sub">${esc(p.why)}</span></span>${p.ok ? `<span class="box round on" aria-label="شغال">${ic("chk", 18, 3)}</span>` : `<button class="pill on" data-do="perm" data-key="${p.key}">افتح</button>`}</div>`).join("")}</section>` : ""}
      ${isPc() ? `<section class="card between"><b>يفتح مع الويندوز</b><button class="sw" role="switch" aria-checked="${!!st.startup}" aria-label="يفتح مع الويندوز" data-do="startup"><span></span></button></section>` : ""}
      ${updateCard()}
      <section class="card stack"><h2>التنبيهات</h2><div class="between"><span class="col grow"><b>قبل ما هدف اليوم يخلص</b><span class="sub">${goal() ? "قبلها بنص ساعة" : "محتاج تحدد هدف الأول"}</span></span><button class="sw" role="switch" aria-checked="${pref().goal_on}" aria-label="قبل ما هدف اليوم يخلص" data-do="goalOn"><span></span></button></div>
        <div class="between"><span class="col grow"><b>«يومك خلص»</b><span class="sub">تقفل يومك وترتّب بكرة</span></span><button class="sw" role="switch" aria-checked="${pref().evening_on}" aria-label="يومك خلص" data-do="eveningOn"><span></span></button></div>
        ${pref().evening_on ? `<label class="between"><span>الساعة</span><select class="in" style="width:auto" data-evening aria-label="ميعاد يومك خلص">${Array.from({ length: 13 }, (_, i) => 1080 + i * 30).map((m) => `<option value="${m}" ${m === pref().evening_min ? "selected" : ""}>${clock(Math.floor(m / 60) % 24, m % 60)}</option>`).join("")}</select></label>` : ""}<button class="link" data-do="go" data-to="evening">افتح «يومك خلص» دلوقتي</button></section>
      ${st.widget && st.widget.can ? `<section class="card between"><span class="col grow"><b>ويدجت على شاشة الموبايل</b><span class="sub">فاضلك قد إيه، والمهمة الجاية، والمنبّه</span></span>${st.widget.have ? `<span class="box round on" aria-label="محطوط">${ic("chk", 18, 3)}</span>` : `<button class="pill on" data-do="widget">حطه</button>`}</section>` : ""}
      <section class="card stack"><h2>الشكل</h2>${themeSeg([["light", "فاتح"], ["dark", "غامق"], ["auto", "زي الجهاز"]], Theme.pref)}</section>
      ${CM.hasNative ? `<section class="card stack"><div class="between"><span class="col grow"><b>سجّل المواقع والصفحات</b><span class="sub">بيتحفظ 30 يوم على الجهاز ده بس. مش بيتبعت لأي حد، ولا للي بيقفلك.</span></span><button class="sw" role="switch" aria-checked="${!!log.on}" aria-label="سجّل المواقع والصفحات" data-do="sitesOn"><span></span></button></div>${log.days.some((d) => d.items.length) ? `<button class="btn danger" data-do="sitesClear">امسح السجل</button>` : ""}</section>` : ""}
      <section class="card stack"><h2>الحساب</h2><b dir="ltr" style="text-align:right;overflow-wrap:anywhere">${esc(CM.session.email)}</b>
      <div class="sub">${CM.pending ? "فيه حاجات لسه ما اتبعتتش. هتتبعت لوحدها لما النت يرجع." : CM.x.at ? "كله محفوظ. آخر مرة " + when(CM.x.at) : ""}</div>
      <div class="sub">${st.linked ? "الجهاز ده مربوط بحسابك" : "الجهاز ده لسه بيتربط"}</div>
      <button class="btn danger" data-do="signOut">خروج</button></section>
      <div class="sub" style="text-align:center">محاميحو ${esc(info.version)}</div></div>`;
  }

  function login() {
    const up = ui.up;
    return `<main><form class="center" data-form="login"><h1 style="font-size:32px;text-align:center">محاميحو</h1><p style="text-align:center;color:var(--ink2)">يومك كله في مكان واحد</p>
      <label class="f">الإيميل<input class="in" name="email" type="email" dir="ltr" autocomplete="username" required value="${esc(ui.email || "")}"></label>
      <label class="f">الباسورد<input class="in" name="pw" type="password" dir="ltr" autocomplete="${up ? "new-password" : "current-password"}" minlength="6" required></label>
      <div class="err" role="alert">${esc(ui.err || "")}</div>
      <button class="btn" ${ui.busy ? "disabled" : ""}>${ui.busy ? "ثواني…" : up ? "اعمل حساب" : "ادخل"}</button>
      <button type="button" class="btn soft" data-do="flip">${up ? "عندي حساب" : "حساب جديد"}</button>
      ${up ? "" : `<button type="button" class="link" data-do="forgot" style="text-align:center">نسيت الباسورد</button>`}</form></main>`;
  }

  // ---- draw ----------------------------------------------------------------------
  const PAGES = { home, evening, tasks, train, progress, shop, notes, alarm, gym: gymPage, food, week, usage, locked, devices, settings };
  const TABS = [["home", "اليوم", "home"], ["alarm", "المنبّه", "alarm"], ["gym", "التمرين", "gym"], ["food", "الأكل", "food"], ["usage", "التحليلات", "usage"], ["tasks", "المهام", "list", 1], ["locked", "المقفولة", "lock", 1], ["notes", "نوت", "mic", 1], ["devices", "أجهزتي", "devs", 1], ["settings", "الإعدادات", "gear", 1]];
  const TABOF = { week: "food", evening: "home", train: "gym", progress: "gym", shop: "food" };
  const themeSeg = (o, now) => `<div class="seg" role="group" aria-label="الشكل">${o.map(([k, l]) => `<button type="button" class="${now === k ? "on" : ""}" aria-pressed="${now === k}" data-do="theme" data-id="${k}">${l}</button>`).join("")}</div>`;
  function render() {
    if (!CM.session || CM.session.dead) { const f = document.activeElement; if (f && f.closest && f.closest("form") && !ui.redraw) return; ui.redraw = 0; app.innerHTML = login(); return; }
    const m = $("main"), y = m ? m.scrollTop : 0, a = document.activeElement, key = a && a.dataset ? a.dataset.do + "|" + (a.dataset.id || a.dataset.n || a.dataset.to || "") : "";
    app.innerHTML = `<main tabindex="-1" style="outline:0">${PAGES[page]()}</main><nav aria-label="الأقسام"><div class="brand"><img src="logo.png" alt="" width="52" height="52"><span>محاميحو</span></div>${TABS.map(([p, l, i, wide]) => `<button data-do="go" data-to="${p}" class="${wide ? "only-wide" : ""}" ${(TABOF[page] || page) === p ? 'aria-current="page"' : ""}>${ic(i)}${l}</button>`).join("")}<div class="foot">${themeSeg([["light", "فاتح"], ["dark", "غامق"]], Theme.dark ? "dark" : "light")}</div></nav>`;
    $("main").scrollTop = y;
    if (key && !layer.firstChild) { const b = [...app.querySelectorAll("[data-do]")].find((e) => e.dataset.do + "|" + (e.dataset.id || e.dataset.n || e.dataset.to || "") === key); if (b) b.focus({ preventScroll: true }); }
    if (page === "usage" && ui.view) saveHabits(1);
    if (page === "usage") { loadIcons(); if ((ui.view || (ui.range || "day") !== "day" || ui.ago > 3) && CM.session) CM.history().then((y) => y && page === "usage" && !layer.firstChild && render()); }
  }

  // ---- sheets -----------------------------------------------------------------------
  let onClose = null, opener = null;
  function sheet(html, after, closing) {
    closeSheet(); opener = document.activeElement;
    layer.innerHTML = `<div class="veil"><form class="sheet" role="dialog" aria-modal="true" data-form="sheet">${html}</form></div>`; onClose = closing || null;
    const f = $(".sheet", layer), i = f.querySelector("[autofocus]"); if (i) setTimeout(() => f.contains(document.activeElement) || i.focus(), 30); else { f.tabIndex = -1; f.style.outline = 0; f.focus(); }
    if (after) after(f); return f;
  }
  function closeSheet() { if (!layer.firstChild) return false; const f = onClose; onClose = null; layer.innerHTML = ""; if (f) f(); if (app.firstChild && CM.session && !ring) { if (opener && opener.isConnected) opener.focus({ preventScroll: true }); render(); } return true; }
  let submit = () => {};
  const confirmSheet = (title, text, yes, fn, danger) => { sheet(`<h2>${title}</h2><p style="line-height:1.8;color:var(--ink2)">${text}</p><button class="btn ${danger ? "danger" : ""}">${yes}</button><button type="button" class="btn soft" data-do="close">رجوع</button>`); submit = () => { closeSheet(); fn(); }; };

  // «بكرة الساعة 5 أكلم أحمد»: the day and the hour are understood and shown,
  // and whatever is chosen by hand wins over the words.
  function taskSheet(x, day) {
    let hand = !!x, v = x ? { due: x.due || null, min: x.remind_min == null ? null : x.remind_min, repeat: x.repeat || null } : { due: day || null, min: null, repeat: null };
    const base = { ...v };
    const f = sheet(`<h2>${x ? "تعديل المهمة" : "مهمة جديدة"}</h2><div class="row"><input class="in grow" name="v" maxlength="300" autofocus enterkeyhint="done" autocomplete="off" aria-label="المهمة" placeholder="بكرة الساعة 5 أكلم أحمد" value="${esc(x ? x.title : "")}"><button type="button" class="sq" data-talk aria-label="اتكلم" style="background:var(--soft)">${ic("mic", 22, 2)}</button></div><div class="sub" data-say role="status" hidden></div>
      <div class="chips" data-days></div><div class="g2"><label class="f">فكّرني الساعة<input class="in" type="time" name="time"></label><label class="f">تتكرر<select class="in" name="rep"><option value="">مرة واحدة</option><option value="day">كل يوم</option>${DAYS.map((d) => `<option value="w:${js(d[0])}">كل ${d[2]}</option>`).join("")}</select></label></div>
      <button class="btn">${x ? "حفظ" : "ضيف"}</button>${x ? '<button type="button" class="btn danger" data-do="taskDel" data-id="' + x.id + '">امسح</button>' : ""}`);
    const show = () => {
      const o = [["", "أي وقت"], [today(), "النهارده"], [ago(-1), "بكرة"]], other = v.due && !o.some((q) => q[0] === v.due);
      $("[data-days]", f).innerHTML = o.map(([d, l]) => `<button type="button" class="chip ${(v.due || "") === d ? "on" : ""}" aria-pressed="${(v.due || "") === d}" data-due="${d}">${l}</button>`).join("") + `<label class="chip row ${other ? "on" : ""}" style="position:relative;gap:0;cursor:pointer">${other ? dueName(v.due) : "يوم تاني"}<input type="date" name="date" aria-label="يوم تاني" min="${today()}" value="${v.due || ""}" style="position:absolute;inset:0;opacity:0;width:100%;cursor:pointer"></label>`;
      f.time.value = v.min == null ? "" : `${String(Math.floor(v.min / 60)).padStart(2, "0")}:${String(v.min % 60).padStart(2, "0")}`; f.rep.value = v.repeat || "";
    };
    const read = () => { if (hand) return; const p = Life.parse(f.v.value); v = p.due || p.min != null || p.repeat ? { due: p.due, min: p.min, repeat: p.repeat } : { ...base }; show(); };
    const fix = () => { if ((v.min != null || v.repeat) && !v.due) v.due = v.repeat && v.repeat !== "day" ? Life.nextDue(v.repeat, null, ago(1)) : today(); };
    show(); f.v.addEventListener("input", read);
    f.addEventListener("click", (e) => { const b = e.target.closest("[data-due]"); if (b) { hand = true; v.due = b.dataset.due || null; if (!v.due) { v.min = null; v.repeat = null; } show(); } const d = e.target.closest("[name=date]"); if (d && d.showPicker) try { d.showPicker(); } catch { /* opens by itself */ } });
    f.addEventListener("change", (e) => { if (!["date", "time", "rep"].includes(e.target.name)) return; hand = true; if (e.target.name === "date") v.due = e.target.value || null; if (e.target.name === "time") { const m = e.target.value.split(":").map(Number); v.min = e.target.value ? m[0] * 60 + m[1] : null; } if (e.target.name === "rep") { v.repeat = e.target.value || null; if (v.repeat && v.repeat !== "day") v.due = null; } fix(); show(); });
    const say = $("[data-say]", f); $("[data-talk]", f).onclick = async () => {
      if (mic) return native("dictate.stop"); say.hidden = false; f.v.focus(); if (isPc()) say.textContent = "شباك الإملاء بتاع الويندوز بيفتح فوق"; else { say.textContent = "بيسمعك"; mic = { got(e) { if (e.text != null) { f.v.value = e.text; read(); } if (e.error || e.end) { mic = null; say.textContent = e.error || ""; say.hidden = !e.error; } } }; }
      const r = await native("dictate.start"); if (!r || !r.ok) { mic = null; say.textContent = (r && r.error) || "الكلام مش شغال هنا. اكتب بالكيبورد."; }
    };
    onClose = () => { if (mic) native("dictate.stop"); mic = null; };
    submit = (d) => {
      const raw = d.get("v").trim(); if (!raw) return; const p = Life.parse(raw), same = !hand && (p.due || p.min != null || p.repeat); fix();
      // Words that were understood leave the title, unless the choice was changed by hand.
      const title = same || (!x && hand && p.title !== raw) ? p.title : raw, row = { title, due: v.due, remind_min: v.min, repeat: v.repeat };
      if (x) { patch("tasks", x.id, row); closeSheet(); return; }
      add("tasks", { ...row, done: false }); toast(v.due || v.min != null ? `اتضافت: ${[v.repeat ? repName(v.repeat) : dueName(v.due), v.min != null ? mm(v.min) : ""].filter(Boolean).join("، ")}` : "اتضافت"); hand = false; v = { ...base }; f.v.value = ""; show(); f.v.focus();
      if (row.remind_min != null && (st.perms || []).some((q) => q.key === "notify" && !q.ok)) native("perm.open", { key: "notify" });
    };
  }

  // Notes save themselves: closing the sheet in any way keeps the text.
  let mic = null;
  function noteSheet(n, talk) {
    const start = n ? n.body : ""; let base = start;
    const f = sheet(`<div class="between"><h2>${n ? "نوت" : "نوت جديدة"}</h2>${n ? `<button type="button" class="link" data-do="pin" data-id="${n.id}">${n.pinned ? "شيل التثبيت" : "ثبّتها"}</button>` : ""}</div>
      <textarea class="in" name="v" aria-label="النوت" ${talk ? "" : "autofocus"} placeholder="اكتب هنا">${esc(start)}</textarea>
      <div class="fire card stack" style="align-items:center;padding:16px"><button type="button" class="mic" aria-label="اتكلم">${ic("mic", 38, 2)}</button><div class="sub" data-mic role="status">دوس واتكلم</div></div>
      <button class="btn">تمام</button>${n ? `<button type="button" class="btn soft" data-do="noteTask" data-id="${n.id}">حوّلها لمهمة</button><button type="button" class="btn danger" data-do="noteDel" data-id="${n.id}">امسح</button>` : ""}`, null, () => {
      if (mic) native("dictate.stop"); mic = null;
      const v = box.value.trim(); if (f.dataset.gone || v === start.trim()) return;
      if (n) v ? patch("notes", n.id, { body: v }) : del("notes", n.id); else if (v) { add("notes", { title: "", body: v, pinned: false, updated_at: new Date().toISOString() }); toast("اتحفظت"); }
    });
    const box = f.querySelector("textarea"), btn = f.querySelector(".mic"), say = f.querySelector("[data-mic]");
    submit = () => closeSheet();
    const state = (on, text) => { btn.classList.toggle("on", on); say.textContent = text; btn.setAttribute("aria-label", on ? "وقّف" : "اتكلم"); };
    const begin = async () => {
      base = box.value.trim(); mic = { got(e) {
        if (e.text != null) { box.value = (base ? base + " " : "") + e.text; box.scrollTop = 1e6; if (e.final) base = box.value.trim(); }
        if (e.error) { mic = null; state(false, e.error); } else if (e.end) { mic = null; state(false, "اتكتبت. دوس تاني عشان تكمّل"); }
      } };
      if (isPc()) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
      state(true, isPc() ? "شباك الإملاء بتاع الويندوز بيفتح فوق" : "بيسمعك، دوس لما تخلص");
      const r = await native("dictate.start");
      if (!r || !r.ok) { mic = null; state(false, (r && r.error) || "الكلام مش شغال هنا. اكتب بالكيبورد."); } else if (isPc()) { mic = null; setTimeout(() => state(false, "اتكلم، والكلام بيتكتب فوق"), 1500); }
    };
    btn.onclick = () => { if (mic) { native("dictate.stop"); state(false, "ثواني…"); } else begin(); };
    if (talk) begin();
  }

  const opts = (from, to, sel, two) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((v) => `<option value="${v}" ${v === sel ? "selected" : ""}>${two ? String(v).padStart(2, "0") : v}</option>`).join("");
  function alarmSheet(a) {
    const d = a ? { ...a, days: [...a.days] } : { hour: 7, minute: 0, days: [], label: "", mission: "math", mission_data: {}, snooze: 1, on_phone: true, on_pc: isPc(), enabled: true };
    const missions = () => ["math", "photo", "shake", "type"].map((m) => `<button type="button" class="mission ${d.mission === m ? "on" : ""}" aria-pressed="${d.mission === m}" data-m="${m}"><b>${MISSION[m][1]}</b><span class="small">${MISSION[m][2]}</span></button>`).join("");
    const f = sheet(`<h2>${a ? "تعديل المنبّه" : "منبّه جديد"}</h2><div class="card stack"><div class="time"><select name="h" aria-label="الساعة">${opts(1, 12, d.hour % 12 || 12)}</select><b style="font-size:40px">:</b><select name="m" aria-label="الدقيقة">${opts(0, 59, d.minute, 1)}</select><select class="ap" name="ap" aria-label="صباحًا أو مساءً"><option value="0" ${d.hour < 12 ? "selected" : ""}>ص</option><option value="12" ${d.hour >= 12 ? "selected" : ""}>م</option></select></div>
      <div class="days">${DAYS.map((x) => `<button type="button" class="day ${d.days.includes(x[0]) ? "on" : ""}" aria-pressed="${d.days.includes(x[0])}" aria-label="${x[2]}" data-d="${x[0]}">${x[1]}</button>`).join("")}</div><div class="sub" data-days style="text-align:center">${daysText(d.days)}</div></div>
      <h2>مش هيقف غير لما…</h2><div class="g2" data-ms>${missions()}</div><div data-photo></div>
      <label class="f">الاسم (لو حابب)<input class="in" name="label" maxlength="80" value="${esc(d.label)}" placeholder="زي: الشغل"></label>
      <label class="f">الغفوة<select class="in" name="snooze">${[[0, "من غير غفوة"], [1, "مرة واحدة، 5 دقايق"], [3, "3 مرات، 5 دقايق"]].map(([v, l]) => `<option value="${v}" ${d.snooze === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="pills" role="group" aria-label="يرن على">${[["on_phone", "الموبايل"], ["on_pc", "اللابتوب"]].map(([k, l]) => `<button type="button" class="pill ${d[k] ? "on" : ""}" aria-pressed="${d[k]}" data-on="${k}">${l}</button>`).join("")}</div>
      <div class="err" role="alert" data-err></div><button class="btn">حفظ</button>
      ${info.platform === "android" ? `<button type="button" class="btn soft" data-clock>اضبطه في ساعة الموبايل كمان</button><div class="sub" style="line-height:1.8">عشان لو الموبايل مقفول خالص، ساعته هي اللي تفتحه في الميعاد.</div>` : ""}
      ${a ? `<button type="button" class="btn danger" data-do="alarmDel" data-id="${a.id}">امسح المنبّه</button>` : ""}`);
    const time = () => ({ hour: +f.h.value % 12 + +f.ap.value, minute: +f.m.value });
    const photo = () => { const box = f.querySelector("[data-photo]"), has = d.mission_data.thumb;
      box.innerHTML = d.mission === "photo" ? `<div class="card row">${has ? `<img alt="الصورة المطلوبة" src="${esc(d.mission_data.thumb)}" style="width:72px;height:72px;border-radius:14px;object-fit:cover">` : ""}<span class="grow sub">${has ? "هتصوّر نفس الحاجة دي الصبح" : "صوّرها دلوقتي، والصبح صوّرها تاني من نفس المكان"}</span><button type="button" class="pill on" data-shot>${has ? "غيّرها" : "صوّر"}</button></div>` : ""; };
    photo();
    f.addEventListener("click", async (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.d) { const v = +b.dataset.d; d.days = d.days.includes(v) ? d.days.filter((x) => x !== v) : [...d.days, v]; b.classList.toggle("on"); b.setAttribute("aria-pressed", d.days.includes(v)); f.querySelector("[data-days]").textContent = daysText(d.days); }
      if (b.dataset.m) { d.mission = b.dataset.m; f.querySelector("[data-ms]").innerHTML = missions(); photo(); }
      if (b.dataset.on) { d[b.dataset.on] = !d[b.dataset.on]; b.classList.toggle("on"); b.setAttribute("aria-pressed", d[b.dataset.on]); }
      if ("shot" in b.dataset) { const r = await camera({ save: true }); if (r) { d.mission_data = r; photo(); } }
      if ("clock" in b.dataset) { const x = time(); native("alarm.system", { ...x, days: d.days, label: f.label.value || "محاميحو" }); toast("اتضبط في ساعة الموبايل"); }
    });
    submit = (fd) => {
      const err = f.querySelector("[data-err]"); err.textContent = "";
      if (d.mission === "photo" && !d.mission_data.ref) { err.textContent = "صوّر الحاجة الأول"; return; }
      if (!d.on_phone && !d.on_pc) { err.textContent = "اختار يرن على إيه"; return; }
      const row = { ...time(), days: d.days, label: fd.get("label").trim(), mission: d.mission, mission_data: d.mission === "photo" ? d.mission_data : {}, snooze: +fd.get("snooze"), on_phone: d.on_phone, on_pc: d.on_pc, enabled: true };
      a ? patch("alarms", a.id, row) : add("alarms", row);
      closeSheet(); pushAlarms(); const x = nextRing(row); toast("هيرن " + when(x));
      const p = (st.perms || []).find((q) => q.key === "alarm" && !q.ok); if (p && !isPc()) go("alarm");
    };
  }

  function exSheet(e) {
    const day0 = e ? t("fit_workout_days").find((x) => x.id === e.workout_day_id).weekday : at(ui.day || today()).getDay(), sel = new Set([day0]);
    const num = (n, l, v, max) => `<label class="f">${l}<input class="in" name="${n}" type="number" inputmode="decimal" min="0" max="${max}" step="any" value="${v || ""}"></label>`;
    const f = sheet(`<h2>${e ? "تعديل التمرين" : "تمرين جديد"}</h2><label class="f">اسم التمرين<input class="in" name="name" required maxlength="80" ${e ? "" : "autofocus"} value="${esc(e ? e.name_cache : "")}" placeholder="زي: ضغط" list="exn" autocomplete="off"></label><datalist id="exn">${Life.names.map((x) => `<option value="${x}">`).join("")}</datalist>
      <div class="g2">${num("sets", "كام مجموعة", e ? e.sets : 3, 30)}${num("reps", "كام عدّة", e ? e.reps : 12, 999)}${num("weight", "الوزن (كجم)", e ? +e.weight : "", 999)}${num("sec", "أو كام ثانية", e ? e.duration_sec : "", 7200)}</div>
      ${e ? "" : `<div class="sub">في أنهي أيام؟</div><div class="days">${DAYS.map((d) => `<button type="button" class="day ${sel.has(js(d[0])) ? "on" : ""}" aria-label="${d[2]}" aria-pressed="${sel.has(js(d[0]))}" data-d="${js(d[0])}">${d[1]}</button>`).join("")}</div>`}
      <button class="btn">حفظ</button>${e ? `<button type="button" class="btn danger" data-do="exDel" data-id="${e.id}">امسح التمرين</button>` : ""}`);
    f.addEventListener("click", (ev) => { const b = ev.target.closest("[data-d]"); if (!b) return; const v = +b.dataset.d; sel.has(v) ? sel.delete(v) : sel.add(v); b.classList.toggle("on"); b.setAttribute("aria-pressed", sel.has(v)); });
    submit = (d) => {
      const n = (k) => d.get(k) ? Math.max(0, +d.get(k)) || null : null, row = { name_cache: d.get("name").trim(), sets: Math.round(n("sets") || 1), reps: n("reps") && Math.round(n("reps")), weight: n("weight"), duration_sec: n("sec") && Math.round(n("sec")) };
      if (!row.name_cache) return;
      if (e) patch("fit_workout_exercises", e.id, row); else { if (!sel.size) sel.add(day0); sel.forEach((w) => { const dr = dayRow(w); add("fit_workout_exercises", { workout_day_id: dr.id, ...row, sort: t("fit_workout_exercises").filter((x) => x.workout_day_id === dr.id).length }); }); }
      closeSheet();
    };
  }

  function mealSheet(m) {
    const wd = page === "week" ? (ui.wd == null ? new Date().getDay() : ui.wd) : new Date().getDay(); let cat = m ? m.category : (() => { const h = new Date().getHours(); return h < 11 ? "breakfast" : h < 17 ? "lunch" : "dinner"; })(), rep = m ? (m.weekday == null ? "every" : "day") : page === "week" ? "day" : "once";
    const name = DAYS.find((d) => js(d[0]) === (m && m.weekday != null ? m.weekday : wd))[2];
    const f = sheet(`<h2>${m ? "تعديل الوجبة" : "وجبة جديدة"}</h2><div class="pills" data-c>${[["breakfast", "فطار"], ["lunch", "غدا"], ["dinner", "عشا"], ["snack_pm", "سناك"]].map(([k, l]) => `<button type="button" class="pill ${cat === k || (k === "snack_pm" && MEAL[cat] === "سناك") ? "on" : ""}" data-cat="${k}">${l}</button>`).join("")}</div>
      <label class="f">هتاكل إيه؟<input class="in" name="name" required maxlength="120" ${m ? "" : "autofocus"} value="${esc(m ? m.name : "")}" placeholder="زي: فول وبيض"></label><div class="chips" data-ideas></div>
      <label class="f">إمتى<select class="in" name="rep">${(m || page === "week" ? [] : [["once", "النهارده بس"]]).concat([["day", "كل " + name], ["every", "كل يوم"]]).map(([k, l]) => `<option value="${k}" ${rep === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <button class="btn">حفظ</button>${m ? `<button type="button" class="btn danger" data-do="mealDel" data-id="${m.id}">امسح الوجبة</button>` : ""}`);
    f.addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (!b) return; cat = b.dataset.cat; f.querySelectorAll("[data-cat]").forEach((x) => x.classList.toggle("on", x === b)); ideas(); });
    const ideas = () => { const mineToo = [...new Set(t("fit_meals").concat(t("fit_food_logs")).filter((x) => (MEAL[x.category || x.meal_category]) === MEAL[cat]).map((x) => x.name))]; $("[data-ideas]", f).innerHTML = [...new Set([...mineToo.slice(-4), ...Life.ideas(cat)])].slice(0, 8).map((x) => `<button type="button" class="chip" data-idea="${esc(x)}">${esc(x)}</button>`).join(""); };
    ideas(); f.addEventListener("click", (e) => { const b = e.target.closest("[data-idea]"); if (b) f.querySelector("[name=name]").value = b.dataset.idea; });
    submit = (d) => {
      const n = d.get("name").trim(), r = d.get("rep"); if (!n) return;
      if (r === "once") { add("fit_food_logs", { day: today(), meal_category: cat, name: n }); toast("اتسجلت"); }
      else { const row = { name: n, category: cat, weekday: r === "every" ? null : m && m.weekday != null ? m.weekday : wd }; m ? patch("fit_meals", m.id, row) : add("fit_meals", row); }
      closeSheet();
    };
  }

  // ---- actions ------------------------------------------------------------------------
  const find = (tb, id) => t(tb).find((x) => x.id === id);
  const undo = (tb, row, text) => toast(text, "رجّعها", () => { const { created_at, updated_at, ...r } = row; add(tb, r); if (tb === "alarms") pushAlarms(); });
  const online = async (fn) => { const r = await fn(); if (r.ok) { await CM.sync(); return r; } toast(r.status === 0 ? "محتاج نت" : "ما نفعش. جرّب تاني."); return r; };
  const A = {
    back, close: closeSheet, go: (d) => go(d.to),
    flip() { ui = { up: !ui.up, email: $("[name=email]").value, redraw: 1 }; render(); },
    async forgot() { const e = $("[name=email]").value.trim(); if (!e) { ui.err = "اكتب الإيميل الأول"; ui.redraw = 1; return render(); } const r = await CM.recover(e); ui = { email: e, err: r.ok ? "بعتنالك إيميل عشان تغيّر الباسورد" : r.error, redraw: 1 }; render(); },
    task(d) {
      const x = find("tasks", d.id), now = new Date().toISOString();
      // A repeating task moves on to its next day and leaves a finished copy behind.
      if (x.repeat && !x.done) { const was = x.due, c = add("tasks", { title: x.title, done: true, done_at: now, due: today() }); patch("tasks", x.id, { due: Life.nextDue(x.repeat, x.due, today()) }); toast(`المرة الجاية ${dueName(find("tasks", x.id).due)}`, "رجّعها", () => { patch("tasks", x.id, { due: was }); if (c) del("tasks", c.id); }); return; }
      patch("tasks", x.id, { done: !x.done, done_at: x.done ? null : now });
    },
    lateToday() { t("tasks").filter((x) => !x.done && x.due && x.due < today()).forEach((x) => patch("tasks", x.id, { due: today() })); },
    startOff() { CM.lsSet("mh:start", "off"); render(); },
    taskNew: (d) => taskSheet(null, d && d.due ? ago(-1) : null), taskEdit: (d) => taskSheet(find("tasks", d.id)), taskDel(d) { closeSheet(); undo("tasks", del("tasks", d.id), "اتمسحت"); },
    noteNew: (d) => noteSheet(null, d.mic), noteEdit: (d) => noteSheet(find("notes", d.id)), noteDel(d) { $(".sheet").dataset.gone = 1; closeSheet(); undo("notes", del("notes", d.id), "اتمسحت"); },
    pin(d) { const n = find("notes", d.id); closeSheet(); patch("notes", n.id, { pinned: !n.pinned }); },
    alarmNew: () => alarmSheet(), alarmEdit: (d) => alarmSheet(find("alarms", d.id)),
    alarmToggle(d) { const a = find("alarms", d.id); patch("alarms", a.id, { enabled: !a.enabled }); pushAlarms(); if (a.enabled) toast("هيرن " + when(nextRing(a))); },
    alarmDel(d) { closeSheet(); undo("alarms", del("alarms", d.id), "المنبّه اتمسح"); pushAlarms(); },
    async alarmTest() { const a = (nextAlarm() || { a: t("alarms")[0] }).a, r = await native("alarm.test", { alarm: a }); if (!r) startRing({ alarm: a, snoozes: 0, test: true }); },
    gymDay(d) { ui.day = d.day; render(); }, exNew: () => exSheet(), exEdit: (d) => exSheet(find("fit_workout_exercises", d.id)), exDel(d) { closeSheet(); undo("fit_workout_exercises", del("fit_workout_exercises", d.id), "التمرين اتمسح"); },
    train() { ui = {}; go("train"); }, exGo(d) { rest = null; ui.i = d.n === "" ? null : +d.n; ui.v = null; render(); },
    step(d) { const k = d.k, v = ui.v; v[k] = Math.max(0, Math.min(k === "w" ? 500 : 200, +(v[k] + +d.n).toFixed(2))); render(); },
    setDone(d) { const e = find("fit_workout_exercises", d.id); beep.c || beepReady(); logSet(e, e.duration_sec ? null : ui.v); },
    hold(d) { const e = find("fit_workout_exercises", d.id); beepReady(); rest = { go: "hold", e, until: Date.now() + e.duration_sec * 1000 }; runTimer(); render(); },
    restMore() { if (rest) { rest.until += 15000; render(); } }, restSkip() { const r = rest; rest = null; if (r && r.go === "hold") logSet(r.e); else render(); },
    restLen() { const l = [30, 60, 90, 120]; setPref({ rest_sec: l[(l.indexOf(pref().rest_sec) + 1) % l.length] }); },
    planNew() {
      let place = "h", used = false; const sel = new Set([6, 1, 3]), have = t("fit_workout_exercises").length;
      const f = sheet(`<h2>خطة تمرين جاهزة</h2><div class="chips" data-g="place"><button type="button" class="chip on" data-v="h">في البيت</button><button type="button" class="chip" data-v="g">في الجيم</button></div><div class="chips" data-g="used"><button type="button" class="chip on" data-v="">لسه ببدأ</button><button type="button" class="chip" data-v="1">متعوّد</button></div>
        <div class="sub">في أنهي أيام؟</div><div class="days">${DAYS.map((d) => `<button type="button" class="day ${sel.has(js(d[0])) ? "on" : ""}" aria-label="${d[2]}" aria-pressed="${sel.has(js(d[0]))}" data-d="${js(d[0])}">${d[1]}</button>`).join("")}</div>
        <p class="sub" style="line-height:1.8">خطة عامة. لو عندك إصابة أو حالة صحية أو حمل، اسأل دكتور الأول، ووقّف لو حسيت بألم.</p>${have ? `<p style="color:var(--pinkink)">هتتشال تمارينك الحالية وتتحط الخطة مكانها. تسجيلاتك القديمة هتفضل.</p>` : ""}<div class="err" role="alert"></div><button class="btn">اعمل الخطة</button>`);
      f.addEventListener("click", (e) => { const c = e.target.closest("[data-v]"), b = e.target.closest("[data-d]"); if (c) { const g = c.parentElement; g.querySelectorAll(".chip").forEach((q) => q.classList.toggle("on", q === c)); g.dataset.g === "place" ? place = c.dataset.v : used = !!c.dataset.v; } if (b) { const v = +b.dataset.d; sel.has(v) ? sel.delete(v) : sel.add(v); b.classList.toggle("on"); b.setAttribute("aria-pressed", sel.has(v)); } });
      submit = () => {
        if (!sel.size) { $(".sheet .err").textContent = "اختار يوم على الأقل"; return; }
        t("fit_workout_exercises").slice().forEach((x) => del("fit_workout_exercises", x.id)); t("fit_workout_days").filter((x) => x.title).forEach((x) => patch("fit_workout_days", x.id, { title: null }));
        Life.plan(place, [...sel], used).forEach((d) => { const r = dayRow(d.weekday); patch("fit_workout_days", r.id, { title: d.title }); d.list.forEach((x, i) => add("fit_workout_exercises", { workout_day_id: r.id, weight: null, ...x, sort: i })); });
        closeSheet(); go("gym"); toast("خطتك جاهزة");
      };
    },
    set(d) {
      const e = find("fit_workout_exercises", d.id), g = gym(today()), x = g.list.find((q) => q.e.id === e.id);
      if (x.n >= x.of) return g.sets.filter((q) => q.exercise_name === e.name_cache).forEach((q) => del("fit_session_sets", q.id));
      add("fit_session_sets", { session_id: session().id, exercise_name: e.name_cache, set_index: x.n + 1, planned_reps: e.reps || null, actual_reps: e.reps || null, planned_weight: e.weight || null, actual_weight: e.weight || null, done: true });
    },
    gymDone() { rest = null; const g = gym(today()); if (!g.sets.length) { if (page === "train") go("gym"); return; } patch("fit_workout_sessions", session().id, { finished_at: new Date().toISOString() }); if (page === "train") go("gym"); toast("برافو"); },
    dayName() { const day = ui.day || today(), g = gym(day); sheet(`<h2>اسم اليوم</h2><input class="in" name="v" maxlength="40" autofocus aria-label="اسم اليوم" value="${esc(g.title || "")}" placeholder="زي: صدر"><button class="btn">حفظ</button>`); submit = (d) => { patch("fit_workout_days", dayRow(at(day).getDay()).id, { title: d.get("v").trim() || null }); closeSheet(); }; },
    meal(d) { if (d.log) { const l = find("fit_food_logs", d.log); if (d.id) del("fit_food_logs", d.log); else { del("fit_food_logs", d.log); undo("fit_food_logs", l, "اتشالت"); } } else { const m = find("fit_meals", d.id); add("fit_food_logs", { day: today(), meal_category: m.category, name: m.name }); } },
    mealNew: () => mealSheet(), mealEdit: (d) => mealSheet(find("fit_meals", d.id)), mealDel(d) { closeSheet(); undo("fit_meals", del("fit_meals", d.id), "الوجبة اتمسحت"); },
    water() {
      sheet(`<h2>كام كوباية في اليوم؟</h2><div class="chips">${[6, 8, 10, 12].map((n) => `<button type="button" class="chip ${pref().water_cups === n ? "on" : ""}" data-w="${n}">${n}</button>`).join("")}</div><button class="btn soft">تمام</button>`, (f) => f.addEventListener("click", (e) => { const b = e.target.closest("[data-w]"); if (b) { setPref({ water_cups: +b.dataset.w }); closeSheet(); } })); submit = closeSheet; },
    waterOn() { const on = !pref().water_on; setPref({ water_on: on }); if (on) toast("هنفكّرك كل ساعتين، من 10 الصبح لـ10 بالليل"); },
    foodFill() { const l = Life.fillWeek(t("fit_meals"), new Date().getDate() % 7); if (!l.length) return; const ids = l.map((m) => (add("fit_meals", m) || {}).id); if (page !== "week") go("week"); toast("أسبوعك جاهز. دوس على أي وجبة تغيّرها", "شيلهم", () => ids.forEach((i) => i && del("fit_meals", i))); },
    dayCopy() {
      const from = ui.wd == null ? new Date().getDay() : ui.wd, sel = new Set(); const f = sheet(`<h2>انسخ أكل ${DOW(from)} لـ</h2><div class="days">${DAYS.map((d) => `<button type="button" class="day" aria-label="${d[2]}" aria-pressed="false" data-d="${js(d[0])}" ${js(d[0]) === from ? "disabled style='opacity:.3'" : ""}>${d[1]}</button>`).join("")}</div><p class="sub">اللي متسجل لنفس الوجبة في الأيام دي هيتبدّل.</p><button class="btn">انسخ</button>`);
      f.addEventListener("click", (e) => { const b = e.target.closest("[data-d]"); if (!b) return; const v = +b.dataset.d; sel.has(v) ? sel.delete(v) : sel.add(v); b.classList.toggle("on"); b.setAttribute("aria-pressed", sel.has(v)); });
      submit = () => { if (!sel.size) return; const src = t("fit_meals").filter((m) => m.weekday === from), cats = new Set(src.map((m) => m.category)); t("fit_meals").filter((m) => m.weekday != null && sel.has(m.weekday) && cats.has(m.category)).forEach((m) => del("fit_meals", m.id)); sel.forEach((w) => src.forEach((m) => add("fit_meals", { name: m.name, category: m.category, weekday: w }))); closeSheet(); toast("اتنسخ"); };
    },
    buy(d) { const x = find("shop_items", d.id); patch("shop_items", x.id, { done: !x.done }); },
    shopNew() { sheet(`<h2>محتاج إيه؟</h2><input class="in" name="v" maxlength="120" autofocus enterkeyhint="done" autocomplete="off" aria-label="محتاج إيه" placeholder="لبن، عيش، بيض"><button class="btn">ضيف</button>`); submit = (d) => { const l = d.get("v").split(/[،,\n]/).map((x) => x.trim()).filter(Boolean); if (!l.length) return; l.forEach((name) => add("shop_items", { name, done: false })); const i = $(".sheet [name=v]"); i.value = ""; i.focus(); toast("اتضاف"); }; },
    shopFill() { const l = Life.shopping(t("fit_meals"), t("shop_items").map((x) => x.name)); l.forEach((name) => add("shop_items", { name, done: false })); if (page !== "shop") go("shop"); toast(l.length ? `اتضاف ${many(l.length, "حاجة واحدة", "حاجتين", "حاجات", "حاجة")}` : "كله موجود في القايمة"); },
    shopClear() { const l = t("shop_items").filter((x) => x.done).map((x) => ({ ...x })); l.forEach((x) => del("shop_items", x.id)); toast("اتشالوا", "رجّعهم", () => l.forEach(({ id, name, done }) => add("shop_items", { id, name, done }))); },
    async shopShare() { const r = await native("share", { text: "المشتريات:\n" + t("shop_items").filter((x) => !x.done).map((x) => "- " + x.name).join("\n") }); if (isPc() && r) toast("اتنسخت. الصقها في أي شات"); },
    noteTask(d) { const n = find("notes", d.id); $(".sheet").dataset.gone = 1; closeSheet(); taskSheet(); const i = $(".sheet [name=v]"); i.value = String(n.title || n.body).split("\n")[0].slice(0, 300); i.dispatchEvent(new Event("input", { bubbles: true })); },
    cup(d) { const w = t("fit_water_logs").filter((x) => x.day === today()), cups = Math.min(pref().water_cups, Math.round(w.reduce((a, x) => a + x.ml, 0) / 250)), n = +d.n === cups ? cups - 1 : +d.n; if (n > cups) for (let i = cups; i < n; i++) add("fit_water_logs", { day: today(), ml: 250, logged_at: new Date().toISOString() }); else { let cut = (cups - n) * 250; for (const x of [...w].reverse()) { if (cut <= 0) break; del("fit_water_logs", x.id); cut -= x.ml; } if (cut < 0) add("fit_water_logs", { day: today(), ml: -cut }); } },
    weekDay(d) { ui.wd = +d.n; render(); },
    who(d) { ui.who = d.id; ui.all = 0; ui.hour = null; render(); }, ago(d) { ui.range = "day"; ui.ago = +d.n; ui.hour = null; render(); }, allApps() { ui.all = 1; render(); }, allSites(d) { fullList.add(d.id); render(); }, unfold(d) { const p = period(), a = Stats.build(src(), p.days, p.who).apps.find((x) => x.key === d.id); if (!a) return; const was = isIn(unfolded, a); a.keys.forEach((k) => was ? unfolded.delete(k) : unfolded.add(k)); render(); const b = document.querySelector(`.fold[data-id="${CSS.escape(d.id)}"]`); if (b) b.focus({ preventScroll: true }); },
    view(d) { ui = { view: d.id }; render(); $("main").scrollTop = 0; },
    goal() {
      const g = goal(), now = g ? g.minutes : 240, pick = [120, 180, 240, 300, 360];
      sheet(`<h2>هدف اليوم</h2><p class="sub" style="line-height:1.8">على كل أجهزتك مع بعض.</p><div class="pills">${pick.map((m) => `<button type="button" class="pill ${m === now ? "on" : ""}" data-m="${m}">${m / 60} ساعات</button>`.replace("2 ساعات", "ساعتين")).join("")}</div><div class="g2"><label class="f">ساعات<input class="in" name="h" type="number" min="0" max="23" inputmode="numeric" value="${Math.floor(now / 60)}"></label><label class="f">دقايق<input class="in" name="m" type="number" min="0" max="59" inputmode="numeric" value="${now % 60}"></label></div><div class="err" role="alert"></div><button class="btn">حفظ</button>${g ? `<button type="button" class="btn danger" data-do="goalDel">شيل الهدف</button>` : ""}`, (f) => f.addEventListener("click", (e) => { const b = e.target.closest("[data-m]"); if (!b) return; f.h.value = b.dataset.m / 60; f.m.value = 0; f.querySelectorAll("[data-m]").forEach((x) => x.classList.toggle("on", x === b)); }));
      submit = (d) => { const m = (+d.get("h") || 0) * 60 + (+d.get("m") || 0); if (m < 15) { $(".sheet .err").textContent = "أقل حاجة ربع ساعة"; return; } if (g) patch("usage_goals", g.id, { minutes: m }); else add("usage_goals", { minutes: m }); closeSheet(); };
    },
    goalDel() { closeSheet(); t("usage_goals").slice().forEach((g) => del("usage_goals", g.id)); toast("الهدف اتشال"); },
    range(d) { ui = { range: d.id, who: ui.who }; render(); }, hour(d) { ui.hour = +d.n; render(); }, app: (d) => appSheet(d.id), site: (d) => siteSheet(d.k, d.id),
    theme(d) { Theme.set(d.id); render(); },
    async sitesOn() { await native("sites.set", { on: !log.on }); await loadLog(); render(); },
    sitesClear: () => confirmSheet("تمسح سجل المواقع؟", "كل المواقع والصفحات المتسجلة على الجهاز ده هتتمسح، ومش هترجع.", "امسح السجل", async () => { await native("sites.clear"); await loadLog(); toast("السجل اتمسح"); }, 1),
    perm: (d) => native("perm.open", { key: d.key }),
    async startup() { await native("startup.set", { on: !st.startup }); refreshNative(); },
    updateSite: () => native("open", { url: "https://" + SITE }),
    async update() {
      if (upd && upd.pct != null) return; upd = { pct: 0 }; render();
      const r = await native("update", { url: updateFile.url, sha: updateFile.sha }) || { error: "network" };
      if (r.ok) upd = { text: "بيتركّب. التطبيق هيقفل ويفتح تاني" };
      else upd = { text: { permission: "اسمح لمحاميحو يركّب التحديث، وارجع دوس «حدّث» تاني", network: "النت قطع. جرّب تاني", busy: "ثواني وجرّب تاني", file: "الملف مش سليم. نزّلها من الموقع" }[r.error] || "ما نفعش. نزّلها من الموقع", site: !["permission", "network", "busy"].includes(r.error) };
      if (!layer.firstChild && !ring) render();
    },
    widget: async () => { const r = await native("widget.pin"); if (!r || !r.ok) toast("دوس مطوّلًا على الشاشة الرئيسية، وبعدين «ويدجت»، واختار محاميحو"); },
    goalOn: () => setPref({ goal_on: !pref().goal_on }), eveningOn: () => setPref({ evening_on: !pref().evening_on }),
    firstTask(d) { const x = find("tasks", d.id), was = (x.sort || 0) < 0; t("tasks").filter((y) => (y.sort || 0) < 0).forEach((y) => patch("tasks", y.id, { sort: 0 })); if (!was) patch("tasks", d.id, { sort: -1 }); },
    dayDone() { CM.lsSet("mh:evening", today()); go("home"); toast("تصبح على خير"); },
    pauseApp(d, b) { const p = period(), a = Stats.build(src(), p.days, p.who).apps.find((x) => x.key === d.id); if (!a) return; const have = pauseOf(a.keys); if (have) del("app_pauses", have.id); else addPause(a); b.setAttribute("aria-checked", String(!have)); },
    pauseDel(d) { undo("app_pauses", del("app_pauses", d.id), "الوقفة اتشالت"); },
    pauseNew() {
      const skip = /launcher|settings|dialer|explorer|محاميحو/i, list = Stats.build(src(), span(0, 7), "all").apps.filter((a) => !pauseOf(a.keys) && !skip.test(a.key + a.label)).slice(0, 25);
      sheet(`<h2>أنهي تطبيق؟</h2>${list.length ? `<div class="card tight">${list.map((a) => `<button type="button" class="line" data-pick="${esc(a.key)}">${icon(a)}<b class="n grow" dir="auto">${esc(a.label)}</b><span class="sub">${dur(a.sec)}</span></button>`).join("")}</div>` : `<p class="sub">هتلاقي تطبيقاتك هنا بعد ما تستخدم الجهاز شوية.</p>`}<button class="btn soft">رجوع</button>`, (f) => f.addEventListener("click", (e) => { const b = e.target.closest("[data-pick]"); if (!b) return; addPause(list.find((a) => a.key === b.dataset.pick)); closeSheet(); toast("الوقفة هتشتغل من المرة الجاية"); }));
      submit = closeSheet;
    },
    device(d) {
      const x = CM.x.devices.find((q) => q.id === d.id), here = x.id === st.device_id, p = CM.x.partner;
      sheet(`<h2>${here ? "الجهاز ده" : "الجهاز"}</h2><label class="f">الاسم<input class="in" name="v" maxlength="60" required value="${esc(x.name)}"></label><button class="btn">حفظ</button>${here ? "" : p ? `<div class="sub" style="line-height:1.8">مش هينفع تشيل جهاز طول ما ${esc(p.name || "حد")} بيقفلك.</div>` : `<button type="button" class="btn danger" data-do="deviceDel" data-id="${x.id}">شيل الجهاز</button>`}`);
      submit = async (f) => { const v = f.get("v").trim(); closeSheet(); if (v) await online(() => CM.api("PATCH", `/rest/v1/devices?id=eq.${x.id}`, { name: v }, "return=minimal")); };
    },
    deviceDel(d) { const x = CM.x.devices.find((q) => q.id === d.id); confirmSheet(`تشيل «${esc(x.name)}»؟`, "أرقام استخدامه وقفل تطبيقاته هيتمسحوا. لو دخلت عليه بحسابك تاني هيرجع من الأول.", "شيل الجهاز", () => online(() => CM.api("DELETE", `/rest/v1/devices?id=eq.${x.id}`)), 1); },
    unlock(d) { const ids = (CM.x.rules || []).filter((r) => (r.package_name || r.app_id) === d.key).map((r) => r.id); online(async () => { let r = { ok: true }; if (ids.length) r = await CM.api("DELETE", `/rest/v1/app_rules?id=in.(${ids.join(",")})`); return r.ok ? CM.api("DELETE", `/rest/v1/usage_limits?app_key=eq.${encodeURIComponent(d.key)}`) : r; }).then((r) => r.ok && toast("هيفتح خلال دقيقة")); },
    invite() {
      sheet(`<h2>مين هيقفلك؟</h2><label class="f">اسمه<input class="in" name="v" maxlength="40" required autofocus placeholder="زي: أحمد"></label><p class="sub" style="line-height:1.8">بعد ما يوافق، مش هتقدر تفتح التطبيقات اللي بيقفلها. ولو لغيته، الإلغاء بيتنفذ بعد 24 ساعة.</p><div class="err" role="alert"></div><button class="btn">هات الكود</button>`);
      submit = async (d) => { const n = d.get("v").trim(); if (!n) return; const r = await CM.rpc("create_lock_invite", { p_name: n }); if (!r.ok || !r.data.ok) { const e = $(".sheet .err"); if (e) e.textContent = r.status === 0 ? "محتاج نت" : r.data && r.data.error === "has_partner" ? "فيه حد بيقفلك فعلًا" : "ما نفعش. جرّب تاني."; return; }
        const text = `${n}، عاوزك تقفلي التطبيقات اللي بتضيّع وقتي. افتح https://${LOCK_URL} واعمل حساب واكتب الكود: ${r.data.code}`;
        sheet(`<h2>ابعت الكود لـ ${esc(n)}</h2><div class="card code">${r.data.code}</div><p style="line-height:1.9;color:var(--ink2)">يفتح <b dir="ltr">${LOCK_URL}</b> من عنده ويكتبه. الكود شغال 15 دقيقة.</p><button class="btn">ابعته</button><button type="button" class="btn soft" data-do="close">تمام</button>`);
        submit = async () => { const s = await native("share", { text }); if (!s || !s.ok) { try { await navigator.clipboard.writeText(text); toast("اتنسخ. الصقه في رسالة."); } catch { toast("اكتبله الكود بنفسك"); } } };
        const poll = setInterval(async () => { if (!$(".code", layer)) return clearInterval(poll); await CM.sync(); if (CM.x.partner) { clearInterval(poll); closeSheet(); toast(`${n} وافق`); } }, 5000); };
    },
    endPartner() { const p = CM.x.partner; confirmSheet(`تلغي صلاحية ${esc(p.name || "الشخص ده")}؟`, "الإلغاء هيتنفذ بعد 24 ساعة. لحد وقتها كل حاجة هتفضل مقفولة، وتقدر ترجع في كلامك.", "ابدأ الإلغاء", () => online(() => CM.rpc("cancel_lock_partner", { p_cancel: true })), 1); },
    shareStats() { const p = CM.x.partner, on = !p.share_stats, go = () => online(() => CM.rpc("set_share_stats", { p_on: on })); if (on) confirmSheet(`${esc(p.name || "الشخص ده")} يشوف تحليلاتك؟`, "هيشوف من الموقع وقت كل تطبيق وساعات اليوم وآخر 30 يوم على كل أجهزتك. تقدر توقفها في أي وقت.", "شغّلها", go); else go(); },
    keepPartner: () => online(() => CM.rpc("cancel_lock_partner", { p_cancel: false })),
    signOut() { confirmSheet("تخرج من حسابك؟", CM.pending ? "فيه حاجات لسه ما اتبعتتش وهتضيع لو خرجت دلوقتي." : "كل حاجة محفوظة على حسابك. القفل وحساب الاستخدام هيفضلوا شغالين على الجهاز.", "اخرج", () => { CM.signOut(); native("alarms.set", { alarms: [], pending: false }); page = "home"; stack = []; ui = {}; render(); }, 1); },
  };
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-do]"); if (b && !b.disabled) { const f = A[b.dataset.do]; if (f) f(b.dataset, b); } else if (e.target.classList.contains("veil")) closeSheet(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !ring) closeSheet() || (stack.length && back()); if (e.key === "Tab" && layer.firstChild) { const l = [...layer.querySelectorAll("button,input,select,textarea")].filter((x) => !x.disabled), a = document.activeElement; if (e.shiftKey && a === l[0]) { e.preventDefault(); l.at(-1).focus(); } else if (!e.shiftKey && a === l.at(-1)) { e.preventDefault(); l[0].focus(); } } });
  document.addEventListener("submit", async (e) => {
    e.preventDefault(); const d = new FormData(e.target);
    if (e.target.dataset.form === "sheet") return submit(d);
    if (ui.busy) return; ui = { ...ui, email: d.get("email"), err: "", busy: 1, redraw: 1 }; render();
    const r = await CM.signIn(d.get("email"), d.get("pw"), ui.up);
    ui = { up: r.confirm ? 0 : ui.up, email: d.get("email"), err: r.ok ? "" : r.error, redraw: 1 };
    if (r.ok) { page = "home"; ui = {}; render(); CM.sync().then(link); } else render();
  });
  CM.back = () => { if (ring) return true; if (closeSheet()) return true; if (CM.session && (stack.length || page !== "home")) { back(); return true; } return false; };

  // ---- camera -----------------------------------------------------------------------------
  const camError = "الكاميرا مش راضية تفتح. اسمح بيها من إعدادات التطبيق.";
  async function openCam(video) {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 960 }, height: { ideal: 1280 } } });
    video.srcObject = s; video.muted = true; video.setAttribute("playsinline", ""); await video.play(); return () => s.getTracks().forEach((x) => x.stop());
  }
  function camera() {
    return new Promise(async (done) => {
      await native("perm.camera");
      const v = document.createElement("div"); v.className = "veil"; v.style.zIndex = 12;
      v.innerHTML = `<div class="sheet"><h2>صوّر حاجة بعيدة عن السرير</h2><div class="cam"><video></video></div><p class="sub" style="line-height:1.8">اختار حاجة شكلها ثابت ومليانة تفاصيل، زي الحوض أو البوتاجاز. نوّر المكان.</p><div class="err" role="alert"></div><button type="button" class="btn">صوّر</button><button type="button" class="btn soft">رجوع</button></div>`;
      document.body.append(v); const vid = v.querySelector("video"), err = v.querySelector(".err"), [shot, no] = v.querySelectorAll("button"); let stop = () => {};
      const end = (r) => { stop(); v.remove(); done(r); };
      no.onclick = () => end(null);
      shot.onclick = () => { if (!vid.videoWidth) return; const ref = Match.reference(vid, vid.videoWidth, vid.videoHeight); if (Match.plain(ref)) { err.textContent = "الصورة فاضية أو ضلمة. اختار حاجة فيها تفاصيل أكتر."; return; }
        const c = document.createElement("canvas"), s = Math.min(vid.videoWidth, vid.videoHeight); c.width = c.height = 160; c.getContext("2d").drawImage(vid, (vid.videoWidth - s) / 2, (vid.videoHeight - s) / 2, s, s, 0, 0, 160, 160); end({ ref, thumb: c.toDataURL("image/jpeg", .7) }); };
      try { stop = await openCam(vid); if (!v.isConnected) stop(); } catch { err.textContent = camError; shot.disabled = true; }
    });
  }

  // ---- the alarm is ringing -------------------------------------------------------------------
  const LINES = ["النهارده يوم جديد وانا صاحي", "هقوم دلوقتي وابدأ يومي", "الصبح بدري احلى وقت في اليوم", "انا صحيت ومش هرجع انام"];
  const plain = (s) => s.trim().replace(/[\u064B-\u0652]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ");
  function sums(hard) {
    const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1)), k = r(0, 2);
    if (k === 0) { const a = r(12, hard ? 89 : 49), b = r(12, hard ? 89 : 49); return [`${a} + ${b}`, a + b]; }
    if (k === 1) { const a = r(3, hard ? 19 : 9), b = r(3, 9); return [`${a} × ${b}`, a * b]; }
    const a = r(31, hard ? 150 : 90), b = r(11, 30); return [`${a} − ${b}`, a - b];
  }
  function startRing(d) {
    if (ring && ring.alarm.id === d.alarm.id) return;
    endCam(); const a = d.alarm; let m = MISSION[a.mission] ? a.mission : "math";
    if (m === "photo" && (isPc() || !a.mission_data || !a.mission_data.ref)) m = "math";
    if (m === "shake" && isPc()) m = "math";
    ring = { alarm: a, left: d.snoozes == null ? a.snooze : d.snoozes, test: d.test, m, n: m === "math" ? 3 : 1, i: 0, a: "", q: sums(), shakes: 0, line: LINES[Math.floor(Math.random() * LINES.length)] };
    drawRing(); native("ring.ready");
  }
  let stopCam = null; function endCam() { if (stopCam) stopCam(); stopCam = null; }
  function hardMath() { endCam(); ring.m = "math"; ring.n = 5; ring.i = 0; ring.a = ""; ring.q = sums(1); drawRing(); }
  function solved() { endCam(); ring.done = true; native("alarm.stop"); drawRing(); }
  function drawRing() {
    let e = $(".ring"); if (!e) { e = document.createElement("div"); e.className = "ring"; e.setAttribute("role", "alertdialog"); document.body.append(e); }
    const r = ring, top = (msg) => `<div style="text-align:center"><h1>${clock(r.alarm.hour, r.alarm.minute).replace(/ .$/, "")}</h1><div style="font-size:17px;font-weight:500">${r.alarm.label ? esc(r.alarm.label) + "<br>" : ""}${msg}</div></div>`;
    const snooze = r.left > 0 && !r.test ? `<button class="btn ghost" data-r="snooze">5 دقايق كمان (باقي ${r.left})</button>` : r.test ? `<button class="btn ghost" data-r="quit">وقف التجربة</button>` : "";
    if (r.done) e.innerHTML = `<div class="wht" style="margin-block:auto;padding:40px 20px"><div style="font-size:28px;font-weight:700">${new Date().getHours() < 12 ? "صباح الخير" : "برافو"}</div><div style="margin-top:8px">المنبّه وقف. يومك جاهز.</div></div><button class="btn dark" data-r="open">افتح يومي</button>`;
    else if (r.m === "math") e.innerHTML = `${top("حل المسائل عشان يقف")}<div class="dots" aria-label="${r.i} من ${r.n}">${Array.from({ length: r.n }, (_, i) => `<i class="${i < r.i ? "on" : ""}"></i>`).join("")}</div><div class="wht"><div class="q">${r.q[0]}</div><div class="ans" role="status">${r.a || (r.bad ? "غلط" : "؟")}</div></div><div class="keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, "del", 0, "ok"].map((k) => `<button data-k="${k}" class="${k === "del" ? "d" : k === "ok" ? "o" : ""}" ${k === "del" ? 'aria-label="مسح"' : ""}>${k === "del" ? "⌫" : k === "ok" ? "تم" : k}</button>`).join("")}</div>${snooze}`;
    else if (r.m === "type") e.innerHTML = `${top("اكتب الجملة دي عشان يقف")}<div class="wht" style="font-size:22px;font-weight:700;line-height:1.7">${r.line}</div><textarea class="in" style="background:#fff;color:#12201C;border:0;min-height:110px" aria-label="اكتب الجملة"></textarea><button class="btn dark" data-r="typed">تم</button><div role="alert" style="text-align:center;font-weight:600">${r.bad ? "مش زيها. راجعها." : ""}</div>${snooze}`;
    else if (r.m === "shake") e.innerHTML = `${top("هز الموبايل جامد")}<div class="wht" style="margin-block:auto"><div class="q" style="font-size:72px" role="status" data-s>${30 - r.shakes}</div></div><button class="btn ghost" data-r="hard">مش بيعد؟ حل 5 مسائل</button>${snooze}`;
    else { e.innerHTML = `${top("صوّر نفس الحاجة")}<div class="cam"><video></video><img class="ref" alt="الصورة المطلوبة" src="${esc(r.alarm.mission_data.thumb)}"></div><div role="status" data-s style="text-align:center;font-weight:600">وجّه الكاميرا عليها</div><button class="btn ghost" data-r="hard">مش نافعة؟ حل 5 مسائل</button>${snooze}`; look(e); }
    if (r.m === "type" && !r.done) e.querySelector("textarea").focus();
  }
  async function look(e) {
    const v = e.querySelector("video"), say = e.querySelector("[data-s]"), mine = ring;
    try { const s = await openCam(v); if (ring !== mine || ring.m !== "photo") return s(); let hits = 0, off = false; stopCam = () => { off = true; s(); };
      const tick = () => { if (off) return; if (v.videoWidth) { const x = Match.score(ring.alarm.mission_data.ref, v, v.videoWidth, v.videoHeight); hits = x >= Match.PASS ? hits + 1 : 0; say.textContent = x >= Match.PASS ? "ثبّتها…" : x > Match.PASS - .1 ? "قربت. ظبّط المكان شوية" : "وجّه الكاميرا عليها"; if (hits >= 3) return solved(); } setTimeout(tick, 350); }; tick();
    } catch { say.textContent = "الكاميرا مش راضية تفتح. حل المسائل."; }
  }
  let lastShake = 0, was = 0;
  window.addEventListener("devicemotion", (e) => {
    if (!ring || ring.m !== "shake" || ring.done) return; const g = e.accelerationIncludingGravity || {}, f = Math.abs(Math.hypot(g.x || 0, g.y || 0, g.z || 0) - 9.8), now = Date.now();
    if (f > 9 && was <= 9 && now - lastShake > 180) { lastShake = now; ring.shakes++; const s = $(".ring [data-s]"); if (s) s.textContent = Math.max(0, 30 - ring.shakes); if (ring.shakes >= 30) solved(); } was = f;
  });
  function closeRing() { endCam(); const e = $(".ring"); if (e) e.remove(); ring = null; }
  function key(k) {
    const r = ring; if (!r || r.m !== "math" || r.done) return;
    if (k === "del") r.a = r.a.slice(0, -1); else if (k === "ok") { if (!r.a) return; if (+r.a === r.q[1]) { r.i++; r.bad = 0; r.q = sums(r.n > 3); } else r.bad = 1; r.a = ""; if (r.i >= r.n) return solved(); } else if (r.a.length < 4) { r.a += k; r.bad = 0; }
    drawRing(); const b = $(`.ring [data-k="${k}"]`); if (b) b.focus();
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".ring button"); if (!b) return;
    if (b.dataset.k) return key(b.dataset.k);
    const k = b.dataset.r;
    if (k === "hard") hardMath();
    if (k === "typed") { if (plain($(".ring textarea").value) === plain(ring.line)) solved(); else { ring.bad = 1; const v = $(".ring textarea").value; drawRing(); $(".ring textarea").value = v; } }
    if (k === "snooze") { native("alarm.snooze"); closeRing(); }
    if (k === "quit") { native("alarm.stop"); closeRing(); }
    if (k === "open") { closeRing(); native("ring.closed"); go("home"); }
  });
  document.addEventListener("keydown", (e) => { if (!ring || ring.m !== "math") return; if (/^\d$/.test(e.key)) key(e.key); else if (e.key === "Backspace") key("del"); else if (e.key === "Enter" && !(document.activeElement || {}).dataset?.r) { e.preventDefault(); key("ok"); } });

  // ---- start ------------------------------------------------------------------------------------
  let refreshing = 0;
  async function refreshNative() {
    if (refreshing) return; refreshing = 1;
    const [s, u] = await Promise.all([native("status"), native("usage", { days: 7 })]); refreshing = 0;
    if (s) st = s; if (u && u.days) mine = u.days;
    // One-time alarms that rang are over: switch them off on every device.
    if (s && s.fired && s.fired.length && CM.session && CM.x.at) { s.fired.forEach((id) => { const a = find("alarms", id); if (a && a.enabled && !a.days.length) patch("alarms", id, { enabled: false }); }); pushAlarms(); native("alarm.fired.ack", { ids: s.fired }); }
    if (!layer.firstChild && !ring) render();
  }
  // Signing in is the link: same account, same person, no codes to copy.
  let linking = 0;
  async function link() {
    if (linking || !CM.hasNative || !CM.session) return; linking = 1;
    try {
      const s = await native("status"); if (!s) return; st = s;
      const known = !CM.x.devices || !s.device_id || CM.x.devices.some((d) => d.id === s.device_id);
      if (s.linked && !s.rejected && known) return;
      const b = await native("link.begin"); if (!b || !b.code) return;
      const c = await CM.api("POST", "/functions/v1/command-engine/pair/claim", { code: b.code, device_name: b.name });
      if (!c.ok) return;
      const f = await native("link.finish"); if (f && f.ok) { await refreshNative(); await CM.sync(); }
    } finally { linking = 0; }
  }
  const newer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  let updateFile = null;
  async function checkUpdate() { try { const r = await fetch("https://api.github.com/repos/fatmakhaled5445-glitch/controlme/releases/latest", { cache: "no-store" }); const j = await r.json(), v = j.tag_name.replace(/^v/, ""); if (/^[\d.]+$/.test(v) && newer(v, info.version)) { updateTo = v; const f = (j.assets || []).find((x) => x.name === (isPc() ? "controlme-setup.exe" : "controlme.apk")); updateFile = f && /^sha256:[0-9a-f]{64}$/.test(f.digest || "") ? { url: f.browser_download_url, sha: f.digest.slice(7) } : null; if (!layer.firstChild) render(); } } catch { /* next time */ } }
  let sent = "", told = "";
  // What the phone and the computer need to remind by themselves.
  function pushDaily() {
    if (!CM.hasNative || !CM.session || !CM.x.at) return; const p = pref(), g = goal(), l = openTasks();
    const others = (CM.x.usage || []).filter((u) => u.day === today() && u.device_id !== st.device_id && (CM.x.devices || []).some((d) => d.id === u.device_id)).reduce((a, u) => a + u.seconds, 0);
    const d = { goal: g ? g.minutes : 0, others, next: l[0] ? l[0].title : "", left: l.length, remind: t("tasks").filter((x) => !x.done && x.due && x.remind_min != null).map((x) => ({ id: x.id, title: x.title, at: +new Date(x.due + "T00:00:00") + x.remind_min * 6e4 })).filter((x) => x.at > Date.now() - 18e5 && x.at < Date.now() + 7 * 864e5).sort((a, b) => a.at - b.at).slice(0, 50), water: (() => { const w = t("fit_water_logs").filter((x) => x.day === today()); return { on: !!p.water_on, of: p.water_cups, cups: Math.round(w.reduce((a, x) => a + x.ml, 0) / 250), last: Math.max(0, ...w.map((x) => +new Date(x.logged_at || 0))) }; })(), done: doneToday().length, evening_on: p.evening_on, evening_min: p.evening_min, goal_on: p.goal_on, pauses: t("app_pauses").map((x) => ({ label: x.label, keys: x.keys })) }, s = JSON.stringify(d).replace(/"last":\d+/, "") + today();
    if (s !== told) { told = s; native("daily.set", { daily: d }); }
  }
  CM.changed.push(() => {
    if (CM.failed) { CM.failed = 0; toast("فيه حاجة ما اتحفظتش. راجعها."); }
    pushDaily();
    const now = JSON.stringify(t("alarms")) + CM.pending; if (CM.session && CM.x.at && now !== sent) { sent = now; pushAlarms(); }
    if (!layer.firstChild && !ring) render();
  });
  CM.on("ring", startRing);
  CM.on("ring.over", () => closeRing());
  CM.on("dictate", (e) => mic && mic.got(e));
  Theme.changed = (dark) => native("theme", { dark });
  CM.on("dark", (d) => Theme.system(!!d.dark));
  CM.on("resume", () => { refreshNative(); loadLog(); CM.sync().then(link).then(saveHabits); });
  const openAt = (p) => { if (p === "habits") { go("usage"); ui.view = "habits"; render(); } else if (PAGES[p]) go(p); };
  CM.on("open", (d) => openAt(d.page));
  CM.on("update", (d) => { if (d.pct != null) upd = { pct: d.pct }; else if (d.state === "asked") upd = { text: "وافق على التثبيت من الشاشة اللي ظهرت" }; else if (d.state === "cancelled") upd = { text: "اتلغى. دوس «حدّث» لما تحب" }; else if (d.state === "failed") upd = { text: "الموبايل رفض التثبيت", site: 1 }; if (!layer.firstChild && !ring) render(); });
  document.addEventListener("input", (e) => { if (!e.target.matches("[data-find]")) return; ui.q = e.target.value; const q = ui.q.trim().toLowerCase(); app.querySelectorAll("[data-text]").forEach((c) => { c.hidden = !!q && !c.dataset.text.includes(q); }); });
  document.addEventListener("change", (e) => { if (e.target.matches("[data-evening]")) { setPref({ evening_min: +e.target.value }); toast("تمام"); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshNative(); CM.sync().then(link); } });
  window.addEventListener("online", () => CM.sync());
  setInterval(() => { if (!document.hidden) { refreshNative(); if (page === "usage") loadLog(); CM.sync(); } }, 60000);
  (async () => {
    info = (await native("info")) || window.CM_TEST_INFO || info;
    if (info.dark != null) Theme.system(!!info.dark); else Theme.changed(Theme.dark);
    await CM.start(info); render(); loadLog();
    if (info.ring) startRing(info.ring);
    if (info.open) openAt(info.open);
    await refreshNative();
    if (CM.session && !info.ring) { await CM.sync(); await link(); saveHabits(); }
    if (info.version && CM.hasNative) checkUpdate();
  })();
})();
