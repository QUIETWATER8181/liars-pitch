/* 骗子路演 · 联机房间端到端测试（任务5）
 *
 * 用法：先启动无头 Chrome 带 CDP（--remote-debugging-port=9223），再：
 *   node tests/rooms-e2e.mjs [CDP端口]
 * 流程：起 rooms-server（随机端口，turn-ms 2500 / grace-ms 1500）→ 两个 CDP tab 加入房间
 *   → 跑完整一轮（出牌/反应/亮牌）→ 计时器超时路径 → 掉线接管路径 → 隐藏信息不下发断言。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "rooms-server.mjs");
const cdpPort = process.argv[2] || "9223";

/* ---------- 起服务器（随机端口） ---------- */
const server = spawn(process.execPath, [SERVER, "--port", "0", "--turn-ms", "2500", "--grace-ms", "1500"], {
  stdio: ["ignore", "pipe", "pipe"]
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

/* ---------- CDP 双 tab ---------- */
async function newTab() {
  const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?url=about:blank`, { method: "PUT" });
  if (!created.ok) throw new Error("Cannot create CDP tab: " + created.status);
  return created.json();
}
function connectTab(tab) {
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  const api = {
    socket, nextId: 1, waiting: new Map(), jsErrors: [],
    send(method, params = {}) {
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error("CDP timeout on " + method)); } }, 8000);
        const origResolve = resolve;
        const origReject = reject;
        this.waiting.set(id, {
          resolve: (v) => { clearTimeout(t); origResolve(v); },
          reject: (e) => { clearTimeout(t); origReject(e); }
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
    const r = await api.send("Runtime.evaluate", { expression, returnByValue: true });
    return r.result?.value;
  };
  api.waitFor = async (expression, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await api.ev(expression)) return true;
      await sleep(250);
    }
    throw new Error("Timeout waiting for: " + (label || expression));
  };
  api.click = async (sel) => { await api.ev(`document.querySelector('${sel}')?.click()`); };
  api.key = async (k, code, vk, text) => {
    await api.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text });
    await api.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(120);
  };
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP WS error")), { once: true });
  });
  api.ready = ready;
  return api;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tab1 = await newTab();
const tab2 = await newTab();
const c1 = connectTab(tab1);
const c2 = connectTab(tab2);
await c1.ready; await c2.ready;
await c1.send("Runtime.enable"); await c1.send("Page.enable");
await c2.send("Runtime.enable"); await c2.send("Page.enable");

try {
  console.log("== 创建/加入房间 ==");
  await c1.send("Page.navigate", { url: base });
  await c1.waitFor(`!!document.querySelector('.lobby')`, 5000, "tab1 大厅");
  await c1.waitFor(`!!document.querySelector('.online-card')`, 5000, "联机块（ping 探测成功）");
  await c1.ev(`document.querySelector('#online-name').value = '房主'`);
  await c1.click('[data-act="online-create"]');
  await c1.waitFor(`!!document.querySelector('.online-seats')`, 5000, "等待房");
  const code = (await c1.ev(`document.querySelector('.online-card h2').textContent`)).match(/[A-Z0-9]{4}/)[0];
  console.log("  房间码:", code);

  await c2.send("Page.navigate", { url: base });
  await c2.waitFor(`!!document.querySelector('.lobby')`, 5000, "tab2 大厅");
  await c2.waitFor(`!!document.querySelector('.online-card')`, 5000, "tab2 联机块");
  await c2.ev(`document.querySelector('#online-name').value = '玩家二'; document.querySelector('#online-code').value = '${code}';`);
  await c2.click('[data-act="online-join"]');
  await c2.waitFor(`!!document.querySelector('.online-seats')`, 5000, "tab2 等待房");
  const seatsList = await c1.ev(`document.querySelectorAll('.online-seats li').length`);
  assert.equal(seatsList, 4, "等待房座位应为 4");

  console.log("== 开局 ==");
  await c1.click('[data-act="online-start"]');
  await c1.waitFor(`!!document.querySelector('.table-wrap')`, 6000, "tab1 牌桌");
  await c2.waitFor(`!!document.querySelector('.table-wrap')`, 6000, "tab2 牌桌");
  assert.equal(await c1.ev(`document.querySelectorAll('.seat').length`), 4, "座位数 4");
  // 线上模式：无幕布
  assert.equal(await c1.ev(`!document.querySelector('#curtain').classList.contains('hidden')`), false, "线上不应有幕布");

  console.log("== 第 1 轮：出牌→反应→亮牌 ==");
  await c1.click('[data-act="begin-play"]');
  await c1.waitFor(`document.querySelectorAll('.hand .pcard').length === 5`, 5000, "tab1 手牌");
  // 记录房主手牌文本，用于隐藏信息断言
  const handTexts = await c1.ev(`JSON.stringify([...document.querySelectorAll('.hand .pcard .pcard-text')].map(e => e.textContent))`);
  await c1.ev(`document.querySelector('.hand .pcard').click()`);
  await c1.click('[data-act="declared"][data-v="pro"]');
  await c1.click('[data-act="submit-page"]');
  // tab2 是反应者：应看到押注区；且看不到房主隐藏手牌
  await c2.waitFor(`!!document.querySelector('.bet-row')`, 6000, "tab2 反应阶段");
  const leak2 = await c2.ev(`(() => {
    const body = document.body.textContent;
    return ${handTexts}.some(t => t && t.length > 4 && body.includes(t));
  })()`);
  assert.equal(leak2, false, "tab2 不应看到房主未亮的手牌文本");
  // 掉线接管：此刻 tab2 是保证的首位反应者——直接断 SSE；宽限 1500ms 后 AI 接管其反应（自动放过），对局继续
  await c2.ev(`window.__onlineEs && window.__onlineEs.close()`);
  // AI 反应者服务器自动推进；若 AI 加注，tab1 作为守牌者应答（点应战）→ 亮牌
  const d1 = Date.now() + 30000;
  let verdict1 = false;
  while (Date.now() < d1) {
    if (await c1.ev(`!!document.querySelector('.defend-banner')`)) { await c1.click('[data-act="defend-stand"]'); continue; }
    if (await c1.ev(`!!document.querySelector('.verdict')`)) { verdict1 = true; break; }
    await sleep(300);
  }
  assert.ok(verdict1, "第 1 轮未亮牌（掉线接管路径失败）");
  console.log("  第 1 轮完成（含掉线接管）✔");

  console.log("== 计时器超时路径（turn-ms 2500，无人点下一轮）==");
  await c1.waitFor(`!!document.querySelector('.prop-banner') && document.querySelector('.prop-banner').textContent.includes('2 /')`, 10000, "自动进入第 2 轮");
  console.log("  超时自动 next-round ✔");

  console.log("== JS 异常检查 ==");
  const errs = [...c1.jsErrors, ...c2.jsErrors];
  if (errs.length) console.error("捕获到 JS 异常：\n" + errs.join("\n"));
  assert.deepEqual(errs, [], "页面存在 JS 异常");

  console.log("\nrooms-e2e 通过 ✔");
} catch (err) {
  console.error("E2E FAIL:", err.message);
  const dump = async (c, name) => {
    try {
      console.error(name, "dom:", await c.ev(`JSON.stringify({
        table: !!document.querySelector('.table-wrap'),
        hand: document.querySelectorAll('.hand .pcard').length,
        thinking: (document.querySelector('.thinking')?.textContent || '').slice(0, 24),
        verdict: !!document.querySelector('.verdict'),
        prop: (document.querySelector('.prop-banner')?.textContent || '').slice(0, 22),
        bet: !!document.querySelector('.bet-row'),
        seats: document.querySelectorAll('.seat').length
      })`));
    } catch (e) { console.error(name, "dump failed:", e.message); }
    console.error(name, "jsErrors:", c.jsErrors);
  };
  await dump(c1, "c1");
  await dump(c2, "c2");
  throw err;
} finally {
  for (const c of [c1, c2]) { try { c.socket.close(); } catch (e) {} }
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab1.id}`).catch(() => {});
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${tab2.id}`).catch(() => {});
  server.kill();
}
process.exit(0);
