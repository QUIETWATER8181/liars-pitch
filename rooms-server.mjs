/* 骗子路演 · 局域网/联机房间服务器（任务5）
 *
 * node 标准库 http + SSE，零第三方依赖；require("./rules.js") 与本地同一引擎，零逻辑重写。
 * 房间模型：2–6 座，真人按 token 加入，空位开局 AI 填；服务器持权威 game 状态，
 * 快照形状与本地 game 同构（客户端 render*() 零改动复用），但隐藏信息永不下发：
 * 只发「本人手牌 + 公共信息 + 已亮牌」，其余手牌/判定/秘密目标以占位或 null 替代（防 DevTools）。
 *
 * 用法：node rooms-server.mjs [--port 8787] [--turn-ms 60000] [--grace-ms 15000]
 *   --port 0 = 随机端口（启动后打印 LISTENING <port>）
 *   --turn-ms 每回合人类计时器（超时自动 放过/认怂/下一轮/出牌者 AI 接管）
 *   --grace-ms 掉线宽限，超时 AI 接管
 * 静态托管本目录的 index.html/app.js/styles.css/cards.js/rules.js/assets（联机客户端与服务器同源）。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const R = require("./rules.js");
const S = require("./scoreboard.js"); // 与客户端同一份计分规则（三榜公式 / period 分桶 / 排序）

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
function argNum(name, def) {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? parseInt(argv[i + 1], 10) : def;
}
function argStr(name, def) {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const PORT = argNum("port", 8787);
const HOST = argStr("host", "0.0.0.0"); // 默认全网卡绑定=局域网即战力；仅本机用 --host 127.0.0.1
const TURN_MS = argNum("turn-ms", 60000);
const GRACE_MS = argNum("grace-ms", 15000);
// 自建榜持久化：默认服务器工作目录 leaderboard.json（含玩家昵称与 token，已 gitignore，绝不静态托管）
const LB_FILE = path.resolve(argStr("lb-file", path.join(process.cwd(), "leaderboard.json")));

/* ---------- 排行榜持久化（原子写 tmp + rename） ---------- */

function emptyLeaderboard() { return { boards: {} }; }

function loadLeaderboard() {
  try {
    if (!fs.existsSync(LB_FILE)) return emptyLeaderboard();
    const obj = JSON.parse(fs.readFileSync(LB_FILE, "utf8"));
    if (!obj || typeof obj !== "object" || !obj.boards || typeof obj.boards !== "object") return emptyLeaderboard();
    return obj;
  } catch (e) {
    logServer("leaderboard load failed: " + e.message);
    try {
      const bak = LB_FILE + ".corrupt-" + Date.now();
      fs.renameSync(LB_FILE, bak);
      logServer("leaderboard corrupt file moved to " + bak);
    } catch (e2) { /* 无法备份时保留原文件，内存从空榜开始，等下次写入 */ }
    return emptyLeaderboard();
  }
}

function saveLeaderboard() {
  const tmp = LB_FILE + ".tmp";
  try {
    fs.mkdirSync(path.dirname(LB_FILE), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(lb, null, 2));
    fs.renameSync(tmp, LB_FILE);
  } catch (e) {
    logServer("leaderboard save failed: " + e.message);
    try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
  }
}

const lb = loadLeaderboard();
const scoredGames = new WeakSet(); // 同一局只记一次（rematch 是新 game 对象）

// 终局权威提交：服务器用 room.game（终局状态）调 scoreboard.boardsFor，人类座各提各的，AI 不提。
function recordRoomResult(room) {
  const g = room.game;
  if (!g || !g.ended || scoredGames.has(g)) return;
  scoredGames.add(g);
  const participants = room.participants || [];
  const ts = Date.now();
  let changed = false;
  participants.forEach((pt) => {
    const rows = S.boardsFor(g, pt.playerId);
    rows.forEach((row) => {
      if (!S.ENABLED_BOARDS.includes(row.board)) return;
      if (!S.scoreInRange(row.score)) { logServer("leaderboard skip out-of-range score (board " + row.board + ")"); return; }
      const key = String(row.board);
      const board = lb.boards[key] || (lb.boards[key] = { entries: {} });
      if (!board.entries || typeof board.entries !== "object") board.entries = {};
      const prev = board.entries[pt.token];
      const next = S.bestEntry(prev, { score: row.score, note: row.note, nickname: pt.nickname || "玩家", ts: ts });
      if (next !== prev) { board.entries[pt.token] = next; changed = true; }
    });
  });
  if (changed) {
    saveLeaderboard();
    logServer("leaderboard recorded " + participants.length + " participant(s) from room " + room.code);
  }
}

