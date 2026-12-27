/* 骗子路演 · 联机房间终局排行榜面板（CDP）
 *
 * 用法：先启动无头 Chrome 带 CDP（--remote-debugging-port=9223），再：
 *   node tests/lb-rooms-ui.mjs [CDP端口]
 * 流程：rooms-server（随机端口 / 临时榜 / turn-ms 150）→ 浏览器大厅设 1 轮 → 创建房间 → 开始
 *   → 服务器驱动 1 轮终局 → 客户端 over 面板走 rooms 路由（服务器已权威提交）
 *   → 断言面板来源/列表/我的名次/切榜位与 API 一致。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "rooms-server.mjs");
const cdpPort = process.argv[2] || "9223";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "liars-lb-ui-"));
const LB_FILE = path.join(TMP, "leaderboard.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [SERVER, "--port", "0", "--turn-ms", "150", "--grace-ms", "1500", "--host", "127.0.0.1", "--lb-file", LB_FILE], {
  stdio: ["ignore", "pipe", "pipe"], cwd: TMP
});
const port = await new Promise((resolve, reject) => {
  const to = setTimeout(() => reject(new Error("server start timeout")), 10000);
  server.stdout.on("data", (buf) => {
    const m = String(buf).match(/LISTENING (\d+)/);
    if (m) { clearTimeout(to); resolve(parseInt(m[1], 10)); }
  });
  server.stderr.on("data", (buf) => console.error("[server stderr]", String(buf)));
  server.on("exit", (code) => reject(new Error("server exited early: " + code)));
});
const base = `http://127.0.0.1:${port}/`;
console.log("rooms-server on", port);

const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?url=about:blank`, { method: "PUT" });
if (!created.ok) throw new Error("Cannot create CDP tab: " + created.status);
const tab = await created.json();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
const api = {
  socket, nextId: 1, waiting: new Map(), jsErrors: [],
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error("CDP timeout on " + method)); } }, 10000);
      this.waiting.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); }
      });
      socket.send(JSON.stringify({ id, method, params }), () => {});
    });
  }
};
socket.addEventListener("message", (event) => {
  const p = JSON.parse(event.data);
  if (p.id && api.waiting.has(p.id)) {
    const { resolve, reject } = api.waiting.get(p.id);
    api.waiting.delete(p.id);
    p.error ? reject(new Error(p.error.message)) : resolve(p.result);
    return;
  }
  if (p.method === "Runtime.exceptionThrown") {
    const d = p.params.exceptionDetails;
    api.jsErrors.push(d.exception?.description || d.text || "exception");
  }
  if (p.method === "Runtime.consoleAPICalled" && p.params.type === "error") {
    api.jsErrors.push(p.params.args.map((a) => a.value || a.description || "").join(" "));
  }
});
api.ev = async (expression) => {
  const r = await api.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    api.jsErrors.push("evaluate: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return undefined;
  }
  return r.result?.value;
};
api.waitFor = async (expression, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await api.ev(expression)) return true;
    await sleep(150);
  }
  throw new Error("Timeout waiting for: " + (label || expression));
};
api.click = async (sel) => { await api.ev(`document.querySelector(${JSON.stringify(sel)})?.click()`); };

try {
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP WS error")), { once: true });
  });
  await api.send("Runtime.enable");
  await api.send("Page.enable");
  await api.send("Page.navigate", { url: base });
  await api.waitFor(`!!document.querySelector(".lobby")`, 6000, "大厅");
  await api.waitFor(`!!document.querySelector(".online-card")`, 5000, "联机块");

  const setOpt = async (act, value) => {
    const v = await api.ev(`(() => {
      const sel = document.querySelector('select[data-act="${act}"]');
      if (!sel) return "no-select";
      let opt = sel.querySelector('option[value="${value}"]');
      if (!opt) { opt = document.createElement("option"); opt.value = "${value}"; opt.textContent = "${value}"; sel.appendChild(opt); }
      sel.value = "${value}";
      sel.dispatchEvent(new Event("input", { bubbles: true }));
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      return sel.value;
    })()`);
    assert.equal(v, String(value));
  };
  await setOpt("opt-rounds", 1);
  await setOpt("opt-credits", 2);
  await api.ev(`(() => { const el = document.querySelector("#online-name"); el.value = "联机榜员"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await api.click('[data-act="online-create"]');
  await api.waitFor(`!!document.querySelector(".online-seats")`, 5000, "等待房");
  await api.click('[data-act="online-start"]');
  await api.waitFor(`!!document.querySelector(".table-wrap")`, 6000, "联机牌桌");

  console.log("== 服务器驱动 1 轮至终局 ==");
  const done = await api.waitFor(`!!document.querySelector(".over-banner")`, 30000, "联机终局");
  assert.equal(done, true);
  await api.waitFor(`!!document.querySelector('.lb-panel[data-env="rooms"] .lb-row')`, 10000, "rooms 排行榜面板");
  assert.equal(await api.ev(`document.querySelector(".lb-source").textContent.includes("房间服务器榜")`), true, "来源 = 房间服务器榜");
  assert.equal(await api.ev(`document.querySelector(".lb-submit").textContent.includes("服务器自动结算")`), true, "提交文案 = 服务器自动结算");
  assert.equal(await api.ev(`document.querySelector(".lb-row .lb-name").textContent`), "联机榜员", "昵称来自 join name 快照");
  assert.equal(await api.ev(`document.querySelector(".lb-my").textContent.includes("我的名次") && document.querySelector(".lb-my").textContent.includes("1")`), true, "我的名次行");
  assert.equal(await api.ev(`document.querySelectorAll(".lb-row").length`), 1, "1 真人座 → 1 条记录（AI 不提）");

  const saved = await api.ev(`JSON.parse(localStorage.getItem("liars-room") || "null")`);
  assert.ok(saved && saved.token, "房间 token 存在（用于我的名次）");
  const board1 = await api.ev(`JSON.parse(JSON.stringify({ score: document.querySelector(".lb-row .lb-score").textContent, note: document.querySelector(".lb-row .lb-note")?.textContent || "" }))`);
  const api1 = await (await fetch(base + `api/leaderboard?board=1&period=all&token=${encodeURIComponent(saved.token)}`)).json();
  assert.equal(String(api1.list[0].score), board1.score, "面板榜 1 分数 = API");
  assert.equal(api1.list[0].note, board1.note, "面板榜 1 说明 = API");
  assert.equal(api1.my.ranked, true);
  assert.equal(api1.my.rank, 1);

  console.log("== 切榜位 2：面板与 API 一致 ==");
  await api.click('[data-act="lb-board"][data-v="2"]');
  await api.waitFor(`document.querySelector(".lb-tab.on")?.textContent === "骗术大师"`, 3000, "榜 2 激活");
  await api.waitFor(`!!document.querySelector('.lb-panel[data-env="rooms"] .lb-row')`, 5000, "榜 2 面板");
  const api2 = await (await fetch(base + `api/leaderboard?board=2&period=all&token=${encodeURIComponent(saved.token)}`)).json();
  assert.equal(await api.ev(`document.querySelector(".lb-row .lb-score").textContent`), String(api2.list[0].score), "面板榜 2 分数 = API");
  assert.equal(await api.ev(`document.querySelector(".lb-row .lb-note")?.textContent || ""`), api2.list[0].note, "面板榜 2 说明 = API");

  const errs = api.jsErrors;
  if (errs.length) console.error("捕获到 JS 异常：\n" + errs.join("\n"));
  assert.deepEqual(errs, [], "页面存在 JS 异常");
  console.log("\nlb-rooms-ui 通过 ✔");
} catch (err) {
  console.error("LB ROOMS UI FAIL:", err && err.stack ? err.stack : err);
  console.error("jsErrors:", api.jsErrors);
  try {
    console.error("dom:", await api.ev(`JSON.stringify({ over: !!document.querySelector(".over-banner"), phase: document.querySelector("#r-stage")?.dataset.phase, text: (document.querySelector("#r-stage")?.textContent || "").slice(0, 200), lb: document.querySelector(".lb-panel")?.innerText || "" })`));
  } catch (e) {}
  process.exitCode = 1;
} finally {
  try { socket.close(); } catch (e) {}
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab.id}`).catch(() => {});
  try { server.kill(); } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
}
process.exit(process.exitCode || 0);
