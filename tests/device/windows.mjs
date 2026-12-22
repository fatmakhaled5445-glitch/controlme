// Uses the built Windows app the way a person would.
import { spawn, execSync } from "node:child_process"; import fs from "node:fs"; import path from "node:path";
import { wait, until, page, login, solve, state, put, alarmIn, fails } from "./cdp.mjs";
const here = import.meta.dirname, out = path.join(here, "out"); fs.mkdirSync(out, { recursive: true }); const exe = process.argv[2];
const ps = (c) => { try { return execSync(`powershell -NoProfile -Command "${c}"`, { encoding: "utf8", timeout: 60000 }).trim(); } catch (e) { return "ERR " + e.message; } };
const desk = (n) => ps(`Add-Type -A System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.join(out, n + ".png")}')`);
const run = (n) => +ps(`@(Get-Process ${n} -ErrorAction SilentlyContinue).Count`);
const srv = spawn("node", ["--import", "./register.mjs", "../device/mock-server.mjs"], { cwd: path.join(here, "../engine"), stdio: "inherit" }); await wait(2500);
spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222" }, detached: true, stdio: "ignore" }).unref();
let p = await until("the app opens", () => page(9222, "!!document.querySelector('[name=email]')"), 90000); if (!p) { console.log(ps("Get-Content $env:LOCALAPPDATA\\ControlMe\\crash.log")); desk("w0-failed"); process.exit(1); } await wait(1500); desk("w1-login");
await p.ev(login); await until("signing in links the computer", async () => (await state()).device_tokens?.length === 1); const dev = (await state()).devices[0]; console.log(JSON.stringify(dev));
await until("the computer knows it is linked", () => p.ev(`CM.native('status').then(s=>s.linked&&s.device_id==='${dev.id}')`)); await until("program names reach the server", async () => (await state()).device_apps?.[0]?.apps?.length > 0); console.log(((await state()).device_apps?.[0]?.apps || []).map((a) => a.key).join(" ").slice(0, 600)); await wait(1500); desk("w2-home");
spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); await wait(5000); const n = run("ControlMe.Agent"); n === 1 ? console.log("ok   opening it twice keeps one copy") : (fails.push("copies " + n), console.log("FAIL copies: " + n));
// usage of another program: 30 real seconds in Character Map
const app = "charmap", start = () => ps(`Start-Process $env:WINDIR\\System32\\${app}.exe`);
start(); if (!(await until("the other program opened", () => run(app) === 1, 20000))) { desk("w3-noapp"); }
// Keep "a person" at the computer: a key press now and then.
const look = () => { try { return execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(here, "presence.ps1")}"`, { encoding: "utf8" }).trim(); } catch (e) { return e.message; } };
for (let i = 0; i < 6; i++) { console.log(look()); await wait(4000); } desk("w3-using");
console.log("file:", ps("Get-Content $env:LOCALAPPDATA\\ControlMe\\usage.json").slice(0, 700));
const used = await p.ev("CM.native('usage',{days:1}).then(u=>u.days[0].apps)"); console.log("usage:", JSON.stringify(used)); const sec = used.find((a) => a.key === app + ".exe")?.seconds || 0; sec >= 18 && sec <= 50 ? console.log("ok   use counted: " + sec + "s") : (fails.push("usage " + sec), console.log("FAIL use counted: " + sec));
// what was open in Chrome
ps("Start-Process chrome -ArgumentList '--no-first-run','--no-default-browser-check','--new-window','https://example.com'"); await wait(8000);
for (let i = 0; i < 7; i++) { try { execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(here, "presence.ps1")}" chrome`); } catch {} if (i === 2) desk("w3b-chrome"); await wait(3500); }
const seen = await p.ev("CM.native('sites',{days:1})"); console.log("sites:", JSON.stringify(seen)); const ex = seen.days[0]?.items.find((x) => x.site === "example.com"); ex && ex.seconds >= 9 && ex.pages.some((x) => x.t === "Example Domain") ? console.log("ok   example.com in Chrome counted: " + ex.seconds + "s, with its page name") : (fails.push("sites"), console.log("FAIL sites"));
ps("Get-Process chrome | Stop-Process -Force"); await p.ev("Theme.set('light')"); await p.ev("document.querySelector('nav [data-to=usage]').click()"); await wait(1200); await p.shot(path.join(out, "w3c-stats-light.png")); await p.ev("Theme.set('dark')"); await wait(400);
await put("app_rules", [{ id: "r1", device_id: dev.id, app_id: app + ".exe", app_label: "Character Map", action: "block", schedule: { until: new Date(Date.now() + 5 * 60000).toISOString() }, created_at: "2026", created_by: "u2" }, { id: "r2", device_id: dev.id, app_id: app + ".exe", app_label: "Character Map", action: "block", schedule: { start: "23:00", end: "07:00" }, created_at: "2026", created_by: "u2" }]);
run(app) === 1 ? console.log("ok   still open before the lock arrives") : (fails.push("closed too early"), console.log("FAIL not running before the lock"));
await until("the open program is closed", () => run(app) === 0, 130000, 1000); await wait(300); desk("w3-locked"); await wait(9000); start(); await wait(300); await until("and does not stay open again", () => run(app) === 0, 15000); await wait(500); desk("w3-locked-again");
// habits
const tl = await p.ev("CM.native('timeline',{days:7})"); console.log("timeline:", JSON.stringify(tl).slice(0, 400)); const inApp = tl.segs.filter((x) => x[2] === app + ".exe").reduce((a, x) => a + x[1] - x[0], 0) / 1000; const said = (await p.ev("CM.native('usage',{days:1}).then(u=>u.days[0].apps)")).find((a) => a.key === app + ".exe")?.seconds || 0; inApp >= 15 && Math.abs(inApp - said) <= 8 ? console.log("ok   stretches of use: " + inApp + "s") : (fails.push("timeline"), console.log("FAIL timeline " + inApp));
await p.ev("document.querySelector('nav [data-to=usage]').click()"); await p.ev("document.querySelector('[data-do=view][data-id=habits]').click()"); await wait(1500); await p.shot(path.join(out, "w3d-habits.png"));
// set back to zero from the server
const count = "CM.native('usage',{days:7}).then(u=>u.days.reduce((n,d)=>n+d.apps.reduce((a,x)=>a+x.seconds,0),0))", was = await p.ev(count); await put("usage_resets", [{ device_id: dev.id, since: Date.now() }]);
await until("usage starts again from zero (was " + was + "s)", async () => (await p.ev(count)) < Math.min(20, was), 130000);
// alarm while the window is hidden
console.log("alarm at", await p.ev(alarmIn(1.2))); await wait(3000); await p.ev("document.querySelector('nav [data-to=alarm]').click()"); await wait(500); desk("w4-alarm"); ps("(Get-Process ControlMe.Agent).CloseMainWindow()"); await wait(1500); console.log("copies after closing the window:", run("ControlMe.Agent"));
await until("the alarm rings", () => p.ev("!!document.querySelector('.ring .q')"), 120000); await wait(1500); desk("w5-ring"); await until("solving the sums stops it", () => p.ev(solve), 3000); await wait(700); desk("w6-stopped"); await p.ev("document.querySelector('.ring [data-r=open]').click()"); await p.ev("CM.event('resume')"); await until("the one-time alarm is switched off", async () => (await state()).alarms?.[0]?.enabled === false, 30000);
await p.ev("document.querySelector('nav [data-to=usage]').click()"); await wait(1200); desk("w7-usage"); await p.ev("document.querySelector('nav [data-to=home]').click()"); await wait(700); await p.shot(path.join(out, "w8-home.png"));
const log = ps("Get-Content $env:LOCALAPPDATA\\ControlMe\\crash.log -ErrorAction SilentlyContinue"); if (log && !log.startsWith("ERR")) { fails.push("crash log"); console.log("FAIL crash log\n" + log.slice(0, 4000)); }
srv.kill(); console.log(fails.length ? "FAILED: " + fails.join(", ") : "ALL PASSED"); process.exit(fails.length ? 1 : 0);