/* ---------- 房间 ---------- */

const rooms = new Map(); // code -> room

function newCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = "";
    for (let i = 0; i < 4; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  } while (rooms.has(code));
  return code;
}

function newToken() {
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

const AI_POOL = ["auditor", "brute", "nice", "wary"];
const AI_NAMES = { auditor: "AI·审计员", brute: "AI·莽夫", nice: "AI·老好人", wary: "AI·疑心重" };

function makeRoom(creatorName, seatCount) {
  const room = {
    code: newCode(),
    status: "waiting", // waiting | playing | over
    game: null,
    seats: [], // {playerId, token, name, human, connected, disconnectedAt, aiTakeover, graceTimer, isCreator}
    sse: new Map(), // token -> res
    turnTimer: null,
    aiTimer: null,
    participants: [], // 开局时的人类座快照（playerId / token / nickname），终局按它记榜
    turnMs: TURN_MS,
    graceMs: GRACE_MS,
    lastClientAt: Date.now(),
    gcTimer: null
  };
  const n = Math.max(2, Math.min(6, seatCount || 4));
  for (let i = 0; i < n; i++) {
    room.seats.push({
      playerId: "p" + (i + 1),
      token: null,
      name: null,
      human: false,
      connected: false,
      disconnectedAt: null,
      aiTakeover: false,
      graceTimer: null,
      isCreator: false
    });
  }
  claimSeat(room, creatorName, true);
  rooms.set(room.code, room);
  return room;
}

function claimSeat(room, name, isCreator) {
  for (const seat of room.seats) {
    if (!seat.token) {
      seat.token = newToken();
      seat.name = name;
      seat.human = true;
      seat.connected = true;
      seat.isCreator = !!isCreator;
      return seat;
    }
  }
  return null;
}

function seatOf(room, playerId) {
  for (const seat of room.seats) if (seat.playerId === playerId) return seat;
  return null;
}

function seatByToken(room, token) {
  for (const seat of room.seats) if (seat.token && seat.token === token) return seat;
  return null;
}

function humanSeats(room) { return room.seats.filter((s) => s.token); }

/* ---------- 快照（隐藏信息不下发） ---------- */

function placeholderHand(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ uid: "hidden-" + i, propId: "", type: "hidden", polarity: "hidden", text: "" });
  return out;
}

function snapshotFor(game, viewerId) {
  const s = JSON.parse(JSON.stringify(game));
  delete s.rng;
  // 注意：grudges/favors 保留——客户端座位疑心表（suspicionToward→strategyAdjust）要读它们做公开展示；
  // 其内容可由公开档案（骗率/抓谎战绩）推导，敏感度低。手牌/判定/秘密目标才是硬隐藏项。
  s.__you = viewerId;
  const revealOpen = s.phase === "reveal" || s.phase === "over";
  s.players.forEach((p) => {
    if (p.id !== viewerId) {
      p.hand = placeholderHand(p.hand.length);
      if (!revealOpen) p.objective = null; // 秘密目标终局才公开
    }
  });
  if (s.submit && !revealOpen) {
    s.submit.cards = placeholderHand(s.submit.cards.length);
    s.submit.judgment = null; // 判定亮牌前保密
    // submit.revealedCard 是自愿亮牌的公开信号，保留
  }
  if (s.raise && !revealOpen) {
    s.raise.cards = placeholderHand(s.raise.cards.length);
    s.raise.judgment = null;
  }
  if (s.counterRaise && !revealOpen) {
    s.counterRaise.cards = placeholderHand(s.counterRaise.cards.length);
    s.counterRaise.judgment = null;
  }
  return s;
}

/* ---------- SSE 推送 ---------- */

function sseSend(res, event, data) {
  try { res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); } catch (e) { /* 连接已断 */ }
}

function broadcastRoom(room) {
  const state = {
    status: room.status,
    code: room.code,
    seats: room.seats.map((s, i) => ({
      playerId: s.playerId,
      name: s.name || "空位 " + (i + 1),
      connected: s.connected,
      human: !!s.token
    }))
  };
  room.sse.forEach((res, token) => {
    const seat = seatByToken(room, token);
    if (seat) sseSend(res, "room", Object.assign({}, state, { you: seat.playerId }));
  });
}

