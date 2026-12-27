/* 骗子路演 · 排行榜浏览器端到端（CDP）
 *
 * 用法：先启动无头 Chrome 带 CDP（--remote-debugging-port=9223），再：
 *   node tests/toy-lb-mock.mjs [CDP端口]
 * 段落：
 *   A Toy（CDP 注入最小 mock window.toy）：1 轮 solo 速通 → 断言 submitScore payload（board/score/note）
 *     → 307044 退避重试 + "Too hot, try again later" toast → 面板 top10/头像/我的名次 → 切榜位
 *     → getRankInfo unsupported 降级 getRankList → clearScore（带确认）→ 无轮询（调用数稳定）
 *   B Toy 非 solo（全 AI 1 轮）：不提交，面板标「排行榜仅 solo 模式」
 *   C 静态端（无 window.toy）：localStorage 本机最佳占位 → 面板明示占位 → 切榜 → 清除本机记录
 * 说明：为了 1 轮速通，测试通过页面自己的 select[data-act=opt-rounds] input 事件把轮数设为 1
 *   （正式大厅只提供 6/8/12）；这是走真实输入处理器的测试加速，不引入生产开关。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "liars-toy-lb-"));
const LB_FILE = path.join(TMP, "leaderboard.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 起静态托管（rooms-server 同时托管本目录；不联机） ---------- */
const server = spawn(process.execPath, [SERVER, "--port", "0", "--host", "127.0.0.1", "--lb-file", LB_FILE], {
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
console.log("static server on", port);

/* ---------- CDP ---------- */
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
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP WS error")), { once: true });
  });
  api.ready = ready;
  return api;
}

async function setOption(c, act, value) {
  const v = await c.ev(`(() => {
    const sel = document.querySelector('select[data-act="${act}"]');
    if (!sel) return "no-select";
    let opt = sel.querySelector('option[value="${value}"]');
    if (!opt) { opt = document.createElement("option"); opt.value = "${value}"; opt.textContent = "${value}"; sel.appendChild(opt); }
    sel.value = "${value}";
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    return sel.value;
  })()`);
  assert.equal(v, String(value), "设置 select " + act + " 失败");
}

// 1 轮速通：人类能做的决策都选最省事的（出牌选第一张+声称支持；反应放过；守牌认怂）
async function driveToOver(c, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await c.ev(`!!document.querySelector(".over-banner")`)) return true;
    if (await c.ev(`!document.querySelector("#curtain").classList.contains("hidden")`)) { await c.click('[data-act="curtain-ok"]'); continue; }
    if (await c.ev(`!!document.querySelector('[data-act="begin-play"]')`)) { await c.click('[data-act="begin-play"]'); continue; }
    if (await c.ev(`!!document.querySelector('[data-act="submit-page"]')`)) {
      if (await c.ev(`document.querySelectorAll(".hand .pcard.selected").length === 0`)) {
        await c.ev(`document.querySelector(".hand .pcard")?.click()`);
      }
      await c.click('[data-act="declared"][data-v="pro"]');
      await c.click('[data-act="submit-page"]');
      continue;
    }
    if (await c.ev(`!!document.querySelector('[data-act="pass"]')`)) { await c.click('[data-act="pass"]'); continue; }
    if (await c.ev(`!!document.querySelector('[data-act="defend-concede"]')`)) { await c.click('[data-act="defend-concede"]'); continue; }
    if (await c.ev(`!!document.querySelector('[data-act="counter-concede"]')`)) { await c.click('[data-act="counter-concede"]'); continue; }
    if (await c.ev(`!!document.querySelector('[data-act="next-round"]')`)) { await c.click('[data-act="next-round"]'); continue; }
    await sleep(120);
  }
  return false;
}

async function playSoloOneRound(c, rounds) {
  await c.click('[data-act="preset"][data-v="solo"]');
  await setOption(c, "opt-rounds", rounds);
  await setOption(c, "opt-credits", 2);
  await c.click('[data-act="start"]');
  await c.waitFor(`!!document.querySelector(".table-wrap")`, 5000, "牌桌");
  const done = await driveToOver(c, 45000);
  assert.equal(done, true, "1 轮 solo 未到终局");
}

async function fameOfPlayer1(c) {
  const v = await c.ev(`(() => {
    const row = [...document.querySelectorAll(".rank-table tbody tr")].find(tr => tr.children[1] && tr.children[1].textContent.includes("玩家1"));
    if (!row) return null;
    return row.children[3].textContent.replace(/[^0-9-]/g, "");
  })()`);
  return v === null ? null : parseInt(v, 10);
}

