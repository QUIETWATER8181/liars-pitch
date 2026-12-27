/* 骗子路演 · 排行榜计分（纯逻辑、零 DOM；node 与浏览器双挂，UMD 同 rules.js）
 *
 * 三环境共用同一套计分规则：
 *   - Toy（B 站平台榜）：客户端 solo 局终局提交 3 榜；
 *   - 联机 rooms-server 自建榜：服务器用权威终局状态算分并落盘；
 *   - Pages 静态端：localStorage「本机最佳」占位（UI 明示占位）。
 *
 * 榜位（v1 启用 1–3；4/5 预留不启用）：
 *   1 夺冠声望   = 终局声望 fame；note = <名次>·<称号>
 *   2 骗术大师   = liesEscaped*10 − liesCaught*5；note = 骗过 x · 被抓 y
 *   3 人间测谎仪 = challengesWon*10 − (challengesMade − challengesWon)*2；note = 抓谎 x · 手滑 y
 * 全部取自 rules.js 现有 stats（challengesMade/challengesWon 由规则引擎在质疑结算时累计）。
 * 分数为整数，天然落在 Toy SDK 允许的 -16777216 ~ 16777215；负分合法。
 * note 只放自动生成文本，无玩家输入（≤200 码点，按 Unicode 码点截断）。
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./rules.js"));
  } else {
    root.LiarScoreboard = factory(root.LiarRules);
  }
})(typeof self !== "undefined" ? self : globalThis, function (Rules) {
  "use strict";

  var SCORE_MIN = -16777216;
  var SCORE_MAX = 16777215;
  var NOTE_MAX = 200;
  var BOARD_MIN = 1;
  var BOARD_MAX = 5;
  var ENABLED_BOARDS = [1, 2, 3];
  var BOARDS = [
    { board: 1, name: "夺冠声望", desc: "终局声望" },
    { board: 2, name: "骗术大师", desc: "骗过 +10 / 被抓 -5" },
    { board: 3, name: "人间测谎仪", desc: "抓谎 +10 / 手滑 -2" }
  ];
  var RESERVED_BOARDS = [
    { board: 4, name: "赌神", desc: "二期预留，v1 不启用" },
    { board: 5, name: "存活", desc: "二期预留，v1 不启用" }
  ];
  var PERIODS = ["all", "day", "week", "month"];
  var BJ_OFFSET = 8 * 60 * 60 * 1000; // 平台日/周/月榜按北京时间切期

  function toInt(v) {
    var n = Number(v);
    return isFinite(n) ? Math.trunc(n) : 0;
  }

  function clampNote(note) {
    return Array.from(String(note == null ? "" : note)).slice(0, NOTE_MAX).join("");
  }

  function boardMeta(board) {
    for (var i = 0; i < BOARDS.length; i++) if (BOARDS[i].board === board) return BOARDS[i];
    for (var j = 0; j < RESERVED_BOARDS.length; j++) if (RESERVED_BOARDS[j].board === board) return RESERVED_BOARDS[j];
    return null;
  }

  function playerById(state, playerId) {
    if (!state || !state.players) return null;
    for (var i = 0; i < state.players.length; i++) if (state.players[i].id === playerId) return state.players[i];
    return null;
  }

  // 终局名次：优先用 state.ranking（rules.endGame 写入）；未终局时退回玩家顺序
  function rankOf(state, playerId) {
    if (!state) return 0;
    var order = (state.ranking && state.ranking.length) ? state.ranking : (state.players || []);
    for (var i = 0; i < order.length; i++) if (order[i] && order[i].id === playerId) return i + 1;
    return 0;
  }

  /** 纯函数：终局状态 + 玩家 id → 三榜 [{ board, name, score, note }]；找不到玩家返回 []。 */
  function boardsFor(state, playerId) {
    var p = playerById(state, playerId);
    if (!p) return [];
    var s = p.stats || {};
    var liesEscaped = toInt(s.liesEscaped);
    var liesCaught = toInt(s.liesCaught);
    var challengesMade = toInt(s.challengesMade);
    var challengesWon = toInt(s.challengesWon);
    var slip = challengesMade - challengesWon;
    var rank = rankOf(state, playerId);
    var title = (Rules && Rules.titleFor) ? Rules.titleFor(p) : "";
    var rows = [
      {
        board: 1,
        name: "夺冠声望",
        score: toInt(p.fame),
        note: clampNote((rank > 0 ? rank : "-") + "·" + title)
      },
      {
        board: 2,
        name: "骗术大师",
        score: liesEscaped * 10 - liesCaught * 5,
        note: clampNote("骗过 " + liesEscaped + " · 被抓 " + liesCaught)
      },
      {
        board: 3,
        name: "人间测谎仪",
        score: challengesWon * 10 - slip * 2,
        note: clampNote("抓谎 " + challengesWon + " · 手滑 " + slip)
      }
    ];
    return rows;
  }

  /** Toy 端提交对象：仅「1 位真人 + 其余 AI」的 solo 局返回该真人 id；多真人 / 全 AI 返回 null。 */
  function soloPlayerId(state) {
    if (!state || !state.players) return null;
    var humans = [];
    var ai = 0;
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].isAI) ai++;
      else humans.push(state.players[i]);
    }
    return (humans.length === 1 && ai >= 1) ? humans[0].id : null;
  }

  /** 静态端「本机最佳」占位：solo 取唯一真人；多人热座取本局冠军（占位语义，UI 会明示）。 */
  function localSubjectId(state) {
    var solo = soloPlayerId(state);
    if (solo) return solo;
    if (!state || !state.players || !state.players.length) return null;
    if (state.ranking && state.ranking.length) return state.ranking[0].id;
    return state.players[0].id;
  }

  function normalizePeriod(period) {
    return PERIODS.indexOf(period) >= 0 ? period : "all";
  }

  /** 北京时间自然日/周（周一起）/月区间：[from, to)。all = 全时段。 */
  function periodRange(period, now) {
    period = normalizePeriod(period);
    now = Number(now);
    if (!isFinite(now)) now = Date.now();
    if (period === "all") return { from: -Infinity, to: Infinity };
    var d = new Date(now + BJ_OFFSET);
    var y = d.getUTCFullYear();
    var m = d.getUTCMonth();
    var day = d.getUTCDate();
    var start, to;
    if (period === "day") {
      start = Date.UTC(y, m, day) - BJ_OFFSET;
      to = start + 86400000;
    } else if (period === "week") {
      var back = (d.getUTCDay() + 6) % 7; // 周一 = 0
      start = Date.UTC(y, m, day - back) - BJ_OFFSET;
      to = start + 7 * 86400000;
    } else {
      start = Date.UTC(y, m, 1) - BJ_OFFSET;
      to = Date.UTC(y, m + 1, 1) - BJ_OFFSET;
    }
    return { from: start, to: to };
  }

  function inPeriod(period, ts, now) {
    var r = periodRange(period, now);
    var t = Number(ts);
    return t >= r.from && t < r.to;
  }

  /** 自建榜排名：按 period 过滤 ts，分数降序、同分先达成者靠前、token 兜底保证稳定。 */
  function rankEntries(entries, period, now) {
    period = normalizePeriod(period);
    var range = periodRange(period, now);
    var rows = [];
    Object.keys(entries || {}).forEach(function (token) {
      var e = entries[token];
      if (!e || typeof e.score !== "number" || !isFinite(e.score)) return;
      var ts = Number(e.ts);
      if (!isFinite(ts)) return;
      if (ts < range.from || ts >= range.to) return;
      rows.push({
        token: token,
        score: e.score,
        note: clampNote(e.note || ""),
        nickname: String(e.nickname || "玩家"),
        ts: ts
      });
    });
    rows.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.token < b.token ? -1 : a.token > b.token ? 1 : 0;
    });
    rows.forEach(function (r, i) { r.rank = i + 1; });
    return rows;
  }

  /** 服务端「只保留历史最高分」：更高才替换；同分保留先达成的旧记录（与平台语义一致）。 */
  function bestEntry(prev, candidate) {
    if (!candidate) return prev || null;
    if (!prev) return candidate;
    return candidate.score > prev.score ? candidate : prev;
  }

  function scoreInRange(score) {
    return typeof score === "number" && isFinite(score) && Math.trunc(score) === score &&
      score >= SCORE_MIN && score <= SCORE_MAX;
  }

  return {
    SCORE_MIN: SCORE_MIN,
    SCORE_MAX: SCORE_MAX,
    NOTE_MAX: NOTE_MAX,
    BOARD_MIN: BOARD_MIN,
    BOARD_MAX: BOARD_MAX,
    ENABLED_BOARDS: ENABLED_BOARDS,
    BOARDS: BOARDS,
    RESERVED_BOARDS: RESERVED_BOARDS,
    PERIODS: PERIODS,
    boardMeta: boardMeta,
    clampNote: clampNote,
    rankOf: rankOf,
    boardsFor: boardsFor,
    soloPlayerId: soloPlayerId,
    localSubjectId: localSubjectId,
    normalizePeriod: normalizePeriod,
    periodRange: periodRange,
    inPeriod: inPeriod,
    rankEntries: rankEntries,
    bestEntry: bestEntry,
    scoreInRange: scoreInRange
  };
});
