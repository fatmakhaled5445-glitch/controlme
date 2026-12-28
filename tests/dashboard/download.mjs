// The download page asks for the version again when it is looked at again.
import { createRequire } from "node:module"; import path from "node:path"; import fs from "node:fs";
let pw; try { pw = await import("playwright"); } catch { const q = createRequire(import.meta.url), { execSync } = await import("node:child_process"); pw = q(path.join(execSync("npm root -g").toString().trim(), "playwright")); }
const b = await (pw.chromium || pw.default.chromium).launch(), p = await b.newPage(); let v = "v1.0.1";
const html = fs.readFileSync(path.join(import.meta.dirname, "../../dashboard/download/index.html"), "utf8");
await p.route("**/*", (r) => r.request().url().includes("api.github.com") ? r.fulfill({ json: { tag_name: v, published_at: "2026-12-23T19:00:00Z" }, headers: { "cache-control": "max-age=99999", "access-control-allow-origin": "*" } }) : r.request().url() === "https://x.test/download" ? r.fulfill({ contentType: "text/html", body: html }) : r.abort());
await p.addInitScript(() => { const n = performance.now.bind(performance); window.skip = 0; performance.now = () => n() + window.skip; });
await p.goto("https://x.test/download"); const line = () => p.textContent("#verText"), wait = (s) => p.waitForFunction((s) => document.querySelector("#verText").textContent.includes(s), s, { timeout: 5000 });
await wait("v1.0.1"); v = "v1.0.2"; await p.evaluate(() => { window.skip = 61000; dispatchEvent(new Event("focus")); }); await wait("v1.0.2"); console.log("ok   " + await line()); await b.close();
