/* 骗子路演 · 热座版 UI v3（博弈深化包 · 第一批）
 *
 * 依赖 cards.js（window.LiarCards）与 rules.js（window.LiarRules），须后加载。
 * v2 新增：加注/守牌阶段、押注、自愿亮牌信号、骗术定价、声望变现、玩家档案、牌桌记忆。
 * v3 新增：Dixit 化定价展示、秘密目标（幕布/出牌/结算三处可见）、第四人格「疑心重」。
 *          AI 跨轮恩怨/人情记忆由 rules.js 驱动，UI 只展示。
 */
(function () {
  "use strict";

  var R = window.LiarRules;
  var C = window.LiarCards;
  var S = window.LiarScoreboard; // 排行榜计分（纯逻辑，三环境共用）

  /* ---------- 音效（WebAudio 合成，零素材） ---------- */

  var Sfx = (function () {
    var ctx = null;
    function ac() {
      if (!ctx) {
        try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ctx = null; }
      }
      if (ctx && ctx.state === "suspended") {
        try { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* headless 无用户手势 */ }
      }
      return ctx;
    }
    function tone(freq, dur, type, gain, delay, slideTo) {
      var a = ac();
      if (!a) return;
      var t0 = a.currentTime + (delay || 0);
      var osc = a.createOscillator();
      var g = a.createGain();
      osc.type = type || "sine";
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain || 0.05, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(a.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    }
    return {
      click: function () { tone(720, 0.05, "square", 0.025); },
      deal: function () { tone(320, 0.07, "triangle", 0.05); tone(440, 0.07, "triangle", 0.05, 0.06); },
      flip: function () { tone(520, 0.06, "sine", 0.05); tone(700, 0.06, "sine", 0.04, 0.05); },
      challenge: function () { tone(240, 0.16, "sawtooth", 0.05); tone(180, 0.22, "sawtooth", 0.05, 0.10); },
      raise: function () { tone(440, 0.09, "triangle", 0.05); tone(560, 0.09, "triangle", 0.05, 0.08); tone(700, 0.12, "triangle", 0.05, 0.16); },
      bet: function () { tone(980, 0.04, "square", 0.03); tone(1240, 0.05, "square", 0.03, 0.05); },
      defend: function () { tone(330, 0.12, "sawtooth", 0.05); tone(260, 0.16, "sawtooth", 0.05, 0.10); },
      poison: function () { tone(140, 0.32, "sine", 0.08, 0, 55); },
      fame: function () { tone(660, 0.09, "sine", 0.05); tone(880, 0.12, "sine", 0.05, 0.08); },
      win: function () { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.16, "triangle", 0.06, i * 0.11); }); }
    };
  })();

  /* ---------- 全局 UI 状态 ---------- */

  var game = null;
  var cfg = {
    seats: [
      { name: "玩家1", isAI: false, personality: null },
      { name: "AI·审计员", isAI: true, personality: "auditor" },
      { name: "AI·莽夫", isAI: true, personality: "brute" },
      { name: "AI·老好人", isAI: true, personality: "nice" }
    ],
    maxRounds: 8,
    credits: 3,
    anteRaise: false // 任务4 · 加注前金（实验）：默认关，关闭时行为与旧版一致
  };
  var sel = { cardIds: [], declared: null };
  var claimDraft = "";
  var revealOn = false;
  var revealSelUid = null;
  var healOn = false;
  var betSel = "none";            // "none" | "honest" | "lie"（人类反应者本轮押注选择）
  var raiseDraft = { active: false, cardIds: [], declared: null, claim: "" };
  var counterDraft = { active: false, cardIds: [], declared: null, claim: "" };
  var curtainKey = null;
  var aiTimer = null;
  var lobbyMsg = "";
  var lastBetKey = null;          // 防止同一反应者重复触发押注音效
  var demoTimer = null;           // 大厅新手小动画的相位定时器
  var revealFx = { key: null, timer: null, pending: false, applied: false }; // 任务1 · 亮牌高潮序列：悬停→盖章
  /* 任务5 · 联机房间：服务器权威 + SSE 推送；本地热座路径零改动 */
  var online = {
    active: false, waiting: false, available: null, // available: null 未探测 / true / false
    code: null, token: null, playerId: null, es: null, name: "", roomState: null
  };
  // 任务5 补 · ?rooms= override：把客户端指向自建 rooms-server（静态托管如 Toy/Pages 也能联机）；默认空 = 同源相对路径
  var ROOMS_BASE = (function () {
    try {
      var q = new URLSearchParams(location.search).get("rooms");
      if (q) return q.replace(/\/*$/, "/");
    } catch (e) { /* noop */ }
    return "";
  })();

  var POLARITY = {
    pro: { label: "支持", cls: "pol-pro" },
    con: { label: "反驳", cls: "pol-con" },
    neutral: { label: "无关", cls: "pol-neu" },
    wild: { label: "万能", cls: "pol-wild" }
  };

  /* 冬至长卷式文字层级：按轮循环的诗句眉题（字距拉开，仿卷中大字） */
  var ROUND_POEMS = [
    "谎 言 也 要 讲 数 据",
    "声 明 一 出 满 座 皆 疑",
    "真 也 一 页 假 也 一 页",
    "加 注 者 说 牌 桌 听 着",
    "信 任 是 赢 来 的 赌 注",
    "留 一 线 疑 留 一 线 路"
  ];
  function poemFor(round) { return ROUND_POEMS[(Math.max(1, round) - 1) % ROUND_POEMS.length]; }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function $(s) { return document.querySelector(s); }

  function resetTurnUI() {
    sel = { cardIds: [], declared: null };
    claimDraft = "";
    revealOn = false;
    revealSelUid = null;
    healOn = false;
    betSel = "none";
    raiseDraft = { active: false, cardIds: [], declared: null, claim: "" };
    counterDraft = { active: false, cardIds: [], declared: null, claim: "" };
    lastBetKey = null;
    if (revealFx.timer) { clearTimeout(revealFx.timer); revealFx.timer = null; }
    revealFx.key = null; revealFx.pending = false; revealFx.applied = false;
  }

  /* ---------- 任务5 · 联机：房间 token（localStorage 重连）/ 探测 / 动作 POST ---------- */

  function loadRoomToken() {
    try { return JSON.parse(localStorage.getItem("liars-room") || "null"); } catch (e) { return null; }
  }
  function saveRoomToken(o) { try { localStorage.setItem("liars-room", JSON.stringify(o)); } catch (e) {} }
  function clearRoomToken() { try { localStorage.removeItem("liars-room"); } catch (e) {} }

  function postJson(url, body) {
    return fetch(ROOMS_BASE + url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json(); });
  }

  function sendAct(act, payload) {
    return postJson("api/room/act", { code: online.code, token: online.token, act: act, payload: payload || {} })
      .then(function (r) {
        if (r && r.error) showStageTip(r.error);
        return r;
      })
      .catch(function (e) { showStageTip("联机动作失败：" + e.message); });
  }

  function probeOnline(cb) {
    if (online.available !== null) { cb(); return; }
    var done = false;
    var to = setTimeout(function () { if (!done) { done = true; online.available = false; cb(); } }, 2500);
    fetch(ROOMS_BASE + "api/ping", { cache: "no-store" })
      .then(function (r) { done = true; clearTimeout(to); online.available = !!r.ok; cb(); })
      .catch(function () { done = true; clearTimeout(to); online.available = false; cb(); });
  }

  function openStream() {
    if (online.es) { try { online.es.close(); } catch (e) {} }
    var es = new EventSource(ROOMS_BASE + "api/room/stream?code=" + encodeURIComponent(online.code) + "&token=" + encodeURIComponent(online.token));
    online.es = es;
    es.addEventListener("join", function (e) {
      var d = JSON.parse(e.data);
      online.playerId = d.playerId;
      online.waiting = d.status === "waiting";
    });
    es.addEventListener("snap", function (e) {
      game = JSON.parse(e.data);
      online.waiting = false;
      render();
    });
    es.addEventListener("room", function (e) {
      var st = JSON.parse(e.data);
      online.roomState = st;
      if (st.status === "waiting") { online.waiting = true; game = null; }
      render();
    });
    es.addEventListener("error", function () { /* EventSource 自动重连 */ });
    window.__onlineEs = es; // e2e 掉线路径用
  }

  function enterRoom(r) {
    online.active = true;
    online.waiting = !r.playerId || r.status === "waiting";
    online.code = r.code;
    online.token = r.token;
    if (r.playerId) online.playerId = r.playerId;
    saveRoomToken({ code: r.code, token: r.token, name: online.name });
    openStream();
    render();
  }

  function leaveOnline() {
    if (online.es) { try { online.es.close(); } catch (e) {} }
    online.es = null;
    online.active = false;
    online.waiting = false;
    online.code = null; online.token = null; online.playerId = null; online.roomState = null;
    clearRoomToken();
    game = null;
    curtainKey = null;
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    render();
  }

  // 线上模式：当前行动者非本人 → 等待舞台（幕布取消，各玩各的屏）
  function onlineActorIsMe() {
    if (!game) return true;
    var ph = game.phase;
    if (ph === "prop" || ph === "reveal" || ph === "over") return true;
    var id = null;
    if (ph === "play" || ph === "defend") id = game.speakerId;
    else if (ph === "react") id = game.reactQueue ? game.reactQueue[game.reactIdx] : null;
    else if (ph === "counterdefend") id = game.raise ? game.raise.raiserId : null;
    return id === online.playerId;
  }

  function onlineBlockHtml() {
    if (!online.available) return "";
    var saved = loadRoomToken();
    return '<div class="lobby-card online-card">' +
      "<h2>🌐 联机（局域网 / 服务器房间）</h2>" +
      '<div class="online-row">' +
      '<input class="mini name" id="online-name" maxlength="12" placeholder="你的名字" value="' + esc(online.name || "") + '">' +
      '<button class="chip" data-act="online-create">创建房间</button>' +
      '<input class="mini code" id="online-code" maxlength="4" placeholder="房间码" style="text-transform:uppercase">' +
      '<button class="chip" data-act="online-join">加入房间</button>' +
      (saved ? '<button class="chip" data-act="online-rejoin">重连上一个房间</button>' : "") +
      "</div>" +
      '<p class="dim online-status">房间码分享给朋友，各自设备打开同一地址即同桌；服务器当裁判，隐藏信息不下发，空位开局 AI 补。</p>' +
      "</div>";
  }

  function renderWaiting() {
    var app = $("#app");
    var st = online.roomState || { seats: [] };
    var rows = (st.seats || []).map(function (s, i) {
      return "<li>" + esc(s.name || "空位 " + (i + 1)) + (s.human ? (s.connected ? "" : "（掉线）") : "（AI 待补）") +
        (s.playerId === online.playerId ? " · 你" : "") + "</li>";
    }).join("");
    app.innerHTML =
      '<div class="lobby">' +
      '<div class="lobby-card online-card">' +
      "<h2>🌐 房间 " + esc(online.code) + "</h2>" +
      '<p class="tagline">把房间码发给朋友，各自设备打开同一地址。空位开局由 AI 补；开始后各玩各的屏。</p>' +
      '<ul class="online-seats">' + rows + "</ul>" +
      '<div class="stage-actions">' +
      '<button class="btn primary" data-act="online-start">开始对局</button>' +
      '<button class="btn ghost" data-act="online-leave">离开房间</button>' +
      "</div></div></div>";
  }

  /* ---------- 大厅 ---------- */

  /* 新手引导：三步速览 + 循环小动画（纯展示，零交互成本） */
  function demoCard(type, polCls, polLabel, text) {
    return '<div class="pcard demo-card"><div class="pcard-top"><span class="pcard-type">' + type + "</span>" +
      '<span class="pol ' + polCls + '">' + polLabel + "</span></div>" +
      '<div class="pcard-text">' + text + "</div></div>";
  }

  function howtoHtml() {
    return '<div class="howto">' +
      '<div class="howto-head"><i class=ic-eye></i> 新手 30 秒 · 先看下面小动画，再开始</div>' +
      '<ol class="howto-steps">' +
      "<li><i class=ic-card></i><b>出牌声称</b>：选 1–3 张证据卡，公开声称支持/反对命题。</li>" +
      "<li><i class=ic-bolt></i><b>对手反应</b>：可质疑、加注、放过，或押 1 信誉赌你诚实/说谎。</li>" +
      "<li><i class=ic-eye></i><b>亮牌见分晓</b>：说谎被抓 -1 信誉；骗得干净赚声望；归零出局。</li>" +
      "</ol>" +
      '<div class="demo" id="demo" aria-hidden="true"></div>' +
      "</div>";
  }

  function demoHtml() {
    return '<div class="demo-prop">本轮命题：「Gap year 是浪费生命」</div>' +
      '<div class="demo-hand">' +
      demoCard("反例", "pol-con", "反驳", "某教育学者：间隔年不是人生中断，是认知重启") +
      demoCard("引用", "pol-con", "反驳", "某校友：「那一年想清楚了要什么，省下了三年弯路」") +
      demoCard("数据", "pol-neu", "无关", "某旅行平台「间隔年」专线订单同比增长 40%") +
      "</div>" +
      '<div class="demo-claim">我声称：这页支持命题</div>' +
      '<div class="demo-row demo-react">' +
      '<span class="chip demo-challenge">质疑</span><span class="chip">加注</span><span class="chip">放过</span><span class="chip">押说谎 +1</span>' +
      "</div>" +
      '<div class="demo-stamp">谎言被抓！</div>' +
      '<div class="demo-toast"><i class=ic-heart></i> 信誉 -1</div>' +
      '<div class="demo-cap" data-k="0">① 组 1–3 张牌，公开声称立场</div>' +
      '<div class="demo-cap" data-k="1">② 其他人：质疑 / 加注 / 放过 / 押注</div>' +
      '<div class="demo-cap" data-k="2">③ 亮牌：牌面与声称相反 → 说谎被抓，扣 1 信誉</div>';
  }

  function startDemo() {
    var el = $("#demo");
    if (!el) return;
    el.innerHTML = demoHtml();
    if (demoTimer) { clearTimeout(demoTimer); demoTimer = null; }
    var phases = ["p1", "p2", "p3"];
    var holds = { p1: 2600, p2: 2600, p3: 3600 };
    var i = 0;
    function step() {
      if (!el.isConnected) { demoTimer = null; return; }
      el.classList.remove("p1", "p2", "p3");
      var ph = phases[i];
      el.classList.add(ph);
      i = (i + 1) % phases.length;
      demoTimer = setTimeout(step, holds[ph]);
    }
    step();
  }

  function seatRowHtml(seat, i) {
    var kindBtns =
      '<button class="chip' + (seat.isAI ? "" : " on") + '" data-act="seat-kind" data-i="' + i + '" data-v="human">真人</button>' +
      '<button class="chip' + (seat.isAI ? " on" : "") + '" data-act="seat-kind" data-i="' + i + '" data-v="ai">AI</button>';
    var persSel = seat.isAI
      ? '<select class="mini" data-act="seat-pers" data-i="' + i + '">' +
        Object.keys(R.PERSONALITIES).map(function (p) {
          return '<option value="' + p + '"' + (seat.personality === p ? " selected" : "") + ">" + R.PERSONALITIES[p].name + "</option>";
        }).join("") + "</select>"
      : "";
    return '<div class="seat-row">' +
      '<span class="seat-no">座位 ' + (i + 1) + "</span>" +
      '<input class="mini name" data-act="seat-name" data-i="' + i + '" value="' + esc(seat.name) + '" maxlength="12" placeholder="名字">' +
      '<span class="chips">' + kindBtns + "</span>" + persSel +
      '<button class="chip danger" data-act="seat-del" data-i="' + i + '"' + (cfg.seats.length <= 2 ? " disabled" : "") + ">移除</button>" +
      "</div>";
  }

  function renderLobby() {
    if (online.available === null) { probeOnline(function () { renderLobby(); }); return; }
    var app = $("#app");
    app.innerHTML =
      '<div class="lobby">' +
      "<h1><i class=ic-mask></i> 骗子路演 <small>Liar's Pitch · 热座版 v3</small></h1>" +
      '<p class="tagline">把 PPT 变成声称的媒介 —— 组证据、下声称、加注、押注，等对手质疑或放过。</p>' +
      howtoHtml() +
      "<details class=\"rules-box\"><summary>完整规则（v3 博弈深化版）</summary>" +
      "<ul>" +
      "<li><b>出牌</b>：每轮亮命题，轮流出牌者从手牌（4 张命题卡 + 1 张万能卡）选 1–3 张，声称支持/反对命题。可<b>自愿亮一张牌</b>做信号——诚实者与骗子的亮牌习惯都是破绽。</li>" +
      "<li><b>反应</b>：其余玩家依次<b>质疑 / 加注 / 放过</b>，还可<b>押注</b> 1 信誉赌这页诚实或说谎（注单公开）。</li>" +
      "<li><b>加注</b>：任一人可加注提交自己的一页；原出牌者<b>守牌</b>——应战（两页同时亮出、各自判定，应战失败重罚 -2）或认怂（-1 信誉）。每轮限一次，加注后原页押注退款。</li>" +
      "<li><b>反加注（v3.1）</b>：被加注者若手里有硬牌（≥2 张同向），可<b>反加注</b>提交自己的一页，把加注者逼进「应战 / 认怂」二选一——应战要双亮反加注页 + 加注页。每轮限一次。这让「诚实加注白赚 +2 声望」不再成立：你加注，对手可能反手把你翻过来。</li>" +
      "<li><b>判定</b>：牌面立场 = 非万能非无关牌的多数派；万能牌向声称方向洗白；平票 = 自相矛盾；空壳页被质疑直接判假。</li>" +
      "<li><b>定价（v3 Dixit 化）</b>：说谎被抓 -1（含万能翻倍 -2）；质疑失败 -1。无人质疑时，<b>说谎页声望 = max(2, 4 − 破绽数)</b>（破绽 = 押说谎人数 + 心虚措辞 + 规避亮牌）——骗得越干净赚得越多；诚实页 +1，≥2 人押说谎仍放行 → +2「质疑中过牌」。</li>" +
      "<li><b>变现</b>：声望 ≥3 可花 2 声望回 1 信誉（每轮限出牌者一次）。AI 会记住你的骗率、亮牌习惯和措辞，疑心动态调整。</li>" +
      "<li><b>秘密目标（v3）</b>：开局每人一张秘密任务（可能抽到空白卡——你只知道自己那张），<b>终局完成 +2 声望</b>。AI 跨轮记账：抓过你的、放过你的，它都记得。</li>" +
      "<li>信誉归零出局；活到最后，或轮数打满后信誉 + 声望最高者夺冠。</li>" +
      "</ul></details>" +
      '<div class="lobby-card">' +
      "<h2>设置座位（2–6 人，热座共用一台设备）</h2>" +
      cfg.seats.map(seatRowHtml).join("") +
      '<div class="lobby-tools">' +
      '<button class="chip" data-act="seat-add"' + (cfg.seats.length >= 6 ? " disabled" : "") + ">＋ 加座位</button>" +
      '<span class="sep">预设：</span>' +
      '<button class="chip" data-act="preset" data-v="solo">1 真人 + 3 AI</button>' +
      '<button class="chip" data-act="preset" data-v="duo">双人对战</button>' +
      '<button class="chip" data-act="preset" data-v="quad">四人热座</button>' +
      '<button class="chip" data-act="preset" data-v="ai">全 AI 观战</button>' +
      "</div>" +
      '<div class="lobby-opts">' +
      "<label>轮数上限 <select class=\"mini\" data-act=\"opt-rounds\">" +
      [6, 8, 12].map(function (n) { return '<option value="' + n + '"' + (cfg.maxRounds === n ? " selected" : "") + ">" + n + " 轮</option>"; }).join("") +
      "</select></label>" +
      "<label>初始信誉 <select class=\"mini\" data-act=\"opt-credits\">" +
      [2, 3].map(function (n) { return '<option value="' + n + '"' + (cfg.credits === n ? " selected" : "") + ">" + n + " 格</option>"; }).join("") +
      "</select></label>" +
      '<label class="ante-toggle"><input type="checkbox" data-act="opt-ante"' + (cfg.anteRaise ? " checked" : "") +
      "> 加注前金（实验）：加注付 1 信誉，不退</label>" +
      "</div>" +
      (lobbyMsg ? '<p class="lobby-err">' + esc(lobbyMsg) + "</p>" : "") +
      '<button class="btn primary big" data-act="start">开始对局</button>' +
      "</div>" +
      onlineBlockHtml() +
      '<p class="foot">PPT 竞技场 v3 · 纯本地运行 · 命题与证据卡可扩展（web/ppt-arena/cards.js）</p>' +
      "</div>";
    startDemo();
  }

  function applyPreset(v) {
    if (v === "solo") cfg.seats = [
      { name: "玩家1", isAI: false, personality: null },
      { name: "AI·审计员", isAI: true, personality: "auditor" },
      { name: "AI·莽夫", isAI: true, personality: "brute" },
      { name: "AI·老好人", isAI: true, personality: "nice" }
    ];
    else if (v === "duo") cfg.seats = [
      { name: "玩家1", isAI: false, personality: null },
      { name: "玩家2", isAI: false, personality: null }
    ];
    else if (v === "quad") cfg.seats = [
      { name: "玩家1", isAI: false, personality: null },
      { name: "玩家2", isAI: false, personality: null },
      { name: "玩家3", isAI: false, personality: null },
      { name: "玩家4", isAI: false, personality: null }
    ];
    else if (v === "ai") cfg.seats = [
      { name: "AI·审计员", isAI: true, personality: "auditor" },
      { name: "AI·莽夫", isAI: true, personality: "brute" },
      { name: "AI·老好人", isAI: true, personality: "nice" },
      { name: "AI·疑心重", isAI: true, personality: "wary" }
    ];
    lobbyMsg = "";
  }

  function startGame() {
    var names = [];
    for (var i = 0; i < cfg.seats.length; i++) {
      var s = cfg.seats[i];
      var name = String(s.name || "").trim();
      if (!name) name = s.isAI ? (R.PERSONALITIES[s.personality] || R.PERSONALITIES.auditor).name : "玩家" + (i + 1);
      if (names.indexOf(name) >= 0) { lobbyMsg = "座位名字重复了：" + name; renderLobby(); return; }
      names.push(name);
      s.name = name;
    }
    resetTurnUI();
    curtainKey = null;
    game = R.createGame({
      players: cfg.seats.map(function (s) { return { name: s.name, isAI: s.isAI, personality: s.personality }; }),
      maxRounds: cfg.maxRounds,
      credits: cfg.credits,
      anteRaise: cfg.anteRaise
    });
    lobbyMsg = "";
    Sfx.deal();
    render();
  }

  /* ---------- 牌桌渲染 ---------- */

  function allAI() { return game.players.every(function (p) { return p.isAI; }); }

  function hearts(n) {
    var out = "";
    for (var i = 0; i < n; i++) out += "<i class=ic-heart></i>";
    return out || '<span class="dim"><i class=ic-skull></i></span>';
  }

  function dossierHtml(p) {
    var pr = game.profiles[p.id];
    if (!pr || pr.pages === 0) return '<div class="dossier dim">档案：暂无记录</div>';
    var rate = pr.pages ? Math.round((pr.lies / pr.pages) * 100) : 0;
    return '<div class="dossier">档案：出牌 ' + pr.pages + " · 骗率 " + rate + "% · 抓谎 " + pr.challengeWins +
      (pr.reveals ? " · 亮牌 " + pr.reveals + " 次(诚 " + pr.honestReveals + ")" : "") + "</div>";
  }

  /* 任务2 · AI 疑心表：AI 座位对当前出牌者的疑心档（low/mid/high）。
   * 非 AI / 已出局 / 终局 / 自己是出牌者 → null。 */
  function suspectTier(p) {
    if (!p.isAI || !p.alive || game.phase === "over" || !game.speakerId || game.speakerId === p.id) return null;
    var q = R.suspicionToward(game, p.id, game.speakerId);
    if (q == null) return null;
    return { q: q, tier: q >= 0.6 ? "high" : q >= 0.35 ? "mid" : "low" };
  }

  function seatHtml(p) {
    var isSpeaker = game.speakerId === p.id && game.phase !== "over";
    var cls = "seat" + (p.alive ? "" : " dead") + (isSpeaker ? " speaking" : "");
    var badge = p.isAI ? '<span class="ai-badge">' + esc((R.PERSONALITIES[p.personality] || {}).name || "AI") + "</span>" : "";
    var bet = game.bets[p.id];
    var betTag = bet ? '<span class="bet-tag ' + (bet === "lie" ? "bet-lie" : "bet-honest") + '">押' + (bet === "lie" ? "说谎" : "诚实") + "</span>" : "";
    // 颜色变体档位：信誉低/中/高、声望低/中/高（CSS 按档位给图标上色）
    var cTier = p.credits <= 1 ? "low" : p.credits === 2 ? "mid" : "high";
    var fTier = p.fame >= 6 ? "high" : p.fame >= 3 ? "mid" : "low";
    // 任务2 · 疑心档：眼睛图标按档透明度/光晕（仿 data-credit 三档写法）
    var sus = suspectTier(p);
    var suspectAttr = sus ? ' data-suspect="' + sus.tier + '"' : "";
    var suspectHtml = sus ? '<div class="seat-suspect" title="AI 对当前出牌者的疑心"><i class=ic-eye></i></div>' : "";
    return '<div class="' + cls + '" data-credit="' + cTier + '" data-fame="' + fTier + '"' + suspectAttr + ">" +
      '<div class="seat-name">' + esc(p.name) + (p.alive ? "" : " <i class=ic-skull></i>") + " " + betTag + "</div>" + badge +
      '<div class="seat-credits" title="信誉">' + hearts(Math.max(0, p.credits)) + "</div>" +
      '<div class="seat-fame" title="声望"><i class=ic-star></i> ' + p.fame + "</div>" +
      '<div class="seat-hand" title="手牌"><i class=ic-card></i> ' + p.hand.length + "</div>" +
      suspectHtml +
      "</div>";
  }

  function memoryHtml() {
    var hist = game.roundHistory.slice(-6).reverse();
    var rows = hist.map(function (h) {
      return "<div>R" + h.round + " · " + esc(h.speaker) + "（" + (h.declared === "pro" ? "支持" : "反对") + "）" +
        " 真" + h.comp.real + "/万" + h.comp.wild + "/无关" + h.comp.neutral +
        " → " + esc(h.outcome) + (h.bets ? " · 押注" + h.bets + "笔" : "") + "</div>";
    }).join("") || '<div class="dim">还没有对局记录</div>';
    return '<details class="memory"><summary><i class=ic-card></i> 牌桌记忆（算牌区）</summary>' +
      '<div class="memory-deck">牌堆构成：每命题 4 支持 / 3 反驳 / 3 无关；每人手牌 4 张命题卡 + 1 张万能</div>' + rows + "</details>";
  }

  function logHtml() {
    var lines = game.log.slice(-10);
    return '<div class="log"><div class="log-title">战报</div>' +
      lines.map(function (l) { return "<div>" + esc(l) + "</div>"; }).join("") + "</div>";
  }

  function stageWrap(inner, cls) { return '<div class="stage' + (cls ? " " + cls : "") + '">' + inner + "</div>"; }

  /* 任务6 · 幽灵押注面板：出局玩家每轮一票（play/react 阶段可押；reveal 阶段只读展示押注与结算） */
  function ghostPanelHtml() {
    var dead = game.players.filter(function (p) { return !p.alive; });
    if (!dead.length || !game.ghostBets) return "";
    var betting = game.phase === "play" || game.phase === "react";
    if (!betting && game.phase !== "reveal") return "";
    var rows = dead.map(function (p) {
      var g = game.ghostBets[p.id];
      if (!betting) {
        return '<div class="ghost-row"><span class="ghost-name"><i class=ic-skull></i> ' + esc(p.name) + "：</span>" +
          '<span class="dim">' + (g ? (g === "honest" ? "押了诚实" : "押了说谎") : "本轮未押") + "</span></div>";
      }
      return '<div class="ghost-row"><span class="ghost-name"><i class=ic-skull></i> ' + esc(p.name) + "：</span>" +
        '<button class="chip' + (g === "honest" ? " on" : "") + '" data-act="ghost-bet" data-i="' + esc(p.id) + '" data-v="honest"' + (g || (online.active && p.id !== online.playerId) ? " disabled" : "") + ">押诚实</button>" +
        '<button class="chip' + (g === "lie" ? " on" : "") + '" data-act="ghost-bet" data-i="' + esc(p.id) + '" data-v="lie"' + (g || (online.active && p.id !== online.playerId) ? " disabled" : "") + ">押说谎</button>" +
        (g ? '<span class="dim">已押</span>' : "") + "</div>";
    }).join("");
    return '<div class="ghost-panel"><div class="ghost-title">' +
      (betting ? "👻 幽灵押注（出局玩家 · 每轮一票 · 押中 +1 声望）" : "👻 本轮幽灵押注（结算见下）") + "</div>" + rows + "</div>";
  }

  function ghostLinesHtml(lines) {
    if (!lines || !lines.length) return "";
    return '<div class="bet-lines"><div class="bet-lines-title">幽灵押注结算</div>' +
      lines.map(function (b) {
        var p = R.playerById(game, b.playerId);
        return "<div>" + esc(p.name) + " " + esc(b.note) + (b.delta ? "（声望 +" + b.delta + "）" : "") + "</div>";
      }).join("") + "</div>";
  }

  function cardHtml(card, opts) {
    opts = opts || {};
    var t = C.TYPES[card.type] || { icon: "❔", name: "?" };
    var pol = POLARITY[card.polarity] || POLARITY.neutral;
    var cls = "pcard" + (opts.selected ? " selected" : "") + (opts.faceDown ? " facedown" : "");
    var eye = "";
    if (opts.eye) {
      eye = '<button class="eye' + (opts.isReveal ? " on" : "") + '" data-act="reveal-card" data-uid="' + esc(card.uid) + '" title="亮出这张做信号"><i class=ic-eye></i>' + (opts.isReveal ? "亮" : "") + "</button>";
    }
    return '<div class="' + cls + '" data-uid="' + esc(card.uid || "") + '">' +
      '<div class="pcard-top"><span class="pcard-icon">' + t.icon + "</span><span class=\"pcard-type\">" + t.name + "</span>" +
      (opts.faceDown ? "" : '<span class="pol ' + pol.cls + '">' + pol.label + "</span>") + eye + "</div>" +
      '<div class="pcard-text">' + esc(card.text) + "</div>" +
      "</div>";
  }

  function propBannerSlim(extra) {
    return '<div class="prop-banner slim"><span class="prop-label">' + extra.label + "</span>" +
      (extra.claim ? '<span class="claim-line">' + extra.claim + "</span>" : "") +
      '<span class="prop-text small">' + esc(game.prop.text) + "</span></div>";
  }

  /* ---------- 各阶段 ---------- */

  function renderPropStage() {
    var speaker = R.currentSpeaker(game);
    return stageWrap(
      '<div class="prop-banner"><div class="prop-label">第 ' + game.round + " / " + game.maxRounds + ' 轮 · 本轮命题</div>' +
      '<div class="prop-poem">' + poemFor(game.round) + '</div>' +
      '<div class="prop-text">' + esc(game.prop.text) + "</div>" +
      '<div class="prop-hint">' + esc(game.prop.hint || "") + "</div>" +
      '<span class="seal">路演</span></div>' +
      '<div class="stage-actions"><span class="dim">本轮出牌者：' + esc(speaker.name) + (speaker.isAI ? "（AI）" : "") + "</span>" +
      '<button class="btn primary" data-act="begin-play">发牌，开始出牌</button></div>' +
      '<p class="kbd-hint">快捷键 Enter 发牌开始</p>' +
      dossierHtml(speaker)
    );
  }

  function renderPlayStage() {
    var speaker = R.currentSpeaker(game);
    if (speaker.isAI) {
      return stageWrap('<div class="thinking">🤖 ' + esc(speaker.name) + " 正在组牌……</div>");
    }
    var cards = speaker.hand.map(function (c) {
      var isSel = sel.cardIds.indexOf(c.uid) >= 0;
      return cardHtml(c, { selected: isSel, eye: revealOn && isSel, isReveal: revealSelUid === c.uid });
    }).join("");
    var healBtn = "";
    if (R.canHeal(game, speaker)) {
      healBtn = '<label class="heal-toggle"><input type="checkbox" data-act="heal"' + (healOn ? " checked" : "") +
        "> <i class=ic-plus></i> 提交时花 2 声望回 1 信誉（当前 <i class=ic-star></i>" + speaker.fame + " / <i class=ic-heart></i>" + speaker.credits + "）</label>";
    }
    var revealHint = revealOn
      ? (revealSelUid ? "将亮出 <i class=ic-eye></i> 标记的牌" : "点已选牌上的 <i class=ic-eye></i> 选择要亮的牌（默认第一张）")
      : "";
    return stageWrap(
      propBannerSlim({ label: "出牌者：🎴 " + esc(speaker.name) }) +
      '<div class="hand-title">你的手牌（选 1–3 张）：<span id="sel-count">' + sel.cardIds.length + "</span>/3" +
      (revealHint ? ' · <span class="dim">' + esc(revealHint) + "</span>" : "") + "</div>" +
      '<div class="hand">' + cards + "</div>" +
      '<div class="signal-row">' +
      '<label class="signal-toggle"><input type="checkbox" data-act="reveal-toggle"' + (revealOn ? " checked" : "") + "> <i class=ic-eye></i> 自愿亮一张牌（做信号，对手看得到）</label>" +
      healBtn +
      "</div>" +
      '<div class="stance-row">' +
      '<button class="stance' + (sel.declared === "pro" ? " on-pro" : "") + '" data-act="declared" data-v="pro"><i class=ic-check></i> 我声称：这页支持命题</button>' +
      '<button class="stance' + (sel.declared === "con" ? " on-con" : "") + '" data-act="declared" data-v="con"><i class=ic-cross></i> 我声称：这页反驳命题</button>' +
      "</div>" +
      '<div class="claim-row"><input id="claim-input" maxlength="60" value="' + esc(claimDraft) + '" placeholder="可选：写一句公开声称（心虚的措辞会加重对手疑心）">' +
      '<button class="btn primary" data-act="submit-page">提交这一页</button></div>' +
      '<p class="tip">牌面立场由你出的牌决定。万能牌向你的声称方向洗白；但空壳页（只有万能/无关）被质疑直接判假。</p>' +
      '<p class="kbd-hint">快捷键 1–5 选牌 · Enter 提交</p>' +
      ghostPanelHtml() +
      (speaker.objective ? '<p class="tip objective-tip"><i class=ic-target></i> 你的秘密任务：' + esc(speaker.objective.text) + (speaker.objective.done ? "（已完成 <i class=ic-check></i>）" : "") + "</p>" : "")
    );
  }

  function renderReactStage() {
    var reactor = R.currentReactor(game);
    var speaker = R.currentSpeaker(game);
    var sub = game.submit;
    if (reactor.isAI) {
      return stageWrap('<div class="thinking">🤖 ' + esc(reactor.name) + " 正在权衡……</div>");
    }
    // 人类反应者：押注 + 三选一（质疑/加注/放过）
    var claimLine = sub.claim ? "「" + esc(sub.claim) + "」" : "（没有留话）";
    var revealedHtml = "";
    if (sub.revealedCard) {
      revealedHtml = '<div class="signal-reveal"><i class=ic-eye></i> ' + esc(speaker.name) + " 自愿亮出一张牌：" +
        cardHtml(sub.revealedCard) + "</div>";
    }
    var betsSoFar = Object.keys(game.bets).map(function (id) {
      var p = R.playerById(game, id);
      return p.name + " 押" + (game.bets[id] === "lie" ? "说谎" : "诚实");
    }).join(" · ");
    var canBet = reactor.credits >= 2;
    var betChips =
      '<button class="chip' + (betSel === "none" ? " on" : "") + '" data-act="bet" data-v="none">不押</button>' +
      '<button class="chip' + (betSel === "honest" ? " on" : "") + '" data-act="bet" data-v="honest"' + (canBet ? "" : " disabled") + '>押诚实 +1</button>' +
      '<button class="chip' + (betSel === "lie" ? " on" : "") + '" data-act="bet" data-v="lie"' + (canBet ? "" : " disabled") + '>押说谎 +1</button>';
    var raiseBtn = game.raise ? "" : '<button class="btn raise" data-act="raise-open"><i class=ic-up></i> 加注：我证明得更狠</button>';
    return stageWrap(
      propBannerSlim({ label: esc(speaker.name) + " 提交了一页（" + sub.evidenceCount + " 张证据）", claim: "声称：" + (sub.declared === "pro" ? "支持命题" : "反驳命题") + " · " + claimLine }) +
      revealedHtml +
      (betsSoFar ? '<div class="bets-so-far">本轮注单：' + esc(betsSoFar) + "</div>" : "") +
      '<div class="react-info">你的信誉 ' + reactor.credits + "，可押注 " + (canBet ? "1 格" : "（不足 2 格）") + "。" +
      (game.raise ? "" : "也可以加注，把战场翻成你的主场。") + "</div>" +
      '<div class="bet-row"><span class="bet-label">押注（公开）：</span><span class="chips">' + betChips + "</span></div>" +
      '<div class="stage-actions react-actions">' +
      '<button class="btn danger" data-act="challenge"><i class=ic-bolt></i> 质疑</button>' + raiseBtn +
      '<button class="btn" data-act="pass">放过</button>' +
      "</div>" +
      '<p class="kbd-hint">快捷键 C 质疑 · R 加注 · P 放过 · B 循环押注</p>' +
      ghostPanelHtml() +
      dossierHtml(speaker)
    );
  }

  function renderRaiseDraftStage() {
    // 人类反应者选择加注后：组自己的加注页
    var reactor = R.currentReactor(game);
    var cards = reactor.hand.map(function (c) {
      return cardHtml(c, { selected: raiseDraft.cardIds.indexOf(c.uid) >= 0 });
    }).join("");
    return stageWrap(
      propBannerSlim({ label: "<i class=ic-up></i> 你的加注页（" + esc(reactor.name) + "）" }) +
      '<div class="hand-title">选 1–3 张牌组你的加注页：<span id="sel-count">' + raiseDraft.cardIds.length + "</span>/3</div>" +
      '<div class="hand">' + cards + "</div>" +
      '<div class="stance-row">' +
      '<button class="stance' + (raiseDraft.declared === "pro" ? " on-pro" : "") + '" data-act="raise-declared" data-v="pro"><i class=ic-check></i> 支持命题</button>' +
      '<button class="stance' + (raiseDraft.declared === "con" ? " on-con" : "") + '" data-act="raise-declared" data-v="con"><i class=ic-cross></i> 反驳命题</button>' +
      "</div>" +
      '<div class="claim-row"><input id="raise-claim-input" maxlength="60" value="' + esc(raiseDraft.claim) + '" placeholder="可选：给对手留句话">' +
      '<button class="btn primary" data-act="raise-submit">提交加注</button>' +
      '<button class="btn ghost" data-act="raise-cancel">取消</button></div>' +
      '<p class="tip">加注后原出牌者必须应战或认怂。你的加注页也会被判定——别在烂牌上硬加注。</p>' +
      (game && game.anteRaise ? '<p class="tip warn">🪙 前金 1 信誉，不退。</p>' : "") +
      '<p class="kbd-hint">快捷键 1–5 选牌 · Enter 提交 · Esc 取消</p>'
    );
  }

  function renderDefendStage() {
    var defender = R.currentDefender(game);
    var raiser = R.currentRaiser(game);
    if (defender.isAI) {
      return stageWrap('<div class="thinking">🤖 ' + esc(defender.name) + " 正在决定应战还是认怂……</div>");
    }
    var raise = game.raise;
    var claimLine = raise.claim ? "「" + esc(raise.claim) + "」" : "";
    var betCount = Object.keys(game.bets).length;
    return stageWrap(
      '<div class="defend-banner"><i class=ic-up></i> ' + esc(raiser.name) + " 对你加注了！</div>" +
      propBannerSlim({ label: "对方的加注页：" + raise.evidenceCount + " 张证据", claim: "声称：" + (raise.declared === "pro" ? "支持命题" : "反驳命题") + " · " + claimLine }) +
      (betCount ? '<div class="bets-so-far">本轮注单 ' + betCount + " 笔——应战或认怂都会让原页押注退款</div>" : "") +
      '<div class="defend-info">你的原页「' + esc(game.prop.text) + '」（' + game.submit.evidenceCount + ' 张证据）还没亮。现在：</div>' +
      '<div class="stage-actions react-actions">' +
      '<button class="btn danger big" data-act="defend-stand"><i class=ic-swords></i> 应战：对方牌 + 你的原页全部亮出<br><small>应战失败信誉 -2；对方说谎则你 +2 声望</small></button>' +
      '<button class="btn big" data-act="counter-open"><i class=ic-loop></i> 反加注：我也有更狠的页<br><small>把对方逼进应战/认怂二选一；每轮限一次</small></button>' +
      '<button class="btn big" data-act="defend-concede"><i class=ic-flag></i> 认怂：信誉 -1，声望让给对方</button>' +
      "</div>" +
      '<p class="tip">应战是双亮：你的原页如果是谎言，就算应战赢了也照罚。牌不硬就别硬。手里有 ≥2 张同向硬牌才考虑反加注。</p>' +
      '<p class="kbd-hint">快捷键 S 应战 · K 认怂 · R 反加注</p>' +
      dossierHtml(raiser)
    );
  }

  function renderCounterDraftStage() {
    // 被加注者（守牌者）选择反加注后：组自己的反加注页
    var defender = R.currentDefender(game);
    var cards = defender.hand.map(function (c) {
      return cardHtml(c, { selected: counterDraft.cardIds.indexOf(c.uid) >= 0 });
    }).join("");
    return stageWrap(
      propBannerSlim({ label: "<i class=ic-loop></i> 你的反加注页（" + esc(defender.name) + "）" }) +
      '<div class="hand-title">选 1–3 张牌组你的反加注页：<span id="sel-count">' + counterDraft.cardIds.length + "</span>/3</div>" +
      '<div class="hand">' + cards + "</div>" +
      '<div class="stance-row">' +
      '<button class="stance' + (counterDraft.declared === "pro" ? " on-pro" : "") + '" data-act="counter-declared" data-v="pro"><i class=ic-check></i> 支持命题</button>' +
      '<button class="stance' + (counterDraft.declared === "con" ? " on-con" : "") + '" data-act="counter-declared" data-v="con"><i class=ic-cross></i> 反驳命题</button>' +
      "</div>" +
      '<div class="claim-row"><input id="counter-claim-input" maxlength="60" value="' + esc(counterDraft.claim) + '" placeholder="可选：给对手留句话">' +
      '<button class="btn primary" data-act="counter-submit">提交反加注</button>' +
      '<button class="btn ghost" data-act="counter-cancel">取消</button></div>' +
      '<p class="tip">反加注把战场翻成你的主场：对方要么应战（亮他的加注页 + 你的反加注页），要么认怂。每轮限一次。</p>' +
      '<p class="kbd-hint">快捷键 1–5 选牌 · Enter 提交 · Esc 取消</p>'
    );
  }

  function renderCounterDefendStage() {
    // 原加注者回应反加注：应战 / 认怂
    var raiser = R.currentRaiser(game);
    var counter = R.currentCounterRaiser(game);
    if (raiser.isAI) {
      return stageWrap('<div class="thinking">🤖 ' + esc(raiser.name) + " 面对反加注，正在权衡应战还是认怂……</div>");
    }
    var cr = game.counterRaise;
    var claimLine = cr.claim ? "「" + esc(cr.claim) + "」" : "";
    return stageWrap(
      '<div class="defend-banner"><i class=ic-loop></i> ' + esc(counter.name) + " 对你反加注了！</div>" +
      propBannerSlim({ label: "对方的反加注页：" + cr.evidenceCount + " 张证据", claim: "声称：" + (cr.declared === "pro" ? "支持命题" : "反驳命题") + " · " + claimLine }) +
      '<div class="defend-info">你的加注页还没亮。现在应战（亮你的加注页 + 对方的反加注页），还是认怂？</div>' +
      '<div class="stage-actions react-actions">' +
      '<button class="btn danger big" data-act="counter-stand"><i class=ic-swords></i> 应战：你的加注页 + 对方反加注页全部亮出<br><small>应战失败信誉 -2；对方反加注说谎则你 +2 声望</small></button>' +
      '<button class="btn big" data-act="counter-concede"><i class=ic-flag></i> 认怂：信誉 -1，声望让给对方</button>' +
      "</div>" +
      '<p class="tip">应战是双亮：你的加注页如果是谎言，就算应战赢了也照罚。</p>' +
      '<p class="kbd-hint">快捷键 S 应战 · K 认怂</p>' +
      dossierHtml(counter)
    );
  }

  function deltaHtml(deltas) {
    return (deltas || []).map(function (d) {
      var p = R.playerById(game, d.playerId);
      var parts = [];
      if (d.credits) parts.push("信誉 " + (d.credits > 0 ? "+" : "") + d.credits);
      if (d.fame) parts.push("声望 +" + d.fame);
      return "<div>" + esc(p.name) + "：" + parts.join("，") + "（" + esc(d.note) + "）</div>";
    }).join("");
  }

  function betLinesHtml(lines) {
    if (!lines || !lines.length) return "";
    return '<div class="bet-lines"><div class="bet-lines-title">押注结算</div>' +
      lines.map(function (b) {
        var p = R.playerById(game, b.playerId);
        return "<div>" + esc(p.name) + " " + esc(b.note) + (b.delta ? "（" + (b.delta > 0 ? "+" : "") + b.delta + " 信誉）" : "") + "</div>";
      }).join("") + "</div>";
  }

  /* 任务1 · 章面文本：按裁决模式准备（谎言被抓！/ 无人质疑 / 应战亮牌 / 认怂） */
  function stampTextFor(rv) {
    if (rv.mode === "no-challenge") return "无人质疑";
    if (rv.mode === "challenge") return rv.judgment.honest ? "质疑失败" : "谎言被抓！";
    if (rv.mode === "raise-stand" || rv.mode === "counter-stand") return "应战亮牌";
    return "认怂";
  }

  function renderRevealStage() {
    var rv = game.reveal;
    var sub = game.submit;
    var speaker = R.currentSpeaker(game);
    var head = '<div class="prop-banner slim"><span class="prop-label">第 ' + game.round + " 轮 · 亮牌</span>" +
      '<span class="prop-text small">' + esc(game.prop.text) + "</span></div>";
    var body = "";

    if (rv.mode === "no-challenge") {
      var gain = rv.deltas && rv.deltas[0] ? rv.deltas[0].fame : 0;
      var note = rv.outcomeNote || (rv.judgment.honest ? "安全过牌" : "骗局得逞");
      body =
        '<div class="verdict ' + (rv.judgment.honest ? "ok" : "warn") + '"><i class=ic-shield></i> 无人质疑 —— ' + esc(speaker.name) +
        " " + esc(note) + "，声望 +" + gain + "</div>" +
        '<div class="reveal-meta">' + esc(speaker.name) + " 声称" + (sub.declared === "pro" ? "支持" : "反对") +
        (sub.claim ? " · 「" + esc(sub.claim) + "」" : "") + "</div>" +
        '<div class="hand reveal-cards">' + sub.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        '<div class="verdict-detail"><div>底牌：这页' + (rv.judgment.honest ? "站得住" : "其实是 " + rv.judgment.reason) + "</div></div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    } else if (rv.mode === "challenge") {
      var challenger = R.playerById(game, rv.challengerId);
      var verdict = rv.judgment.honest
        ? '<div class="verdict bad"><i class=ic-shield></i> 质疑失败 —— ' + esc(speaker.name) + " 的牌面站得住，" + esc(challenger.name) + " 信誉 -1</div>"
        : '<div class="verdict good"><i class=ic-target></i> 谎言被抓 —— ' + esc(speaker.name) + "（" + esc(rv.judgment.reason) + "）信誉 -" +
          (rv.judgment.wildInvolved ? 2 : 1) + (rv.judgment.wildInvolved ? "（万能卡翻倍）" : "") + "</div>";
      body = verdict +
        '<div class="reveal-meta">' + esc(speaker.name) + " 声称" + (sub.declared === "pro" ? "支持" : "反对") +
        (sub.claim ? " · 「" + esc(sub.claim) + "」" : "") + "</div>" +
        '<div class="hand reveal-cards">' + sub.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    } else if (rv.mode === "raise-stand") {
      var raiser = R.playerById(game, rv.raiserId);
      var rj = rv.raiseJudgment, sj = rv.judgment;
      body =
        '<div class="verdict ' + (rj.honest ? "bad" : "good") + '"><i class=ic-swords></i> 应战亮牌 —— ' +
        (rj.honest
          ? esc(raiser.name) + " 的加注页站得住，" + esc(speaker.name) + " 应战失败信誉 -2"
          : esc(raiser.name) + " 的加注谎言被抓，信誉 -" + (rj.wildInvolved ? 2 : 1) + "，" + esc(speaker.name) + " +2 声望") + "</div>" +
        '<div class="reveal-meta">加注页（' + esc(raiser.name) + "）声称" + (game.raise.declared === "pro" ? "支持" : "反对") +
        (game.raise.claim ? " · 「" + esc(game.raise.claim) + "」" : "") + "</div>" +
        '<div class="hand reveal-cards">' + game.raise.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        '<div class="reveal-meta">原页双亮（' + esc(speaker.name) + "）—— " + (sj.honest ? "站得住" : "也是谎言：" + esc(sj.reason)) + "</div>" +
        '<div class="hand reveal-cards">' + sub.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    } else if (rv.mode === "counter-stand") {
      var crR = R.playerById(game, rv.raiserId);
      var crC = R.playerById(game, rv.counterRaiserId);
      var crj = rv.counterJudgment;
      body =
        '<div class="verdict ' + (crj.honest ? "bad" : "good") + '"><i class=ic-swords></i> 应战反加注亮牌 —— ' +
        (crj.honest
          ? esc(crC.name) + " 的反加注页站得住，" + esc(crR.name) + " 应战失败信誉 -2"
          : esc(crC.name) + " 的反加注谎言被抓，信誉 -" + (crj.wildInvolved ? 2 : 1) + "，" + esc(crR.name) + " +2 声望") + "</div>" +
        '<div class="reveal-meta">反加注页（' + esc(crC.name) + "）声称" + (game.counterRaise.declared === "pro" ? "支持" : "反对") +
        (game.counterRaise.claim ? " · 「" + esc(game.counterRaise.claim) + "」" : "") + "</div>" +
        '<div class="hand reveal-cards">' + game.counterRaise.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        '<div class="reveal-meta">加注页双亮（' + esc(crR.name) + "）—— " + (rv.raiseJudgment.honest ? "站得住" : "也是谎言：" + esc(rv.raiseJudgment.reason)) + "</div>" +
        '<div class="hand reveal-cards">' + game.raise.cards.map(function (c) { return cardHtml(c); }).join("") + "</div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    } else if (rv.mode === "counter-concede") {
      var crR2 = R.playerById(game, rv.raiserId);
      var crC2 = R.playerById(game, rv.counterRaiserId);
      body =
        '<div class="verdict warn"><i class=ic-flag></i> ' + esc(crR2.name) + " 面对反加注认怂 —— 信誉 -1，" + esc(crC2.name) + " 不战而胜 +2 声望</div>" +
        '<div class="reveal-meta">两页均未亮出（反加注方牌面保密）。底牌：' + esc(crR2.name) + " 的加注页" +
        (rv.raiseJudgment.honest ? "其实站得住" : "其实是 " + esc(rv.raiseJudgment.reason)) + "</div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    } else { // raise-concede
      var raiser2 = R.playerById(game, rv.raiserId);
      body =
        '<div class="verdict warn"><i class=ic-flag></i> ' + esc(speaker.name) + " 认怂了 —— 信誉 -1，" + esc(raiser2.name) + " 不战而胜 +2 声望</div>" +
        '<div class="reveal-meta">两页均未亮出（加注方牌面保密）。底牌：' + esc(speaker.name) + " 的原页" +
        (sub.judgment.honest ? "其实站得住" : "其实是 " + esc(sub.judgment.reason)) + "</div>" +
        betLinesHtml(rv.betLines) + deltaHtml(rv.deltas);
    }

    var elim = (rv.eliminated || []).map(function (id) {
      return '<div class="elim"><i class=ic-skull></i> ' + esc(R.playerById(game, id).name) + " 信誉归零，出局</div>";
    }).join("");
    var last = aliveCount() <= 1 || game.round >= game.maxRounds;
    // 任务1 · 亮牌高潮序列：逐张翻牌（既有 nth-child stagger）→ 悬停半秒 → 盖章 → 音效。
    // 进入本阶段（key 变化）时登记 pending；插入 DOM 后由 render() 触发计时与音效。
    var fxKey = "rv" + game.round + ":" + rv.mode;
    if (revealFx.key !== fxKey) {
      if (revealFx.timer) { clearTimeout(revealFx.timer); revealFx.timer = null; }
      revealFx.key = fxKey;
      revealFx.pending = true;
      revealFx.applied = false;
    }
    return stageWrap(head + body + elim + ghostPanelHtml() + ghostLinesHtml(rv.ghostLines) +
      '<div class="verdict-stamp">' + esc(stampTextFor(rv)) + "</div>" +
      '<div class="stage-actions"><button class="btn primary" data-act="next-round">' + (last ? "查看最终结算" : "下一轮") + "</button></div>",
      "staged");
  }

  function aliveCount() { return game.players.filter(function (p) { return p.alive; }).length; }

  function renderOverStage() {
    lbEnsureOver(); // 终局：一次性提交（Toy solo / 本机占位）+ 拉榜（房间由服务器结算）
    var rows = game.ranking.map(function (p, i) {
      var medal = i === 0 ? "<i class=ic-trophy></i>" : i === 1 ? "<i class=ic-star></i>" : i === 2 ? "<i class=ic-star></i>" : (i + 1) + ".";
      return "<tr" + (i === 0 ? ' class="champ"' : "") + "><td>" + medal + "</td><td>" + esc(p.name) + (p.alive ? "" : " <i class=ic-skull></i>") + "</td>" +
        "<td>" + Math.max(0, p.credits) + " <i class=ic-heart></i></td><td><i class=ic-star></i> " + p.fame + "</td>" +
        "<td><span class=\"title-chip\">" + esc(R.titleFor(p)) + "</span>" +
        (p.objective ? '<div class="dim obj-line"><i class=ic-target></i> ' + esc(p.objective.text) + (p.objective.done ? " <i class=ic-check></i>" : (p.objective.blank ? "" : " <i class=ic-cross></i>")) + "</div>" : "") + "</td>" +
        "<td class=\"dim\">" + p.stats.played + " 页 · 诚实 " + p.stats.honest + " · 被抓 " + p.stats.liesCaught +
        " · 抓谎 " + p.stats.challengesWon + " · 万能 " + p.stats.wildUsed + " · 押注 " + p.stats.betsWon + "胜" + p.stats.betsLost + "负" +
        (p.stats.ghostWins ? " · 幽灵押中 " + p.stats.ghostWins : "") + "</td></tr>";
    }).join("");
    var winner = R.playerById(game, game.winnerId);
    return stageWrap(
      '<div class="over-banner"><i class=ic-trophy></i> ' + esc(winner.name) + " 获胜" + (game.survivorWin ? "（存活夺冠）" : "（轮数打满，按信誉与声望排名）") + '<span class="seal seal-big">夺冠</span></div>' +
      '<table class="rank-table"><thead><tr><th></th><th>玩家</th><th>信誉</th><th>声望</th><th>称号</th><th>战绩</th></tr></thead><tbody>' + rows + "</tbody></table>" +
      lbPanelHtml() +
      '<div class="stage-actions">' +
      '<button class="btn primary" data-act="download-card">' + ((toyState.checked && toyState.available) ? "📤 分享结果卡片" : "📤 下载结果卡片") + "</button>" +
      '<button class="btn" data-act="rematch">再来一局</button>' +
      '<button class="btn ghost" data-act="back-lobby">返回大厅</button>' +
      "</div>"
    );
  }

  /* ---------- SCAR 式增量渲染 ----------
   * SCAR「状态收敛」的可迁移思想：内容没变就不重算（指纹=freshness），
   * 只重算受影响的分区（依赖感知的最小重算）。稳定区（头/座位/记忆/战报）
   * 按指纹跳过；舞台是交互热区每次重算，接缝交给转场动效（残留=可见接缝）。
   */
  var lastFp = {};
  function patchRegion(sel, html, fp) {
    var el = $(sel);
    if (!el) return;
    if (lastFp[sel] === fp) return;
    lastFp[sel] = fp;
    el.innerHTML = html;
  }

  function headHtml() {
    return '<div class="table-head"><span class="table-title"><img class="logo-sprite" src="assets/mask.png" alt=""> 骗子路演 <small class="dim">v3</small></span>' +
      '<span class="dim">第 ' + game.round + " / " + game.maxRounds + " 轮 · " + (online.active ? "联机版" : "热座版") + "</span>" +
      '<span class="spacer"></span><button class="btn ghost small" data-act="back-lobby">退出</button></div>';
  }

  function render() {
    var app = $("#app");
    if (!game) {
      lastFp = {};
      if (online.active && online.waiting) { renderWaiting(); return; }
      renderLobby();
      return;
    }
    // 冬至长卷「光与色节拍」：按轮循环强调色（CSS 用 body[data-accent] 取色）
    document.body.dataset.accent = String((game.round - 1) % 4);
    // 一次性搭好分区容器（之后只 patch 变化的分区）
    if (!$("#table-wrap")) {
      app.innerHTML =
        '<div class="table-wrap" id="table-wrap">' +
        '<div id="r-head"></div><div class="seats" id="r-seats"></div>' +
        '<div id="r-stage"></div><div id="r-mem"></div><div id="r-log"></div></div>';
    }
    var stage = "";
    if (game.phase === "prop") stage = renderPropStage();
    else if (game.phase === "play") stage = renderPlayStage();
    else if (game.phase === "react") stage = raiseDraft.active ? renderRaiseDraftStage() : renderReactStage();
    else if (game.phase === "defend") stage = counterDraft.active ? renderCounterDraftStage() : renderDefendStage();
    else if (game.phase === "counterdefend") stage = renderCounterDefendStage();
    else if (game.phase === "reveal") stage = renderRevealStage();
    else if (game.phase === "over") stage = renderOverStage();
    // 任务5 · 线上模式：行动者非本人 → 等待舞台（服务器推送即重渲染）
    if (online.active && !onlineActorIsMe() &&
        (game.phase === "play" || game.phase === "react" || game.phase === "defend" || game.phase === "counterdefend")) {
      stage = stageWrap('<div class="thinking">⏳ 等待其他玩家行动……</div>');
    }

    var seatsFp = game.players.map(function (p) {
      // 任务2 · 疑心进座位指纹（防 stale：疑心随档案/出牌页变化）
      var sus = suspectTier(p);
      return p.credits + "," + p.fame + "," + (p.alive ? 1 : 0) + "," + p.hand.length + "," +
        (game.bets[p.id] || "") + "," + (game.speakerId === p.id && game.phase !== "over" ? 1 : 0) + "," + (sus ? sus.q.toFixed(3) : "");
    }).join("|");

    patchRegion("#r-head", headHtml(), "h" + game.round + ":" + game.phase);
    patchRegion("#r-seats", game.players.map(seatHtml).join(""), seatsFp);
    var stEl = $("#r-stage");
    stEl.innerHTML = stage;
    // 阶段切换：把"接缝"做成可见动效（SCAR 残留=可见接缝）
    if (stEl.dataset.phase !== game.phase) {
      stEl.dataset.phase = game.phase;
      stEl.classList.remove("phase-in");
      void stEl.offsetWidth;
      stEl.classList.add("phase-in");
    }
    // 任务1 · 亮牌序列插入后处理：音效 + 盖章计时；reduced-motion 直接终态（setTimeout 分步逻辑必须 matchMedia 分支）
    if (game && game.phase === "reveal" && game.reveal && revealFx.key === "rv" + game.round + ":" + game.reveal.mode) {
      var stagedEl = stEl.querySelector(".stage.staged");
      if (revealFx.pending) {
        revealFx.pending = false;
        var rvMode = game.reveal.mode;
        if (rvMode === "raise-stand" || rvMode === "counter-stand") Sfx.defend();
        else Sfx.flip();
        var reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        if (reduceMotion) {
          revealFx.applied = true;
          if (stagedEl) stagedEl.classList.add("reveal-go");
        } else {
          revealFx.timer = setTimeout(function () {
            revealFx.timer = null;
            if (!game || game.phase !== "reveal") return;
            var el = document.querySelector("#r-stage .stage.staged");
            if (el) { el.classList.add("reveal-go"); revealFx.applied = true; }
          }, 700);
        }
      } else if (revealFx.applied && stagedEl && !stagedEl.classList.contains("reveal-go")) {
        stagedEl.classList.add("reveal-go"); // 同阶段重渲染时恢复终态
      }
    }
    patchRegion("#r-mem", memoryHtml(), "m" + game.roundHistory.length);
    patchRegion("#r-log", logHtml(), "l" + game.log.length);

    maybeCurtain();
    scheduleAI();
  }

  /* ---------- 隐私幕布（热座防偷看） ---------- */

  function maybeCurtain() {
    if (online.active) { hideCurtain(); curtainKey = null; return; } // 线上各玩各的屏，幕布取消
    var key = null, person = null;
    if (game.phase === "play") {
      var speaker = R.currentSpeaker(game);
      if (!speaker.isAI) { key = game.round + ":play:" + speaker.id; person = speaker; }
    } else if (game.phase === "react") {
      var reactor = R.currentReactor(game);
      if (reactor && !reactor.isAI) { key = game.round + ":react:" + game.reactIdx + ":" + reactor.id; person = reactor; }
    } else if (game.phase === "defend") {
      var defender = R.currentDefender(game);
      if (!defender.isAI) { key = game.round + ":defend:" + defender.id; person = defender; }
    } else if (game.phase === "counterdefend") {
      var crResponder = R.currentRaiser(game);
      if (!crResponder.isAI) { key = game.round + ":counterdefend:" + crResponder.id; person = crResponder; }
    }
    if (key && key !== curtainKey) {
      curtainKey = key;
      showCurtain(person);
    } else if (!key) {
      curtainKey = null;
      hideCurtain();
    }
  }

  function showCurtain(person) {
    var el = $("#curtain");
    el.innerHTML =
      '<div class="curtain-box">' +
      '<div class="curtain-boot">▶ PRESS START</div>' +
      '<div class="curtain-emoji"><img class="logo-sprite" src="assets/mask.png" alt=""></div>' +
      '<div class="curtain-title">请把设备交给</div>' +
      '<div class="curtain-name">' + esc(person.name) + "</div>" +
      '<div class="curtain-sub">其他玩家请勿偷看屏幕</div>' +
      (person.objective ? '<div class="curtain-objective"><i class=ic-target></i> 你的秘密任务：' + esc(person.objective.text) + "</div>" : "") +
      '<button class="btn primary big" data-act="curtain-ok">我是 ' + esc(person.name) + "，开始</button>" +
      "</div>";
    el.classList.remove("hidden");
  }

  function hideCurtain() { $("#curtain").classList.add("hidden"); }

  /* ---------- AI 自动行牌 ---------- */

  function scheduleAI() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (online.active) return; // 线上：AI 由服务器驱动
    if (!game) return;
    var expectedPhase = null, delay = 0, act = null;
    if (game.phase === "prop" && allAI()) {
      expectedPhase = "prop"; delay = 1400;
      act = function () { R.beginPlay(game); render(); };
    } else if (game.phase === "play" && R.currentSpeaker(game).isAI) {
      expectedPhase = "play"; delay = 1000 + Math.random() * 600;
      act = function () {
        var decision = R.aiPlayDecision(game);
        R.submitPage(game, decision);
        render();
      };
    } else if (game.phase === "react") {
      var reactor = R.currentReactor(game);
      if (reactor && reactor.isAI) {
        expectedPhase = "react"; delay = 900 + Math.random() * 600;
        act = function () {
          var d = R.aiReactDecision(game);
          if (d.bet) {
            try { R.placeBet(game, reactor.id, d.bet); Sfx.bet(); } catch (e) { /* 信誉不足则跳过 */ }
          }
          if (d.action === "challenge") { Sfx.challenge(); R.reactChallenge(game); }
          else if (d.action === "raise") {
            Sfx.raise();
            var page = R.aiBuildRaisePage(game, reactor);
            R.reactRaise(game, page);
          } else R.reactPass(game);
          render();
        };
      }
    } else if (game.phase === "defend") {
      var defender = R.currentDefender(game);
      if (defender && defender.isAI) {
        expectedPhase = "defend"; delay = 1100 + Math.random() * 600;
        act = function () {
          if (R.aiCounterDecision(game)) {
            Sfx.raise();
            R.counterRaise(game, R.aiBuildRaisePage(game, defender));
          } else {
            Sfx.defend();
            R.resolveDefend(game, R.aiDefendDecision(game));
          }
          render();
        };
      }
    } else if (game.phase === "counterdefend") {
      var crRaiser = R.currentRaiser(game);
      if (crRaiser && crRaiser.isAI) {
        expectedPhase = "counterdefend"; delay = 1100 + Math.random() * 600;
        act = function () {
          Sfx.defend();
          R.resolveCounterDefend(game, R.aiCounterDefendDecision(game));
          render();
        };
      }
    } else if (game.phase === "reveal" && allAI()) {
      expectedPhase = "reveal"; delay = 3200;
      act = function () { R.nextRound(game); render(); };
    }
    if (act) {
      var gameRef = game;
      aiTimer = setTimeout(function () {
        aiTimer = null;
        if (game !== gameRef || gameRef.phase !== expectedPhase) return;
        act();
      }, delay);
    }
  }

  /* ---------- bilibili Toy SDK 桥（仅 Toy 内生效；Pages/本地零开销） ----------
   * 接口对齐官方 toy.d.ts（2026-12-25 版）：window.toy 由 toy-sdk.js 注入（打包期才引入，源码不引）。
   * App 专属能力一律 isSupport 探测 + catch 降级；不支持回退 navigator.share / 下载。 */
  var toyState = { checked: false, available: false };
  function toyCheck(cb) {
    if (toyState.checked) { cb(toyState.available); return; }
    var waited = 0;
    (function poll() {
      if (window.toy) {
        toyState.checked = true; toyState.available = true;
        try { document.body.dataset.toy = "1"; } catch (e) {}
        applyToySafeArea();
        cb(true);
        return;
      }
      waited += 100;
      if (waited >= 3000) { toyState.checked = true; toyState.available = false; cb(false); return; }
      setTimeout(poll, 100);
    })();
  }
  function toySupport(ability) {
    return new Promise(function (resolve) {
      try {
        var p = window.toy && window.toy.isSupport(ability);
        if (p && p.then) p.then(function (v) { resolve(!!v); }, function () { resolve(false); });
        else resolve(false);
      } catch (e) { resolve(false); }
    });
  }
  // 安全区适配（2026-12-14 起新版详情页强制）：读 safeArea 写 CSS 变量
  function applyToySafeArea() {
    try {
      var r = document.documentElement.style;
      var apply = function (sa) {
        if (!sa) return;
        r.setProperty("--toy-safe-top", sa.top + "px");
        r.setProperty("--toy-safe-bottom", sa.bottom + "px");
      };
      var p = window.toy.getContainerState && window.toy.getContainerState();
      if (p && p.then) p.then(function (s) { apply(s && s.safeArea); }, function () {});
      if (window.toy.onContainerChange) {
        try { window.toy.onContainerChange(function (st) { apply(st && st.safeArea); }); } catch (e) {}
      }
    } catch (e) { /* noop */ }
  }

  /* ---------- 结果卡片 PNG ---------- */

  function downloadResultCard() {
    var canvas = document.createElement("canvas");
    canvas.width = 720; canvas.height = 1000;
    var g = canvas.getContext("2d");
    var grad = g.createLinearGradient(0, 0, 0, 1000);
    grad.addColorStop(0, "#1b1230"); grad.addColorStop(1, "#2d1b4e");
    g.fillStyle = grad; g.fillRect(0, 0, 720, 1000);
    g.strokeStyle = "#d4af37"; g.lineWidth = 3; g.strokeRect(24, 24, 672, 952);
    g.fillStyle = "#f5d76e"; g.font = "bold 44px 'Microsoft YaHei', sans-serif"; g.textAlign = "center";
    g.fillText("骗子路演 · 最终战报", 360, 110);
    g.fillStyle = "#cbb8e8"; g.font = "22px 'Microsoft YaHei', sans-serif";
    var d = new Date();
    g.fillText(d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate() + " · " + game.maxRounds + " 轮局 · 初始信誉 " + game.startCredits + " · v3 博弈深化包", 360, 155);
    var y = 230;
    game.ranking.forEach(function (p, i) {
      var medal = i === 0 ? "<i class=ic-trophy></i>" : i === 1 ? "<i class=ic-star></i>" : i === 2 ? "<i class=ic-star></i>" : (i + 1) + ".";
      g.textAlign = "left";
      g.fillStyle = i === 0 ? "#f5d76e" : "#e8dcff";
      g.font = (i === 0 ? "bold " : "") + "30px 'Microsoft YaHei', sans-serif";
      g.fillText(medal + " " + p.name + (p.alive ? "" : " <i class=ic-skull></i>"), 70, y);
      g.textAlign = "right";
      g.fillText("信誉 " + Math.max(0, p.credits) + " · 声望 " + p.fame, 650, y);
      g.textAlign = "left";
      g.fillStyle = "#b9a5d9"; g.font = "22px 'Microsoft YaHei', sans-serif";
      var objNote = p.objective ? (p.objective.blank ? " · <i class=ic-target></i>空白卡" : p.objective.done ? " · <i class=ic-target></i><i class=ic-check></i>" : " · <i class=ic-target></i><i class=ic-cross></i>") : "";
      g.fillText("称号：" + R.titleFor(p) + " · " + p.stats.played + " 页 / 被抓 " + p.stats.liesCaught + " / 抓谎 " + p.stats.challengesWon + " / 押注 " + p.stats.betsWon + "胜" + objNote, 70, y + 34);
      y += 96;
    });
    g.textAlign = "center";
    g.fillStyle = "#8f7bb5"; g.font = "20px 'Microsoft YaHei', sans-serif";
    g.fillText("PPT 竞技场 · 把幻灯片变成声称的媒介", 360, 940);
    // 任务7 · 结果卡片分享：canvas 走 toBlob；navigator.canShare({files}) 成立则 navigator.share，否则维持下载 PNG
    canvas.toBlob(function (blob) {
      if (!blob) return;
      Sfx.fame();
      toyCheck(function (inToy) {
        if (inToy) {
          // Toy 内：分享图本身（原生分享面板）→ 存相册 → 下载，逐级降级
          var dataUrl = canvas.toDataURL("image/png");
          toySupport("sharePicture").then(function (ok) {
            if (ok) {
              try {
                var sp = window.toy.sharePicture({ base64Data: dataUrl });
                if (sp && sp.catch) sp.catch(function () { toySaveOrDownload(blob, dataUrl); });
                return;
              } catch (e) { /* 落到存相册/下载 */ }
            }
            toySaveOrDownload(blob, dataUrl);
          });
          return;
        }
        var file = null;
        try { file = new File([blob], "骗子路演-战报.png", { type: "image/png" }); } catch (e) { file = null; }
        if (file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: "骗子路演 · 最终战报", text: "PPT 竞技场 · 把幻灯片变成声称的媒介" })
            .catch(function () { fallbackDownloadBlob(blob); });
        } else {
          fallbackDownloadBlob(blob);
        }
      });
    }, "image/png");
  }

  function toySaveOrDownload(blob, dataUrl) {
    toySupport("saveImageToAlbum").then(function (ok) {
      if (ok) {
        try {
          var p = window.toy.saveImageToAlbum({ base64Data: dataUrl, hintMsg: "保存结果卡片到相册，回评论区晒一局" });
          if (p && p.catch) p.catch(function () { fallbackDownloadBlob(blob); });
          return;
        } catch (e) { /* 落到下载 */ }
      }
      fallbackDownloadBlob(blob);
    });
  }

  function fallbackDownloadBlob(blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.download = "骗子路演-战报.png";
    a.href = url;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ---------- 排行榜（交接 2026-12-27）：三环境共用一块面板，路由藏在 LB ----------
   * 路由：联机房间（online.active）→ rooms-server 自建榜（服务器终局权威提交）；
   *       否则 window.toy 可用 → B 站 Toy SDK 平台榜（仅 solo 局提交）；
   *       否则 → localStorage「本机最佳」占位。
   * 取数纪律：进 over 拉一次 + 切榜位拉一次；会话级缓存；无轮询（只在 307044 时指数退避重试）。
   * 307044（限流）→ 指数退避 + "Too hot, try again later" toast；限流 ≠ 未上榜（Toy 以 ranked 判据）。
   */
  var LB_LOCAL_KEY = "liars-lb-best";
  var lbCache = {}; // env:board:period -> Promise<result>
  var lbState = {
    game: null, board: 1, env: null, loading: false, result: null, error: "", errorKind: "",
    submitState: "idle", submitMsg: "", reqSeq: 0, toastTimer: null
  };

  function lbIsRateLimited(err) {
    return !!(err && err.type === "http_error" && err.code === 307044);
  }

  // 只对 307044 做指数退避重试（1s/2s/4s + 抖动）；其他错误立即抛出。不用于轮询。
  function lbWithBackoff(fn) {
    return new Promise(function (resolve, reject) {
      var attempt = 0;
      (function run() {
        var p;
        try { p = fn(); } catch (e) { reject(e); return; }
        Promise.resolve(p).then(resolve, function (err) {
          if (!lbIsRateLimited(err) || attempt >= 3) { reject(err); return; }
          lbToast("Too hot, try again later"); // 307044：退避重试 + 提示玩家
          var delay = 1000 * Math.pow(2, attempt) + Math.random() * 1000;
          attempt += 1;
          setTimeout(run, delay);
        });
      })();
    });
  }

  function lbToast(msg) {
    var el = document.getElementById("lb-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "lb-toast";
      el.className = "lb-toast";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add("show");
    if (lbState.toastTimer) clearTimeout(lbState.toastTimer);
    lbState.toastTimer = setTimeout(function () { el.classList.remove("show"); }, 4000);
  }

  function lbEnv(cb) {
    if (online.active) { cb("rooms"); return; }
    toyCheck(function (inToy) { cb(inToy ? "toy" : "local"); });
  }

  /* ----- 本机占位（localStorage 个人最佳；UI 明示「占位」） ----- */

  function lbLocalRead() {
    try {
      var raw = localStorage.getItem(LB_LOCAL_KEY);
      var obj = raw ? JSON.parse(raw) : null;
      return obj && typeof obj === "object" ? obj : {};
    } catch (e) { return {}; }
  }

  function lbLocalSubmit(rows) {
    try {
      var best = lbLocalRead();
      rows.forEach(function (r) {
        var key = String(r.board);
        best[key] = S.bestEntry(best[key], { score: r.score, note: r.note, ts: Date.now() });
      });
      localStorage.setItem(LB_LOCAL_KEY, JSON.stringify(best));
      return true;
    } catch (e) { return false; }
  }

  function lbLocalFetch(board, period) {
    var best = lbLocalRead();
    var e = best[String(board)];
    var list = [];
    if (e && typeof e.score === "number") {
      list.push({ rank: 1, nickname: "我（本机）", avatar: "", score: e.score, note: e.note || "" });
    }
    var my = list.length ? { ranked: true, rank: 1, score: list[0].score, note: list[0].note } : { ranked: false, rank: 0, score: 0, note: "" };
    return Promise.resolve({ env: "local", board: board, period: period, total: list.length, list: list, my: my });
  }

  /* ----- Toy（B 站平台榜）：submitScore ×3 / getRankInfo + getMyRank（旧宿主降级 getRankList） ----- */

  function lbToyRankList(req) {
    if (!window.toy || typeof window.toy.getRankList !== "function") return Promise.reject({ type: "unsupported" });
    return lbWithBackoff(function () { return window.toy.getRankList(req); }).then(function (list) {
      return { list: list || [], total: null };
    });
  }

  function lbToyFetch(board, period) {
    var req = { board: board, period: period, limit: 10, withScoreNote: true };
    var listP = toySupport("getRankInfo").then(function (ok) {
      if (ok && window.toy && typeof window.toy.getRankInfo === "function") {
        return lbWithBackoff(function () { return window.toy.getRankInfo(req); }).then(function (r) {
          return { list: (r && r.list) || [], total: (r && typeof r.total === "number") ? r.total : null };
        }, function (err) {
          if (err && err.type === "unsupported") return lbToyRankList(req);
          throw err;
        });
      }
      return lbToyRankList(req);
    });
    var myP = (window.toy && typeof window.toy.getMyRank === "function")
      ? lbWithBackoff(function () { return window.toy.getMyRank({ board: board, period: period, withScoreNote: true }); }).then(function (m) {
          return { ranked: !!(m && m.ranked), rank: (m && m.rank) || 0, score: (m && m.score) || 0, note: (m && m.scoreNote) || "" };
        }, function (err) {
          if (lbIsRateLimited(err)) lbToast("Too hot, try again later");
          return null;
        })
      : Promise.resolve(null);
    return Promise.all([listP, myP]).then(function (arr) {
      var info = arr[0];
      return {
        env: "toy", board: board, period: period, total: info.total,
        list: (info.list || []).map(function (it, i) {
          return { rank: it.rank || (i + 1), nickname: it.nickname || "玩家", avatar: it.avatar || "", score: it.score, note: it.scoreNote || "" };
        }),
        my: arr[1]
      };
    });
  }

  function lbToySubmit(scores) {
    if (!window.toy || typeof window.toy.submitScore !== "function") return Promise.reject({ type: "unsupported" });
    var chain = Promise.resolve();
    scores.forEach(function (row) {
      chain = chain.then(function () {
        return lbWithBackoff(function () {
          return window.toy.submitScore({ board: row.board, score: row.score, scoreNote: row.note });
        });
      });
    });
    return chain;
  }

  /* ----- rooms-server 自建榜 ----- */

  function lbRoomsFetch(board, period) {
    var url = ROOMS_BASE + "api/leaderboard?board=" + encodeURIComponent(board) + "&period=" + encodeURIComponent(period);
    if (online.active && online.token) url += "&token=" + encodeURIComponent(online.token);
    return fetch(url, { cache: "no-store" }).then(function (r) {
      return r.json().then(function (d) {
        if (!r.ok || !d || d.error) throw new Error((d && d.error) || ("HTTP " + r.status));
        return {
          env: "rooms", board: board, period: period,
          total: typeof d.total === "number" ? d.total : null,
          list: (d.list || []).map(function (it) {
            return { rank: it.rank, nickname: it.nickname || "玩家", avatar: "", score: it.score, note: it.note || "" };
          }),
          my: d.my ? { ranked: !!d.my.ranked, rank: d.my.rank || 0, score: d.my.score || 0, note: d.my.note || "" } : null
        };
      });
    });
  }

  function lbFetch(env, board, period) {
    if (env === "toy") return lbToyFetch(board, period);
    if (env === "rooms") return lbRoomsFetch(board, period);
    return lbLocalFetch(board, period);
  }

  function lbLoad(board) {
    var seq = ++lbState.reqSeq;
    lbState.loading = true;
    lbState.error = "";
    lbState.errorKind = "";
    lbEnv(function (env) {
      if (seq !== lbState.reqSeq) return;
      lbState.env = env;
      var key = env + ":" + board + ":all";
      var p = lbCache[key];
      if (!p) {
        p = lbFetch(env, board, "all");
        lbCache[key] = p;
        p.catch(function () { if (lbCache[key] === p) delete lbCache[key]; });
      }
      p.then(function (res) {
        if (seq !== lbState.reqSeq) return;
        lbState.loading = false;
        lbState.result = res;
        render();
      }, function (err) {
        if (seq !== lbState.reqSeq) return;
        lbState.loading = false;
        lbState.result = null;
        if (lbIsRateLimited(err)) {
          lbState.errorKind = "rate";
          lbState.error = "Too hot, try again later";
          lbToast("Too hot, try again later");
        } else if (err && err.type === "unsupported") {
          lbState.errorKind = "unsupported";
          lbState.error = "当前版本暂不支持排行榜";
        } else {
          lbState.errorKind = "error";
          lbState.error = "排行榜加载失败，请稍后再试";
        }
        render();
      });
    });
  }

  function lbResetForNewGame() {
    lbState.game = game;
    lbState.board = 1;
    lbState.result = null;
    lbState.error = "";
    lbState.errorKind = "";
    lbState.loading = false;
    lbState.submitState = "idle";
    lbState.submitMsg = "";
    lbCache = {};
    lbState.reqSeq += 1;
  }

  // 终局一次性提交：Toy 仅 solo（1 真人 + AI）；本地占位；房间由服务器权威结算（客户端不提交）
  function lbSubmitIfNeeded() {
    var g = game;
    lbState.submitState = "submitting";
    lbState.submitMsg = "";
    lbState.loading = true;
    lbEnv(function (env) {
      if (lbState.game !== g) return;
      lbState.env = env;
      if (env === "toy") {
        var pid = S.soloPlayerId(g);
        if (!pid) {
          lbState.submitState = "skipped";
          lbState.submitMsg = "排行榜仅 solo 模式（1 真人 + AI），本局不提交";
          lbState.loading = false;
          lbLoad(lbState.board);
          return;
        }
        lbToySubmit(S.boardsFor(g, pid)).then(function () {
          if (lbState.game !== g) return;
          lbState.submitState = "done";
          lbState.submitMsg = "已提交 B站排行榜（3 榜）";
          lbCache = {};
          lbState.loading = false;
          lbLoad(lbState.board);
        }, function (err) {
          if (lbState.game !== g) return;
          lbState.submitState = "failed";
          lbState.submitMsg = "成绩提交失败，请稍后重试";
          if (lbIsRateLimited(err)) lbToast("Too hot, try again later");
          lbCache = {};
          lbState.loading = false;
          lbLoad(lbState.board);
        });
      } else if (env === "rooms") {
        lbState.submitState = "done";
        lbState.submitMsg = "本局成绩由房间服务器自动结算";
        lbState.loading = false;
        lbLoad(lbState.board);
      } else {
        var lid = S.localSubjectId(g);
        var okLocal = lbLocalSubmit(lid ? S.boardsFor(g, lid) : []);
        lbState.submitState = okLocal ? "done" : "failed";
        lbState.submitMsg = okLocal ? "已记入本机最佳（占位）" : "本机存储不可用（占位）";
        lbCache = {};
        lbState.loading = false;
        lbLoad(lbState.board);
      }
    });
  }

  function lbEnsureOver() {
    if (lbState.game !== game) {
      lbResetForNewGame();
      lbSubmitIfNeeded();
    } else if (!lbState.result && !lbState.loading && !lbState.error && lbState.submitState !== "submitting") {
      lbLoad(lbState.board);
    }
  }

  function lbShowBoard(board) {
    if (S.ENABLED_BOARDS.indexOf(board) < 0) return;
    if (lbState.board === board && (lbState.result || lbState.loading)) return;
    lbState.board = board;
    lbState.result = null;
    lbState.error = "";
    lbState.errorKind = "";
    lbState.loading = false;
    lbLoad(board);
    render();
  }

  function lbRetry() {
    lbState.result = null;
    lbState.error = "";
    lbState.errorKind = "";
    lbState.loading = false;
    lbLoad(lbState.board);
    render();
  }

  function lbClear() {
    lbEnv(function (env) {
      if (env === "toy") {
        lbState.loading = true;
        lbState.result = null;
        lbState.error = "";
        lbState.errorKind = "";
        render();
        lbWithBackoff(function () { return window.toy.clearScore({ boards: [1, 2, 3] }); }).then(function () {
          lbCache = {};
          lbState.loading = false;
          lbState.submitMsg = "已清除我的 B站榜单成绩";
          lbLoad(lbState.board);
        }, function (err) {
          lbState.loading = false;
          lbState.errorKind = lbIsRateLimited(err) ? "rate" : "error";
          lbState.error = lbIsRateLimited(err) ? "Too hot, try again later" : "清除失败，请稍后再试";
          if (lbIsRateLimited(err)) lbToast("Too hot, try again later");
          render();
        });
      } else if (env === "local") {
        try { localStorage.removeItem(LB_LOCAL_KEY); } catch (e) { /* noop */ }
        lbCache = {};
        lbState.loading = false;
        lbState.result = null;
        lbState.submitMsg = "已清除本机最佳（占位）";
        lbLoad(lbState.board);
      }
    });
  }

  function lbAvatarHtml(it) {
    if (it.avatar) return '<img class="lb-avatar" src="' + esc(it.avatar) + '" alt="" loading="lazy">';
    return '<span class="lb-avatar lb-avatar-ph">' + esc(String(it.nickname || "?").slice(0, 1)) + "</span>";
  }

  function lbPanelHtml() {
    var env = lbState.env;
    var envLabel = env === "toy" ? "B站排行榜" : env === "rooms" ? "房间服务器榜 · 权威结算" : env === "local" ? "本机最佳（占位）" : "排行榜";
    var tabs = S.BOARDS.map(function (b) {
      return '<button class="lb-tab' + (lbState.board === b.board ? " on" : "") + '" data-act="lb-board" data-v="' + b.board + '" title="' + esc(b.desc) + '">' + esc(b.name) + "</button>";
    }).join("");
    var html = '<div class="lb-panel" data-env="' + esc(env || "") + '">' +
      '<div class="lb-head"><span class="lb-title">🏆 排行榜</span><span class="lb-source">' + esc(envLabel) + "</span></div>" +
      '<div class="lb-tabs">' + tabs + "</div>";
    if (lbState.submitState === "submitting") {
      html += '<div class="lb-submit">正在提交本局成绩…</div>';
    } else if (lbState.submitMsg) {
      html += '<div class="lb-submit">' + esc(lbState.submitMsg) + "</div>";
    }
    if (lbState.loading) {
      html += '<div class="lb-loading">加载中…</div>';
    } else if (lbState.error) {
      html += '<div class="lb-error">' + esc(lbState.error) + ' <button class="chip" data-act="lb-retry">重试</button></div>';
    } else if (lbState.result) {
      var r = lbState.result;
      var rows = r.list.slice(0, 10).map(function (it) {
        return '<li class="lb-row"><span class="lb-rank">' + esc(it.rank) + "</span>" + lbAvatarHtml(it) +
          '<span class="lb-name">' + esc(it.nickname) + '</span><span class="lb-score">' + esc(it.score) + "</span>" +
          (it.note ? '<span class="lb-note">' + esc(it.note) + "</span>" : "") + "</li>";
      }).join("");
      html += '<ol class="lb-list">' + (rows || '<li class="lb-empty">还没有人上榜，来当第一个骗子。</li>') + "</ol>";
      var meta = [];
      if (r.total != null) meta.push("参与 " + r.total + " 人");
      if (env === "local") meta.push("本机占位数据，不代表平台榜");
      if (env === "toy") meta.push("仅 solo 模式提交");
      if (meta.length) html += '<div class="lb-meta">' + esc(meta.join(" · ")) + "</div>";
      if (r.my) {
        var my = r.my;
        html += '<div class="lb-my"><span class="lb-my-label">' + (env === "local" ? "本机最佳" : "我的名次") + "</span>" +
          (my.ranked
            ? '<span class="lb-rank">' + esc(my.rank) + '</span><span class="lb-score">' + esc(my.score) + "</span>" + (my.note ? '<span class="lb-note">' + esc(my.note) + "</span>" : "")
            : '<span class="dim">未上榜</span>') + "</div>";
      } else {
        html += '<div class="lb-my"><span class="lb-my-label">我的名次</span><span class="dim">暂不可查</span></div>';
      }
      if (env === "toy") html += '<div class="lb-actions"><button class="chip" data-act="lb-clear">清除我的成绩</button></div>';
      if (env === "local") html += '<div class="lb-actions"><button class="chip" data-act="lb-clear">清除本机记录</button></div>';
    }
    return html + "</div>";
  }

  /* ---------- 事件（委托） ---------- */

  function currentBetKey() {
    if (!game || game.phase !== "react") return null;
    var r = R.currentReactor(game);
    return r ? game.round + ":react:" + game.reactIdx + ":" + r.id : null;
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("[data-act]");
    if (!t) return;
    var act = t.getAttribute("data-act");
    var i = parseInt(t.getAttribute("data-i"), 10);

    if (act !== "seat-name") Sfx.click();

    if (act === "seat-kind") {
      var seat = cfg.seats[i];
      seat.isAI = t.getAttribute("data-v") === "ai";
      if (seat.isAI && !seat.personality) seat.personality = "auditor";
      if (!seat.isAI) seat.personality = null;
      renderLobby();
    } else if (act === "seat-del") {
      if (cfg.seats.length > 2) { cfg.seats.splice(i, 1); renderLobby(); }
    } else if (act === "seat-add") {
      if (cfg.seats.length < 6) { cfg.seats.push({ name: "玩家" + (cfg.seats.length + 1), isAI: true, personality: "auditor" }); renderLobby(); }
    } else if (act === "preset") {
      applyPreset(t.getAttribute("data-v"));
      renderLobby();
    } else if (act === "start") {
      startGame();
    } else if (act === "online-create") {
      var onameEl = $("#online-name");
      online.name = (onameEl && onameEl.value.trim()) || "玩家";
      postJson("api/room/create", { name: online.name, seatCount: 4 }).then(function (r) {
        if (r.error) { lobbyMsg = r.error; renderLobby(); return; }
        enterRoom(r);
      }).catch(function (e) { lobbyMsg = "联机服务不可用：" + e.message; renderLobby(); });
    } else if (act === "online-join") {
      var codeEl = $("#online-code");
      var code = ((codeEl && codeEl.value) || "").trim().toUpperCase();
      var jnameEl = $("#online-name");
      online.name = (jnameEl && jnameEl.value.trim()) || "玩家";
      if (!code) { lobbyMsg = "请填写房间码"; renderLobby(); return; }
      postJson("api/room/join", { code: code, name: online.name }).then(function (r) {
        if (r.error) { lobbyMsg = r.error; renderLobby(); return; }
        enterRoom(r);
      }).catch(function (e) { lobbyMsg = "联机服务不可用：" + e.message; renderLobby(); });
    } else if (act === "online-rejoin") {
      var saved = loadRoomToken();
      if (!saved) { lobbyMsg = "没有可重连的房间"; renderLobby(); return; }
      online.name = saved.name || "玩家";
      enterRoom({ code: saved.code, token: saved.token, playerId: null });
    } else if (act === "online-start") {
      sendAct("start", { maxRounds: cfg.maxRounds, credits: cfg.credits, anteRaise: cfg.anteRaise });
    } else if (act === "online-leave") {
      sendAct("leave").then(function () { leaveOnline(); });
    } else if (act === "curtain-ok") {
      hideCurtain();
    } else if (act === "begin-play") {
      actBeginPlay();
    } else if (act === "declared") {
      sel.declared = t.getAttribute("data-v");
      render();
    } else if (act === "reveal-toggle") {
      revealOn = !revealOn;
      if (!revealOn) revealSelUid = null;
      render();
    } else if (act === "reveal-card") {
      var uid = t.getAttribute("data-uid");
      revealSelUid = revealSelUid === uid ? null : uid;
      render();
    } else if (act === "heal") {
      healOn = !healOn; // checkbox 点击切换
    } else if (act === "submit-page") {
      doSubmitPage();
    } else if (act === "bet") {
      var bk = currentBetKey();
      betSel = t.getAttribute("data-v");
      if (bk !== lastBetKey) { lastBetKey = bk; if (betSel !== "none") Sfx.bet(); }
      render();
    } else if (act === "challenge") {
      doChallenge();
    } else if (act === "pass") {
      doPass();
    } else if (act === "raise-open") {
      doRaiseOpen();
    } else if (act === "raise-declared") {
      raiseDraft.declared = t.getAttribute("data-v");
      render();
    } else if (act === "raise-cancel") {
      raiseDraft = { active: false, cardIds: [], declared: null, claim: "" };
      render();
    } else if (act === "raise-submit") {
      doRaiseSubmit();
    } else if (act === "counter-open") {
      doCounterOpen();
    } else if (act === "counter-declared") {
      counterDraft.declared = t.getAttribute("data-v");
      render();
    } else if (act === "counter-cancel") {
      counterDraft = { active: false, cardIds: [], declared: null, claim: "" };
      render();
    } else if (act === "counter-submit") {
      doCounterSubmit();
    } else if (act === "counter-stand") {
      doCounterStand();
    } else if (act === "counter-concede") {
      doCounterConcede();
    } else if (act === "defend-stand") {
      doDefendStand();
    } else if (act === "defend-concede") {
      doDefendConcede();
    } else if (act === "ghost-bet") {
      if (online.active) { sendAct("ghost-bet", { playerId: t.getAttribute("data-i"), side: t.getAttribute("data-v") }); return; }
      try {
        R.placeGhostBet(game, t.getAttribute("data-i"), t.getAttribute("data-v"));
        Sfx.bet();
        render();
      } catch (e) { showStageTip(e.message); }
    } else if (act === "next-round") {
      if (online.active) { sendAct("next-round"); resetTurnUI(); return; }
      R.nextRound(game);
      resetTurnUI();
      if (game.phase === "prop") Sfx.deal();
      if (game.phase === "over") Sfx.win();
      render();
    } else if (act === "download-card") {
      downloadResultCard();
    } else if (act === "rematch") {
      if (online.active) { sendAct("rematch"); return; }
      startGame();
    } else if (act === "back-lobby") {
      if (online.active) { sendAct("leave").then(function () { leaveOnline(); }); return; }
      game = null; curtainKey = null;
      if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
      if (revealFx.timer) { clearTimeout(revealFx.timer); revealFx.timer = null; }
      revealFx.key = null; revealFx.pending = false; revealFx.applied = false;
      render();
    } else if (act === "lb-board") {
      lbShowBoard(parseInt(t.getAttribute("data-v"), 10));
    } else if (act === "lb-retry") {
      lbRetry();
    } else if (act === "lb-clear") {
      var clearMsg = lbState.env === "toy"
        ? "确认清除我的全部 B站榜单成绩？清除后仍可重新提交。"
        : "确认清除本机最佳记录（占位）？";
      if (window.confirm(clearMsg)) lbClear();
    }
  });

  /* ---------- 任务3 · 键盘快捷键（热座提速）：与点击共用同一组动作函数 ---------- */

  function showStageTip(msg) {
    var tip = $(".tip");
    if (tip) { tip.textContent = "⚠️ " + msg; tip.classList.add("warn"); }
  }

  function computeRevealUid() {
    if (revealOn && sel.cardIds.length) {
      return (revealSelUid && sel.cardIds.indexOf(revealSelUid) >= 0) ? revealSelUid : sel.cardIds[0];
    }
    return null;
  }

  function doSubmitPage() {
    if (online.active) {
      sendAct("submit-page", { cardIds: sel.cardIds, declared: sel.declared, claim: claimDraft, revealUid: computeRevealUid(), heal: healOn });
      resetTurnUI();
      return;
    }
    try {
      R.submitPage(game, { cardIds: sel.cardIds, declared: sel.declared, claim: claimDraft, revealUid: computeRevealUid(), heal: healOn });
      resetTurnUI();
      Sfx.flip();
      render();
    } catch (e) { showStageTip(e.message); }
  }

  function doChallenge() {
    if (online.active) { sendAct("challenge"); resetTurnUI(); return; }
    applyHumanBet(); Sfx.challenge(); R.reactChallenge(game); resetTurnUI(); render();
  }
  function doPass() {
    if (online.active) { sendAct("pass"); resetTurnUI(); return; }
    applyHumanBet(); R.reactPass(game); resetTurnUI(); render();
  }
  function doRaiseOpen() { applyHumanBet(); raiseDraft = { active: true, cardIds: [], declared: null, claim: "" }; render(); }
  function doRaiseSubmit() {
    if (online.active) {
      sendAct("raise", { cardIds: raiseDraft.cardIds, declared: raiseDraft.declared, claim: raiseDraft.claim });
      raiseDraft = { active: false, cardIds: [], declared: null, claim: "" };
      return;
    }
    try {
      R.reactRaise(game, { cardIds: raiseDraft.cardIds, declared: raiseDraft.declared, claim: raiseDraft.claim });
      raiseDraft = { active: false, cardIds: [], declared: null, claim: "" };
      Sfx.raise();
      render();
    } catch (e) { showStageTip(e.message); }
  }
  function doCounterOpen() { counterDraft = { active: true, cardIds: [], declared: null, claim: "" }; render(); }
  function doCounterSubmit() {
    if (online.active) {
      sendAct("counter", { cardIds: counterDraft.cardIds, declared: counterDraft.declared, claim: counterDraft.claim });
      counterDraft = { active: false, cardIds: [], declared: null, claim: "" };
      return;
    }
    try {
      R.counterRaise(game, { cardIds: counterDraft.cardIds, declared: counterDraft.declared, claim: counterDraft.claim });
      counterDraft = { active: false, cardIds: [], declared: null, claim: "" };
      Sfx.raise();
      render();
    } catch (e) { showStageTip(e.message); }
  }
  function doCounterStand() {
    if (online.active) { sendAct("counter-defend", { stand: true }); return; }
    Sfx.defend(); R.resolveCounterDefend(game, true); render();
  }
  function doCounterConcede() {
    if (online.active) { sendAct("counter-defend", { stand: false }); return; }
    R.resolveCounterDefend(game, false); render();
  }
  function doDefendStand() {
    if (online.active) { sendAct("defend", { stand: true }); return; }
    Sfx.defend(); R.resolveDefend(game, true); render();
  }
  function doDefendConcede() {
    if (online.active) { sendAct("defend", { stand: false }); return; }
    R.resolveDefend(game, false); render();
  }
  function actBeginPlay() {
    if (online.active) { sendAct("begin-play"); return; }
    R.beginPlay(game); Sfx.deal(); render();
  }

  function toggleDraftCard(list, uid) {
    var pos = list.indexOf(uid);
    if (pos >= 0) { list.splice(pos, 1); return; }
    if (list.length >= 3) return;
    list.push(uid);
  }

  // 热座键盘：输入框聚焦时忽略；1–5 选牌、Enter 提交、C/R/P/B 反应、S/K 守牌、Esc 取消草稿
  document.addEventListener("keydown", function (ev) {
    if (!game) return;
    var tag = ev.target && ev.target.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    var k = ev.key;

    if (game.phase === "prop") {
      if (k === "Enter") { ev.preventDefault(); actBeginPlay(); }
      return;
    }
    if (game.phase === "play") {
      var speaker = R.currentSpeaker(game);
      if (!speaker || speaker.isAI) return;
      if (k >= "1" && k <= "5") {
        ev.preventDefault();
        var card = speaker.hand[parseInt(k, 10) - 1];
        if (!card) return;
        var pos = sel.cardIds.indexOf(card.uid);
        if (pos >= 0) { sel.cardIds.splice(pos, 1); if (revealSelUid === card.uid) revealSelUid = null; }
        else { if (sel.cardIds.length >= 3) return; sel.cardIds.push(card.uid); }
        Sfx.click();
        render();
      } else if (k === "Enter") {
        ev.preventDefault();
        if (!sel.cardIds.length || !sel.declared) { showStageTip("先选 1–3 张牌并选择声称方向（1–5 选牌）"); return; }
        doSubmitPage();
      }
      return;
    }
    if (game.phase === "react") {
      var reactor = R.currentReactor(game);
      if (!reactor || reactor.isAI) return;
      if (raiseDraft.active) {
        if (k >= "1" && k <= "5") {
          ev.preventDefault();
          var rc = reactor.hand[parseInt(k, 10) - 1];
          if (!rc) return;
          toggleDraftCard(raiseDraft.cardIds, rc.uid);
          Sfx.click();
          render();
        } else if (k === "Enter") { ev.preventDefault(); doRaiseSubmit(); }
        else if (k === "Escape") { ev.preventDefault(); raiseDraft = { active: false, cardIds: [], declared: null, claim: "" }; render(); }
        return;
      }
      if (k === "c" || k === "C") { ev.preventDefault(); doChallenge(); }
      else if (k === "r" || k === "R") { ev.preventDefault(); if (!game.raise) doRaiseOpen(); }
      else if (k === "p" || k === "P") { ev.preventDefault(); doPass(); }
      else if (k === "b" || k === "B") {
        ev.preventDefault();
        var order = ["none", "honest", "lie"];
        var canBet = reactor.credits >= 2;
        var nxt = order[(order.indexOf(betSel) + 1) % order.length];
        while (nxt !== "none" && !canBet) nxt = order[(order.indexOf(nxt) + 1) % order.length];
        betSel = nxt;
        if (betSel !== "none") Sfx.bet();
        render();
      }
      return;
    }
    if (game.phase === "defend") {
      var defender = R.currentDefender(game);
      if (!defender || defender.isAI) return;
      if (counterDraft.active) {
        if (k >= "1" && k <= "5") {
          ev.preventDefault();
          var dc = defender.hand[parseInt(k, 10) - 1];
          if (!dc) return;
          toggleDraftCard(counterDraft.cardIds, dc.uid);
          Sfx.click();
          render();
        } else if (k === "Enter") { ev.preventDefault(); doCounterSubmit(); }
        else if (k === "Escape") { ev.preventDefault(); counterDraft = { active: false, cardIds: [], declared: null, claim: "" }; render(); }
        return;
      }
      if (k === "s" || k === "S") { ev.preventDefault(); doDefendStand(); }
      else if (k === "k" || k === "K") { ev.preventDefault(); doDefendConcede(); }
      else if (k === "r" || k === "R") { ev.preventDefault(); if (!game.counterRaise) doCounterOpen(); }
      return;
    }
    if (game.phase === "counterdefend") {
      var crR = R.currentRaiser(game);
      if (!crR || crR.isAI) return;
      if (k === "s" || k === "S") { ev.preventDefault(); doCounterStand(); }
      else if (k === "k" || k === "K") { ev.preventDefault(); doCounterConcede(); }
      return;
    }
  });

  function applyHumanBet() {
    if (!game || game.phase !== "react" || betSel === "none") return;
    if (online.active) { sendAct("bet", { side: betSel }); return; }
    var reactor = R.currentReactor(game);
    try {
      R.placeBet(game, reactor.id, betSel);
      Sfx.bet();
    } catch (e) { /* 信誉不足等：忽略，按无押处理 */ }
  }

  document.addEventListener("input", function (ev) {
    if (ev.target.id === "claim-input") { claimDraft = ev.target.value; return; }
    if (ev.target.id === "online-name") { online.name = ev.target.value; return; }
    if (ev.target.id === "raise-claim-input") { raiseDraft.claim = ev.target.value; return; }
    if (ev.target.id === "counter-claim-input") { counterDraft.claim = ev.target.value; return; }
    var t = ev.target.closest("[data-act]");
    if (!t) return;
    var act = t.getAttribute("data-act");
    var i = parseInt(t.getAttribute("data-i"), 10);
    if (act === "seat-name") cfg.seats[i].name = t.value;
    else if (act === "seat-pers") cfg.seats[i].personality = t.value;
    else if (act === "opt-rounds") cfg.maxRounds = parseInt(t.value, 10);
    else if (act === "opt-credits") cfg.credits = parseInt(t.value, 10);
  });

  document.addEventListener("change", function (ev) {
    var t = ev.target.closest("[data-act]");
    if (!t) return;
    var act = t.getAttribute("data-act");
    if (act === "seat-pers") cfg.seats[parseInt(t.getAttribute("data-i"), 10)].personality = t.value;
    else if (act === "heal") healOn = t.checked;
    else if (act === "opt-ante") cfg.anteRaise = t.checked;
    else if (act === "reveal-toggle") { revealOn = t.checked; if (!revealOn) revealSelUid = null; render(); }
  });

  // 手牌选择：出牌/加注阶段点击卡片切换选中
  document.addEventListener("click", function (ev) {
    if (!game) return;
    var card = ev.target.closest(".pcard[data-uid]");
    if (!card || card.classList.contains("facedown")) return;
    if (ev.target.closest("[data-act]")) return;
    var uid = card.getAttribute("data-uid");
    if (game.phase === "play") {
      var pos = sel.cardIds.indexOf(uid);
      if (pos >= 0) { sel.cardIds.splice(pos, 1); if (revealSelUid === uid) revealSelUid = null; }
      else { if (sel.cardIds.length >= 3) return; sel.cardIds.push(uid); }
      Sfx.click();
      render();
    } else if (game.phase === "react" && raiseDraft.active) {
      var rpos = raiseDraft.cardIds.indexOf(uid);
      if (rpos >= 0) raiseDraft.cardIds.splice(rpos, 1);
      else { if (raiseDraft.cardIds.length >= 3) return; raiseDraft.cardIds.push(uid); }
      Sfx.click();
      render();
    } else if (game.phase === "defend" && counterDraft.active) {
      var cpos = counterDraft.cardIds.indexOf(uid);
      if (cpos >= 0) counterDraft.cardIds.splice(cpos, 1);
      else { if (counterDraft.cardIds.length >= 3) return; counterDraft.cardIds.push(uid); }
      Sfx.click();
      render();
    }
  });

  // 点击动效：WAAPI 原生弹簧按压（借鉴 Motion One / View Transitions 的手感，零依赖）
  document.addEventListener("pointerdown", function (ev) {
    var b = ev.target.closest(".btn, .chip");
    if (!b || b.disabled || !b.animate) return;
    b.animate(
      [{ transform: "scale(1)" }, { transform: "scale(.94)" }, { transform: "scale(1)" }],
      { duration: 150, easing: "cubic-bezier(.34,1.56,.64,1)" }
    );
  });

  render();
  toyCheck(function () {}); // 启动即探测 Toy 环境（非 Toy 三秒后 no-op）
})();