const TOY_MOCK = `(() => {
  const state = { calls: [], records: {}, nickname: "测试员小谎", avatar: "https://i0.hdslb.com/bfs/face/mock-avatar.jpg", rateLimitLeft: 0, failUnsupported: false };
  window.__toyState = state;
  function listFor(board) {
    const rows = [];
    const rec = state.records[board];
    if (rec) rows.push({ score: rec.score, nickname: state.nickname, avatar: state.avatar, scoreNote: rec.note, me: true });
    rows.push({ score: 100000, nickname: "榜首大佬", avatar: "https://i0.hdslb.com/bfs/face/rival1.jpg", scoreNote: "参考样本" });
    rows.push({ score: 50, nickname: "隔壁老王", avatar: "", scoreNote: "参考样本" });
    rows.sort((a, b) => b.score - a.score || (a.me ? 1 : 0) - (b.me ? 1 : 0));
    return rows.map((r, i) => ({ rank: i + 1, score: r.score, nickname: r.nickname, avatar: r.avatar, scoreNote: r.scoreNote }));
  }
  function meFor(board) {
    const rec = state.records[board];
    if (!rec) return { ranked: false, rank: 0, score: 0, scoreNote: "" };
    const row = listFor(board).find(r => r.nickname === state.nickname && r.score === rec.score && r.scoreNote === rec.note);
    return { ranked: true, rank: row ? row.rank : 1, score: rec.score, scoreNote: rec.note };
  }
  window.toy = {
    isSupport: async (a) => ["submitScore","getRankList","getRankInfo","getMyRank","clearScore","sharePicture","saveImageToAlbum","getContainerState","onContainerChange"].includes(a),
    getContainerState: async () => ({ safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, viewport: { width: 390, height: 844 } }),
    onContainerChange: () => {},
    submitScore: async (req) => {
      state.calls.push({ m: "submitScore", board: req.board, score: req.score, scoreNote: req.scoreNote });
      if (!Number.isInteger(req.score) || req.score < -16777216 || req.score > 16777215) throw { type: "invalid_param" };
      if (typeof req.scoreNote === "string" && Array.from(req.scoreNote).length > 200) throw { type: "invalid_param" };
      const rec = state.records[req.board];
      if (!rec || req.score > rec.score) state.records[req.board] = { score: req.score, note: req.scoreNote || "" };
      return { score: state.records[req.board].score };
    },
    getRankInfo: async (req) => {
      state.calls.push({ m: "getRankInfo", board: req.board, period: req.period, withScoreNote: req.withScoreNote });
      if (state.rateLimitLeft > 0) { state.rateLimitLeft--; throw { type: "http_error", code: 307044, message: "rate limited" }; }
      if (state.failUnsupported) throw { type: "unsupported", message: "old host" };
      const list = listFor(req.board);
      return { total: list.length, list };
    },
    getRankList: async (req) => { state.calls.push({ m: "getRankList", board: req.board }); return listFor(req.board); },
    getMyRank: async (req) => { state.calls.push({ m: "getMyRank", board: req.board }); return meFor(req.board); },
    clearScore: async (req) => { state.calls.push({ m: "clearScore", boards: req.boards }); (req.boards || [1]).forEach(b => delete state.records[b]); }
  };
})();`;

