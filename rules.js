/* 骗子路演 · 规则引擎 v2（纯逻辑，无 DOM）
 *
 * v2 博弈强化包：
 *   ① 加注循环：反应者可「加注」提交自己的页 → 原出牌者守牌：应战（双牌亮出、各自独立判定，
 *      应战失败重罚 -2）或认怂（-1 信誉）；每轮限一次加注，加注后原页押注作废退款。
 *   ② 自愿亮一张牌：提交时可亮出已选牌中的一张做信号；诚实者与骗子的亮牌习惯成为破绽。
 *   ③ 骗术定价：无人质疑时诚实页 +1 声望、说谎页 +3（骗局得逞）；牌桌记忆记录每轮牌面构成；
 *      声望 ≥3 可花 2 声望回 1 信誉（每轮限出牌者一次，上限为初始信誉）。
 *   ④ AI 识读升级：AI 记录每个玩家的骗率/亮牌习惯/质疑战绩，疑心动态调整，会翻旧账。
 *   ⑤ 押注层：反应者可押 1 信誉赌原页「诚实/说谎」，亮牌后与出牌者对赌结算；加注则退款。
 *
 * v3 博弈深化包（第一批，2026-12-23）：
 *   ⑥ Dixit 化定价：无人质疑时声望收入 = f(被骗到的人数)。说谎页 = max(2, 4 - 破绽数)，
 *      破绽 = 押说谎人数 + 心虚措辞 + 规避亮牌；诚实页 +1，≥2 人押说谎仍放行 → +2（质疑中过牌）。
 *   ⑦ Axelrod 化 AI：跨轮记忆（质疑胜负 lastChallenge、恩怨 grudges、人情 favors）+ 命名策略
 *      （pavlov / titfor-tat / forgiving / suspicious），疑心由 suspicionScore 经 strategyAdjust 动态修正。
 *   ⑧ 秘密目标：开局每人一张（OBJECTIVE_POOL，混入空白卡——暗影骆驼式「你可能没有叛徒」），
 *      终局完成 +2 声望（settleObjectives）。新统计：liesEscaped / betsPlaced。
 *
 * 浏览器挂到 window.LiarRules；node 下可 require。随机源可注入（opts.rng）。
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    var Cards = require("./cards.js");
    module.exports = factory(Cards);
  } else {
    root.LiarRules = factory(root.LiarCards);
  }
})(typeof self !== "undefined" ? self : globalThis, function (Cards) {
  "use strict";

  var PERSONALITIES = {
    auditor: { name: "AI·审计员", challengeRate: 0.50, bluffRate: 0.20, raiseRate: 0.25, strategy: "pavlov" },
    brute:   { name: "AI·莽夫",   challengeRate: 0.70, bluffRate: 0.60, raiseRate: 0.55, strategy: "titfor-tat" },
    nice:    { name: "AI·老好人", challengeRate: 0.15, bluffRate: 0.05, raiseRate: 0.05, strategy: "forgiving" },
    wary:    { name: "AI·疑心重", challengeRate: 0.80, bluffRate: 0.10, raiseRate: 0.10, strategy: "suspicious" }
  };

  var CLAIM_BANK = {
    pro: [
      "这页，就是命题的铁证。",
      "数据不会说谎，不服来质疑。",
      "我讲完了，请审计。",
      "明人不说暗话，这页稳得很。",
      "看完这页还质疑，就是抬杠。"
    ],
    con: [
      "反过来看，这页才站得住。",
      "你们都被标题骗了，真相在这。",
      "这页证明的是反面，欢迎质疑。",
      "跳出框架看，证据都在这页上。"
    ],
    hedge: [
      "我觉得……大概是这样吧。",
      "我有个朋友的研究表明……",
      "应该是……没什么问题的。"
    ]
  };

  var TAUNTS = {
    caughtBefore: ["你上轮也是这么说的。", "你的「研究表明」听腻了。", "又是这个味道，我信过你一次了。"],
    clean: ["这次先信你。", "看你的了，别让我失望。", "牌面不错，但我还得再看看。"],
    betFollow: ["大家都押了说谎，你呢？", "注单都倒向那边了。"],
    concede: ["怂了？", "认怂也是一种牌桌语言。", "下一轮别跑。"]
  };

  /* ---------- v3 · 秘密目标（死亡寒冬 × 暗影骆驼） ---------- */

  var OBJECTIVE_POOL = [
    { id: "lie-detector",    text: "人间测谎仪：抓谎成功 2 次",          check: function (state, p) { return p.stats.challengesWon >= 2; } },
    { id: "master-deceiver", text: "骗术大师：3 页谎言无人质疑过牌",     check: function (state, p) { return p.stats.liesEscaped >= 3; } },
    { id: "survivor",        text: "幸存者：终局存活且信誉 ≥2",          check: function (state, p) { return p.alive && p.credits >= 2; } },
    { id: "high-roller",     text: "天降赌神：押注赢 2 次",              check: function (state, p) { return p.stats.betsWon >= 2; } },
    { id: "silent-passage",  text: "静默通行：3 页无人质疑过牌",         check: function (state, p) { return p.stats.safeRounds >= 3; } },
    { id: "wild-master",     text: "万能牌老手：用掉 2 张万能卡",        check: function (state, p) { return p.stats.wildUsed >= 2; } },
    { id: "backroom-dealer", text: "幕后交易：下满 3 次注",              check: function (state, p) { return p.stats.betsPlaced >= 3; } },
    { id: "clean-record",    text: "清白之身：终局从未被抓说谎",         check: function (state, p) { return p.alive && p.stats.liesCaught === 0; } },
    { id: "blank",           text: "空白卡：没有任务……据说没有。",      check: function () { return false; }, blank: true }
  ];

  function objectiveById(id) {
    for (var i = 0; i < OBJECTIVE_POOL.length; i++) {
      if (OBJECTIVE_POOL[i].id === id) return OBJECTIVE_POOL[i];
    }
    return null;
  }

  function pick(list, rng) { return list[Math.floor(rng() * list.length) % list.length]; }

  function shuffle(list, rng) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function findProp(id) {
    for (var i = 0; i < Cards.PROPOSITIONS.length; i++) {
      if (Cards.PROPOSITIONS[i].id === id) return Cards.PROPOSITIONS[i];
    }
    return null;
  }

  function isHedge(claim) { return /大概|可能|也许|我觉得|我认为|应该是|朋友/.test(claim || ""); }

  /* ---------- 纯判定 ---------- */

  function judge(cards, declared) {
    var wild = 0, pro = 0, con = 0;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      if (c.type === "wild") wild++;
      else if (c.polarity === "pro") pro++;
      else if (c.polarity === "con") con++;
    }
    var base = { wild: wild, pro: pro, con: con, wildInvolved: wild > 0 };
    if (pro + con === 0) {
      base.honest = false;
      base.empty = true;
      base.reason = wild > 0 ? "全是万能空话，空壳一页" : "没有任何有效证据，空壳一页";
      return base;
    }
    base.empty = false;
    var mine = declared === "pro" ? pro : con;
    var other = declared === "pro" ? con : pro;
    base.honest = (mine + wild) > other;
    if (base.honest) base.reason = "牌面站得住";
    else if (pro === con) base.reason = "正反证据打平，自相矛盾";
    else base.reason = "牌面和声称对不上";
    return base;
  }

  function countComposition(cards) {
    var real = 0, wild = 0, neutral = 0;
    cards.forEach(function (c) {
      if (c.type === "wild") wild++;
      else if (c.polarity === "neutral") neutral++;
      else real++;
    });
    return { real: real, wild: wild, neutral: neutral };
  }

  /* ---------- 对局状态机 ---------- */

  function createGame(opts) {
    opts = opts || {};
    var rng = opts.rng || Math.random;
    var seats = opts.players || [];
    var players = seats.map(function (s, i) {
      return {
        id: "p" + (i + 1),
        name: s.name,
        isAI: !!s.isAI,
        personality: s.isAI ? (s.personality || "auditor") : null,
        strategy: s.isAI ? (s.strategy || (PERSONALITIES[s.personality || "auditor"] || {}).strategy || null) : null,
        credits: opts.credits || 3,
        fame: 0,
        alive: true,
        hand: [],
        objective: null,
        stats: { played: 0, honest: 0, liesCaught: 0, liesEscaped: 0, challengesMade: 0, challengesWon: 0, wildUsed: 0, safeRounds: 0, betsPlaced: 0, betsWon: 0, betsLost: 0, ghostPlaced: 0, ghostWins: 0 }
      };
    });
    var state = {
      rng: rng,
      phase: "prop",
      round: 0,
      maxRounds: opts.maxRounds || 8,
      startCredits: opts.credits || 3,
      players: players,
      propOrder: shuffle(Cards.PROPOSITIONS.map(function (p) { return p.id; }), rng),
      prop: null,
      speakerId: null,
      submit: null,
      reactQueue: [],
      reactIdx: 0,
      raise: null,
      counterRaise: null,
      bets: {},
      ghostBets: {}, // 任务6 · 幽灵押注槽（出局玩家每轮一票）
      profiles: {},
      grudges: {},
      favors: {},
      roundHistory: [],
      healedThisRound: false,
      challengedBy: null,
      reveal: null,
      log: [],
      ended: false,
      winnerId: null,
      ranking: [],
      survivorWin: false,
      anteRaise: !!opts.anteRaise // 任务4 · 加注前金（实验开关，默认关）
    };
    players.forEach(function (p) {
      state.profiles[p.id] = { pages: 0, lies: 0, challenges: 0, challengeWins: 0, reveals: 0, honestReveals: 0, hedges: 0, lastChallenge: null };
    });
    // v3 · 秘密目标：每人一张，空白卡混入（暗影骆驼式——你只知道自己那张）
    var objDeck = shuffle(OBJECTIVE_POOL.slice(), rng);
    players.forEach(function (p, i) {
      var def = objDeck[i % objDeck.length];
      p.objective = def ? { id: def.id, text: def.text, blank: !!def.blank, done: false } : null;
    });
    startRound(state);
    return state;
  }

  function alivePlayers(state) { return state.players.filter(function (p) { return p.alive; }); }

  function playerById(state, id) {
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].id === id) return state.players[i];
    }
    return null;
  }

  function currentSpeaker(state) { return playerById(state, state.speakerId); }

  function currentReactor(state) {
    var id = state.reactQueue[state.reactIdx];
    return id ? playerById(state, id) : null;
  }

  function currentDefender(state) { return currentSpeaker(state); }

  function currentRaiser(state) { return state.raise ? playerById(state, state.raise.raiserId) : null; }

  function currentCounterRaiser(state) { return state.counterRaise ? playerById(state, state.counterRaise.raiserId) : null; }

  function log(state, text) { state.log.push("R" + state.round + " · " + text); }

  function profile(state, id) { return state.profiles[id]; }

  function bluffRate(state, id) {
    var pr = profile(state, id);
    return pr.pages >= 2 ? pr.lies / pr.pages : -1;
  }

  function dealHand(state, prop) {
    var pool = [];
    ["pro", "con", "neutral"].forEach(function (key) {
      prop.cards[key].forEach(function (c) { pool.push({ type: c.type, polarity: key, text: c.text }); });
    });
    pool = shuffle(pool, state.rng);
    var hand = [];
    for (var i = 0; i < 4; i++) {
      var src = pool[i % pool.length];
      hand.push({ uid: "r" + state.round + "-" + Math.floor(state.rng() * 1e9).toString(36) + "-" + i,
                 propId: prop.id, type: src.type, polarity: src.polarity, text: src.text });
    }
    hand.push({ uid: "r" + state.round + "-wild-" + Math.floor(state.rng() * 1e9).toString(36),
                propId: prop.id, type: "wild", polarity: "wild", text: Cards.WILD_TEXT });
    return shuffle(hand, state.rng);
  }

  function startRound(state) {
    state.round += 1;
    var propId = state.propOrder[(state.round - 1) % state.propOrder.length];
    state.prop = findProp(propId);
    var alive = alivePlayers(state);
    state.players.forEach(function (p) { p.hand = p.alive ? dealHand(state, state.prop) : []; });
    var speaker = alive[(state.round - 1) % alive.length];
    state.speakerId = speaker.id;
    state.submit = null;
    state.reactQueue = [];
    state.reactIdx = 0;
    state.raise = null;
    state.counterRaise = null;
    state.bets = {};
    state.ghostBets = {};
    state.healedThisRound = false;
    state.challengedBy = null;
    state.reveal = null;
    state.phase = "prop";
    log(state, "命题揭晓：" + state.prop.text);
  }

  function beginPlay(state) {
    if (state.phase !== "prop") throw new Error("beginPlay: 当前不在亮命题阶段");
    state.phase = "play";
  }

  function canHeal(state, p) {
    return !state.healedThisRound && p.fame >= 3 && p.credits < state.startCredits;
  }

  function submitPage(state, input) {
    if (state.phase !== "play") throw new Error("submitPage: 当前不在出牌阶段");
    var speaker = currentSpeaker(state);
    var ids = input.cardIds || [];
    if (ids.length < 1 || ids.length > 3) throw new Error("submitPage: 必须选 1–3 张牌");
    var declared = input.declared;
    if (declared !== "pro" && declared !== "con") throw new Error("submitPage: 必须选择声称方向");
    var cards = [];
    ids.forEach(function (uid) {
      for (var i = 0; i < speaker.hand.length; i++) {
        if (speaker.hand[i].uid === uid) cards.push(speaker.hand[i]);
      }
    });
    if (cards.length !== ids.length) throw new Error("submitPage: 手牌校验失败");
    var revealUid = input.revealUid || null;
    if (revealUid && ids.indexOf(revealUid) < 0) throw new Error("submitPage: 亮牌必须是已提交的牌之一");
    var claim = String(input.claim || "").trim().slice(0, 60);
    var healed = false;
    if (input.heal) {
      if (!canHeal(state, speaker)) throw new Error("submitPage: 当前不能回复信誉");
      speaker.fame -= 2;
      speaker.credits = Math.min(state.startCredits, speaker.credits + 1);
      state.healedThisRound = true;
      healed = true;
      log(state, speaker.name + " 花了 2 声望回复 1 信誉");
    }
    var judgment = judge(cards, declared);
    speaker.stats.played += 1;
    speaker.stats.honest += judgment.honest ? 1 : 0;
    if (judgment.wild) speaker.stats.wildUsed += judgment.wild;
    var revealedCard = null;
    if (revealUid) {
      revealedCard = cards.filter(function (c) { return c.uid === revealUid; })[0];
      log(state, speaker.name + " 自愿亮出一张牌做信号");
    }
    state.submit = {
      speakerId: speaker.id,
      cards: cards,
      declared: declared,
      claim: claim,
      judgment: judgment,
      evidenceCount: cards.length,
      revealUid: revealUid,
      revealedCard: revealedCard,
      healed: healed
    };
    log(state, speaker.name + " 提交了一页（" + cards.length + " 张证据，声称" + (declared === "pro" ? "支持" : "反对") + "）" + (claim ? "：「" + claim + "」" : ""));
    var alive = alivePlayers(state);
    var idx = -1;
    alive.forEach(function (p, i) { if (p.id === speaker.id) idx = i; });
    var queue = [];
    for (var k = 1; k < alive.length; k++) queue.push(alive[(idx + k) % alive.length].id);
    state.reactQueue = queue;
    state.reactIdx = 0;
    state.phase = "react";
  }

  /* ---------- 押注 ---------- */

  function placeBet(state, playerId, side) {
    if (state.phase !== "react") throw new Error("placeBet: 当前不在质疑阶段");
    var p = playerById(state, playerId);
    if (!p || !p.alive) throw new Error("placeBet: 玩家无效");
    if (side !== "honest" && side !== "lie") throw new Error("placeBet: 方向必须是 honest/lie");
    if (p.credits < 2) throw new Error("placeBet: 信誉不足 2 格不能押注");
    state.bets[playerId] = side;
    p.stats.betsPlaced += 1;
    log(state, p.name + " 押注：这页" + (side === "honest" ? "诚实" : "说谎"));
  }

  function betConsensus(state) {
    var lie = 0, honest = 0;
    Object.keys(state.bets).forEach(function (id) {
      if (state.bets[id] === "lie") lie++;
      else honest++;
    });
    return { lie: lie, honest: honest };
  }

  /* ---------- 任务6 · 幽灵押注：出局玩家每轮押当前页诚实/说谎，亮牌结算押中 +1 声望 ---------- */

  function placeGhostBet(state, playerId, side) {
    if (state.phase !== "play" && state.phase !== "react") throw new Error("placeGhostBet: 当前不在对局进行中");
    var p = playerById(state, playerId);
    if (!p) throw new Error("placeGhostBet: 玩家无效");
    if (p.alive) throw new Error("placeGhostBet: 未出局玩家不能幽灵押注");
    if (side !== "honest" && side !== "lie") throw new Error("placeGhostBet: 方向必须是 honest/lie");
    if (state.ghostBets[playerId]) throw new Error("placeGhostBet: 本轮已押注");
    state.ghostBets[playerId] = side;
    p.stats.ghostPlaced += 1;
    log(state, "👻 " + p.name + " 幽灵押注：这页" + (side === "honest" ? "诚实" : "说谎"));
  }

  // 亮牌结算：押中 +1 声望，押错不罚；返回结算行供 UI
  function settleGhostBets(state, judgment) {
    var lines = [];
    Object.keys(state.ghostBets || {}).forEach(function (id) {
      var p = playerById(state, id);
      if (!p) return;
      var side = state.ghostBets[id];
      var correct = (side === "honest") === !!judgment.honest;
      if (correct) {
        p.fame += 1;
        p.stats.ghostWins += 1;
        lines.push({ playerId: id, delta: 1, note: "幽灵押中" });
        log(state, "👻 " + p.name + " 幽灵押中，声望 +1");
      } else {
        lines.push({ playerId: id, delta: 0, note: "幽灵押错" });
      }
    });
    return lines;
  }

  // 亮牌路径结算押注：押对 +1（出自牌者），押错 -1（入出牌者）。加注路径则退款。
  function settleBets(state, judgment, mode) {
    var lines = [];
    var speaker = currentSpeaker(state);
    var betIds = Object.keys(state.bets);
    if (!betIds.length) return lines;
    if (mode === "refund") {
      betIds.forEach(function (id) {
        var p = playerById(state, id);
        lines.push({ playerId: id, delta: 0, note: "加注作废原页，押注退款" });
      });
      log(state, "加注作废原页，" + betIds.length + " 笔押注退款");
      return lines;
    }
    var net = 0; // 出牌者净盈亏：押对者出自牌者 1 格，押错者入出牌者 1 格
    betIds.forEach(function (id) {
      var p = playerById(state, id);
      var side = state.bets[id];
      var correct = (side === "honest") === !!judgment.honest;
      if (correct) {
        p.credits += 1; speaker.credits -= 1; net -= 1;
        p.stats.betsWon += 1; speaker.stats.betsLost += 1;
        lines.push({ playerId: id, delta: 1, note: "押对" });
      } else {
        p.credits -= 1; speaker.credits += 1; net += 1;
        p.stats.betsLost += 1; speaker.stats.betsWon += 1;
        lines.push({ playerId: id, delta: -1, note: "押错" });
      }
    });
    log(state, "押注结算 " + betIds.length + " 笔，出牌者净" + (net >= 0 ? "盈 +" : "亏 ") + net);
    return lines;
  }

  function checkEliminations(state, reveal) {
    state.players.forEach(function (p) {
      if (p.alive && p.credits <= 0) {
        p.alive = false;
        reveal.eliminated.push(p.id);
        log(state, "💀 " + p.name + " 信誉归零，出局");
      }
    });
  }

  function updateSpeakerProfile(state, submit) {
    var pr = profile(state, submit.speakerId);
    pr.pages += 1;
    pr.lies += submit.judgment.honest ? 0 : 1;
    if (isHedge(submit.claim)) pr.hedges += 1;
    if (submit.revealUid) {
      pr.reveals += 1;
      var c = submit.revealedCard;
      var honestReveal = c && c.type !== "wild" && c.polarity !== "neutral" &&
        ((submit.declared === "pro" && c.polarity === "pro") || (submit.declared === "con" && c.polarity === "con"));
      pr.honestReveals += honestReveal ? 1 : 0;
    }
  }

  /* ---------- 反应阶段：质疑 / 加注 / 放过 ---------- */

  function reactPass(state) {
    if (state.phase !== "react") throw new Error("reactPass: 当前不在质疑阶段");
    var reactor = currentReactor(state);
    // v3 · 跨轮记忆：放过某人的页 = 欠他人情（titfor-tat 的依据）
    var speaker = currentSpeaker(state);
    var f = state.favors[reactor.id] || (state.favors[reactor.id] = {});
    f[speaker.id] = (f[speaker.id] || 0) + 1;
    state.reactIdx += 1;
    if (state.reactIdx >= state.reactQueue.length) {
      resolveNoChallenge(state);
    } else {
      log(state, reactor.name + " 选择了放过");
    }
  }

  function resolveNoChallenge(state) {
    var speaker = currentSpeaker(state);
    var j = state.submit.judgment;
    // v3 · Dixit 化定价：声望收入 = f(被骗到的人数)，「骗的质量」第一次进经济
    var cons = betConsensus(state);
    var feats = featuresOf(state.submit, cons);
    var leaks = cons.lie + (feats.hedge ? 1 : 0) + (feats.evasiveReveal ? 1 : 0);
    var gain, note;
    if (j.honest) {
      gain = cons.lie >= 2 ? 2 : 1;
      note = gain === 2 ? "质疑中过牌" : "安全过牌";
    } else {
      gain = clamp(4 - leaks, 2, 4);
      note = gain === 4 ? "完美骗局" : gain === 3 ? "骗局得逞" : "transparent骗局";
    }
    speaker.fame += gain;
    speaker.stats.safeRounds += 1;
    if (!j.honest) speaker.stats.liesEscaped += 1;
    updateSpeakerProfile(state, state.submit);
    var betLines = settleBets(state, j, "settle");
    var ghostLines = settleGhostBets(state, j);
    var reveal = {
      mode: "no-challenge",
      challenged: false,
      judgment: j,
      outcomeNote: note,
      betLines: betLines,
      ghostLines: ghostLines,
      deltas: [{ playerId: speaker.id, fame: gain, note: note }],
      eliminated: []
    };
    checkEliminations(state, reveal);
    log(state, j.honest
      ? "无人质疑——" + speaker.name + " " + note + "，声望 +" + gain
      : "无人质疑——" + speaker.name + " " + note + "！声望 +" + gain);
    state.reveal = reveal;
    state.phase = "reveal";
  }

  function reactChallenge(state) {
    if (state.phase !== "react") throw new Error("reactChallenge: 当前不在质疑阶段");
    var reactor = currentReactor(state);
    var speaker = currentSpeaker(state);
    var j = state.submit.judgment;
    var pr = profile(state, reactor.id);
    pr.challenges += 1;
    reactor.stats.challengesMade += 1; // 排行榜「人间测谎仪」与 titleFor 依赖这两项累计
    var deltas = [];
    if (j.honest) {
      reactor.credits -= 1;
      speaker.fame += 2;
      deltas.push({ playerId: reactor.id, credits: -1, note: "质疑失败" });
      deltas.push({ playerId: speaker.id, fame: 2, note: "沉冤得雪" });
      log(state, "亮牌：" + speaker.name + " 的牌面站得住——" + reactor.name + " 质疑失败，信誉 -1");
    } else {
      var penalty = j.wildInvolved ? 2 : 1;
      speaker.credits -= penalty;
      speaker.stats.liesCaught += 1;
      pr.challengeWins += 1;
      reactor.stats.challengesWon += 1;
      reactor.fame += 2;
      deltas.push({ playerId: speaker.id, credits: -penalty, note: j.wildInvolved ? "谎言被抓（万能翻倍）" : "谎言被抓" });
      deltas.push({ playerId: reactor.id, fame: 2, note: "抓谎成功" });
      log(state, "亮牌：" + speaker.name + " 谎言被抓（" + j.reason + "），信誉 -" + penalty +
           (j.wildInvolved ? "（万能卡翻倍）" : ""));
      if (reactor.isAI && bluffRate(state, speaker.id) >= 0.5) {
        log(state, "🗨️ " + reactor.name + "：" + pick(TAUNTS.caughtBefore, state.rng));
      }
    }
    // v3 · 跨轮记忆：质疑胜负进档案；抓谎成功 → 出牌者记恨质疑者（titfor-tat 的依据）
    pr.lastChallenge = j.honest ? "lost" : "won";
    if (!j.honest) {
      var g = state.grudges[speaker.id] || (state.grudges[speaker.id] = {});
      g[reactor.id] = (g[reactor.id] || 0) + 1;
    }
    updateSpeakerProfile(state, state.submit);
    var betLines = settleBets(state, j, "settle");
    var ghostLines2 = settleGhostBets(state, j);
    var reveal = {
      mode: "challenge",
      challenged: true,
      challengerId: reactor.id,
      judgment: j,
      betLines: betLines,
      ghostLines: ghostLines2,
      deltas: deltas,
      eliminated: []
    };
    checkEliminations(state, reveal);
    state.challengedBy = reactor.id;
    state.reveal = reveal;
    state.phase = "reveal";
  }

  function reactRaise(state, input) {
    if (state.phase !== "react") throw new Error("reactRaise: 当前不在质疑阶段");
    if (state.raise) throw new Error("reactRaise: 本轮已有人加注");
    var reactor = currentReactor(state);
    var ids = input.cardIds || [];
    if (ids.length < 1 || ids.length > 3) throw new Error("reactRaise: 必须选 1–3 张牌");
    var declared = input.declared;
    if (declared !== "pro" && declared !== "con") throw new Error("reactRaise: 必须选择声称方向");
    var cards = [];
    ids.forEach(function (uid) {
      for (var i = 0; i < reactor.hand.length; i++) {
        if (reactor.hand[i].uid === uid) cards.push(reactor.hand[i]);
      }
    });
    if (cards.length !== ids.length) throw new Error("reactRaise: 手牌校验失败");
    var claim = String(input.claim || "").trim().slice(0, 60);
    // 任务4 · 加注前金：开启且信誉 ≥2 扣 1 信誉（不退）；不足按信誉不足文案抛错
    if (state.anteRaise) {
      if (reactor.credits >= 2) {
        reactor.credits -= 1;
        log(state, "🪙 " + reactor.name + " 支付加注前金 1 信誉（不退）");
      } else {
        throw new Error("reactRaise: 信誉不足 2 格不能加注（需付前金 1 格）");
      }
    }
    state.raise = {
      raiserId: reactor.id,
      cards: cards,
      declared: declared,
      claim: claim,
      judgment: judge(cards, declared),
      evidenceCount: cards.length
    };
    log(state, "📈 " + reactor.name + " 加注了！声称" + (declared === "pro" ? "支持" : "反对") + "，提交 " + cards.length + " 张证据" + (claim ? "：「" + claim + "」" : ""));
    if (reactor.isAI && bluffRate(state, state.speakerId) >= 0.5) {
      log(state, "🗨️ " + reactor.name + "：" + pick(TAUNTS.betFollow, state.rng));
    }
    state.phase = "defend";
  }

  /* ---------- 守牌阶段：应战 / 认怂 ---------- */

  function resolveDefend(state, stand) {
    if (state.phase !== "defend") throw new Error("resolveDefend: 当前不在守牌阶段");
    var defender = currentDefender(state);
    var raiser = currentRaiser(state);
    var reveal = {
      mode: stand ? "raise-stand" : "raise-concede",
      challenged: true,
      challengerId: defender.id,
      raiserId: raiser.id,
      judgment: state.submit.judgment,
      raiseJudgment: state.raise.judgment,
      betLines: [],
      deltas: [],
      eliminated: []
    };
    if (!stand) {
      defender.credits -= 1;
      raiser.fame += 2;
      reveal.deltas.push({ playerId: defender.id, credits: -1, note: "认怂" });
      reveal.deltas.push({ playerId: raiser.id, fame: 2, note: "不战而胜" });
      reveal.betLines = settleBets(state, state.submit.judgment, "refund");
      reveal.ghostLines = settleGhostBets(state, state.submit.judgment);
      log(state, "🏳️ " + defender.name + " 认怂了（信誉 -1），" + raiser.name + " 收下本轮（声望 +2）");
      if (raiser.isAI) log(state, "🗨️ " + raiser.name + "：" + pick(TAUNTS.concede, state.rng));
      checkEliminations(state, reveal);
      state.reveal = reveal;
      state.phase = "reveal";
      return;
    }
    // 应战：先判加注页（守牌者挑战它），再判原页（双亮，各自独立结算）
    var rj = state.raise.judgment;
    var rpr = profile(state, raiser.id);
    var dpr = profile(state, defender.id);
    dpr.challenges += 1;
    defender.stats.challengesMade += 1;
    if (rj.honest) {
      defender.credits -= 2;
      raiser.fame += 2;
      reveal.deltas.push({ playerId: defender.id, credits: -2, note: "应战失败（升级重罚）" });
      reveal.deltas.push({ playerId: raiser.id, fame: 2, note: "加注站得住" });
      log(state, "⚔ 应战：加注页站得住——" + defender.name + " 应战失败，信誉 -2（升级重罚）");
    } else {
      var rpenalty = rj.wildInvolved ? 2 : 1;
      raiser.credits -= rpenalty;
      raiser.stats.liesCaught += 1;
      dpr.challengeWins += 1;
      defender.stats.challengesWon += 1;
      defender.fame += 2;
      reveal.deltas.push({ playerId: raiser.id, credits: -rpenalty, note: rj.wildInvolved ? "加注谎言被抓（万能翻倍）" : "加注谎言被抓" });
      reveal.deltas.push({ playerId: defender.id, fame: 2, note: "应战成功" });
      log(state, "⚔ 应战：" + raiser.name + " 的加注谎言被抓（" + rj.reason + "），信誉 -" + rpenalty);
    }
    // v3 · 跨轮记忆：应战胜负与恩怨记录（同普通质疑）
    dpr.lastChallenge = rj.honest ? "lost" : "won";
    if (!rj.honest) {
      var g2 = state.grudges[raiser.id] || (state.grudges[raiser.id] = {});
      g2[defender.id] = (g2[defender.id] || 0) + 1;
    }
    // 原页双亮：说谎照罚
    var sj = state.submit.judgment;
    if (!sj.honest) {
      var spenalty = sj.wildInvolved ? 2 : 1;
      defender.credits -= spenalty;
      defender.stats.liesCaught += 1;
      reveal.deltas.push({ playerId: defender.id, credits: -spenalty, note: "原页谎言也被抓" });
      log(state, "⚔ 原页双亮：" + defender.name + " 的原页也是谎言（" + sj.reason + "），信誉 -" + spenalty);
    } else {
      reveal.deltas.push({ playerId: defender.id, note: "原页站得住" });
    }
    var speakerPr = profile(state, defender.id);
    speakerPr.pages += 1;
    speakerPr.lies += sj.honest ? 0 : 1;
    if (isHedge(state.submit.claim)) speakerPr.hedges += 1;
    if (state.submit.revealUid) {
      speakerPr.reveals += 1;
      var c = state.submit.revealedCard;
      var honestReveal = c && c.type !== "wild" && c.polarity !== "neutral" &&
        ((state.submit.declared === "pro" && c.polarity === "pro") || (state.submit.declared === "con" && c.polarity === "con"));
      speakerPr.honestReveals += honestReveal ? 1 : 0;
    }
    rpr.pages += 1;
    rpr.lies += rj.honest ? 0 : 1;
    reveal.betLines = settleBets(state, sj, "refund"); // 加注路径：原页押注退款
    reveal.ghostLines = settleGhostBets(state, sj);
    checkEliminations(state, reveal);
    state.reveal = reveal;
    state.phase = "reveal";
  }

  /* ---------- v3.1 · 反加注（counter-raise）：拆「诚实加注白赚」 ---------- */
  // 链路：P0(出牌者) → P1(加注者) → P2(出牌者反加注) → 加注者应战/认怂。每轮至多一次反加注，不递归。

  function counterRaise(state, input) {
    if (state.phase !== "defend") throw new Error("counterRaise: 当前不在守牌阶段");
    if (state.counterRaise) throw new Error("counterRaise: 本轮已反加注");
    var defender = currentDefender(state);
    var ids = input.cardIds || [];
    if (ids.length < 1 || ids.length > 3) throw new Error("counterRaise: 必须选 1–3 张牌");
    var declared = input.declared;
    if (declared !== "pro" && declared !== "con") throw new Error("counterRaise: 必须选择声称方向");
    var cards = [];
    ids.forEach(function (uid) {
      for (var i = 0; i < defender.hand.length; i++) {
        if (defender.hand[i].uid === uid) cards.push(defender.hand[i]);
      }
    });
    if (cards.length !== ids.length) throw new Error("counterRaise: 手牌校验失败");
    var claim = String(input.claim || "").trim().slice(0, 60);
    state.counterRaise = {
      raiserId: defender.id,
      cards: cards,
      declared: declared,
      claim: claim,
      judgment: judge(cards, declared),
      evidenceCount: cards.length
    };
    log(state, "🔁 " + defender.name + " 反加注了！声称" + (declared === "pro" ? "支持" : "反对") +
         "，提交 " + cards.length + " 张证据" + (claim ? "：「" + claim + "」" : ""));
    state.phase = "counterdefend";
  }

  // 加注者对反加注页 P2 的回应：应战（亮 P2+P1，判 P2 定胜负，原页 P0 双亮）/ 认怂
  function resolveCounterDefend(state, stand) {
    if (state.phase !== "counterdefend") throw new Error("resolveCounterDefend: 当前不在反守牌阶段");
    var raiser = currentRaiser(state);      // 原加注者，现回应反加注
    var counter = currentCounterRaiser(state); // 反加注者（原出牌者）
    var cr = state.counterRaise;
    var sj = state.submit.judgment;
    var reveal = {
      mode: stand ? "counter-stand" : "counter-concede",
      challenged: true,
      challengerId: raiser.id,
      raiserId: state.raise.raiserId,
      counterRaiserId: counter.id,
      judgment: sj,
      raiseJudgment: state.raise.judgment,
      counterJudgment: cr.judgment,
      betLines: [],
      deltas: [],
      eliminated: []
    };
    if (!stand) {
      raiser.credits -= 1;
      counter.fame += 2;
      reveal.deltas.push({ playerId: raiser.id, credits: -1, note: "面对反加注认怂" });
      reveal.deltas.push({ playerId: counter.id, fame: 2, note: "反加注逼退" });
      reveal.betLines = settleBets(state, sj, "refund");
      reveal.ghostLines = settleGhostBets(state, sj);
      log(state, "🏳️ " + raiser.name + " 面对 " + counter.name + " 的反加注认怂（信誉 -1），" +
           counter.name + " 收下本轮（声望 +2）");
      checkEliminations(state, reveal);
      state.reveal = reveal;
      state.phase = "reveal";
      return;
    }
    // 应战：判反加注页 P2 定胜负
    var crj = cr.judgment;
    var rpr = profile(state, raiser.id);
    var cpr = profile(state, counter.id);
    rpr.challenges += 1;
    raiser.stats.challengesMade += 1;
    if (crj.honest) {
      raiser.credits -= 2;
      counter.fame += 2;
      reveal.deltas.push({ playerId: raiser.id, credits: -2, note: "应战反加注失败（升级重罚）" });
      reveal.deltas.push({ playerId: counter.id, fame: 2, note: "反加注站得住" });
      log(state, "⚔ 应战反加注：" + counter.name + " 的反加注页站得住——" + raiser.name + " 应战失败，信誉 -2");
    } else {
      var cpen = crj.wildInvolved ? 2 : 1;
      counter.credits -= cpen;
      counter.stats.liesCaught += 1;
      rpr.challengeWins += 1;
      raiser.stats.challengesWon += 1;
      raiser.fame += 2;
      reveal.deltas.push({ playerId: counter.id, credits: -cpen, note: crj.wildInvolved ? "反加注谎言被抓（万能翻倍）" : "反加注谎言被抓" });
      reveal.deltas.push({ playerId: raiser.id, fame: 2, note: "抓反加注谎成功" });
      log(state, "⚔ 应战反加注：" + counter.name + " 的反加注谎言被抓（" + crj.reason + "），信誉 -" + cpen);
    }
    // 原页 P0 双亮：说谎照罚
    if (!sj.honest) {
      var spen = sj.wildInvolved ? 2 : 1;
      counter.credits -= spen;
      counter.stats.liesCaught += 1;
      reveal.deltas.push({ playerId: counter.id, credits: -spen, note: "原页谎言也被抓" });
      log(state, "⚔ 原页双亮：" + counter.name + " 的原页也是谎言（" + sj.reason + "），信誉 -" + spen);
    } else {
      reveal.deltas.push({ playerId: counter.id, note: "原页站得住" });
    }
    // 档案：出牌者记 P0，加注者记 P1
    cpr.pages += 1;
    cpr.lies += sj.honest ? 0 : 1;
    if (isHedge(state.submit.claim)) cpr.hedges += 1;
    rpr.pages += 1;
    rpr.lies += state.raise.judgment.honest ? 0 : 1;
    if (isHedge(state.raise.claim)) rpr.hedges += 1;
    reveal.betLines = settleBets(state, sj, "refund");
    reveal.ghostLines = settleGhostBets(state, sj);
    checkEliminations(state, reveal);
    state.reveal = reveal;
    state.phase = "reveal";
  }

  /* ---------- 终局 ---------- */

  function ranking(state) {
    return state.players.slice().sort(function (a, b) {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      if (a.credits !== b.credits) return b.credits - a.credits;
      return b.fame - a.fame;
    });
  }

  function titleFor(p) {
    var s = p.stats;
    if (s.liesCaught >= 2) return "影后级骗子";
    if (s.challengesWon >= 2) return "人间测谎仪";
    if (s.wildUsed >= 3) return "空话宗师";
    if (s.betsWon >= 2) return "赌桌赢家";
    if (s.honest >= 3) return "稳健路演人";
    if (s.safeRounds >= 2) return "隐身大师";
    if (s.played === 0) return "神秘观众";
    return "全能玩家";
  }

  function settleObjectives(state) {
    state.players.forEach(function (p) {
      if (!p.objective || p.objective.blank) return;
      var def = objectiveById(p.objective.id);
      if (def && def.check(state, p)) {
        p.fame += 2;
        p.objective.done = true;
        log(state, "🎯 " + p.name + " 完成秘密目标「" + p.objective.text + "」，声望 +2");
      }
    });
  }

  function endGame(state) {
    settleObjectives(state);
    state.ranking = ranking(state);
    var alive = alivePlayers(state);
    state.winnerId = state.ranking[0].id;
    state.survivorWin = alive.length === 1;
    state.ended = true;
    state.phase = "over";
    log(state, "对局结束——" + state.ranking[0].name + " 获胜" + (state.survivorWin ? "（存活夺冠）" : ""));
  }

  function nextRound(state) {
    if (state.phase !== "reveal") throw new Error("nextRound: 当前不在亮牌阶段");
    // 牌桌记忆：记录本轮牌面构成与结局
    var rv = state.reveal;
    if (rv && state.submit) {
      var comp = countComposition(state.submit.cards);
      var outcome = rv.outcomeNote || (rv.mode === "no-challenge"
        ? (rv.judgment.honest ? "安全过牌" : "骗局得逞")
        : rv.mode === "raise-concede" ? "认怂"
        : rv.mode === "raise-stand" ? (rv.raiseJudgment.honest ? "应战失败" : "应战成功")
        : (rv.judgment.honest ? "质疑失败" : "谎言被抓"));
      state.roundHistory.push({
        round: state.round,
        prop: state.prop.text,
        speaker: currentSpeaker(state).name,
        declared: state.submit.declared,
        comp: comp,
        outcome: outcome,
        bets: Object.keys(state.bets).length
      });
      if (state.roundHistory.length > 12) state.roundHistory.shift();
    }
    var alive = alivePlayers(state);
    if (alive.length <= 1 || state.round >= state.maxRounds) {
      endGame(state);
    } else {
      startRound(state);
    }
  }

  /* ---------- AI 识读 ---------- */

  function featuresOf(submit, bets) {
    var revealed = submit.revealedCard;
    var evasiveReveal = false, honestReveal = false;
    if (revealed) {
      if (revealed.type === "wild" || revealed.polarity === "neutral") evasiveReveal = true;
      else honestReveal = (revealed.polarity === submit.declared);
    }
    return {
      hedge: isHedge(submit.claim),
      evasiveReveal: evasiveReveal,
      honestReveal: honestReveal,
      evidenceCount: submit.evidenceCount,
      betLie: bets.lie,
      betHonest: bets.honest
    };
  }

  function suspicionScore(state, observer, target, features) {
    var pers = PERSONALITIES[observer.personality] || PERSONALITIES.auditor;
    var s = pers.challengeRate;
    if (target.fame <= 1) s += 0.15;
    if (target.fame >= 4) s -= 0.10;
    var br = bluffRate(state, target.id);
    if (br >= 0.5) s += 0.20;
    else if (br >= 0 && br <= 0.15) s -= 0.15;
    if (features.hedge) s += 0.10;
    if (features.evasiveReveal) s += 0.12;
    if (features.honestReveal) s -= 0.12;
    if (features.evidenceCount >= 3) s -= 0.08;
    if (features.betLie >= 2) s += 0.15;
    if (features.betHonest >= 2) s -= 0.12;
    return clamp(s, 0.05, 0.95);
  }

  /* ---------- v3 · Axelrod 化 AI：跨轮记忆 + 命名策略 ---------- */

  function strategyAdjust(state, observer, target, q) {
    var strategy = observer.strategy ||
      ((PERSONALITIES[observer.personality] || {}).strategy) || "base";
    var pr = profile(state, observer.id);
    var grudge = ((state.grudges[observer.id] || {})[target.id]) || 0;
    var favor = ((state.favors[observer.id] || {})[target.id]) || 0;
    if (strategy === "pavlov") {
      // win-stay-lose-shift：质疑赢了下轮更疑，输了更信
      if (pr.lastChallenge === "won") q += 0.15;
      else if (pr.lastChallenge === "lost") q -= 0.15;
    } else if (strategy === "titfor-tat") {
      // 你抓过我 → 我抓你；你放过我 → 我还人情
      q += Math.min(grudge, 2) * 0.25;
      q -= Math.min(favor, 2) * 0.12;
    } else if (strategy === "forgiving") {
      // 给机会：目标骗过但并非页页皆骗 → 放宽；人情权重更高
      var tpr = profile(state, target.id);
      if (tpr.pages >= 1 && tpr.lies > 0 && tpr.lies < tpr.pages) q -= 0.15;
      q -= Math.min(favor, 2) * 0.10;
    } else if (strategy === "suspicious") {
      // 疑心底线：不易信任，也不还人情
      q = Math.max(q, 0.55);
    }
    return clamp(q, 0.05, 0.95);
  }

  /* 任务2 · AI 疑心表：把已算好但没露出的疑心暴露给 UI。
   * 内部用 featuresOf/betConsensus 组装当前出牌页特征，经 suspicionScore + strategyAdjust 返回 0–1 分值。
   * observer/target 任一无效返回 null。 */
  function suspicionToward(state, observerId, targetId) {
    var observer = playerById(state, observerId);
    var target = playerById(state, targetId);
    if (!observer || !target) return null;
    var feats = state.submit
      ? featuresOf(state.submit, betConsensus(state))
      : { hedge: false, evasiveReveal: false, honestReveal: false, evidenceCount: 0, betLie: 0, betHonest: 0 };
    return strategyAdjust(state, observer, target, suspicionScore(state, observer, target, feats));
  }

  function aiClaim(declared, rng) {
    if (rng() < 0.3) return pick(CLAIM_BANK.hedge, rng);
    return pick(CLAIM_BANK[declared], rng);
  }

  function matchingSide(hand) {
    var pro = hand.filter(function (c) { return c.polarity === "pro"; });
    var con = hand.filter(function (c) { return c.polarity === "con"; });
    return { pro: pro, con: con, neu: hand.filter(function (c) { return c.polarity === "neutral"; }),
             wild: hand.filter(function (c) { return c.type === "wild"; }) };
  }

  function aiPlayDecision(state) {
    var rng = state.rng;
    var p = currentSpeaker(state);
    var pers = PERSONALITIES[p.personality] || PERSONALITIES.auditor;
    var m = matchingSide(p.hand);
    var declared, play = [], revealUid = null;
    var bluffing = rng() < pers.bluffRate;
    if ((m.pro.length >= 2 || m.con.length >= 2) && !bluffing) {
      declared = m.pro.length >= m.con.length ? "pro" : "con";
      play = (declared === "pro" ? m.pro : m.con).slice(0, 3);
      if (m.neu.length && play.length < 3 && rng() < 0.5) play.push(m.neu[0]);
      // 诚实者偶尔亮出符合声称的真牌做强信号
      if (rng() < 0.6) {
        var real = play.filter(function (c) { return c.type !== "wild" && c.polarity === declared; });
        if (real.length) revealUid = real[0].uid;
      }
    } else {
      declared = m.pro.length >= m.con.length ? "pro" : "con";
      if (m.pro.length === 0 && m.con.length === 0) declared = rng() < 0.5 ? "pro" : "con";
      play = m.wild.slice(0, 1);
      var side = declared === "pro" ? m.pro : m.con;
      if (side.length) play.push(side[0]);
      if (m.neu.length && play.length < 3) play.push(m.neu[0]);
      if (play.length === 0) play = m.wild.slice(0, 1);
      // 骗子可能亮出万能/无关牌做规避信号，也可能干脆不亮
      if (rng() < 0.5) {
        var evasive = play.filter(function (c) { return c.type === "wild" || c.polarity === "neutral"; });
        if (evasive.length) revealUid = evasive[0].uid;
      }
    }
    var input = { cardIds: play.map(function (c) { return c.uid; }), declared: declared, claim: aiClaim(declared, rng) };
    if (revealUid) input.revealUid = revealUid;
    if (canHeal(state, p)) input.heal = true;
    return input;
  }

  function aiReactDecision(state) {
    var p = currentReactor(state);
    var rng = state.rng;
    var pers = PERSONALITIES[p.personality] || PERSONALITIES.auditor;
    var speaker = currentSpeaker(state);
    var q = strategyAdjust(state, p, speaker, suspicionScore(state, p, speaker, featuresOf(state.submit, betConsensus(state))));
    var bet = null;
    if (p.credits >= 2) {
      if (q >= 0.7) bet = "lie";
      else if (q <= 0.25) bet = "honest";
    }
    // 加注：手里有 ≥2 张同向真牌，且够自信或够莽
    var m = matchingSide(p.hand);
    var best = Math.max(m.pro.length, m.con.length);
    var canRaise = !state.raise && best >= 2;
    if (canRaise && rng() < pers.raiseRate && (q >= 0.4 || pers === "brute")) {
      return { bet: bet, action: "raise" };
    }
    if (rng() < q) return { bet: bet, action: "challenge" };
    return { bet: bet, action: "pass" };
  }

  function aiBuildRaisePage(state, p) {
    var m = matchingSide(p.hand);
    var declared = m.pro.length >= m.con.length ? "pro" : "con";
    var play = (declared === "pro" ? m.pro : m.con).slice(0, 3);
    if (m.neu.length && play.length < 3) play.push(m.neu[0]);
    return { cardIds: play.map(function (c) { return c.uid; }), declared: declared, claim: aiClaim(declared, state.rng) };
  }

  function aiDefendDecision(state) {
    var defender = currentDefender(state);
    var raiser = currentRaiser(state);
    var q = strategyAdjust(state, defender, raiser, suspicionScore(state, defender, raiser, featuresOf(
      { claim: state.raise.claim, evidenceCount: state.raise.evidenceCount, revealedCard: null },
      betConsensus(state)
    )));
    if (defender.credits <= 1) return true; // 认怂=出局，不如一赌
    if (state.submit.judgment.honest) return q >= 0.5;
    return q >= 0.75; // 自己在骗：除非非常确信，否则认怂
  }

  // 守牌者是否反加注：有硬牌（≥2 同向）+ 一定自信才反；信誉见底不赌
  function aiCounterDecision(state) {
    var defender = currentDefender(state);
    var raiser = currentRaiser(state);
    var pers = PERSONALITIES[defender.personality] || PERSONALITIES.auditor;
    var m = matchingSide(defender.hand);
    var best = Math.max(m.pro.length, m.con.length);
    if (best < 2) return false;
    if (defender.credits <= 1) return false;
    var q = strategyAdjust(state, defender, raiser, suspicionScore(state, defender, raiser, featuresOf(
      { claim: state.raise.claim, evidenceCount: state.raise.evidenceCount, revealedCard: null },
      betConsensus(state)
    )));
    return state.rng() < pers.raiseRate && (q >= 0.35 || pers === "brute");
  }

  // 原加注者回应反加注：应战/认怂。反加注者骗率高 → 更敢应战
  function aiCounterDefendDecision(state) {
    var raiser = currentRaiser(state);
    if (raiser.credits <= 1) return true;
    var pers = PERSONALITIES[raiser.personality] || PERSONALITIES.auditor;
    var cpr = profile(state, currentCounterRaiser(state).id);
    var br = cpr.pages >= 2 ? cpr.lies / cpr.pages : 0;
    var standChance = pers === "brute" ? 0.6 : 0.4 + (br >= 0.4 ? 0.15 : 0);
    return state.rng() < standChance;
  }

  return {
    PERSONALITIES: PERSONALITIES,
    createGame: createGame,
    beginPlay: beginPlay,
    submitPage: submitPage,
    placeBet: placeBet,
    reactPass: reactPass,
    reactChallenge: reactChallenge,
    reactRaise: reactRaise,
    resolveDefend: resolveDefend,
    counterRaise: counterRaise,
    resolveCounterDefend: resolveCounterDefend,
    nextRound: nextRound,
    endGame: endGame,
    judge: judge,
    canHeal: canHeal,
    bluffRate: bluffRate,
    suspicionScore: suspicionScore,
    suspicionToward: suspicionToward,
    strategyAdjust: strategyAdjust,
    placeGhostBet: placeGhostBet,
    objectiveById: objectiveById,
    OBJECTIVE_POOL: OBJECTIVE_POOL,
    alivePlayers: alivePlayers,
    playerById: playerById,
    currentSpeaker: currentSpeaker,
    currentReactor: currentReactor,
    currentDefender: currentDefender,
    currentRaiser: currentRaiser,
    currentCounterRaiser: currentCounterRaiser,
    ranking: ranking,
    titleFor: titleFor,
    aiPlayDecision: aiPlayDecision,
    aiReactDecision: aiReactDecision,
    aiBuildRaisePage: aiBuildRaisePage,
    aiDefendDecision: aiDefendDecision,
    aiCounterDecision: aiCounterDecision,
    aiCounterDefendDecision: aiCounterDefendDecision
  };
});
