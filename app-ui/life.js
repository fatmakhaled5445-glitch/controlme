// Tasks written the way people talk, ready-made workouts and meals.
// No drawing in here, so it can be tested (tests/app-ui/life.mjs).
(function (root) {
  "use strict";
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const plus = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return iso(d); };
  const dow = (day) => new Date(day + "T12:00:00").getDay();

  // ---- «بكرة الساعة 5 أكلم أحمد» ----------------------------------------------------
  const B = "(?:^|\\s)", E = "(?=$|[\\s،,.!؟])", rx = (s) => new RegExp(B + "(?:" + s + ")" + E);
  const WEEK = [["(?:ال)?[أاإ]حد", 0], ["(?:ال)?[إا]?[تث]نين", 1], ["(?:ال)?[تث]لا[تث](?:اء|اءً)?", 2], ["(?:ال)?[أا]ربع(?:اء)?", 3], ["(?:ال)?خميس", 4], ["(?:ال)?جمعة|(?:ال)?جمعه", 5], ["(?:ال)?سبت", 6]];
  const NUM = [["واحدة|واحده|واحد", 1], ["اتنين|إتنين|اثنين|[تث]ن[تي]ين", 2], ["تلاتة|تلاته|ثلاثة|تلات", 3], ["[أا]ربعة|[أا]ربعه|[أا]ربع", 4], ["خمسة|خمسه|خمس", 5], ["ستة|سته|ست", 6], ["سبعة|سبعه|سبع", 7], ["تمانية|تمانيه|ثمانية|تمن", 8], ["تسعة|تسعه|تسع", 9], ["عشرة|عشره|عشر", 10], ["حداشر|[إا]حدى عشر", 11], ["[إا]?[تط]ناشر|اتناشر", 12]];
  const numRx = "\\d{1,2}|" + NUM.map((x) => x[0]).join("|"), numOf = (s) => /^\d/.test(s) ? +s : (NUM.find((x) => new RegExp("^(?:" + x[0] + ")$").test(s)) || [0, NaN])[1];
  const AM = "الصبح|صباحا|صباحًا|الفجر|ص", PM = "بالليل|بليل|مساء|مساءً|بالنهار|العصر|المغرب|العشا|العشاء|الضهر|الظهر|م";
  function parse(text, now) {
    now = now || new Date(); const today = iso(now);
    let s = " " + String(text).replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\s+/g, " ").trim(); const whole = s.trim();
    let due = null, min = null, repeat = null; const cut = (m) => { s = (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)).replace(/\s+/g, " "); };
    let m;
    if ((m = s.match(rx("كل\\s+يوم")))) { const d = WEEK.find((w) => new RegExp("^\\s*(?:" + w[0] + ")" + E).test(s.slice(m.index + m[0].length))); if (!d) { repeat = "day"; cut(m); } }
    if (!repeat) for (const [w, n] of WEEK) if ((m = s.match(rx("كل\\s+(?:يوم\\s+)?(?:" + w + ")")))) { repeat = "w:" + n; cut(m); break; }
    if (!repeat && (m = s.match(rx("كل\\s+[أا]سبوع")))) { repeat = "w:" + now.getDay(); cut(m); }
    // in a while
    if ((m = s.match(rx("بعد\\s+(?:(نص|نصف|ربع)\\s+ساعة|(ساعتين)|(ساعة)(\\s+ونص)?|(" + numRx + ")\\s+(ساعات|دقيقة|دقايق|دقائق))")))) {
      const n = m[1] ? (m[1] === "ربع" ? 15 : 30) : m[2] ? 120 : m[3] ? (m[4] ? 90 : 60) : numOf(m[5]) * (m[6] === "ساعات" ? 60 : 1);
      if (n > 0) { const d = new Date(+now + n * 6e4); due = iso(d); min = d.getHours() * 60 + d.getMinutes(); cut(m); }
    }
    if (due == null) {
      if ((m = s.match(rx("بعد\\s+بكر[ةه]")))) { due = plus(today, 2); cut(m); }
      else if ((m = s.match(rx("بكر[ةه]|غدا|غدًا")))) { if (!/غدا/.test(m[0]) || m.index === 0) { due = plus(today, 1); cut(m); } }
      else if ((m = s.match(rx("النهارد[ةه]|الليلة|الليله")))) { due = today; cut(m); }
      else if (!repeat) for (const [w, n] of WEEK) if ((m = s.match(rx("(?:يوم\\s+)?(?:" + w.replace(/\(\?:ال\)\?/g, "ال") + ")(?:\\s+(?:الجاي|الجاية|اللي جاي))?")))) { due = plus(today, ((n - now.getDay() + 6) % 7) + 1); cut(m); break; }
    }
    // the hour
    if (min == null && (m = s.match(rx("(?:على\\s+)?الساع[ةه]\\s+(" + numRx + ")(?::(\\d{2}))?(?:\\s+(ونص|ونصف|وربع|وتلت|[إا]لا\\s+ربع|[إا]لا\\s+تلت))?(?:\\s*(" + AM + "|" + PM + "))?")))) {
      let h = numOf(m[1]), x = m[2] ? +m[2] : 0, late = 0; const part = m[3] || "", side = m[4] || "";
      if (h >= 0 && h <= 23 && x < 60) {
        if (/ونص/.test(part)) x = 30; else if (/وربع/.test(part)) x = 15; else if (/وتلت/.test(part)) x = 20;
        if (h >= 1 && h <= 12) {
          const night = /ليل/.test(side) && (h === 12 || h <= 4);
          if (night) { h %= 12; late = 1; }
          else if (new RegExp("^(?:" + AM + ")$").test(side)) h %= 12;
          else if (side) h = h % 12 + 12;
          else if (h === 12) h = 12;
          else if (h <= 7) h += 12;
          else if ((due || today) === today && !repeat && h * 60 + x <= now.getHours() * 60 + now.getMinutes()) h += 12;
        }
        min = h * 60 + x; if (/لا\s+ربع/.test(part)) min -= 15; if (/لا\s+تلت/.test(part)) min -= 20; min = (min + 1440) % 1440;
        if (late) due = plus(due || today, 1);
        cut(m);
        if (due == null && !repeat) due = min <= now.getHours() * 60 + now.getMinutes() ? plus(today, 1) : today;
      }
    }
    if (repeat && due == null) due = first(repeat, today, min != null && min <= now.getHours() * 60 + now.getMinutes());
    const title = s.trim().replace(/^[،,.\s]+|[،,\s]+$/g, "").replace(/^(?:فكرني|فكّرني|فكريني)\s+(?:ب|إني\s+|اني\s+)?/, "");
    return title ? { title, due, min, repeat } : { title: whole, due: null, min: null, repeat: null };
  }
  const first = (rep, day, skip) => { for (let i = skip ? 1 : 0; i < 9; i++) { const d = plus(day, i); if (rep === "day" || +rep.slice(2) === dow(d)) return d; } return day; };
  // The next time after it was done: never in the past, however late it was.
  const nextDue = (rep, due, today) => first(rep, (due && due > today ? due : today), true);

  // ---- workouts --------------------------------------------------------------------------
  // [name, where, reps or -seconds, how]
  const EX = {
    squat: ["سكوات", "h", 12, "رجلك بعرض كتفك، وانزل كأنك هتقعد على كرسي. ضهرك مفرود وكعبك في الأرض."],
    chair: ["سكوات على كرسي", "h", 10, "اقعد على الكرسي بالراحة وقوم من غير إيدك."],
    push: ["ضغط", "h", 8, "جسمك خط واحد، وانزل بصدرك لقرب الأرض."],
    knee: ["ضغط على الركبة", "h", 10, "ركبتك على الأرض وضهرك مفرود. أسهل من الضغط العادي."],
    bridge: ["رفع الحوض", "h", 15, "نام على ضهرك واثني ركبتك، وارفع حوضك وثبّت ثانية."],
    lunge: ["لانجز", "h", 10, "خطوة لقدام وانزل بركبتك اللي ورا، وبدّل رجلك."],
    plank: ["بلانك", "h", -30, "على كوعك وصوابع رجلك، وبطنك مشدودة."],
    climb: ["تسلق الجبل", "h", -30, "وضع الضغط، وهات ركبة ورا ركبة ناحية صدرك."],
    super: ["سوبرمان", "h", 12, "نام على بطنك، وارفع إيدك ورجلك مع بعض ثانية."],
    crunch: ["تمرين بطن", "h", 15, "نام على ضهرك وارفع كتفك بس، من غير ما تشد رقبتك."],
    dips: ["ترايسبس على كرسي", "h", 10, "إيدك على حرف كرسي ثابت، وانزل واطلع بكوعك."],
    calf: ["سمانة", "h", 15, "اطلع على صوابعك وانزل بالراحة."],
    leg: ["مكنة الرجل", "g", 12, "رجلك بعرض كتفك، ومتفردش ركبتك للآخر."],
    bench: ["بنش بريس", "g", 10, "كتفك مسنود، وانزل بالبار لنص صدرك. خلي حد جنبك لو الوزن تقيل."],
    lat: ["سحب ضهر", "g", 12, "اسحب البار لأعلى صدرك، وكوعك لتحت."],
    row: ["سحب أرضي", "g", 12, "ضهرك مفرود، واسحب ناحية بطنك."],
    ohp: ["كتف بالدمبل", "g", 10, "ارفع الدمبلين فوق راسك من غير ما تقوّس ضهرك."],
    curl: ["باي بالدمبل", "g", 12, "كوعك ثابت جنبك، وارفع وانزل بالراحة."],
    tri: ["تراي بالكابل", "g", 12, "كوعك ثابت، وانزل بالحبل لتحت."],
    ham: ["رجل خلفي", "g", 12, "حركة هادية، وثبّت ثانية آخر الحركة."],
    rdl: ["ديدلفت روماني", "g", 10, "ضهرك مفرود، وانزل بالبار قريب من رجلك. ابدأ بوزن خفيف."],
    walk: ["مشي على السير", "g", -600, "سرعة تقدر تتكلم وانت ماشي عليها."],
  };
  const TPL = {
    h: { full: [["squat", "knee", "bridge", "plank", "crunch"], ["lunge", "push", "super", "climb", "calf"], ["chair", "dips", "bridge", "plank", "super"]], split: [["فوق", ["push", "dips", "super", "plank"]], ["رجل وبطن", ["squat", "lunge", "bridge", "crunch"]]] },
    g: { full: [["leg", "bench", "lat", "plank", "walk"], ["rdl", "ohp", "row", "crunch", "walk"], ["squat", "bench", "row", "curl", "tri"]], split: [["فوق", ["bench", "lat", "ohp", "row", "curl"]], ["رجل وبطن", ["leg", "ham", "rdl", "calf", "plank"]]] },
  };
  // place: h | g, days: JS weekday numbers, used: already training
  function plan(place, days, used) {
    const t = TPL[place], order = [...days].sort((a, b) => (a + 1) % 7 - (b + 1) % 7); // the week starts on Saturday
    return order.map((wd, i) => {
      const [title, keys] = order.length >= 4 ? t.split[i % 2] : ["الجسم كله", t.full[i % 3]];
      return { weekday: wd, title, list: keys.map((k) => { const [name, , n] = EX[k]; return { name_cache: name, sets: n <= -300 ? 1 : used ? 3 : 2, reps: n > 0 ? n : null, duration_sec: n < 0 ? -n : null }; }) };
    });
  }
  const how = (name) => (Object.values(EX).find((x) => x[0] === String(name).trim()) || [])[3] || "";
  const names = Object.values(EX).map((x) => x[0]);

  // Best set of each day for each exercise, oldest first. sets: rows with session day in `day`.
  function progress(sets) {
    const by = new Map();
    sets.forEach((s) => { const w = +s.actual_weight || 0, r = s.actual_reps || 0; if (!w && !r) return; const e = by.get(s.exercise_name) || new Map(), b = e.get(s.day); if (!b || w > b.w || (w === b.w && r > b.r)) e.set(s.day, { day: s.day, w, r }); by.set(s.exercise_name, e); });
    return [...by].map(([name, d]) => { const l = [...d.values()].sort((a, b) => a.day < b.day ? -1 : 1), key = l.some((x) => x.w) ? "w" : "r"; return { name, key, list: l, first: l[0][key], best: Math.max(...l.map((x) => x[key])), last: l[l.length - 1][key] }; }).sort((a, b) => b.list.length - a.list.length);
  }

  // ---- food --------------------------------------------------------------------------------
  const MEALS = {
    breakfast: [["فول وبيض", "فول، بيض، عيش، ليمون"], ["جبنة وخيار", "جبنة، خيار، طماطم، عيش"], ["لبنة وزعتر", "لبنة، زعتر، زيت زيتون، عيش"], ["شوفان بالموز", "شوفان، لبن، موز"], ["فلافل وسلطة", "فلافل، خس، طماطم، عيش"], ["بيض أومليت", "بيض، فلفل، عيش"], ["زبادي بالعسل", "زبادي، عسل، مكسرات"]],
    lunch: [["فراخ ورز وسلطة", "فراخ، رز، خس، خيار، طماطم"], ["كفتة وبطاطس", "لحمة مفرومة، بطاطس، بصل"], ["مجدرة وسلطة", "عدس، رز، بصل، خيار، طماطم"], ["ملوخية ورز", "ملوخية، رز، فراخ، توم"], ["مكرونة بالصلصة", "مكرونة، صلصة، جبنة"], ["سمك ورز", "سمك، رز، ليمون"], ["شوربة عدس", "عدس، جزر، بصل، ليمون"]],
    dinner: [["تونة وسلطة", "تونة، خس، طماطم، عيش"], ["جبنة وزيتون", "جبنة، زيتون، عيش"], ["زبادي وفاكهة", "زبادي، تفاح"], ["بيض مسلوق وخيار", "بيض، خيار، عيش"], ["شوربة خضار", "كوسة، جزر، بطاطس"], ["ساندوتش فراخ", "فراخ، خس، عيش"], ["فول", "فول، ليمون، عيش"]],
    snack_pm: [["فاكهة", "تفاح، موز"], ["مكسرات", "مكسرات"], ["زبادي", "زبادي"], ["خيار وجزر", "خيار، جزر"], ["تمر", "تمر"]],
  };
  const cat = (c) => MEALS[c] ? c : "snack_pm";
  const ideas = (c) => MEALS[cat(c)].map((x) => x[0]);
  const all = Object.values(MEALS).flat();
  function needs(name) {
    const n = String(name).trim(), known = all.find((x) => x[0] === n); if (known) return known[1].split("، ");
    return n.split(/\s*[،,+]\s*|\s+و\s*(?=[^\s]{3,})/).map((x) => x.trim()).filter((x) => x.length > 1);
  }
  // Fills only what is empty: seven different days, breakfast, lunch and dinner.
  function fillWeek(have, seed) {
    const out = []; ["breakfast", "lunch", "dinner"].forEach((c, k) => { for (let i = 0; i < 7; i++) { const wd = (6 + i) % 7; if (!have.some((m) => m.category === c && (m.weekday == null || m.weekday === wd))) out.push({ category: c, weekday: wd, name: MEALS[c][(i + (seed || 0) + k * 2) % MEALS[c].length][0] }); } });
    return out;
  }
  function shopping(meals, have) {
    const seen = new Set(have.map((x) => x.trim())), out = []; meals.forEach((m) => needs(m.name).forEach((x) => { if (!seen.has(x)) { seen.add(x); out.push(x); } })); return out;
  }
  root.Life = { parse, nextDue, plus, plan, how, names, progress, ideas, needs, fillWeek, shopping };
})(typeof window === "undefined" ? globalThis : window);
