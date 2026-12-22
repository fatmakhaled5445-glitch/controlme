// The numbers behind «التحليلات». No drawing in here, so it can be tested.
(function (root) {
  "use strict";
  // Same groups the website uses; looked up by package, program or name.
  const GROUPS = [["msg", "رسايل ومكالمات", "whatsapp telegram messenger messaging signal viber imo skype dialer contacts mms discord"], ["social", "سوشيال ميديا", "facebook instagram twitter snapchat musically tiktok zhiliaoapp pinterest reddit threads linkedin"], ["video", "فيديو وصوت", "youtube netflix shahid watchit osn primevideo disney twitch vimeo vlc player anghami spotify soundcloud music"], ["games", "ألعاب", "game pubg freefire supercell roblox minecraft steam epicgames garena ludo candy"], ["web", "تصفح", "chrome browser firefox opera brave duckduckgo msedge sbrowser"], ["work", "شغل ومذاكرة", "docs sheets slides office word excel powerpnt notion keep drive duolingo coursera udemy zoom teams meet calendar gmail outlook pdf notes notepad code devenv figma photoshop canva claude chatgpt slack trello"], ["shop", "تسوق", "amazon noon jumia aliexpress shein temu talabat olx dubizzle shopify"]];
  const cache = {};
  function groupOf(key, label) {
    const k = key + "|" + label; if (cache[k]) return cache[k];
    const t = (key + " " + label).toLowerCase();
    return cache[k] = (GROUPS.find((g) => g[2].split(" ").some((w) => t.includes(w))) || ["other", "تانية"]).slice(0, 2);
  }
  const same = (label, key) => String(label || key).toLowerCase().replace(/^google /, "").replace(/\.exe$/, "");
  // src: {me, platform, devices, usage, stats, mine}; days: ["2026-12-22", …]; who: "all" or a device id.
  // This device's own fresh numbers replace what the server holds for it.
  function build(src, days, who) {
    const want = new Set(days), mine = new Map(src.mine.map((d) => [d.day, d])), known = new Set(src.devices.map((d) => d.id)), apps = new Map();
    const r = { total: 0, unlocks: 0, opens: 0, blocked: 0, hourly: Array(24).fill(0), perDay: {}, first: 0, last: 0, apps: [], groups: [], active: 0 };
    days.forEach((d) => { r.perDay[d] = 0; });
    const fits = (dev) => who === "all" || dev === who, own = (dev, day) => dev === src.me && mine.has(day);
    const put = (day, key, label, sec, dev) => { const k = same(label, key), a = apps.get(k) || { label: label || key, key, sec: 0, opens: 0, blocked: 0, days: {}, devs: {}, keys: new Set() }; a.sec += sec; a.keys.add(key); a.days[day] = (a.days[day] || 0) + sec; a.devs[dev] = (a.devs[dev] || 0) + sec; apps.set(k, a); r.total += sec; r.perDay[day] += sec; };
    const extra = (s) => {
      r.unlocks += s.unlocks || 0; (s.hourly || []).forEach((v, i) => { if (i < 24) r.hourly[i] += v; });
      const f = s.first_use ? +new Date(s.first_use) : 0, l = s.last_use ? +new Date(s.last_use) : 0; if (f && (!r.first || f < r.first)) r.first = f; if (l > r.last) r.last = l;
      const by = {}; apps.forEach((a) => a.keys.forEach((k) => { by[k] = a; }));
      for (const [k, n] of Object.entries(s.opens || {})) { r.opens += n; if (by[k]) by[k].opens += n; }
      for (const [k, n] of Object.entries(s.blocked || {})) { r.blocked += n; if (by[k]) by[k].blocked += n; }
    };
    src.usage.forEach((u) => { if (want.has(u.day) && known.has(u.device_id) && fits(u.device_id) && !own(u.device_id, u.day)) put(u.day, u.app_key, u.app_label, u.seconds, u.device_id); });
    if (fits(src.me)) mine.forEach((d, day) => { if (want.has(day)) d.apps.forEach((a) => put(day, a.key, a.label, a.seconds, src.me)); });
    src.stats.forEach((s) => { if (want.has(s.day) && known.has(s.device_id) && fits(s.device_id) && !own(s.device_id, s.day)) extra(s); });
    if (fits(src.me)) mine.forEach((d, day) => { if (want.has(day)) extra(d); });
    r.apps = [...apps.values()].sort((a, b) => b.sec - a.sec); r.active = days.filter((d) => r.perDay[d] >= 60).length;
    const g = new Map(); r.apps.forEach((a) => { const [k, l] = groupOf(a.key, a.label); g.set(k, { l, sec: (g.get(k) || { sec: 0 }).sec + a.sec }); });
    r.groups = [...g.values()].filter((x) => x.sec >= 60).sort((a, b) => b.sec - a.sec);
    return r;
  }
  // Pages of the wanted days, joined: sites of browsers, or titles of one program.
  function sites(log, days, keys) {
    const want = new Set(days), out = new Map();
    (log || []).forEach((d) => { if (want.has(d.day)) d.items.forEach((x) => { if (keys ? !keys.has(x.app) : !x.site) return; const s = out.get(x.site) || { site: x.site, app: x.app, sec: 0, visits: 0, pages: new Map() }; s.sec += x.seconds; s.visits += x.visits || 0; (x.pages || []).forEach((p) => s.pages.set(p.t, (s.pages.get(p.t) || 0) + p.s)); out.set(x.site, s); }); });
    return [...out.values()].map((s) => ({ ...s, pages: [...s.pages].map(([t, sec]) => ({ t, sec })).sort((a, b) => b.sec - a.sec) })).sort((a, b) => b.sec - a.sec);
  }
  root.Stats = { build, sites, groupOf };
})(typeof window === "undefined" ? globalThis : window);
