/* 骗子路演 · 联机自建榜端到端测试（node，无需浏览器）
 *
 * 用法：node tests/lb-server-e2e.mjs
 * 流程：起 rooms-server（随机端口 / 临时 leaderboard.json / turn-ms 150）→ 创建房间（1 真人 + 3 AI）
 *   → 1 轮速通终局 → SSE 终局快照用 scoreboard.boardsFor 算期望分 → GET /api/leaderboard 三榜核对
 *   → 只有人类座上榜（AI 不提）→ 昵称快照 / my 名次 / token 不回显 / leaderboard.json 不静态托管
 *   → rematch 再打一局验证「只保留历史最高分」→ 重启服务器验证持久化
 *   → 种子文件验证 period（all/day/week/month）分桶与 limit。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const S = require("../scoreboard.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "rooms-server.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "liars-lb-"));
const LB_FILE = path.join(TMP, "leaderboard.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];
function startServer(lbFile) {
  const child = spawn(process.execPath, [SERVER, "--port", "0", "--turn-ms", "150", "--grace-ms", "1500", "--host", "127.0.0.1", "--lb-file", lbFile], {
    stdio: ["ignore", "pipe", "pipe"],
    cwd: TMP
  });
  children.push(child);
  let stderr = "";
  child.stderr.on("data", (b) => { stderr += String(b); });
  const portP = new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error("server start timeout: " + stderr)), 10000);
    child.stdout.on("data", (buf) => {
      const m = String(buf).match(/LISTENING (\d+)/);
      if (m) { clearTimeout(to); resolve(parseInt(m[1], 10)); }
    });
    child.on("exit", (code) => reject(new Error("server exited early: " + code + " " + stderr)));
  });
  return portP.then((port) => {
    const base = `http://127.0.0.1:${port}/`;
    return {
      child, port, base,
      async stop() {
        if (child.exitCode !== null) return;
        child.kill();
        await Promise.race([
          new Promise((r) => child.once("exit", r)),
          sleep(3000)
        ]);
      }
    };
  });
}

async function api(base, method, p, body) {
  const r = await fetch(base + p, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* non-json */ }
  return { status: r.status, json, text };
}

async function openSse(url) {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  assert.equal(res.ok, true, "SSE 连接失败: " + res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buf = "";
  (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let ev = "message";
          let data = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) ev = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (data) { try { events.push({ ev, data: JSON.parse(data) }); } catch (e) { /* ignore */ } }
        }
      }
    } catch (e) { /* aborted on close */ }
  })();
  return {
    events,
    close() { try { ctrl.abort(); } catch (e) {} },
    async waitSnap(pred, timeoutMs, label, fromIndex = 0) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        for (let i = fromIndex; i < events.length; i++) {
          const e = events[i];
          if (e.ev === "snap" && pred(e.data)) return e.data;
        }
        await sleep(40);
      }
      throw new Error("Timeout waiting for snap: " + label + " (events=" + events.map((e) => e.ev).join(",") + ")");
    }
  };
}

async function getBoard(base, board, period = "all", extra = "") {
  const r = await api(base, "GET", `api/leaderboard?board=${board}&period=${period}${extra}`);
  assert.equal(r.status, 200, "GET leaderboard 应 200：" + r.text);
  return r.json;
}

