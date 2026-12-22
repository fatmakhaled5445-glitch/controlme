// Just enough of the browser's debugging protocol to press the app's buttons.
import fs from "node:fs";
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, f, ms = 60000, step = 1000) { const t = Date.now(); let last; while (Date.now() - t < ms) { try { const v = await f(); if (v) { console.log("ok   " + what); return v; } last = v; } catch (e) { last = e.message; } await wait(step); } fails.push(what); console.log("FAIL " + what + " (" + last + ")"); return null; }
export const fails = [];
export async function page(port, pick) {
  const list = (await (await fetch(`http://localhost:${port}/json`)).json()).filter((t) => t.type === "page" && t.url.startsWith("https://mahameho"));
  for (const t of list) { const p = await attach(t); if (!pick || await p.ev(pick)) return p; p.close(); } return null;
}
async function attach(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl.replace(/\/\/[^/]+\//, (m) => m)); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0; const w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); const f = w.get(m.id); if (f) { w.delete(m.id); f(m); } };
  const send = (method, params) => new Promise((ok, no) => { const id = ++n; w.set(id, ok); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => w.delete(id) && no(new Error("no answer: " + method)), 25000); });
  const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "page error"); return r.result?.result?.value; };
  return { ev, close: () => ws.close(), shot: async (f) => fs.writeFileSync(f, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).result.data, "base64")) };
}
export const login = `(async()=>{const s=(q,v)=>{document.querySelector(q).value=v};s('[name=email]','test@example.com');s('[name=pw]','rightright');document.querySelector('form').requestSubmit();return true})()`;
export const solve = `(async()=>{for(let i=0;i<3;i++){const [a,o,b]=document.querySelector('.q').textContent.split(' ');for(const c of String(o==='+'?+a+ +b:o==='×'?a*b:a-b))document.querySelector('.ring [data-k="'+c+'"]').click();document.querySelector('.ring [data-k="ok"]').click();await new Promise(r=>setTimeout(r,150))}return document.querySelector('.ring').textContent.includes('المنبّه وقف')})()`;
export const state = async () => (await fetch("http://localhost:8787/test/state")).json();
export const put = (table, rows) => fetch("http://localhost:8787/test/set", { method: "POST", body: JSON.stringify({ table, rows }) });
export const alarmIn = (min, more) => { const d = new Date(Date.now() + min * 60000); return `(()=>{const d=new Date(Date.now()+${min}*60000);CM.add('alarms',{hour:d.getHours(),minute:d.getMinutes(),days:[],label:'تجربة',mission:'math',mission_data:{},snooze:1,on_phone:true,on_pc:true,enabled:true,...${JSON.stringify(more || {})}});return d.getHours()+':'+d.getMinutes()})()`; };
