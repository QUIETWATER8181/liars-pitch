# Liar's Pitch · 骗子路演

A hot-seat (pass-and-play) bluffing card game for 2–6 players on one device.
Turns your "slides" into claimed evidence: assemble cards, declare a stance,
raise / counter-raise / bet — and let the rules judge whether you lied.

**▶ Play now (no install): <https://QUIETWATER8181.github.io/liars-pitch/>**

Pure static, zero backend, zero dependencies, zero network calls — works offline.

---

## ▶ 在线玩（中文）

热座多人 bluffing 卡牌游戏：每轮亮命题，出牌者从手牌秘密组 1–3 张证据卡并声称
支持/反对命题；其余玩家依次 **质疑 / 加注 / 反加注 / 押注**。说谎被抓扣信誉、归零出局。
纯规则判定、纯本地运行、零后端零依赖。

## 玩法速览 · Rules at a glance

- **出牌**：每轮亮命题，轮流出牌者从手牌（4 命题卡 + 1 万能卡）选 1–3 张，声称支持/反对。可自愿亮一张牌做信号——诚实者与骗子的亮牌习惯都是破绽。
- **反应**：其余玩家依次质疑 / 加注 / 放过，还可押注 1 信誉赌这页诚实或说谎（注单公开）。
- **加注 / 反加注**：任一人可加注；原出牌者应战（两页双亮、各自判定）或认怂。被加注者若有硬牌可反加注，把加注者逼进二选一。每轮限一次。
- **判定**：牌面立场 = 非万能非无关牌的多数派；万能牌向声称方向洗白；平票 = 自相矛盾；空壳页被质疑直接判假。
- **定价**：说谎被抓 -1（含万能翻倍 -2）；质疑失败 -1。无人质疑时说谎页声望 = max(2, 4 − 破绽数)；诚实页 +1。
- **变现与秘密目标**：声望 ≥3 可花 2 声望回 1 信誉；开局每人一张秘密任务，终局完成 +2 声望。
- **胜负**：信誉归零出局；活到最后，或轮数打满后信誉 + 声望最高者夺冠。
- **排行榜（终局）**：三榜 = 夺冠声望（终局声望）/ 骗术大师（骗过 +10、被抓 -5）/ 人间测谎仪（抓谎 +10、手滑 -2）。Toy 端仅 solo 局提交 B 站平台榜；联机房间由服务器按权威终局结算并持久化到 `leaderboard.json`；纯静态端用 localStorage「本机最佳（占位）」。

## 本地运行 · Run locally

```bash
# 任意静态服务器，或直接双击 index.html（纯静态、无构建）
python -m http.server 8080
# 然后打开 http://127.0.0.1:8080/
```

## 测试 · Tests

```bash
node tests/ppt-arena-rules.mjs                      # 规则引擎冒烟，33/33
node tests/ppt-arena-scoreboard.mjs                 # 排行榜计分纯函数，15 项
node tests/lb-server-e2e.mjs                        # 联机自建榜：权威提交/period/重启持久化（无需浏览器）
# 浏览器端到端（需先起无头 Chrome 带 CDP，如 --remote-debugging-port=9223）：
node tests/ppt-arena-browser-smoke.mjs <页面URL> 9223   # 大厅/对局/亮牌/全 AI 观战
node tests/ppt-arena-card-layout.mjs <页面URL> 9223     # 卡片等宽等高回归（多视口）
node tests/rooms-e2e.mjs 9223                            # 联机房间完整一轮/掉线接管
node tests/toy-lb-mock.mjs 9223                          # Toy mock 提交/307044/降级/清除 + 静态端占位
node tests/lb-rooms-ui.mjs 9223                          # 联机终局排行榜面板
```

## 结构 · Layout

| 文件 | 职责 |
|---|---|
| `index.html` | 入口 |
| `rules.js` | 纯逻辑规则引擎：状态机 / 判定 / 发牌 / 押注 / AI 人格与跨轮记忆（rng 可注入，node 可 require） |
| `scoreboard.js` | 排行榜纯逻辑（UMD）：三榜公式 / 自动 note / solo 门控 / 北京时间 period 分桶 / 自建榜排序与历史最高分 |
| `cards.js` | 内容层：8 命题 ×（4 支持 / 3 反驳 / 3 无关）= 80 证据卡 + 万能卡，纯数据可扩展 |
| `app.js` | UI：大厅 / 牌桌 / 幕布 / 亮牌 / 结算、WebAudio 合成音效、结果卡片 PNG |
| `rooms-server.mjs` | 可选联机服务器（node stdlib）：权威对局 + SSE + 自建排行榜持久化 |
| `toy-pack.mjs` | bilibili Toy 打包（注入 SDK 标签、裁剪 UGC 输入/联机块、stored-zip） |
| `styles.css` | 像素 CRT 美术系统（扫描线 / 颗粒 / 暗角 / 棋盘抖动） |
| `assets/` | 像素 sprite：`mask.png` / `cardback.png` |
| `gen_sprites.py` | 程序化生成上述 sprite（Pillow，NEAREST 放大），重跑即再生 |

## 美术方向 · Art

复古像素街机 × CRT（扫描线 / 颗粒 / 暗角 / 棋盘抖动）× 冬至长卷层（朱印 / 诗句眉题 /
按轮光色节拍）。图标为 ASCII 网格生成的 SVG mask，颜色随 `currentColor`。