function broadcastSnap(room) {
  if (!room.game) { broadcastRoom(room); return; }
  room.sse.forEach((res, token) => {
    const seat = seatByToken(room, token);
    if (!seat) return;
    sseSend(res, "snap", snapshotFor(room.game, seat.playerId));
  });
}

function broadcastAll(room) {
  if (room.status === "waiting") broadcastRoom(room);
  else broadcastSnap(room);
}

/* ---------- 回合驱动：AI / 接管 / 计时器 ---------- */

function actorPlayer(game) {
  if (game.phase === "prop" || game.phase === "play") return R.currentSpeaker(game);
  if (game.phase === "react") return R.currentReactor(game);
  if (game.phase === "defend") return R.currentDefender(game);
  if (game.phase === "counterdefend") return R.currentRaiser(game);
  return null;
}

function pump(room) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.aiTimer);
  room.turnTimer = null;
  room.aiTimer = null;
  const g = room.game;
  if (!g || g.ended) return;
  if (g.phase === "reveal") {
    room.turnTimer = setTimeout(() => { autoStep(room); }, room.turnMs);
    return;
  }
  const actor = actorPlayer(g);
  if (!actor) return;
  const seat = seatOf(room, actor.id);
  // 掉线宽限期内不立即接管；宽限结束（aiTakeover）或本就 AI 才自动行牌
  const aiDriven = actor.isAI || !seat || !seat.token || seat.aiTakeover ||
    (!seat.connected && Date.now() - (seat.disconnectedAt || 0) > room.graceMs);
  if (aiDriven) {
    room.aiTimer = setTimeout(() => { aiStep(room); }, actor.isAI ? 900 : 600);
  } else {
    room.turnTimer = setTimeout(() => { autoStep(room); }, room.turnMs);
  }
}

function aiStep(room) {
  room.aiTimer = null;
  const g = room.game;
  if (!g || g.ended) return;
  try {
    if (g.phase === "prop") R.beginPlay(g);
    else if (g.phase === "play") R.submitPage(g, R.aiPlayDecision(g));
    else if (g.phase === "react") {
      const d = R.aiReactDecision(g);
      const reactor = R.currentReactor(g);
      if (d.bet && reactor.credits >= 2) { try { R.placeBet(g, reactor.id, d.bet); } catch (e) { /* 信誉不足 */ } }
      if (d.action === "challenge") R.reactChallenge(g);
      else if (d.action === "raise") R.reactRaise(g, R.aiBuildRaisePage(g, reactor));
      else R.reactPass(g);
    } else if (g.phase === "defend") {
      const defender = R.currentDefender(g);
      if (R.aiCounterDecision(g)) R.counterRaise(g, R.aiBuildRaisePage(g, defender));
      else R.resolveDefend(g, R.aiDefendDecision(g));
    } else if (g.phase === "counterdefend") {
      R.resolveCounterDefend(g, R.aiCounterDefendDecision(g));
    } else if (g.phase === "reveal") {
      R.nextRound(g);
    }
  } catch (e) {
    logServer("aiStep error: " + e.message);
  }
  if (g.ended) room.status = "over";
  if (g.ended) recordRoomResult(room);
  broadcastAll(room);
  pump(room);
}

// 计时器超时：按阶段自动 放过/认怂/下一轮/发牌；出牌阶段由 AI 接管提交
function autoStep(room) {
  room.turnTimer = null;
  const g = room.game;
  if (!g || g.ended) return;
  try {
    if (g.phase === "prop") R.beginPlay(g);
    else if (g.phase === "play") R.submitPage(g, R.aiPlayDecision(g));
    else if (g.phase === "react") R.reactPass(g);
    else if (g.phase === "defend") R.resolveDefend(g, false);
    else if (g.phase === "counterdefend") R.resolveCounterDefend(g, false);
    else if (g.phase === "reveal") R.nextRound(g);
  } catch (e) {
    logServer("autoStep error: " + e.message);
  }
  if (g.ended) room.status = "over";
  if (g.ended) recordRoomResult(room);
  broadcastAll(room);
  pump(room);
}

/* ---------- 掉线宽限 → AI 接管 ---------- */

