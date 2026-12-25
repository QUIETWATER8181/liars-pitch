/* 骗子路演 · 卡片等尺寸回归测试（CDP，无第三方依赖）
 *
 * 背景：.hand 曾是 flex:1 + flex-wrap，换行后最后一张被拉宽到 240px，
 *       且高度随文字行数不同；同一组手牌/亮牌大小不一。
 * 本测试在多个视口宽度下量 .pcard 的实际包围盒，断言同组卡片等宽等高。
 *
 * 用法：先启动无头浏览器（Chrome --headless --remote-debugging-port=9223），
 * 再运行：node tests/ppt-arena-card-layout.mjs [页面URL] [CDP端口]
 */
import assert from "node:assert/strict";

const url = process.argv[2] || "http://127.0.0.1:63705/ppt-arena/";
const cdpPort = process.argv[3] || "9223";

let tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
let tab = tabs.find((item) => item.type === "page");
if (!tab) {
  const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?url=about:blank`, { method: "PUT" });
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
    socket.send(JSON.stringify({ id, method, params }), () => {});
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ev(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("Runtime.evaluate failed: " + JSON.stringify(r.exceptionDetails));
  return r.result?.value;
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ev(expression)) return true;
    await sleep(250);
  }
  throw new Error("Timeout waiting for: " + (label || expression));
}

async function setViewport(width) {
  await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(150);
}

const measureExpr = (sel) => `(() => {
  const wraps = [...document.querySelectorAll(${JSON.stringify(sel)})];
  return wraps.map((wrap) => {
    const cards = [...wrap.querySelectorAll('.pcard')].map((el) => {
      const r = el.getBoundingClientRect();
      return { w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
    });
    const cs = getComputedStyle(wrap);
    return { display: cs.display, cards };
  });
})()`;

function assertUniform(label, groups) {
  assert.ok(groups && groups.length, label + "：找不到卡片组");
  for (const m of groups) {
    assert.ok(m.cards.length >= 1, label + "：卡片数为 0");
    const ws = m.cards.map((c) => c.w);
    const hs = m.cards.map((c) => c.h);
    const wMin = Math.min(...ws), wMax = Math.max(...ws);
    const hMin = Math.min(...hs), hMax = Math.max(...hs);
    assert.ok(wMax - wMin <= 0.6, `${label}：同组卡片宽度不一致 ${JSON.stringify(ws)}`);
    assert.ok(hMax - hMin <= 0.6, `${label}：同组卡片高度不一致 ${JSON.stringify(hs)}`);
    assert.ok(wMax <= 240.6, `${label}：卡片超过 240px 上限 ${wMax}`);
    console.log(`  ${label}: ${m.cards.length} 张 · ${wMax.toFixed(1)} × ${hMax.toFixed(1)} 一致`);
  }
}

await send("Runtime.enable");
await send("Page.enable");
await setViewport(1000);
await send("Page.navigate", { url });
await sleep(900);

console.log("== 大厅新手演示卡片等宽等高 ==");
assertUniform("大厅演示", await ev(measureExpr(".demo-hand")));

console.log("== 进入 1 真人 + 3 AI 的出牌手牌阶段 ==");
await ev(`document.querySelector('[data-act="preset"][data-v="solo"]').click()`);
await ev(`document.querySelector('[data-act="start"]').click()`);
await waitFor(`!!document.querySelector('.table-wrap')`, 3000, "牌桌");
await ev(`document.querySelector('[data-act="begin-play"]').click()`);
await waitFor(`!document.querySelector('#curtain').classList.contains('hidden')`, 2500, "幕布");
await ev(`document.querySelector('[data-act="curtain-ok"]').click()`);
await waitFor(`document.querySelectorAll('.hand .pcard').length === 5`, 2500, "手牌 5 张");
// 等 dealIn 发牌动画（最长 0.28s 延迟 + 0.45s）结束，transform 会干扰包围盒测量
await sleep(900);

console.log("== 多视口下，5 张手牌等宽等高 ==");
for (const w of [1080, 1000, 900, 800, 720, 640, 600, 554, 480, 420, 360]) {
  await setViewport(w);
  assertUniform(`视口 ${w}px 手牌`, await ev(measureExpr(".hand:not(.reveal-cards)")));
}

console.log("== 亮牌阶段 reveal-cards 同样等宽等高 ==");
await setViewport(554);
for (let i = 0; i < 3; i++) {
  // 每次点击后舞台会重绘，必须重新查询卡片节点
  await ev(`document.querySelectorAll('.hand .pcard')[${i}].click()`);
  await sleep(60);
}
assert.equal(await ev(`document.querySelector('#sel-count').textContent`), "3", "应选中 3 张牌");
await ev(`document.querySelector('[data-act="declared"][data-v="pro"]').click()`);
await ev(`document.querySelector('[data-act="submit-page"]').click()`);
let reachedReveal = false;
for (let i = 0; i < 240; i++) {
  await sleep(400);
  if (await ev(`!document.querySelector('#curtain').classList.contains('hidden')`)) {
    await ev(`document.querySelector('[data-act="curtain-ok"]').click()`);
    continue;
  }
  if (await ev(`!!document.querySelector('.defend-banner')`)) {
    await ev(`document.querySelector('[data-act="defend-stand"]').click()`);
    continue;
  }
  if (await ev(`!!document.querySelector('.reveal-cards .pcard')`)) { reachedReveal = true; break; }
}
assert.equal(reachedReveal, true, "未进入亮牌阶段");
await sleep(900);
for (const w of [1080, 900, 800, 720, 640, 554, 480, 420, 360]) {
  await setViewport(w);
  assertUniform(`视口 ${w}px 亮牌`, await ev(measureExpr(".reveal-cards")));
}

if (jsErrors.length) console.error("捕获到 JS 异常：\n" + jsErrors.join("\n"));
assert.deepEqual(jsErrors, [], "页面存在 JS 异常");

console.log("\n卡片等尺寸回归测试通过 ✔");
socket.close();
process.exit(0);