let sse = null;
let s1 = null, s2 = null, s3 = null;
try {
  console.log("== 启动服务器（临时榜文件） ==");
  s1 = await startServer(LB_FILE);
  const created = await api(s1.base, "POST", "api/room/create", { name: "榜测员", seatCount: 4 });
  assert.equal(created.status, 200, "创建房间失败：" + created.text);
  const { code, token, playerId } = created.json;
  assert.equal(playerId, "p1");
  sse = await openSse(s1.base + `api/room/stream?code=${code}&token=${encodeURIComponent(token)}`);
  await sleep(100); // 等 SSE 流注册到房间

  console.log("== 1 轮速通终局（1 真人 + 3 AI，AI 自动行牌） ==");
  const started = await api(s1.base, "POST", "api/room/act", { code, token, act: "start", payload: { maxRounds: 1, credits: 2 } });
  assert.equal(started.status, 200, "start 失败：" + started.text);
  const over = await sse.waitSnap((s) => s.ended === true && s.phase === "over", 30000, "终局快照");
  assert.equal(over.winnerId != null, true, "终局应有冠军");
  assert.equal(over.players.length, 4);
  assert.equal(over.players.filter((p) => !p.isAI).length, 1, "只有 1 个真人座");

  console.log("== 服务器权威分 == 共享 scoreboard.boardsFor（同一模块） ==");
  const expected = S.boardsFor(over, "p1");
  assert.equal(expected.length, 3);
  const saved = {};
  for (const row of expected) {
    const res = await getBoard(s1.base, row.board, "all");
    assert.equal(res.total, 1, "只有人类座上榜（AI 不提），board " + row.board);
    assert.equal(res.list.length, 1);
    assert.deepEqual(res.list[0], { rank: 1, nickname: "榜测员", score: row.score, note: row.note }, "board " + row.board + " 与客户端同模块算分一致");
    assert.equal(JSON.stringify(res.list).includes(token), false, "列表不得回显 token");
    const mine = await getBoard(s1.base, row.board, "all", "&token=" + encodeURIComponent(token));
    assert.deepEqual(mine.my, { ranked: true, rank: 1, score: row.score, note: row.note }, "带 token 返回我的名次");
    const anon = await getBoard(s1.base, row.board, "all");
    assert.equal(anon.my.ranked, false, "匿名查询未上榜，不泄露 token");
    saved[row.board] = { score: row.score, note: row.note };
  }
  console.log("  三榜已上榜：", expected.map((r) => r.board + ":" + r.score).join(" / "));

  console.log("== 持久化文件 / 静态托管隔离 ==");
  assert.equal(fs.existsSync(LB_FILE), true, "leaderboard.json 应已写出");
  assert.equal(fs.existsSync(LB_FILE + ".tmp"), false, "原子写后不应残留 .tmp");
  const disk = JSON.parse(fs.readFileSync(LB_FILE, "utf8"));
  for (const b of ["1", "2", "3"]) {
    assert.ok(disk.boards[b] && disk.boards[b].entries, "文件结构 boards." + b + ".entries");
    const e = disk.boards[b].entries[token];
    assert.ok(e, "以 token 为 key");
    assert.equal(typeof e.score, "number");
    assert.equal(typeof e.ts, "number");
    assert.equal(typeof e.note, "string");
    assert.equal(e.nickname, "榜测员");
  }
  for (const p of ["leaderboard.json", "leaderboard.json.tmp"]) {
    const r = await fetch(s1.base + p);
    assert.equal(r.status, 404, "静态托管必须拒绝 " + p + "（含 token/昵称）");
  }
  const badBoard = await api(s1.base, "GET", "api/leaderboard?board=99&period=all");
  assert.equal(badBoard.status, 400);
  const badPeriod = await api(s1.base, "GET", "api/leaderboard?board=1&period=year");
  assert.equal(badPeriod.status, 400);

  console.log("== rematch：只保留历史最高分 ==");
  const startIdx = sse.events.length;
  const rematched = await api(s1.base, "POST", "api/room/act", { code, token, act: "rematch", payload: {} });
  assert.equal(rematched.status, 200, "rematch 失败：" + rematched.text);
  const over2 = await sse.waitSnap((s) => s.ended === true && s.phase === "over", 30000, "rematch 终局快照", startIdx);
  const expected2 = S.boardsFor(over2, "p1");
  for (const row of expected2) {
    const res = await getBoard(s1.base, row.board, "all", "&token=" + encodeURIComponent(token));
    assert.equal(res.total, 1, "同一 token 仍只占 1 个名额");
    const prev = saved[row.board];
    if (row.score > prev.score) {
      assert.deepEqual({ score: res.list[0].score, note: res.list[0].note }, { score: row.score, note: row.note }, "更高分应刷新");
    } else {
      assert.deepEqual({ score: res.list[0].score, note: res.list[0].note }, { score: prev.score, note: prev.note }, "同分/更低分应保留旧记录");
    }
    saved[row.board] = { score: res.list[0].score, note: res.list[0].note };
  }
  sse.close();
  sse = null;

  console.log("== 重启持久化 ==");
  await s1.stop();
  s2 = await startServer(LB_FILE);
  for (const b of [1, 2, 3]) {
    const res = await getBoard(s2.base, b, "all", "&token=" + encodeURIComponent(token));
    assert.equal(res.total, 1);
    assert.deepEqual({ score: res.list[0].score, note: res.list[0].note }, saved[b], "重启后 board " + b + " 保持");
    assert.deepEqual(res.my, { ranked: true, rank: 1, score: saved[b].score, note: saved[b].note });
  }
  await s2.stop();

  console.log("== period 分桶（种子文件：all / day / week / month） ==");
  const now = Date.now();
  const seedEntries = {
    t0: { score: 90, note: "今天", nickname: "今", ts: now },
    t1: { score: 80, note: "昨天", nickname: "昨", ts: now - 24 * 3600 * 1000 },
    t2: { score: 70, note: "八天前", nickname: "上周", ts: now - 8 * 24 * 3600 * 1000 },
    t3: { score: 60, note: "三十五天天前", nickname: "上月", ts: now - 35 * 24 * 3600 * 1000 }
  };
  fs.writeFileSync(LB_FILE, JSON.stringify({ boards: { "1": { entries: seedEntries } } }, null, 2));
  s3 = await startServer(LB_FILE);
  for (const period of ["all", "day", "week", "month"]) {
    const qNow = Date.now();
    const expectedRows = S.rankEntries(seedEntries, period, qNow);
    const res = await getBoard(s3.base, 1, period);
    assert.equal(res.total, expectedRows.length, period + " total");
    assert.deepEqual(res.list, expectedRows.map((r) => ({ rank: r.rank, nickname: r.nickname, score: r.score, note: r.note })), period + " 分桶列表");
    assert.equal(res.list.length > 0, true, period + " 应有种子数据");
  }
  const allRes = await getBoard(s3.base, 1, "all");
  assert.equal(allRes.total, 4, "四颗种子都在 all");
  assert.deepEqual(allRes.list.map((r) => r.score), [90, 80, 70, 60], "分数降序");
  const dayRes = await getBoard(s3.base, 1, "day");
  assert.equal(dayRes.total, 1, "day 只有今天的 t0");
  assert.equal(dayRes.list[0].nickname, "今");
  const limited = await getBoard(s3.base, 1, "all", "&limit=2");
  assert.equal(limited.total, 4, "total 不受 limit 限制");
  assert.equal(limited.list.length, 2, "limit 生效");
  const emptyBoard = await getBoard(s3.base, 2, "all");
  assert.deepEqual(emptyBoard, { total: 0, list: [], my: { ranked: false, rank: 0, score: 0, note: "" } });

  console.log("\nlb-server-e2e 通过 ✔");
} catch (err) {
  console.error("LB E2E FAIL:", err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  if (sse) sse.close();
  for (const s of [s1, s2, s3]) { if (s) { try { await s.stop(); } catch (e) {} } }
  for (const c of children) { if (c.exitCode === null) { try { c.kill(); } catch (e) {} } }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
}
process.exit(process.exitCode || 0);
