// Uses the built app on an emulator the way a person would.
import { execSync, spawn } from "node:child_process"; import fs from "node:fs"; import path from "node:path";
import { wait, until, page, login, solve, state, put, alarmIn, fails } from "./cdp.mjs";
const here = import.meta.dirname, out = path.join(here, "out"); fs.mkdirSync(out, { recursive: true }); const P = "com.controlme.agent";
const adb = (c) => { try { return execSync("adb " + c, { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { return (e.stdout || "") + (e.stderr || ""); } }, sh = (c) => adb(`shell "${c}"`);
const shot = (n) => { try { fs.writeFileSync(path.join(out, n + ".png"), execSync("adb exec-out screencap -p", { maxBuffer: 5e7 })); } catch (e) { console.log("no shot", n); } };
// The emulator's own launcher sometimes hangs and covers everything with a question: press "Wait".
const calm = async (ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (/Application Not Responding/.test(sh("dumpsys window windows"))) { sh("input tap 320 1360"); console.log("note: launcher question closed"); } await wait(1500); } };
const top = () => sh("dumpsys activity activities").split("\n").filter((l) => /ResumedActivity/.test(l)).join(" ");
const connect = async (pick) => { const pid = sh(`pidof ${P}`).trim().split(" ")[0]; if (!pid) return null; adb("forward --remove-all"); adb(`forward tcp:9222 localabstract:webview_devtools_remote_${pid}`); return page(9222, pick); };
const srv = spawn("node", ["--import", "./register.mjs", "../device/mock-server.mjs"], { cwd: path.join(here, "../engine"), stdio: "inherit" }); await wait(2500);
adb("logcat -c"); adb("reverse tcp:8787 tcp:8787"); console.log(adb(`install -r -g ${process.argv[2]}`)); sh(`appops set ${P} GET_USAGE_STATS allow`); sh(`dumpsys deviceidle whitelist +${P}`); sh("settings put global window_animation_scale 0"); sh("settings put global hide_error_dialogs 1");
sh(`am start -n ${P}/.MainActivity`);
let p = await until("the app opens", () => connect("!!document.querySelector('[name=email]')"), 90000); await wait(1500); shot("a1-login");
await p.ev(login); await until("signing in links the phone", async () => (await state()).devices?.length === 1 && (await state()).device_tokens?.length === 1); const dev = (await state()).devices[0]; console.log(JSON.stringify(dev));
await until("the phone is linked in the app", () => p.ev("CM.native('status').then(s=>s.linked&&s.device_id==='" + dev.id + "')")); await wait(3000); shot("a2-home-asks");
console.log("perms", await p.ev("CM.native('status').then(s=>JSON.stringify(s.perms))")); sh(`appops set ${P} SYSTEM_ALERT_WINDOW allow`);
await until("program names reach the server", async () => (await state()).device_apps?.[0]?.apps?.length > 2); const apps = (await state()).device_apps?.[0]?.apps || []; console.log(apps.map((a) => a.key).join(" "));
await until("heartbeat", async () => (await state()).devices[0].last_seen_at);
// usage: 25 real seconds in Settings
const used = "CM.native('usage',{days:1}).then(u=>(u.days[0].apps.find(a=>a.key==='com.android.settings')||{seconds:0}).seconds)"; const before = await p.ev(used);
sh("am start -a android.settings.SETTINGS"); await wait(25000); sh(`am start -n ${P}/.MainActivity`); await wait(35000); const s1 = (await p.ev(used)) - before; s1 >= 22 && s1 <= 34 ? console.log("ok   25 seconds in Settings counted as " + s1) : (fails.push("usage " + s1), console.log("FAIL usage counted " + s1));
await p.ev("document.querySelector('nav [data-to=usage]').click()"); await wait(1500); shot("a3-usage");
// what was open in Chrome
sh("echo 'chrome --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"); sh("am set-debug-app --persistent com.android.chrome");
sh(`settings put secure enabled_accessibility_services ${P}/${P}.service.AppBlocker`); sh("settings put secure accessibility_enabled 1"); await until("the page knows sites can be read", () => p.ev("CM.native('sites',{days:1}).then(r=>r.can)"), 20000);
sh("pm grant com.android.chrome android.permission.POST_NOTIFICATIONS"); sh("am start -a android.intent.action.VIEW -d https://example.com com.android.chrome"); await calm(32000); shot("a3b-chrome"); sh(`am start -n ${P}/.MainActivity`); await wait(3000);
const seen = JSON.parse(await p.ev("CM.native('sites',{days:1}).then(r=>JSON.stringify(r))")); console.log("sites:", JSON.stringify(seen)); const ex = seen.days[0]?.items.find((x) => x.site === "example.com"); ex && ex.seconds >= 12 && ex.pages.some((x) => /Example/.test(x.t)) ? console.log("ok   example.com in Chrome counted: " + ex.seconds + "s, with its page name") : (fails.push("sites"), console.log("FAIL sites"));
await p.ev("document.querySelector('nav [data-to=usage]').click()"); await wait(1200); await p.ev("[...document.querySelectorAll('h2')].find(h=>h.textContent.includes('المواقع')).scrollIntoView()"); await wait(400); shot("a3c-sites");
await p.ev("document.querySelector('nav [data-to=home]').click()"); await p.ev("Theme.set('light')"); await wait(4000); console.log("light:", await p.ev("getComputedStyle(document.body).backgroundColor+' '+document.documentElement.dataset.theme")); shot("a3d-light"); await p.shot(path.join(out, "a3e-light-page.png")); await p.ev("Theme.set('dark')"); sh("settings delete secure enabled_accessibility_services"); await wait(1500);
// habits
const tl = await p.ev("CM.native('timeline',{days:7})"); console.log("timeline:", JSON.stringify(tl).slice(0, 500)); const inSet = tl.segs.filter((x) => x[2] === "com.android.settings").reduce((a, x) => a + x[1] - x[0], 0) / 1000; inSet >= 20 && inSet < 60 ? console.log("ok   stretches of use: Settings " + inSet + "s") : (fails.push("timeline"), console.log("FAIL timeline " + inSet));
await p.ev("document.querySelector('nav [data-to=usage]').click()"); await p.ev("document.querySelector('[data-do=view][data-id=habits]').click()"); await p.ev("CM.sync()"); await wait(1500); await p.ev("document.querySelector('[data-do=view][data-id=habits]').click()"); new Date().getHours() >= 5 ? await until("a small summary of the day is saved", async () => (await state()).day_insights?.length > 0, 90000) : 0; await wait(800); shot("a3f-habits");
// set back to zero from the server
const zero = Date.now(); await put("usage_resets", [{ device_id: dev.id, since: zero }]); await put("usage_daily", []);
await until("usage starts again from zero", () => p.ev("CM.native('usage',{days:7}).then(u=>u.days.every(d=>d.apps.reduce((a,x)=>a+x.seconds,0)<20))"), 120000); await until("and the site log is empty", () => p.ev("CM.native('sites',{days:30}).then(r=>!r.days.length)"));
// lock
const pick = apps.find((a) => /chrome/.test(a.key)) || apps.find((a) => /calculator|deskclock|calendar|contacts|messaging|photos/.test(a.key));
await put("app_rules", [{ id: "r1", device_id: dev.id, package_name: pick.key, app_label: pick.label, action: "block", schedule: { until: new Date(Date.now() + 6 * 60000).toISOString() }, created_at: "2026", created_by: "u2" }]); await wait(82000);
sh(`monkey -p ${pick.key} -c android.intent.category.LAUNCHER 1`); await until(`${pick.label} is covered by the lock`, () => /BlockedActivity/.test(top()), 20000); await wait(1200); shot("a4-blocked");
sh("am start -a android.settings.SETTINGS"); await wait(4000); /BlockedActivity/.test(top()) ? (fails.push("settings locked"), console.log("FAIL settings covered")) : console.log("ok   other apps stay open"); sh(`am start -n ${P}/.MainActivity`); await wait(2000);
// alarm, phone locked and dark
p = await connect(); console.log("alarm at", await p.ev(alarmIn(2))); await wait(4000); await p.ev("document.querySelector('nav [data-to=alarm]').click()"); await wait(800); shot("a5-alarm"); /controlme/.test(sh("dumpsys alarm | grep -i 'alarm clock' -A6")) ? console.log("ok   registered as an alarm clock") : console.log("note: alarm clock not listed");
sh("input keyevent 26"); await wait(1500); console.log("awake?", sh("dumpsys power | grep mWakefulness=").trim());
await until("the alarm opens over the locked, dark phone", () => /AlarmActivity/.test(top()) && /Awake/.test(sh("dumpsys power | grep mWakefulness=")), 150000); await wait(4000); shot("a6-ring");
/USAGE_ALARM/.test(sh("dumpsys audio | grep -i 'state:started'")) ? console.log("ok   sound is playing as an alarm") : (fails.push("no alarm sound"), console.log("FAIL no alarm sound\n" + sh("dumpsys audio | grep -i state:")));
sh("input keyevent 4"); sh("input keyevent 3"); await until("pressing back and home does not escape it", () => /AlarmActivity/.test(top()), 15000); await wait(1500);
const ring = await until("alarm page answers", () => connect("!!document.querySelector('.ring .q')"), 20000); await until("solving the sums stops it", () => ring.ev(solve), 3000); await wait(800); shot("a7-stopped");
/AlarmService/.test(sh(`dumpsys activity services ${P}`)) ? (fails.push("alarm service still on"), console.log("FAIL still ringing")) : console.log("ok   sound stopped"); await ring.ev("document.querySelector('.ring [data-r=open]').click()"); await until("the app opens after it", () => /MainActivity/.test(top()), 15000);
await until("the one-time alarm is switched off everywhere", async () => (await state()).alarms?.[0]?.enabled === false, 30000);
// everything else, for looking at
p = await until("back in the app", () => connect("!!document.querySelector('nav')"), 15000); for (const [n, f] of [["home", "a8-home"], ["gym", "a9-gym"], ["food", "a10-food"]]) { await p.ev(`document.querySelector('nav [data-to=${n}]').click()`); await wait(900); shot(f); }
console.log("dictation:", await p.ev("CM.native('dictate.start').then(r=>JSON.stringify(r))")); await wait(3000);
// a quick look: unlock, open something, screen off
sh("input keyevent 223"); await wait(2500); sh("input keyevent 224"); await wait(1500); sh("wm dismiss-keyguard"); await wait(2500); sh("am start -a android.settings.SETTINGS"); await wait(5000); sh("input keyevent 223"); await wait(2500); sh("input keyevent 224"); await wait(1000); sh("wm dismiss-keyguard"); await wait(2000); sh(`am start -n ${P}/.MainActivity`); await wait(3000);
const t2 = await p.ev("CM.native('timeline',{days:7}).then(t=>({sessions:t.sessions,stops:t.stops}))"); console.log("looks:", JSON.stringify(t2), sh("dumpsys usagestats | grep -oE 'type=(KEYGUARD|SCREEN)_[A-Z_]+' | sort | uniq -c").replace(/\s+/g, " ")); t2.stops.length === 1 ? console.log("ok   the alarm's end is remembered") : (fails.push("stops"), console.log("FAIL stops")); t2.sessions.some((x) => x[1] - x[0] < 30000 && x[2] === "com.android.settings") ? console.log("ok   a quick look is noticed, with the app opened first") : (fails.push("looks"), console.log("FAIL looks"));
sh("input keyevent 4"); await wait(500);
const crash = adb("logcat -d -b crash"); if (crash.includes(P)) { fails.push("crash"); console.log("FAIL crash\n" + crash.slice(0, 6000)); } else console.log("ok   no crash"); fs.writeFileSync(path.join(out, "logcat.txt"), adb("logcat -d -t 1500 *:W"));
srv.kill(); console.log(fails.length ? "FAILED: " + fails.join(", ") : "ALL PASSED"); process.exit(fails.length ? 1 : 0);