function markDisconnected(room, seat) {
  seat.connected = false;
  seat.disconnectedAt = Date.now();
  clearTimeout(seat.graceTimer);
  seat.graceTimer = setTimeout(() => {
    seat.graceTimer = null;
    if (!seat.connected) {
      seat.aiTakeover = true;
      logServer("seat " + seat.playerId + " 掉线宽限结束，AI 接管");
      pump(room);
    }
  }, room.graceMs);
  pump(room);
}

function markReconnected(room, seat) {
  seat.connected = true;
  seat.disconnectedAt = null;
  seat.aiTakeover = false;
  clearTimeout(seat.graceTimer);
  seat.graceTimer = null;
  pump(room);
}

/* ---------- 动作（动词与客户端 data-act 对应） ---------- */

function applyAct(room, seat, act, payload) {
  const g = room.game;
  payload = payload || {};
  if (act === "start") {
    if (room.status !== "waiting") return { error: "对局已开始" };
    const players = room.seats.map((s, i) => {
      if (s.token) return { name: s.name, isAI: false };
      const pers = AI_POOL[i % AI_POOL.length];
      return { name: AI_NAMES[pers], isAI: true, personality: pers };
    });
    room.game = R.createGame({
      players: players,
      maxRounds: payload.maxRounds || 8,
      credits: payload.credits || 3,
      anteRaise: !!payload.anteRaise
    });
    room.participants = room.seats.filter((s) => !!s.token).map((s) => ({ playerId: s.playerId, token: s.token, nickname: s.name || "玩家" }));
    room.status = "playing";
    broadcastSnap(room);
    pump(room);
    return { ok: true };
  }
  if (!g) return { error: "对局未开始" };
  const isHumanTurnActor = (pred) => pred();
  switch (act) {
    case "begin-play":
      if (g.phase !== "prop") return { error: "当前不在亮命题阶段" };
      R.beginPlay(g);
      break;
    case "submit-page": {
      if (g.phase !== "play") return { error: "当前不在出牌阶段" };
      const speaker = R.currentSpeaker(g);
      if (!speaker || speaker.id !== seat.playerId) return { error: "还没轮到你出牌" };
      R.submitPage(g, {
        cardIds: payload.cardIds, declared: payload.declared, claim: payload.claim || "",
        revealUid: payload.revealUid || null, heal: !!payload.heal
      });
      break;
    }
    case "bet": {
      if (g.phase !== "react") return { error: "当前不在质疑阶段" };
      const reactor = R.currentReactor(g);
      if (!reactor || reactor.id !== seat.playerId) return { error: "还没轮到你反应" };
      R.placeBet(g, seat.playerId, payload.side);
      break;
    }
    case "challenge": {
      if (g.phase !== "react") return { error: "当前不在质疑阶段" };
      const reactor = R.currentReactor(g);
      if (!reactor || reactor.id !== seat.playerId) return { error: "还没轮到你反应" };
      R.reactChallenge(g);
      break;
    }
    case "pass": {
      if (g.phase !== "react") return { error: "当前不在质疑阶段" };
      const reactor = R.currentReactor(g);
      if (!reactor || reactor.id !== seat.playerId) return { error: "还没轮到你反应" };
      R.reactPass(g);
      break;
    }
    case "raise": {
      if (g.phase !== "react") return { error: "当前不在质疑阶段" };
      const reactor = R.currentReactor(g);
      if (!reactor || reactor.id !== seat.playerId) return { error: "还没轮到你反应" };
      R.reactRaise(g, { cardIds: payload.cardIds, declared: payload.declared, claim: payload.claim || "" });
      break;
    }
    case "defend": {
      if (g.phase !== "defend") return { error: "当前不在守牌阶段" };
      const defender = R.currentDefender(g);
      if (!defender || defender.id !== seat.playerId) return { error: "还没轮到你守牌" };
      R.resolveDefend(g, !!payload.stand);
      break;
    }
    case "counter": {
      if (g.phase !== "defend") return { error: "当前不在守牌阶段" };
      const defender = R.currentDefender(g);
      if (!defender || defender.id !== seat.playerId) return { error: "还没轮到你反加注" };
      R.counterRaise(g, { cardIds: payload.cardIds, declared: payload.declared, claim: payload.claim || "" });
      break;
    }
    case "counter-defend": {
      if (g.phase !== "counterdefend") return { error: "当前不在反守牌阶段" };
      const raiser = R.currentRaiser(g);
      if (!raiser || raiser.id !== seat.playerId) return { error: "还没轮到你回应反加注" };
      R.resolveCounterDefend(g, !!payload.stand);
      break;
    }
    case "next-round": {
      if (g.phase !== "reveal") return { error: "当前不在亮牌阶段" };
      R.nextRound(g);
      break;
    }
    case "ghost-bet": {
      const target = seat.playerId === payload.playerId ? seat : seatOf(room, payload.playerId);
      if (!target || target.playerId !== payload.playerId) return { error: "幽灵押注对象无效" };
      const player = R.playerById(g, payload.playerId);
      if (!player || player.alive) return { error: "未出局玩家不能幽灵押注" };
      R.placeGhostBet(g, payload.playerId, payload.side);
      break;
    }
    case "rematch": {
      if (!g.ended) return { error: "对局未结束" };
      const players = room.seats.map((s, i) => {
        if (s.token) return { name: s.name, isAI: false };
        const pers = AI_POOL[i % AI_POOL.length];
        return { name: AI_NAMES[pers], isAI: true, personality: pers };
      });
      room.game = R.createGame({ players: players, maxRounds: g.maxRounds, credits: g.startCredits, anteRaise: g.anteRaise });
      room.participants = room.seats.filter((s) => !!s.token).map((s) => ({ playerId: s.playerId, token: s.token, nickname: s.name || "玩家" }));
      room.status = "playing";
      broadcastSnap(room);
      pump(room);
      return { ok: true };
    }
    default:
      return { error: "未知动作：" + act };
  }
  if (g.ended) room.status = "over";
  if (g.ended) recordRoomResult(room);
  broadcastAll(room);
  pump(room);
  return { ok: true };
}