const tabs = [];
const clients = [];
try {
  console.log("== A Toy mock：solo 提交 / 307044 / 面板 / 降级 / 清除 ==");
  const tabA = await newTab();
  tabs.push(tabA);
  const cA = connectTab(tabA);
  clients.push(cA);
  await cA.ready;
  await cA.send("Runtime.enable");
  await cA.send("Page.enable");
  await cA.send("Page.addScriptToEvaluateOnNewDocument", { source: TOY_MOCK });
  await cA.send("Page.navigate", { url: base });
  await cA.waitFor(`!!document.querySelector(".lobby")`, 6000, "Toy mock 大厅");
  await cA.waitFor(`document.body.dataset.toy === "1"`, 3000, "Toy 环境识别");
  assert.equal(await cA.ev(`typeof window.toy.submitScore`), "function", "mock SDK 已注入");

  // 第一轮：让首次 getRankInfo 触发 307044（重试一次后成功）
  await cA.ev(`window.__toyState.rateLimitLeft = 1`);
  await playSoloOneRound(cA, 1);
  await cA.waitFor(`!!document.querySelector(".over-banner")`, 3000, "Toy 终局");
  const toastShown = await cA.waitFor(`!!document.querySelector(".lb-toast.show") && document.querySelector(".lb-toast").textContent.includes("Too hot, try again later")`, 6000, "307044 toast");
  assert.equal(toastShown, true);
  await cA.waitFor(`!!document.querySelector('.lb-panel[data-env="toy"] .lb-row')`, 10000, "Toy 面板列表（退避重试后）");
  await cA.waitFor(`document.querySelector(".lb-submit")?.textContent.includes("已提交")`, 5000, "提交成功文案");

  const toyCalls = await cA.ev(`JSON.parse(JSON.stringify(window.__toyState.calls))`);
  const submits = toyCalls.filter((c) => c.m === "submitScore");
  assert.equal(submits.length, 3, "solo 局应提交 3 榜各一次");
  assert.deepEqual(submits.map((c) => c.board).sort(), [1, 2, 3], "board 1/2/3");
  for (const s of submits) {
    assert.equal(Number.isInteger(s.score), true, "score 整数");
    assert.ok(s.score >= -16777216 && s.score <= 16777215, "score 在 SDK 界内");
    assert.equal(typeof s.scoreNote, "string");
    assert.ok(Array.from(s.scoreNote).length > 0 && Array.from(s.scoreNote).length <= 200, "note ≤200 码点且非空");
  }
  const fame = await fameOfPlayer1(cA);
  const s1 = submits.find((s) => s.board === 1), s2 = submits.find((s) => s.board === 2), s3 = submits.find((s) => s.board === 3);
  assert.equal(s1.score, fame, "board 1 = 终局声望");
  assert.match(s1.scoreNote, /^\d+·.+$/);
  const m2 = s2.scoreNote.match(/^骗过 (\d+) · 被抓 (\d+)$/);
  assert.ok(m2, "board 2 note 格式：" + s2.scoreNote);
  assert.equal(s2.score, parseInt(m2[1], 10) * 10 - parseInt(m2[2], 10) * 5, "board 2 公式与 note 自洽");
  const m3 = s3.scoreNote.match(/^抓谎 (\d+) · 手滑 (\d+)$/);
  assert.ok(m3, "board 3 note 格式：" + s3.scoreNote);
  assert.equal(s3.score, parseInt(m3[1], 10) * 10 - parseInt(m3[2], 10) * 2, "board 3 公式与 note 自洽");

  assert.equal(await cA.ev(`document.querySelectorAll(".lb-tab").length`), 3, "三个榜位 tab");
  assert.equal(await cA.ev(`document.querySelector(".lb-tab.on")?.textContent`), "夺冠声望", "默认榜 1");
  assert.equal(await cA.ev(`document.querySelectorAll(".lb-row").length`), 3, "top10 渲染（mock 3 条）");
  assert.equal(await cA.ev(`document.querySelector(".lb-source").textContent.includes("B站排行榜")`), true);
  assert.equal(await cA.ev(`[...document.querySelectorAll(".lb-row")].some(r => r.querySelector(".lb-name").textContent === "测试员小谎" && r.querySelector(".lb-avatar").tagName === "IMG" && r.querySelector(".lb-avatar").src.includes("hdslb.com"))`), true, "昵称 + hdslb 头像渲染");
  assert.equal(await cA.ev(`[...document.querySelectorAll(".lb-row")].find(r => r.querySelector(".lb-name").textContent === "测试员小谎")?.querySelector(".lb-score").textContent`), String(s1.score), "榜 1 列表分数");
  assert.equal(await cA.ev(`document.querySelector(".lb-my").textContent.includes("我的名次") && document.querySelector(".lb-my").textContent.includes("3")`), true, "我的名次行");
  assert.equal(toyCalls.filter((c) => c.m === "getRankInfo" && c.board === 1).length, 2, "307044 退避重试：getRankInfo 共 2 次");
  assert.equal(toyCalls.some((c) => c.m === "getRankInfo" && c.withScoreNote === true), true, "读榜传 withScoreNote: true");
  assert.equal(toyCalls.some((c) => c.m === "getRankInfo" && c.period === "all"), true, "period v1 = all");

  console.log("  切榜位 2：");
  await cA.click('[data-act="lb-board"][data-v="2"]');
  await cA.waitFor(`document.querySelector(".lb-tab.on")?.textContent === "骗术大师"`, 3000, "榜 2 激活");
  await cA.waitFor(`[...document.querySelectorAll(".lb-row")].some(r => r.querySelector(".lb-name").textContent === "测试员小谎" && r.querySelector(".lb-score").textContent === "${s2.score}")`, 8000, "榜 2 列表");
  assert.equal(await cA.ev(`document.querySelector(".lb-my").textContent.includes("${s2.score}")`), true, "我的名次切到榜 2");

  console.log("  切榜位 3（旧宿主 unsupported → getRankList 降级）：");
  await cA.ev(`window.__toyState.failUnsupported = true`);
  await cA.click('[data-act="lb-board"][data-v="3"]');
  await cA.waitFor(`document.querySelector(".lb-tab.on")?.textContent === "人间测谎仪"`, 3000, "榜 3 激活");
  await cA.waitFor(`[...document.querySelectorAll(".lb-row")].some(r => r.querySelector(".lb-name").textContent === "测试员小谎" && r.querySelector(".lb-score").textContent === "${s3.score}")`, 8000, "榜 3 降级列表");
  const callsAfter3 = await cA.ev(`JSON.parse(JSON.stringify(window.__toyState.calls))`);
  assert.equal(callsAfter3.some((c) => c.m === "getRankInfo" && c.board === 3), true, "先试 getRankInfo");
  assert.equal(callsAfter3.some((c) => c.m === "getRankList" && c.board === 3), true, "unsupported 后降级 getRankList");

  console.log("  无轮询：静置 2.5s 调用数不变");
  const before = await cA.ev(`window.__toyState.calls.length`);
  await sleep(2500);
  const after = await cA.ev(`window.__toyState.calls.length`);
  assert.equal(after, before, "不应有轮询");

  console.log("  clearScore（带确认）→ 我的名次变未上榜");
  await cA.ev(`window.confirm = () => true`);
  await cA.click('[data-act="lb-clear"]');
  await cA.waitFor(`!!document.querySelector('[data-act="lb-clear"]') && document.querySelector(".lb-my").textContent.includes("未上榜")`, 10000, "清除后未上榜");
  const callsAfterClear = await cA.ev(`JSON.parse(JSON.stringify(window.__toyState.calls))`);
  const clears = callsAfterClear.filter((c) => c.m === "clearScore");
  assert.equal(clears.length, 1, "clearScore 调用一次");
  assert.deepEqual(clears[0].boards, [1, 2, 3], "一次清三榜");
  assert.equal(await cA.ev(`Object.keys(window.__toyState.records).length`), 0, "mock 成绩已清");
  await cA.waitFor(`!document.querySelector(".lb-my").textContent.includes("测试员小谎")`, 3000, "清除后列表不再有我");

  console.log("== B Toy 非 solo（全 AI）不提交 + 面板提示 ==");
  const submitsBefore = (await cA.ev(`JSON.parse(JSON.stringify(window.__toyState.calls))`)).filter((c) => c.m === "submitScore").length;
  await cA.click('[data-act="back-lobby"]');
  await cA.waitFor(`!!document.querySelector(".lobby")`, 3000, "返回大厅");
  await cA.click('[data-act="preset"][data-v="ai"]');
  await setOption(cA, "opt-rounds", 1);
  await cA.click('[data-act="start"]');
  await cA.waitFor(`!!document.querySelector(".table-wrap")`, 5000, "全 AI 牌桌");
  const aiDone = await cA.waitFor(`!!document.querySelector(".over-banner")`, 45000, "全 AI 终局");
  assert.equal(aiDone, true);
  await cA.waitFor(`document.querySelector(".lb-submit")?.textContent.includes("仅 solo 模式")`, 5000, "非 solo 提示");
  const submitsAfter = (await cA.ev(`JSON.parse(JSON.stringify(window.__toyState.calls))`)).filter((c) => c.m === "submitScore").length;
  assert.equal(submitsAfter, submitsBefore, "非 solo 局不得调用 submitScore");
  assert.equal(await cA.ev(`document.querySelector(".lb-panel[data-env='toy']") !== null`), true, "非 solo 仍可看榜");

  console.log("== C 静态端（无 window.toy）：localStorage 本机最佳占位 ==");
  const tabC = await newTab();
  tabs.push(tabC);
  const cC = connectTab(tabC);
  clients.push(cC);
  await cC.ready;
  await cC.send("Runtime.enable");
  await cC.send("Page.enable");
  await cC.send("Page.navigate", { url: base });
  await cC.waitFor(`!!document.querySelector(".lobby")`, 6000, "静态端大厅");
  assert.equal(await cC.ev(`typeof window.toy`), "undefined", "无 SDK（非 Toy 环境）");
  await cC.waitFor(`document.body.dataset.toy === undefined`, 1000, "非 Toy 标识");
  await playSoloOneRound(cC, 1);
  await cC.waitFor(`!!document.querySelector(".over-banner")`, 3000, "静态端终局");
  await cC.waitFor(`!!document.querySelector('.lb-panel[data-env="local"] .lb-row')`, 8000, "占位面板");
  assert.equal(await cC.ev(`document.querySelector(".lb-source").textContent.includes("占位")`), true, "来源标「占位」");
  assert.equal(await cC.ev(`document.querySelector(".lb-meta").textContent.includes("占位")`), true, "meta 明示占位");
  assert.equal(await cC.ev(`document.querySelector(".lb-submit").textContent.includes("本机最佳（占位）")`), true, "提交文案");
  assert.equal(await cC.ev(`document.querySelectorAll(".lb-row").length`), 1, "占位榜仅本机一条");
  assert.equal(await cC.ev(`document.querySelector(".lb-name").textContent`), "我（本机）");
  const fameC = await fameOfPlayer1(cC);
  const stored = await cC.ev(`JSON.parse(localStorage.getItem("liars-lb-best") || "{}")`);
  assert.ok(stored["1"] && stored["1"].score === fameC, "本机最佳榜 1 = 真人终局声望");
  assert.match(stored["1"].note, /^\d+·.+$/);
  assert.equal(await cC.ev(`[...document.querySelectorAll(".lb-row")][0].querySelector(".lb-score").textContent`), String(fameC));

  console.log("  切榜位 2 → 本机最佳写入 board 2");
  await cC.click('[data-act="lb-board"][data-v="2"]');
  await cC.waitFor(`document.querySelector(".lb-tab.on")?.textContent === "骗术大师"`, 3000, "榜 2 激活");
  await cC.waitFor(`!!document.querySelector('.lb-panel[data-env="local"] .lb-row')`, 5000, "榜 2 占位行");
  const stored2 = await cC.ev(`JSON.parse(localStorage.getItem("liars-lb-best") || "{}")`);
  assert.ok(stored2["2"] && typeof stored2["2"].score === "number", "本机最佳 board 2 已写入");
  assert.equal(await cC.ev(`[...document.querySelectorAll(".lb-row")][0].querySelector(".lb-score").textContent`), String(stored2["2"].score));

  console.log("  清除本机记录");
  await cC.ev(`window.confirm = () => true`);
  await cC.click('[data-act="lb-clear"]');
  await cC.waitFor(`!!document.querySelector(".lb-empty")`, 5000, "本机记录清除后空榜");
  assert.equal(await cC.ev(`localStorage.getItem("liars-lb-best")`), null, "localStorage 本机最佳已清");

  console.log("== JS 异常检查 ==");
  const errs = [...cA.jsErrors, ...cC.jsErrors];
  if (errs.length) console.error("捕获到 JS 异常：\n" + errs.join("\n"));
  assert.deepEqual(errs, [], "页面存在 JS 异常");

  console.log("\ntoy-lb-mock 通过 ✔");
} catch (err) {
  console.error("TOY LB FAIL:", err && err.stack ? err.stack : err);
  for (const [i, c] of clients.entries()) {
    try { console.error("tab" + i, "jsErrors:", c.jsErrors); } catch (e) {}
    try { console.error("tab" + i, "dom:", await c.ev(`JSON.stringify({ over: !!document.querySelector(".over-banner"), phaseText: (document.querySelector("#r-stage")?.textContent || "").slice(0, 160), lb: document.querySelector(".lb-panel")?.innerText || "" })`)); } catch (e) {}
  }
  process.exitCode = 1;
} finally {
  for (const c of clients) { try { c.socket.close(); } catch (e) {} }
  for (const t of tabs) { await fetch(`http://127.0.0.1:${cdpPort}/json/close/${t.id}`).catch(() => {}); }
  try { server.kill(); } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
}
process.exit(process.exitCode || 0);
