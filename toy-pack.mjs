/* 骗子路演 · bilibili Toy 打包脚本（零依赖）
 *
 * 用法：node toy-pack.mjs [--out toy.zip] [--keep-claims] [--keep-online]
 * 产物：zip 根目录含 index.html（平台要求），白名单后缀，入口 ≤1MB。
 * 打包期转换（与源码树的差异仅在此处发生，源码保持 Pages/本地/联机全功能）：
 *   1. index.html 注入官方 Toy SDK 标签 //s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js
 *   2. 裁掉三个自由文本输入（claim/raise-claim/counter-claim）——UGC 红线，--keep-claims 可关
 *   3. 裁掉大厅联机块（Toy 域上无法保证已登记的服务器域名）——--keep-online 可关
 * 自查：入口尺寸/后缀白名单/SDK 标签与 window.toy 共存/转换断言；退出码非 0 = 包不合格。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
function flag(name) { return argv.includes("--" + name); }
function argVal(name, def) {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const OUT = argVal("out", path.join(HERE, "toy.zip"));

const WHITELIST = new Set([".html", ".htm", ".css", ".js", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const ENTRY_LIMIT = 1024 * 1024;
const SDK_TAG = '<script src="//s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js"></script>';

const files = new Map(); // rel path -> Buffer

function readSrc(rel) { return fs.readFileSync(path.join(HERE, rel)); }

// ---- 收集 + 转换 ----
const indexHtml = readSrc("index.html").toString("utf8");
if (!indexHtml.includes("</head>")) fail("index.html 无 </head>，无法注入 SDK 标签");
files.set("index.html", Buffer.from(indexHtml.replace("</head>", "  " + SDK_TAG + "\n</head>"), "utf8"));

let appJs = readSrc("app.js").toString("utf8");
if (!flag("keep-claims")) {
  const re = /<input id="(claim|raise-claim|counter-claim)-input"[^>]*>/g;
  const n = (appJs.match(re) || []).length;
  if (n !== 3) fail(`声称输入裁剪断言失败：期望 3 处，实际 ${n}`);
  appJs = appJs.replace(re, "");
}
if (!flag("keep-online")) {
  const anchor = "onlineBlockHtml() +\n";
  const n = appJs.split(anchor).length - 1;
  if (n !== 1) fail(`联机块裁剪断言失败：期望 1 处，实际 ${n}`);
  appJs = appJs.replace(anchor, "");
}
if (!appJs.includes("window.toy")) fail("app.js 未见 window.toy 引用（Toy 桥缺失）");
files.set("app.js", Buffer.from(appJs, "utf8"));

for (const rel of ["styles.css", "cards.js", "rules.js", "scoreboard.js", "assets/mask.png", "assets/cardback.png"]) {
  files.set(rel, readSrc(rel));
}

// ---- 自查 ----
const entry = files.get("index.html");
if (entry.length > ENTRY_LIMIT) fail(`入口 index.html ${entry.length} 字节 > 1MB`);
for (const rel of files.keys()) {
  const ext = path.extname(rel).toLowerCase();
  if (!WHITELIST.has(ext)) fail(`${rel}: 后缀 ${ext} 不在白名单`);
}
if (!files.get("index.html").toString("utf8").includes(SDK_TAG)) fail("index.html 未含 SDK 标签");

// ---- stored-zip 写出（平台只要求合法 zip，不要求压缩） ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}
function buildZip(entries, dt) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); // stored
    lh.writeUInt16LE(dt.time, 10);
    lh.writeUInt16LE(dt.date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dt.time, 12);
    ch.writeUInt16LE(dt.date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localBuf.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, eocd]);
}

const zip = buildZip([...files.entries()], dosDateTime(new Date()));
fs.writeFileSync(OUT, zip);

console.log("toy.zip 写出:", OUT, zip.length, "字节");
for (const [rel, data] of files) console.log("  ", rel, data.length, "字节");
console.log("自查通过：入口", entry.length, "字节 ≤ 1MB；后缀全白名单；SDK 标签已注入；裁剪断言通过");

function fail(msg) {
  console.error("PACK FAIL:", msg);
  process.exit(1);
}