function logServer(msg) {
  console.log("[rooms] " + msg);
}

/* ---------- HTTP ---------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8"
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (c) => { buf += c; if (buf.length > 1e5) req.destroy(); });
    req.on("end", () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const p = u.pathname;

  if (req.method === "GET" && p === "/api/ping") return sendJson(res, 200, { ok: true, v: 1 });

  // 自建榜读取：GET /api/leaderboard?board=1&period=all[&limit=10][&token=<房间 token>]
  // 返回 { total, list:[{rank,nickname,score,note}], my:{ranked,rank,score,note} }；token 只用于定位「我的名次」，永不回显。
  if (req.method === "GET" && p === "/api/leaderboard") {
    const boardRaw = u.searchParams.get("board");
    const board = boardRaw == null || boardRaw === "" ? 1 : Number(boardRaw);
    if (!Number.isInteger(board) || board < S.BOARD_MIN || board > S.BOARD_MAX) return sendJson(res, 400, { error: "invalid board" });
    const periodRaw = u.searchParams.get("period");
    const period = periodRaw == null || periodRaw === "" ? "all" : periodRaw;
    if (!S.PERIODS.includes(period)) return sendJson(res, 400, { error: "invalid period" });
    let limit = parseInt(u.searchParams.get("limit") || "10", 10);
    if (!Number.isFinite(limit) || limit < 1) limit = 10;
    if (limit > 100) limit = 100;
    const b = lb.boards[String(board)] || { entries: {} };
    const ranked = S.rankEntries(b.entries || {}, period, Date.now());
    const list = ranked.slice(0, limit).map((r) => ({ rank: r.rank, nickname: r.nickname, score: r.score, note: r.note }));
    const token = u.searchParams.get("token") || "";
    let my = { ranked: false, rank: 0, score: 0, note: "" };
    if (token) {
      const hit = ranked.find((r) => r.token === token);
      if (hit) my = { ranked: true, rank: hit.rank, score: hit.score, note: hit.note };
    }
    return sendJson(res, 200, { total: ranked.length, list: list, my: my });
  }

  if (req.method === "POST" && p === "/api/room/create") {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: "bad json" }); }
    const name = String(body.name || "").trim().slice(0, 12) || "玩家";
    const room = makeRoom(name, body.seatCount);
    const seat = room.seats[0];
    logServer("room " + room.code + " created by " + name);
    return sendJson(res, 200, { code: room.code, token: seat.token, playerId: seat.playerId, seatCount: room.seats.length });
  }

  if (req.method === "POST" && p === "/api/room/join") {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: "bad json" }); }
    const code = String(body.code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { error: "房间不存在：" + code });
    if (room.status !== "waiting") return sendJson(res, 409, { error: "对局已开始，无法加入" });
    const name = String(body.name || "").trim().slice(0, 12) || "玩家";
    const seat = claimSeat(room, name, false);
    if (!seat) return sendJson(res, 409, { error: "房间已满" });
    logServer("room " + code + " join " + name);
    broadcastRoom(room);
    return sendJson(res, 200, { code: room.code, token: seat.token, playerId: seat.playerId });
  }

  if (req.method === "GET" && p === "/api/room/stream") {
    const code = (u.searchParams.get("code") || "").toUpperCase();
    const token = u.searchParams.get("token") || "";
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { error: "房间不存在" });
    const seat = seatByToken(room, token);
    if (!seat) return sendJson(res, 403, { error: "token 无效" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write("retry: 2000\n\n");
    room.sse.set(token, res);
    room.lastClientAt = Date.now();
    markReconnected(room, seat);
    sseSend(res, "join", { playerId: seat.playerId, status: room.status, code: room.code });
    if (room.game) sseSend(res, "snap", snapshotFor(room.game, seat.playerId));
    else broadcastRoom(room);
    pump(room);
    req.on("close", () => {
      if (room.sse.get(token) === res) {
        room.sse.delete(token);
        markDisconnected(room, seat);
      }
    });
    return;
  }

  if (req.method === "POST" && p === "/api/room/act") {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: "bad json" }); }
    const room = rooms.get((body.code || "").toUpperCase());
    if (!room) return sendJson(res, 404, { error: "房间不存在" });
    const seat = seatByToken(room, body.token || "");
    if (!seat) return sendJson(res, 403, { error: "token 无效" });
    room.lastClientAt = Date.now();
    try {
      const r = applyAct(room, seat, body.act, body.payload || {});
      return sendJson(res, r.error ? 400 : 200, r);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === "POST" && p === "/api/room/leave") {
    let body;
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: "bad json" }); }
    const room = rooms.get((body.code || "").toUpperCase());
    if (!room) return sendJson(res, 404, { error: "房间不存在" });
    const seat = seatByToken(room, body.token || "");
    if (!seat) return sendJson(res, 403, { error: "token 无效" });
    const res0 = room.sse.get(seat.token);
    if (res0) { room.sse.delete(seat.token); try { res0.end(); } catch (e) {} }
    seat.token = null; seat.human = false; seat.connected = false; seat.name = null;
    logServer("room " + room.code + " leave " + seat.playerId);
    const left = room.seats.filter((s) => s.token);
    if (!left.length) {
      clearTimeout(room.turnTimer); clearTimeout(room.aiTimer);
      rooms.delete(room.code);
      logServer("room " + room.code + " destroyed (empty)");
    } else {
      broadcastRoom(room);
      pump(room);
    }
    return sendJson(res, 200, { ok: true });
  }

  // 静态托管（联机客户端与服务器同源）
  if (req.method === "GET") {
    let file = path.normalize(path.join(HERE, decodeURIComponent(p)));
    if (!file.startsWith(HERE)) { res.writeHead(403); res.end(); return; }
    // 榜单文件含 token / 昵称：绝不静态托管（默认 leaderboard.json 或 --lb-file 自定义名）
    const lbBase = path.basename(LB_FILE);
    if (path.resolve(file) === LB_FILE || path.basename(file) === "leaderboard.json" ||
        path.basename(file) === lbBase || path.basename(file) === lbBase + ".tmp" || path.basename(file).startsWith(lbBase + ".corrupt-")) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    if (p === "/" || p === "") file = path.join(HERE, "index.html");
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("not found"); return; }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(buf);
    });
    return;
  }

  res.writeHead(405); res.end();
});

// SSE 保活 + 空房 GC
setInterval(() => {
  rooms.forEach((room, code) => {
    room.sse.forEach((res) => { try { res.write(": ping\n\n"); } catch (e) {} });
    if (!room.sse.size && Date.now() - room.lastClientAt > 600000) {
      clearTimeout(room.turnTimer); clearTimeout(room.aiTimer);
      rooms.delete(code);
      logServer("room " + code + " GC (no client 10min)");
    }
  });
}, 15000).unref();

server.listen(PORT, HOST, () => {
  const addr = server.address();
  console.log("LISTENING " + addr.port + " host " + HOST);
  console.log("turn-ms " + TURN_MS + " · grace-ms " + GRACE_MS);
  console.log("leaderboard file " + LB_FILE);
  if (HOST !== "127.0.0.1") console.log("提示：已绑全网卡，仅限可信局域网使用；公网请置后反向代理/隧道。仅本机：--host 127.0.0.1");
});
