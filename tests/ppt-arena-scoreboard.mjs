/* 骗子路演 · 排行榜计分纯函数测试（node，无浏览器）
 *
 * 用法：node tests/ppt-arena-scoreboard.mjs
 * 覆盖：三榜公式与 note / 负分 / 零值 / note 长度与码点 / SDK 分数界 / solo 门控 /
 *       period 北京时间分桶 / 自建榜排序与历史最高分语义 / 预留榜位不启用。
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const S = require("../scoreboard.js");
const R = require("../rules.js");

let passed = 0;
function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (e) {
    console.error("  ✗ " + name);
    console.error(e);
    process.exitCode = 1;
  }
}

function stats(over) {
  return Object.assign({
    played: 0, honest: 0, liesCaught: 0, liesEscaped: 0, challengesMade: 0, challengesWon: 0,
    wildUsed: 0, safeRounds: 0, betsPlaced: 0, betsWon: 0, betsLost: 0, ghostPlaced: 0, ghostWins: 0
  }, over || {});
}
function player(id, over, st) {
  return Object.assign({
    id: id, name: id.toUpperCase(), isAI: false, alive: true, credits: 3, fame: 0,
    objective: null, hand: [], stats: stats(st)
  }, over || {});
}
function gameOf(players, ranking) {
  return { players: players, ranking: ranking || players.slice() };
}

console.log("== 三榜公式 ==");

ok("公式与 note 与交接 §2.1 表一致（夺冠声望 / 骗术大师 / 人间测谎仪）", () => {
  const p = player("p1", { fame: 17 }, { liesEscaped: 4, liesCaught: 2, challengesMade: 5, challengesWon: 2 });
  const s = gameOf([p]);
  const rows = S.boardsFor(s, "p1");
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.board), [1, 2, 3]);
  assert.deepEqual(rows.map((r) => r.score), [17, 4 * 10 - 2 * 5, 2 * 10 - (5 - 2) * 2]);
  assert.equal(rows[0].note, "1·影后级骗子", "名次·称号");
  assert.equal(rows[1].note, "骗过 4 · 被抓 2");
  assert.equal(rows[2].note, "抓谎 2 · 手滑 3");
  assert.equal(rows[0].name, "夺冠声望");
  assert.equal(rows[1].name, "骗术大师");
  assert.equal(rows[2].name, "人间测谎仪");
});

ok("负分合法：骗术/测谎扣项可为负，声望也可为负", () => {
  const p = player("p1", { fame: -3 }, { liesEscaped: 0, liesCaught: 1, challengesMade: 3, challengesWon: 0 });
  const rows = S.boardsFor(gameOf([p]), "p1");
  assert.deepEqual(rows.map((r) => r.score), [-3, -5, -6]);
  assert.equal(rows[1].note, "骗过 0 · 被抓 1");
  assert.equal(rows[2].note, "抓谎 0 · 手滑 3");
  for (const r of rows) assert.ok(r.score < 0 && S.scoreInRange(r.score), "负分仍应界内");
});

ok("零值：三榜为 0 且 note 正常；未出过牌称号为神秘观众", () => {
  const p = player("p1", { fame: 0 }, {});
  const rows = S.boardsFor(gameOf([p]), "p1");
  assert.deepEqual(rows.map((r) => r.score), [0, 0, 0]);
  assert.equal(rows[0].note, "1·神秘观众");
  assert.equal(rows[1].note, "骗过 0 · 被抓 0");
  assert.equal(rows[2].note, "抓谎 0 · 手滑 0");
});

ok("称号随挑战统计生效：challengesWon≥2 且被抓<2 → 人间测谎仪", () => {
  const p = player("p1", { fame: 20 }, { played: 2, honest: 1, challengesMade: 2, challengesWon: 2 });
  assert.equal(R.titleFor(p), "人间测谎仪");
  const rows = S.boardsFor(gameOf([p]), "p1");
  assert.equal(rows[0].note, "1·人间测谎仪");
  assert.equal(rows[2].score, 20);
});

ok("名次取终局 ranking 顺序（非 players 顺序）", () => {
  const a = player("p1", { fame: 5 });
  const b = player("p2", { fame: 9 });
  const s = gameOf([a, b], [b, a]);
  assert.equal(S.boardsFor(s, "p1")[0].note, "2·神秘观众");
  assert.equal(S.boardsFor(s, "p2")[0].note, "1·神秘观众");
  assert.equal(S.rankOf(s, "p2"), 1);
  assert.deepEqual(S.boardsFor(s, "nobody"), [], "找不到玩家返回空数组");
});

ok("note ≤200 码点；clampNote 按 Unicode 码点截断（emoji 计 1）", () => {
  const p = player("p1", { fame: 1 }, { liesEscaped: 2, liesCaught: 1, challengesMade: 2, challengesWon: 1 });
  for (const r of S.boardsFor(gameOf([p]), "p1")) {
    assert.ok(Array.from(r.note).length <= 200);
    assert.ok(r.note.length > 0);
  }
  const long = "谎".repeat(250);
  const cut = S.clampNote(long);
  assert.equal(Array.from(cut).length, 200);
  const emoji = "😈".repeat(201);
  assert.equal(Array.from(S.clampNote(emoji)).length, 200);
  assert.equal(S.clampNote(null), "");
});

ok("分数均为整数且在 Toy SDK ±16,777,216 界内", () => {
  const p = player("p1", { fame: 999 }, { liesEscaped: 500, liesCaught: 100, challengesMade: 500, challengesWon: 100 });
  for (const r of S.boardsFor(gameOf([p]), "p1")) {
    assert.equal(Number.isInteger(r.score), true);
    assert.ok(S.scoreInRange(r.score), "界内：" + r.score);
  }
  assert.equal(S.scoreInRange(S.SCORE_MIN), true);
  assert.equal(S.scoreInRange(S.SCORE_MAX), true);
  assert.equal(S.scoreInRange(S.SCORE_MIN - 1), false);
  assert.equal(S.scoreInRange(S.SCORE_MAX + 1), false);
  assert.equal(S.scoreInRange(1.5), false);
  assert.equal(S.scoreInRange(NaN), false);
});

ok("v1 启用 1–3，4/5 预留不启用", () => {
  assert.deepEqual(S.ENABLED_BOARDS, [1, 2, 3]);
  assert.deepEqual(S.BOARDS.map((b) => b.name), ["夺冠声望", "骗术大师", "人间测谎仪"]);
  assert.deepEqual(S.RESERVED_BOARDS.map((b) => b.board), [4, 5]);
  for (const b of S.RESERVED_BOARDS) assert.equal(S.ENABLED_BOARDS.includes(b.board), false);
  assert.equal(S.boardMeta(2).name, "骗术大师");
  assert.equal(S.boardMeta(4).name, "赌神");
  assert.equal(S.boardMeta(9), null);
});

console.log("== 提交主体（solo 门控 / 本机占位） ==");

ok("soloPlayerId：仅 1 真人 + 其余 AI 返回该真人", () => {
  const solo = gameOf([
    player("p1", { isAI: false }),
    player("p2", { isAI: true, personality: "auditor" }),
    player("p3", { isAI: true, personality: "brute" }),
    player("p4", { isAI: true, personality: "nice" })
  ]);
  assert.equal(S.soloPlayerId(solo), "p1");
  const onePlusOne = gameOf([player("p1"), player("p2", { isAI: true })]);
  assert.equal(S.soloPlayerId(onePlusOne), "p1");
  assert.equal(S.soloPlayerId(gameOf([player("p1"), player("p2")])), null, "双真人热座不提交");
  assert.equal(S.soloPlayerId(gameOf([player("p1", { isAI: true }), player("p2", { isAI: true })])), null, "全 AI 无真人");
  assert.equal(S.soloPlayerId(gameOf([player("p1")])), null, "没有 AI 不算 solo 对局");
  assert.equal(S.soloPlayerId(null), null);
});

ok("localSubjectId：solo 取真人；多人热座取本局冠军；全 AI 取冠军", () => {
  const solo = gameOf([player("p1"), player("p2", { isAI: true })]);
  assert.equal(S.localSubjectId(solo), "p1");
  const duo = gameOf([player("p1"), player("p2")], [null, null]);
  duo.ranking = [duo.players[1], duo.players[0]];
  assert.equal(S.localSubjectId(duo), "p2");
  const ai = gameOf([player("p1", { isAI: true }), player("p2", { isAI: true })], [null, null]);
  ai.ranking = [ai.players[1], ai.players[0]];
  assert.equal(S.localSubjectId(ai), "p2");
  assert.equal(S.localSubjectId(null), null);
});

console.log("== period 北京时间分桶 ==");

const T = (s) => Date.parse(s);
const NOW = T("2026-12-27T17:25:41+08:00"); // 周日

ok("日/周/月区间按北京时间切（2026-12-27 周日）", () => {
  const day = S.periodRange("day", NOW);
  assert.equal(day.from, T("2026-12-27T00:00:00+08:00"));
  assert.equal(day.to, T("2026-12-28T00:00:00+08:00"));
  const week = S.periodRange("week", NOW);
  assert.equal(week.from, T("2026-12-21T00:00:00+08:00"), "周一 0 点起");
  assert.equal(week.to, T("2026-12-28T00:00:00+08:00"));
  const month = S.periodRange("month", NOW);
  assert.equal(month.from, T("2026-12-01T00:00:00+08:00"));
  assert.equal(month.to, T("2027-01-01T00:00:00+08:00"));
  const all = S.periodRange("all", NOW);
  assert.equal(all.from, -Infinity);
  assert.equal(all.to, Infinity);
  assert.equal(S.normalizePeriod("week"), "week");
  assert.equal(S.normalizePeriod("year"), "all", "未知周期退回 all");
});

ok("区间左闭右开；跨北京时间零点与跨年正确", () => {
  const day = S.periodRange("day", NOW);
  assert.equal(S.inPeriod("day", day.from, NOW), true);
  assert.equal(S.inPeriod("day", day.to - 1, NOW), true);
  assert.equal(S.inPeriod("day", day.to, NOW), false);
  assert.equal(S.inPeriod("day", day.from - 1, NOW), false);
  assert.equal(S.inPeriod("day", T("2026-12-26T23:30:00+08:00"), NOW), false, "北京时间 26 日 23:30 不属于 27 日");
  assert.equal(S.inPeriod("day", T("2026-12-27T00:30:00+08:00"), NOW), true);
  assert.equal(S.inPeriod("all", 0, NOW), true);

  const NYE = T("2026-12-31T23:00:00+08:00"); // 周四，跨年周
  const week = S.periodRange("week", NYE);
  assert.equal(week.from, T("2026-12-28T00:00:00+08:00"));
  assert.equal(week.to, T("2027-01-04T00:00:00+08:00"));
  const month = S.periodRange("month", NYE);
  assert.equal(month.from, T("2026-12-01T00:00:00+08:00"));
  assert.equal(month.to, T("2027-01-01T00:00:00+08:00"));
  const JAN = T("2027-01-01T00:00:00+08:00");
  assert.equal(S.inPeriod("month", T("2026-12-31T23:59:59+08:00"), JAN), false, "上月最后一秒不在 1 月榜");
  assert.equal(S.inPeriod("week", T("2027-01-03T23:59:59+08:00"), JAN), true, "跨年周仍属同一周榜");
});

console.log("== 自建榜排序 / 历史最高分 ==");

ok("rankEntries：分数降序、同分先达成者靠前、再按 token 稳定；period 过滤 ts", () => {
  const now = NOW;
  const entries = {
    tokA: { score: 30, note: "a", nickname: "甲", ts: T("2026-12-27T10:00:00+08:00") },
    tokB: { score: 50, note: "b", nickname: "乙", ts: T("2026-12-20T10:00:00+08:00") },
    tokC: { score: 30, note: "c", nickname: "丙", ts: T("2026-12-26T10:00:00+08:00") },
    tokD: { score: 30, note: "d", nickname: "丁", ts: T("2026-12-27T10:00:00+08:00") },
    bad: { score: "x", note: "bad", nickname: "坏", ts: now }
  };
  const all = S.rankEntries(entries, "all", now);
  assert.equal(all.length, 4, "非法分数不入榜");
  assert.deepEqual(all.map((r) => r.token), ["tokB", "tokC", "tokA", "tokD"], "50 第一；30 分里 26 日 < 27 日；同分同刻按 token");
  assert.deepEqual(all.map((r) => r.rank), [1, 2, 3, 4]);
  const week = S.rankEntries(entries, "week", now);
  assert.deepEqual(week.map((r) => r.token), ["tokC", "tokA", "tokD"], "tokB 在上周被过滤");
  assert.deepEqual(week.map((r) => r.rank), [1, 2, 3]);
  const day = S.rankEntries(entries, "day", now);
  assert.deepEqual(day.map((r) => r.token), ["tokA", "tokD"]);
  assert.deepEqual(S.rankEntries(entries, "month", now).map((r) => r.token), ["tokB", "tokC", "tokA", "tokD"]);
  assert.deepEqual(S.rankEntries({}, "all", now), []);
});

ok("rankEntries：note 截断到 200 码点、缺省昵称/说明可容忍", () => {
  const rows = S.rankEntries({
    t1: { score: 1, note: "x".repeat(300), nickname: "", ts: NOW },
    t2: { score: 2, ts: NOW }
  }, "all", NOW);
  assert.equal(rows[0].token, "t2");
  assert.equal(rows[0].nickname, "玩家");
  assert.equal(rows[0].note, "");
  assert.equal(Array.from(rows[1].note).length, 200);
});

ok("bestEntry：首次必记；更高才替换；同分保留先达成记录", () => {
  const first = { score: -5, note: "首局", nickname: "甲", ts: 100 };
  const higher = { score: 10, note: "新高", nickname: "甲", ts: 200 };
  const lower = { score: -9, note: "更低", nickname: "甲", ts: 300 };
  const equalLater = { score: 10, note: "同分更晚", nickname: "甲", ts: 400 };
  assert.equal(S.bestEntry(null, first), first, "负分首局也记");
  assert.equal(S.bestEntry(first, higher), higher);
  assert.equal(S.bestEntry(higher, lower), higher);
  assert.equal(S.bestEntry(higher, equalLater), higher, "同分不覆盖旧说明");
  assert.equal(S.bestEntry(higher, null), higher);
});

console.log("\n全部通过：" + passed + " 项测试");
if (process.exitCode) process.exit(process.exitCode);
