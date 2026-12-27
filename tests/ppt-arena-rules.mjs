/* 骗子路演 · 规则引擎 v3 冒烟测试（node，无第三方依赖）
 *
 * 运行：node tests/ppt-arena-rules.mjs
 * 覆盖：判定规则、发牌、加注/守牌双亮、押注结算与退款、Dixit 化定价、自愿亮牌信号、
 *       声望变现、档案更新、AI 决策形状、全 AI 整局回归、v3 深化包（跨轮记忆/策略/秘密目标）。
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const Rules = require("../rules.js");
const Cards = require("../cards.js");

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log("  ✓ " + name);
}

function mkCard(type, polarity, text) {
  return { uid: "u-" + Math.random().toString(36).slice(2), type, polarity, text: text || "x" };
}

function seededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function newGame(seats, opts = {}) {
  return Rules.createGame(Object.assign({
    players: seats, maxRounds: 8, credits: 3, rng: seededRng(opts.seed || 7)
  }, opts));
}

console.log("== 判定规则 ==");

ok("全支持牌 + 声称支持 → 诚实", () => {
  const j = Rules.judge([mkCard("data", "pro"), mkCard("quote", "pro")], "pro");
  assert.equal(j.honest, true);
});

ok("支持+反驳 平票 → 自相矛盾判假", () => {
  const j = Rules.judge([mkCard("data", "pro"), mkCard("counter", "con")], "pro");
  assert.equal(j.honest, false);
  assert.match(j.reason, /自相矛盾/);
});

ok("仅万能卡 → 空壳判假；万能+两张支持声称支持 → 诚实；无关牌伪装有效", () => {
  assert.equal(Rules.judge([mkCard("wild", "wild")], "pro").honest, false);
  assert.equal(Rules.judge([mkCard("wild", "wild"), mkCard("data", "pro"), mkCard("expert", "pro")], "pro").honest, true);
  assert.equal(Rules.judge([mkCard("data", "pro"), mkCard("image", "neutral")], "pro").honest, true);
  assert.equal(Rules.judge([mkCard("image", "neutral")], "con").honest, false);
});

console.log("== 内容与发牌 ==");

ok("8 组命题，每组 4 支持 / 3 反驳 / 3 无关；发牌 4+1 万能", () => {
  assert.equal(Cards.PROPOSITIONS.length, 8);
  for (const p of Cards.PROPOSITIONS) {
    assert.equal(p.cards.pro.length, 4, p.id);
    assert.equal(p.cards.con.length, 3, p.id);
    assert.equal(p.cards.neutral.length, 3, p.id);
  }
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C", isAI: true, personality: "brute" }]);
  for (const p of game.players) {
    assert.equal(p.hand.length, 5);
    assert.equal(p.hand.filter(c => c.type === "wild").length, 1);
    for (const c of p.hand) assert.equal(c.propId, game.prop.id);
  }
});

console.log("== 押注 ==");

ok("押注需信誉 ≥2；结算：押对 +1（出自牌者）、押错 -1", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }]);
  const a = game.players[0], b = game.players[1], c = game.players[2];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro"), mkCard("expert", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "" });
  assert.throws(() => { b.credits = 1; Rules.placeBet(game, "p2", "honest"); }, /信誉不足/);
  b.credits = 3;
  Rules.placeBet(game, "p2", "honest");
  assert.equal(game.bets.p2, "honest");
  assert.equal(b.stats.betsPlaced, 1, "v3：下注计入 betsPlaced");
  Rules.reactPass(game);      // B 放过（押注保留）
  Rules.reactChallenge(game); // C 质疑诚实页 → C -1；B 押对 +1（出自牌者）；A -1
  assert.equal(c.credits, 2);
  assert.equal(b.credits, 4);
  assert.equal(a.credits, 2);
  assert.ok(game.reveal.betLines.some(l => l.playerId === "p2" && l.delta === 1));
});

ok("押错方向：押诚实但页面是说谎 → 押注者 -1、出牌者 +1", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 21 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro"), mkCard("counter", "con")]; // 平票 → 说谎
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "" });
  Rules.placeBet(game, "p2", "honest");
  Rules.reactPass(game); // 唯一反应者放过 → 无人质疑，说谎页按破绽定价
  assert.equal(game.reveal.mode, "no-challenge");
  assert.equal(a.fame, 4, "无人押说谎、无破绽 → 完美骗局 +4");
  assert.equal(b.credits, 2, "押错 -1");
  assert.equal(a.credits, 4, "押错流入出牌者 +1");
});

ok("加注作废原页：押注退款，信誉不动", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 22 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro"), mkCard("expert", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  const bBefore = b.credits;
  Rules.placeBet(game, "p2", "lie");
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "我证明得更狠" });
  assert.equal(game.phase, "defend");
  Rules.resolveDefend(game, false); // A 认怂
  assert.equal(b.credits, bBefore, "退款：押注不结算");
  assert.equal(game.reveal.betLines.every(l => l.delta === 0), true);
});

console.log("== 加注 / 守牌 ==");

ok("应战失败双扣：应战 -2 + 原页说谎（万能翻倍）-2，两段都生效", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 23, credits: 5 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  // A 的原页：万能 + 反驳牌，声称支持 → 说谎（含万能）
  a.hand = [mkCard("wild", "wild"), mkCard("data", "con")];
  // B 的加注页：2 反驳牌声称反驳 → 诚实
  b.hand = [mkCard("counter", "con"), mkCard("quote", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid, b.hand[1].uid], declared: "con", claim: "" });
  assert.equal(game.phase, "defend");
  const bBefore = b.credits;
  Rules.resolveDefend(game, true); // A 应战
  // 加注页诚实 → A 应战失败 -2；原页双亮说谎（万能）→ 再 -2；5-4=1
  assert.equal(a.credits, 1, "应战 -2 与原页翻倍 -2 都应生效");
  assert.equal(a.alive, true);
  assert.equal(a.stats.liesCaught, 1);
  assert.equal(a.stats.challengesMade, 1, "应战也算一次质疑");
  assert.equal(a.stats.challengesWon, 0, "应战失败不计抓谎成功");
  assert.equal(b.credits, bBefore);
  assert.equal(b.fame, 2, "加注站得住 +2");
});

ok("应战成功（加注者说谎）：加注者 -1，守牌者 +2 声望；守牌者原页诚实则不罚", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 24 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro"), mkCard("expert", "pro")]; // 原页诚实
  b.hand = [mkCard("data", "con")]; // 加注页：反驳牌声称支持 → 说谎
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "pro", claim: "" });
  const aBefore = a.credits;
  Rules.resolveDefend(game, true);
  assert.equal(b.credits, 2, "加注谎言被抓 -1");
  assert.equal(a.credits, aBefore, "原页诚实不罚");
  assert.equal(a.fame, 2, "应战成功 +2");
  assert.equal(a.stats.challengesMade, 1);
  assert.equal(a.stats.challengesWon, 1, "应战抓到加注谎言计入 stats.challengesWon");
  assert.equal(game.phase, "reveal");
  assert.equal(game.reveal.mode, "raise-stand");
});

ok("认怂：守牌者 -1 信誉，加注者 +2 声望，两页不亮", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 25 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  b.hand = [mkCard("data", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  Rules.resolveDefend(game, false);
  assert.equal(a.credits, 2);
  assert.equal(b.fame, 2);
  assert.equal(game.reveal.mode, "raise-concede");
});

ok("每轮限一次加注：二次加注抛错", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 26 });
  const a = game.players[0];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [game.players[1].hand[0].uid], declared: "con", claim: "" });
  // defend 阶段不能加注
  assert.throws(() => Rules.reactRaise(game, { cardIds: [game.players[2].hand[0].uid], declared: "pro", claim: "" }), /当前不在质疑阶段/);
});

console.log("== 骗术定价 / 变现 / 信号 ==");

ok("Dixit 化定价：说谎页声望 = max(2, 4 - 破绽)；诚实页 +1、≥2 押说谎 → +2", () => {
  // 无破绽（无押注、无措辞、无规避亮牌）→ 完美骗局 +4
  const g1 = newGame([{ name: "A" }, { name: "B" }], { seed: 31 });
  g1.speakerId = "p1";
  g1.players[0].hand = [mkCard("data", "con")];
  Rules.beginPlay(g1);
  Rules.submitPage(g1, { cardIds: [g1.players[0].hand[0].uid], declared: "pro", claim: "" });
  while (g1.phase === "react") Rules.reactPass(g1);
  assert.equal(g1.players[0].fame, 4, "无破绽 → 完美骗局 +4");
  assert.equal(g1.players[0].stats.liesEscaped, 1, "说谎过牌计入 liesEscaped");

  // 1 人押说谎 → 破绽 1 → +3
  const g2 = newGame([{ name: "A" }, { name: "B" }], { seed: 32 });
  g2.speakerId = "p1";
  g2.players[0].hand = [mkCard("data", "con")];
  Rules.beginPlay(g2);
  Rules.submitPage(g2, { cardIds: [g2.players[0].hand[0].uid], declared: "pro", claim: "" });
  Rules.placeBet(g2, "p2", "lie");
  Rules.reactPass(g2);
  assert.equal(g2.players[0].fame, 3, "1 破绽 → +3");

  // 心虚措辞再加 1 破绽：1 押注 + 心虚 = 2 → +2
  const g3 = newGame([{ name: "A" }, { name: "B" }], { seed: 321 });
  g3.speakerId = "p1";
  g3.players[0].hand = [mkCard("data", "con")];
  Rules.beginPlay(g3);
  Rules.submitPage(g3, { cardIds: [g3.players[0].hand[0].uid], declared: "pro", claim: "我觉得大概是这样吧" });
  Rules.placeBet(g3, "p2", "lie");
  Rules.reactPass(g3);
  assert.equal(g3.players[0].fame, 2, "押注 + 心虚措辞 = 2 破绽 → +2");

  // 诚实页：无押注 → +1 安全过牌
  const g4 = newGame([{ name: "A" }, { name: "B" }], { seed: 323 });
  g4.speakerId = "p1";
  g4.players[0].hand = [mkCard("data", "pro")];
  Rules.beginPlay(g4);
  Rules.submitPage(g4, { cardIds: [g4.players[0].hand[0].uid], declared: "pro", claim: "" });
  while (g4.phase === "react") Rules.reactPass(g4);
  assert.equal(g4.players[0].fame, 1, "安全过牌 +1");

  // 诚实页 + 2 人押说谎仍放行 → +2 质疑中过牌
  const g5 = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 324 });
  g5.speakerId = "p1";
  g5.players[0].hand = [mkCard("data", "pro")];
  Rules.beginPlay(g5);
  Rules.submitPage(g5, { cardIds: [g5.players[0].hand[0].uid], declared: "pro", claim: "" });
  Rules.placeBet(g5, "p2", "lie"); Rules.reactPass(g5);
  Rules.placeBet(g5, "p3", "lie"); Rules.reactPass(g5);
  assert.equal(g5.players[0].fame, 2, "质疑中过牌 +2");
});

ok("声望变现：fame≥3 且信誉未满可回 1 格；每轮限一次；上限初始信誉", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 33 });
  const a = game.players[0];
  game.speakerId = "p1";
  a.fame = 3; a.credits = 2;
  assert.equal(Rules.canHeal(game, a), true);
  a.hand = [mkCard("data", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "", heal: true });
  assert.equal(a.fame, 1);
  assert.equal(a.credits, 3);
  assert.equal(game.healedThisRound, true);
  assert.equal(Rules.canHeal(game, a), false);
  // 信誉已满不能回
  const b = game.players[1];
  b.fame = 5; b.credits = 3;
  assert.equal(Rules.canHeal(game, b), false);
});

ok("自愿亮牌：必须是已提交的牌；档案记录诚实/规避亮牌", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 34 });
  const a = game.players[0];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro"), mkCard("image", "neutral")];
  assert.throws(() => {
    Rules.beginPlay(game);
    Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "", revealUid: "not-in-hand" });
  }, /亮牌必须/);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "", revealUid: a.hand[1].uid });
  // 提交后进入 react；走到结算再看档案
  Rules.reactPass(game);
  assert.equal(game.phase, "reveal");
  const pr = game.profiles.p1;
  assert.equal(pr.reveals, 1);
  assert.equal(pr.honestReveals, 0, "亮无关牌 = 规避信号");
  assert.equal(pr.pages, 1);
  assert.equal(pr.lies, 0, "诚实页");
});

ok("档案：被抓说谎计入骗率（≥2 页才生效）；质疑成功计入 challengeWins", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 35 });
  const a = game.players[0];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "con")]; // 声称支持 → 说谎
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactChallenge(game);
  assert.equal(game.profiles.p1.lies, 1);
  assert.equal(game.profiles.p1.pages, 1);
  assert.equal(game.profiles.p2.challengeWins, 1);
  assert.equal(game.players[1].stats.challengesMade, 1);
  assert.equal(game.players[1].stats.challengesWon, 1);
  assert.equal(Rules.bluffRate(game, "p1"), -1, "单页样本不计骗率");
  // 第二轮再被骗一次 → 骗率生效
  Rules.nextRound(game);
  game.speakerId = "p1";
  a.hand = [mkCard("data", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactChallenge(game);
  assert.equal(game.profiles.p1.lies, 2);
  assert.equal(game.profiles.p1.pages, 2);
  assert.equal(Rules.bluffRate(game, "p1"), 1);
  assert.equal(game.profiles.p2.challengeWins, 2);
  assert.equal(game.players[1].stats.challengesMade, 2);
  assert.equal(game.players[1].stats.challengesWon, 2);
});

console.log("== 终局与记忆 ==");

ok("牌桌记忆记录每轮构成与结局", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 36, maxRounds: 2 });
  for (let r = 0; r < 2; r++) {
    Rules.beginPlay(game);
    const sp = Rules.currentSpeaker(game);
    Rules.submitPage(game, { cardIds: [sp.hand[0].uid], declared: "pro", claim: "" });
    while (game.phase === "react") Rules.reactPass(game);
    Rules.nextRound(game);
  }
  assert.equal(game.phase, "over");
  assert.equal(game.roundHistory.length, 2);
  const h = game.roundHistory[0];
  assert.ok(["real", "wild", "neutral"].every(k => typeof h.comp[k] === "number"));
  assert.ok(typeof h.outcome === "string" && h.outcome.length > 0);
});

ok("信誉归零出局；存活 ≤1 终局", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 37, credits: 1 });
  game.speakerId = "p1";
  game.players[0].hand = [mkCard("wild", "wild")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [game.players[0].hand[0].uid], declared: "pro", claim: "" });
  Rules.reactChallenge(game);
  assert.equal(game.players[0].alive, false);
  Rules.nextRound(game);
  assert.equal(game.phase, "over");
  assert.equal(game.winnerId, "p2");
  assert.equal(game.survivorWin, true);
});

console.log("== AI v2 ==");

ok("AI 决策形状：bet/action 合法；加注页由手牌构建；守牌决策为布尔", () => {
  for (const pers of ["auditor", "brute", "nice"]) {
    const game = newGame([
      { name: "A", isAI: true, personality: pers },
      { name: "B", isAI: true, personality: pers },
      { name: "C" }
    ], { seed: 41 });
    for (let r = 0; r < 8; r++) {
      if (Rules.alivePlayers(game).length <= 1) break;
      Rules.beginPlay(game);
      const d = Rules.aiPlayDecision(game);
      const sp = Rules.currentSpeaker(game);
      assert.ok(d.cardIds.length >= 1 && d.cardIds.length <= 3);
      assert.ok(["pro", "con"].includes(d.declared));
      for (const uid of d.cardIds) assert.ok(sp.hand.some(c => c.uid === uid));
      if (d.revealUid) assert.ok(d.cardIds.includes(d.revealUid), "亮牌必须在提交牌内");
      if (d.heal) assert.ok(Rules.canHeal(game, sp));
      Rules.submitPage(game, d);
      let guard = 0;
      while (game.phase === "react" && guard++ < 10) {
        const rd = Rules.aiReactDecision(game);
        assert.ok([null, "honest", "lie"].includes(rd.bet));
        assert.ok(["challenge", "raise", "pass"].includes(rd.action));
        const reactor = Rules.currentReactor(game);
        if (rd.bet) {
          if (reactor.credits >= 2) Rules.placeBet(game, reactor.id, rd.bet);
          else assert.equal(rd.bet, null, "信誉不足时 AI 不应押注");
        }
        if (rd.action === "raise") {
          const page = Rules.aiBuildRaisePage(game, reactor);
          assert.ok(page.cardIds.length >= 1 && page.cardIds.length <= 3);
          assert.ok(["pro", "con"].includes(page.declared));
          Rules.reactRaise(game, page);
        } else if (rd.action === "challenge") Rules.reactChallenge(game);
        else Rules.reactPass(game);
      }
      if (game.phase === "defend") {
        const stand = Rules.aiDefendDecision(game);
        assert.equal(typeof stand, "boolean");
        Rules.resolveDefend(game, stand);
      }
      assert.ok(["reveal", "over"].includes(game.phase), "守牌后应进入亮牌/终局，实际：" + game.phase);
      if (game.phase === "reveal") Rules.nextRound(game);
    }
  }
});

ok("全 AI 整局回归：多赛种跑完不抛错、终局合法", () => {
  for (const seed of [51, 52, 53, 54]) {
    const game = newGame([
      { name: "审计", isAI: true, personality: "auditor" },
      { name: "莽夫", isAI: true, personality: "brute" },
      { name: "好人", isAI: true, personality: "nice" },
      { name: "审计2", isAI: true, personality: "auditor" }
    ], { seed, maxRounds: 8 });
    let guard = 0;
    while (game.phase !== "over" && guard++ < 200) {
      if (game.phase === "prop") Rules.beginPlay(game);
      else if (game.phase === "play") Rules.submitPage(game, Rules.aiPlayDecision(game));
      else if (game.phase === "react") {
        const rd = Rules.aiReactDecision(game);
        const reactor = Rules.currentReactor(game);
        if (rd.bet && reactor.credits >= 2) Rules.placeBet(game, reactor.id, rd.bet);
        if (rd.action === "raise") Rules.reactRaise(game, Rules.aiBuildRaisePage(game, reactor));
        else if (rd.action === "challenge") Rules.reactChallenge(game);
        else Rules.reactPass(game);
      } else if (game.phase === "defend") {
        if (Rules.aiCounterDecision(game)) Rules.counterRaise(game, Rules.aiBuildRaisePage(game, Rules.currentDefender(game)));
        else Rules.resolveDefend(game, Rules.aiDefendDecision(game));
      } else if (game.phase === "counterdefend") Rules.resolveCounterDefend(game, Rules.aiCounterDefendDecision(game));
      else if (game.phase === "reveal") Rules.nextRound(game);
      else break;
    }
    assert.equal(game.phase, "over", "seed " + seed + " 未终局");
    assert.equal(game.ranking.length, 4);
    assert.ok(game.ranking.some(p => p.alive) || game.roundHistory.length > 0);
  }
});

ok("AI 识读：高骗率目标疑心更高；押注共识影响疑心", () => {
  const game = newGame([{ name: "A", isAI: true, personality: "auditor" }, { name: "B" }, { name: "C" }], { seed: 61 });
  const observer = game.players[0];
  // 造档案：B 骗率高
  game.profiles.p2.pages = 4; game.profiles.p2.lies = 3;
  const feats = { hedge: false, evasiveReveal: false, honestReveal: false, evidenceCount: 2, betLie: 0, betHonest: 0 };
  const cleanTarget = { id: "p3", fame: 2 };
  const liarTarget = { id: "p2", fame: 2 };
  const sClean = Rules.suspicionScore(game, observer, cleanTarget, feats);
  const sLiar = Rules.suspicionScore(game, observer, liarTarget, feats);
  assert.ok(sLiar > sClean, "骗率高的目标疑心应更高");
  // 押注共识：两人押说谎 → 疑心上升
  const sBet = Rules.suspicionScore(game, observer, cleanTarget, Object.assign({}, feats, { betLie: 2 }));
  assert.ok(sBet > sClean);
});

console.log("== v3 深化包 ==");

ok("跨轮记忆：抓谎成功记恩怨 + 档案胜负；放过记人情", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 72 });
  const a = game.players[0];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "con")]; // 声称支持 → 说谎
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactChallenge(game); // B 抓谎成功
  assert.equal(game.grudges.p1.p2, 1, "A 记恨 B（被 B 抓）");
  assert.equal(game.profiles.p2.lastChallenge, "won");
  // 第二轮 A 诚实，B 放过 → 人情记录
  Rules.nextRound(game);
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactPass(game);
  assert.equal(game.favors.p2.p1, 1, "B 放过 A 的页记人情");
});

ok("Axelrod 策略：人格默认策略映射；pavlov/titfor-tat/forgiving/suspicious 各自修正疑心", () => {
  const game = newGame([
    { name: "A", isAI: true, personality: "auditor" },
    { name: "B", isAI: true, personality: "brute" },
    { name: "C", isAI: true, personality: "nice" },
    { name: "D", isAI: true, personality: "wary" }
  ], { seed: 71 });
  assert.equal(game.players[0].strategy, "pavlov");
  assert.equal(game.players[1].strategy, "titfor-tat");
  assert.equal(game.players[2].strategy, "forgiving");
  assert.equal(game.players[3].strategy, "suspicious");

  const base = 0.3; // 固定 q 验证增量，避免依赖 suspicionScore 细节
  const pav = game.players[0], tgt = game.players[1];

  // pavlov：赢→+0.15，输→-0.15，无记忆→不变
  game.profiles.p1.lastChallenge = "won";
  assert.ok(Math.abs(Rules.strategyAdjust(game, pav, tgt, base) - (base + 0.15)) < 1e-9);
  game.profiles.p1.lastChallenge = "lost";
  assert.ok(Math.abs(Rules.strategyAdjust(game, pav, tgt, base) - (base - 0.15)) < 1e-9);
  game.profiles.p1.lastChallenge = null;
  assert.equal(Rules.strategyAdjust(game, pav, tgt, base), base);

  // titfor-tat：恩怨 +0.25/次（上限 2 次）；人情 -0.12/次（上限 2 次）
  const tft = game.players[1];
  game.grudges.p2 = { p3: 2 };
  assert.ok(Math.abs(Rules.strategyAdjust(game, tft, game.players[2], base) - (base + 0.5)) < 1e-9);
  game.grudges.p2 = {};
  game.favors.p2 = { p3: 3 };
  assert.ok(Math.abs(Rules.strategyAdjust(game, tft, game.players[2], base) - (base - 0.24)) < 1e-9);
  game.favors.p2 = {};

  // forgiving：目标骗过但非页页骗 → -0.15
  const frg = game.players[2];
  game.profiles.p4.pages = 4; game.profiles.p4.lies = 2;
  assert.ok(Math.abs(Rules.strategyAdjust(game, frg, game.players[3], base) - (base - 0.15)) < 1e-9);

  // suspicious：疑心底线 0.55，且人不还人情
  const wry = game.players[3];
  assert.ok(Math.abs(Rules.strategyAdjust(game, wry, game.players[0], 0.2) - 0.55) < 1e-9);
  game.favors.p4 = { p1: 3 };
  assert.ok(Math.abs(Rules.strategyAdjust(game, wry, game.players[0], 0.2) - 0.55) < 1e-9, "suspicious 不感人情的底线");
});

ok("秘密目标：开局每人一张；空白卡会出现；终局完成 +2 声望", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }], { seed: 81 });
  for (const p of game.players) {
    assert.ok(p.objective && typeof p.objective.text === "string", p.id + " 应有秘密目标");
  }
  // 空白卡：9 张牌堆每人抽 1，多种子必出现
  let sawBlank = false;
  for (let s = 1; s <= 40 && !sawBlank; s++) {
    const g = newGame([{ name: "A" }, { name: "B" }, { name: "C" }, { name: "D" }], { seed: s });
    sawBlank = g.players.some(function (p) { return p.objective.blank; });
  }
  assert.ok(sawBlank, "多种子应出现空白卡");
  // 完成结算：目标达成 → +2 声望 + done 标记（计入排名前）
  const g2 = newGame([{ name: "A" }, { name: "B" }], { seed: 82 });
  const a = g2.players[0];
  a.objective = { id: "lie-detector", text: "人间测谎仪：抓谎成功 2 次", blank: false, done: false };
  a.stats.challengesWon = 2;
  Rules.endGame(g2);
  assert.equal(g2.phase, "over");
  assert.equal(a.objective.done, true);
  assert.equal(a.fame, 2, "目标完成 +2 声望");
  // 空白卡不结算
  const g3 = newGame([{ name: "A" }, { name: "B" }], { seed: 83 });
  g3.players[0].objective = { id: "blank", text: "空白卡", blank: true, done: false };
  g3.players[0].stats.challengesWon = 9;
  Rules.endGame(g3);
  assert.equal(g3.players[0].objective.done, false);
  assert.equal(g3.players[0].fame, 0);
});

console.log("== v3.1 反加注 ==");

ok("反加注：守牌阶段可反加注进入 counterdefend；二次反加注抛错", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 91 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  b.hand = [mkCard("counter", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  assert.equal(game.phase, "defend");
  a.hand = [mkCard("quote", "pro"), mkCard("expert", "pro")];
  Rules.counterRaise(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "我才是铁证" });
  assert.equal(game.phase, "counterdefend");
  // 反加注后进入 counterdefend，不能再反加注（阶段守卫拦住，链有界）
  assert.throws(() => Rules.counterRaise(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" }), /守牌阶段/);
});

ok("反加注后认怂：加注者 -1 信誉，反加注者 +2 声望，押注退款", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 92 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  b.hand = [mkCard("counter", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.placeBet(game, "p3", "lie");
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  const bBefore = b.credits;
  a.hand = [mkCard("quote", "pro"), mkCard("expert", "pro")];
  Rules.counterRaise(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.resolveCounterDefend(game, false); // B（加注者）认怂
  assert.equal(b.credits, bBefore - 1, "加注者认怂 -1");
  assert.equal(a.fame, 2, "反加注者 +2 声望");
  assert.ok(game.reveal.betLines.every(l => l.delta === 0), "押注退款");
  assert.equal(game.reveal.mode, "counter-concede");
});

ok("反加注应战成功（反加注页诚实）：加注者 -2，反加注者 +2；原页诚实不罚", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 93 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  b.hand = [mkCard("counter", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  const bBefore = b.credits;
  a.hand = [mkCard("quote", "pro"), mkCard("expert", "pro")];
  Rules.counterRaise(game, { cardIds: [a.hand[0].uid, a.hand[1].uid], declared: "pro", claim: "" });
  Rules.resolveCounterDefend(game, true); // B 应战
  assert.equal(b.credits, bBefore - 2, "应战反加注失败 -2");
  assert.equal(a.fame, 2, "反加注站得住 +2");
  assert.equal(a.credits, 3, "原页诚实不罚");
  assert.equal(game.reveal.mode, "counter-stand");
});

ok("反加注应战（反加注页说谎）：反加注者 -1、原页说谎再 -1；加注者 +2", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 94 });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "con")];     // 原页说谎
  b.hand = [mkCard("counter", "con")];  // 加注页诚实
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  a.hand = [mkCard("quote", "con")];    // 反加注页说谎
  Rules.counterRaise(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  const aBefore = a.credits;
  Rules.resolveCounterDefend(game, true); // B 应战抓到 A 反加注谎言
  assert.equal(a.credits, aBefore - 2, "反加注谎 -1 + 原页谎 -1 = -2");
  assert.equal(b.fame, 2, "抓反加注谎 +2");
  assert.equal(b.stats.challengesMade, 1);
  assert.equal(b.stats.challengesWon, 1, "应战反加注抓到谎言计入 stats.challengesWon");
});

console.log("== 任务2 · 疑心表 ==");

ok("suspicionToward：说谎次数多疑心高；诚实记录低疑心", () => {
  const game = newGame([{ name: "A", isAI: true, personality: "auditor" }, { name: "B" }, { name: "C" }], { seed: 101 });
  game.profiles.p2.pages = 4; game.profiles.p2.lies = 3; // 惯骗
  game.profiles.p3.pages = 4; game.profiles.p3.lies = 0; // 清白
  const sLiar = Rules.suspicionToward(game, "p1", "p2");
  const sClean = Rules.suspicionToward(game, "p1", "p3");
  assert.ok(sLiar != null && sClean != null);
  assert.ok(sLiar > sClean, "说谎次数多 → 疑心高");
  assert.ok(sClean <= 0.5, "诚实记录应压低疑心");
});

ok("suspicionToward：当前出牌页破绽（心虚措辞）抬升疑心；无效玩家返回 null", () => {
  const game = newGame([{ name: "A", isAI: true, personality: "auditor" }, { name: "B" }], { seed: 102 });
  game.speakerId = "p2";
  game.players[1].hand = [mkCard("data", "con")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [game.players[1].hand[0].uid], declared: "pro", claim: "我觉得大概是这样吧" });
  const sHedge = Rules.suspicionToward(game, "p1", "p2");
  game.submit = null; // 对照：无出牌页
  const sNone = Rules.suspicionToward(game, "p1", "p2");
  assert.ok(sHedge > sNone, "心虚措辞 → 疑心上升");
  assert.equal(Rules.suspicionToward(game, "p1", "nobody"), null);
});

console.log("== 任务4 · 加注前金 ==");

ok("前金开启：付前金扣 1 信誉且不退；关闭时行为不变", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 111, anteRaise: true });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  const bBefore = b.credits;
  Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" });
  assert.equal(b.credits, bBefore - 1, "前金扣 1 信誉");
  Rules.resolveDefend(game, false); // A 认怂：原页押注退款，但前金不退
  assert.equal(b.credits, bBefore - 1, "前金不退");
  // 关闭：逐字节一致（不扣）
  const off = newGame([{ name: "A" }, { name: "B" }], { seed: 112 });
  const a2 = off.players[0], b2 = off.players[1];
  off.speakerId = "p1";
  a2.hand = [mkCard("data", "pro")];
  Rules.beginPlay(off);
  Rules.submitPage(off, { cardIds: [a2.hand[0].uid], declared: "pro", claim: "" });
  const b2Before = b2.credits;
  Rules.reactRaise(off, { cardIds: [b2.hand[0].uid], declared: "con", claim: "" });
  assert.equal(b2.credits, b2Before, "关闭时不扣");
});

ok("前金开启且信誉不足：不能加注，抛信誉不足", () => {
  const game = newGame([{ name: "A" }, { name: "B" }], { seed: 113, anteRaise: true });
  const a = game.players[0], b = game.players[1];
  game.speakerId = "p1";
  a.hand = [mkCard("data", "pro")];
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [a.hand[0].uid], declared: "pro", claim: "" });
  b.credits = 1;
  assert.throws(() => Rules.reactRaise(game, { cardIds: [b.hand[0].uid], declared: "con", claim: "" }), /信誉不足/);
  assert.equal(b.credits, 1, "抛错不扣信誉");
});

console.log("== 任务6 · 幽灵押注 ==");

ok("幽灵押注：出局玩家可押；亮牌结算押中 +1 声望", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 121 });
  const b = game.players[1];
  Rules.beginPlay(game); // phase play
  assert.throws(() => Rules.placeGhostBet(game, "p1", "lie"), /未出局/);
  b.alive = false;
  game.speakerId = "p1";
  game.players[0].hand = [mkCard("data", "con")]; // 说谎页
  Rules.submitPage(game, { cardIds: [game.players[0].hand[0].uid], declared: "pro", claim: "" });
  Rules.placeGhostBet(game, "p2", "lie");
  assert.throws(() => Rules.placeGhostBet(game, "p2", "honest"), /本轮已押注/);
  Rules.reactPass(game);
  assert.equal(game.phase, "reveal");
  assert.ok(game.reveal.ghostLines.some(l => l.playerId === "p2" && l.delta === 1));
  assert.equal(b.fame, 1, "押中 +1 声望");
});

ok("幽灵押注：押错不加声望；每轮重置；prop 阶段不能押", () => {
  const game = newGame([{ name: "A" }, { name: "B" }, { name: "C" }], { seed: 122 });
  const b = game.players[1];
  b.alive = false;
  game.speakerId = "p1";
  game.players[0].hand = [mkCard("data", "pro")]; // 诚实页
  Rules.beginPlay(game);
  Rules.submitPage(game, { cardIds: [game.players[0].hand[0].uid], declared: "pro", claim: "" });
  Rules.placeGhostBet(game, "p2", "lie"); // 押错
  Rules.reactPass(game);
  assert.equal(b.fame, 0, "押错不加声望");
  assert.equal(game.reveal.ghostLines[0].delta, 0);
  Rules.nextRound(game);
  assert.equal(game.phase, "prop");
  assert.deepEqual(game.ghostBets, {}, "新一轮重置");
  assert.throws(() => Rules.placeGhostBet(game, "p2", "lie"), /当前不在对局进行中/);
});

console.log(`\n全部通过：${passed} 项测试`);
