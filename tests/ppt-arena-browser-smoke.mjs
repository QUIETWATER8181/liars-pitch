/* 骗子路演 · 浏览器端到端冒烟 v2（CDP，无第三方依赖）
 *
 * 用法：先启动无头浏览器（Chrome --headless --remote-debugging-port=9223），
 * 再运行：node tests/ppt-arena-browser-smoke.mjs [页面URL] [CDP端口]
 *
 * 段落：
 *   A 大厅渲染与 v2 规则说明
 *   B 1 真人 + 3 AI：人类出牌 → AI 自动反应（质疑/加注/押注/守牌）→ 亮牌
 *   C 双真人（确定性）：人类押注 → 人类加注 → 人类守牌认怂 → 押注退款展示
 *   D 全 AI 观战自动推进（含加注/守牌/押注全自动）
 * 全程收集 JS 异常，结束断言为零。
 */
import assert from "node:assert/strict";

const url = process.argv[2] || "http://127.0.0.1:63705/ppt-arena/";
const cdpPort = process.argv[3] || "9223";

let tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
let tab = tabs.find((item) => item.type === "page");
if (!tab) {
  const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?url=about:blank`, { method: "PUT" });
  if (!created.ok) throw new Error("Cannot create CDP tab: " + created.status);
  tab = await created.json();
}

const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", () => reject(new Error("CDP WebSocket error")), { once: true });
});

let nextId = 1;
const waiting = new Map();
const jsErrors = [];

// 总看门狗：任何一步卡死都会在 175 秒内带着已打印的进度退出
const watchdog = setTimeout(() => {
  console.error("WATCHDOG: 总超时（175s），疑似 CDP 无响应或渲染线程阻塞");
  process.exit(2);
}, 175000);

socket.addEventListener("close", () => {
  waiting.forEach(({ reject }) => reject(new Error("CDP socket closed")));
  waiting.clear();
});

socket.addEventListener("message", (event) => {
  const packet = JSON.parse(event.data);
  if (packet.id && waiting.has(packet.id)) {
    const { resolve, reject } = waiting.get(packet.id);
    waiting.delete(packet.id);
    packet.error ? reject(new Error(packet.error.message)) : resolve(packet.result);
    return;
  }
  if (packet.method === "Runtime.exceptionThrown") {
    const d = packet.params.exceptionDetails;
    jsErrors.push(d.exception?.description || d.text || "exception");
  }
  if (packet.method === "Runtime.consoleAPICalled" && packet.params.type === "error") {
    jsErrors.push(packet.params.args.map((a) => a.value || a.description || "").join(" "));
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    // 单次调用硬超时：渲染线程阻塞或 CDP 失联时快速失败，而不是永久挂起
    const t = setTimeout(() => {
      if (waiting.has(id)) {
        waiting.delete(id);
        reject(new Error("CDP timeout (8s) on " + method));
      }
    }, 8000);
    socket.send(JSON.stringify({ id, method, params }), () => {});
    const origResolve = resolve;
    // 用包装让 resolve/reject 同时清理超时器
    waiting.get(id).resolve = (v) => { clearTimeout(t); origResolve(v); };
    waiting.get(id).reject = ((origReject) => (e) => { clearTimeout(t); origReject(e); })(reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ev(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true });
  return r.result?.value;
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ev(expression)) return true;
    await sleep(300);
  }
  throw new Error("Timeout waiting for: " + (label || expression));
}

async function click(sel) {
  const exists = await ev(`!!document.querySelector('${sel}')`);
  if (!exists) return false;
  await ev(`document.querySelector('${sel}').click()`);
  return true;
}

async function curtainVisible() {
  return ev(`!document.querySelector('#curtain').classList.contains('hidden')`);
}

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(900);

console.log("== A 大厅 ==");
assert.equal(await ev(`!!document.querySelector('.lobby')`), true, "大厅未渲染");
assert.equal(
  await ev(`typeof window.LiarRules === 'object' && typeof window.LiarCards === 'object'`),
  true, "规则/牌组脚本未挂载"
);
assert.equal(await ev(`document.querySelectorAll('[data-act="preset"]').length`), 4, "预设按钮缺失");
assert.equal(await ev(`document.querySelectorAll('.rules-box li').length >= 6`), true, "v2 规则说明缺失");

console.log("== B 1 真人 + 3 AI ==");
await click('[data-act="start"]');
await waitFor(`!!document.querySelector('.table-wrap')`, 3000, "牌桌");
assert.equal(await ev(`document.querySelectorAll('.seat').length`), 4, "座位数应为 4");
assert.equal(await ev(`!!document.querySelector('.memory')`), true, "牌桌记忆面板缺失");
await click('[data-act="begin-play"]');
await waitFor(`!document.querySelector('#curtain').classList.contains('hidden')`, 2500, "隐私幕布");
await click('[data-act="curtain-ok"]');
await waitFor(`document.querySelectorAll('.hand .pcard').length === 5`, 2500, "手牌 5 张");
assert.equal(await ev(`!!document.querySelector('[data-act="reveal-toggle"]')`), true, "自愿亮牌开关缺失");
await ev(`document.querySelector('.hand .pcard').click()`);
assert.equal(await ev(`document.querySelectorAll('.pcard.selected').length`), 1, "选牌未生效");
await click('[data-act="declared"][data-v="pro"]');
await click('[data-act="submit-page"]');

let sawDefend = false, sawAiBet = false;
for (let i = 0; i < 60; i++) {
  await sleep(400);
  if (await ev(`!!document.querySelector('.bet-tag')`)) sawAiBet = true;
  if (await curtainVisible()) { await click('[data-act="curtain-ok"]'); continue; }
  if (await ev(`!!document.querySelector('.defend-banner')`)) {
    sawDefend = true;
    // 确定性应战：认怂路径两页不亮、无 reveal-cards（认怂结算由 C 段覆盖），应战必亮牌
    await click('[data-act="defend-stand"]');
    continue;
  }
  if (await ev(`!!document.querySelector('.verdict')`)) break;
}
assert.equal(await ev(`!!document.querySelector('.verdict')`), true, "未出现亮牌裁决");
assert.equal(await ev(`!!document.querySelector('.reveal-cards .pcard')`), true, "亮牌未展示卡牌");
console.log("  （AI 加注→人类守牌：" + (sawDefend ? "已覆盖" : "本局未触发") + "；AI 押注：" + (sawAiBet ? "已覆盖" : "本局未触发") + "）");

console.log("== C 双真人（确定性：押注→加注→守牌认怂）==");
await click('[data-act="back-lobby"]');
await click('[data-act="preset"][data-v="duo"]');
await click('[data-act="start"]');
await click('[data-act="begin-play"]');
await waitFor(`!document.querySelector('#curtain').classList.contains('hidden')`, 2500, "幕布(出牌者)");
await click('[data-act="curtain-ok"]');
await waitFor(`document.querySelectorAll('.hand .pcard').length === 5`, 2500, "手牌");
await ev(`document.querySelector('.hand .pcard').click()`);
await click('[data-act="declared"][data-v="con"]');
await click('[data-act="submit-page"]');

// 玩家2（真人）反应：幕布 → 押注 → 加注
await waitFor(`!document.querySelector('#curtain').classList.contains('hidden')`, 2500, "幕布(反应者)");
await click('[data-act="curtain-ok"]');
await waitFor(`!!document.querySelector('.bet-row')`, 2500, "押注区");
await click('[data-act="bet"][data-v="lie"]');
assert.equal(await ev(`!!document.querySelector('[data-act="bet"][data-v="lie"].on')`), true, "押注选择未高亮");
await click('[data-act="raise-open"]');
await waitFor(`!!document.querySelector('[data-act="raise-submit"]')`, 2500, "加注草稿面板");
await ev(`document.querySelector('.hand .pcard').click()`);
await click('[data-act="raise-declared"][data-v="pro"]');
await click('[data-act="raise-submit"]');

// 玩家1（真人）守牌：幕布 → 认怂
await waitFor(`!document.querySelector('#curtain').classList.contains('hidden')`, 2500, "幕布(守牌者)");
await click('[data-act="curtain-ok"]');
await waitFor(`!!document.querySelector('.defend-banner')`, 2500, "守牌面板");
await click('[data-act="defend-concede"]');
await waitFor(`!!document.querySelector('.verdict')`, 3000, "认怂裁决");
const verdictText = await ev(`document.querySelector('.verdict').textContent`);
assert.ok(verdictText.includes("认怂"), "裁决文本应包含认怂：" + verdictText);
assert.equal(await ev(`!!document.querySelector('.bet-lines')`), true, "押注退款结算未展示");
console.log("  （人类押注/加注/守牌认怂/退款展示 已覆盖）");

console.log("== D 全 AI 观战自动推进 ==");
await click('[data-act="next-round"]');
await sleep(300);
await click('[data-act="back-lobby"]');
await click('[data-act="preset"][data-v="ai"]');
await click('[data-act="start"]');
await waitFor(
  `document.querySelector('.prop-banner')?.textContent.includes('2 /') || !!document.querySelector('.over-banner')`,
  90000, "全 AI 自动推进到第 2 轮或终局"
);

console.log("== JS 异常检查 ==");
if (jsErrors.length) {
  console.error("捕获到 JS 异常：\n" + jsErrors.join("\n"));
}
assert.deepEqual(jsErrors, [], "页面存在 JS 异常");

console.log("\n浏览器冒烟测试通过 ✔");
socket.close();
process.exit(0);