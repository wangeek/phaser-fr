// test/run.mjs —— phaser-fr 的浏览器侧测试驱动（零 npm 依赖）
//
// 用无头 Chromium 系浏览器打开测试页，页面把结果 POST 回来，这里打印并以
// 退出码表达结论（0 全过 / 1 有失败 / 2 环境 or 用法错误）。
//
// 用法：node test/run.mjs [页面=replay.html] [流文件=test/golden/l0_session.fr]
//
// 环境（都有缺省）：
//   FR_BROWSER  浏览器可执行文件（缺省找 Edge/Chrome 常见安装位）
//   FR_PHASER   phaser.min.js 路径（缺省落系统临时目录，首次从官方 CDN 取）
//
// 为什么不装 puppeteer/playwright：本仓 v0 的承诺是"clone 下来零依赖可验"，
// 而这里的全部需求只是"开个页面、收一份 JSON"。

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = process.argv[2] || "replay.html";
const STREAM = process.argv[3] || "test/golden/l0_session.fr";
const EXTRA = process.env.FR_QUERY ? "&" + process.env.FR_QUERY : "";   // 透传给页面的查询串
const OUT_STREAM = process.env.FR_STREAM_OUT || "";   // 页面带回整条流时落盘到这

const BROWSER = [
  process.env.FR_BROWSER,
  String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
  String.raw`C:\Program Files\Microsoft\Edge\Application\msedge.exe`,
  String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].filter(Boolean).find((p) => existsSync(p));
if (!BROWSER) {
  console.error("找不到浏览器：设 FR_BROWSER=<Chromium 系浏览器>");
  process.exit(2);
}

const PHASER_VERSION = "4.2.1";
const PHASER_FILE = process.env.FR_PHASER
  || path.join(tmpdir(), "fr_phaser_probe", "phaser.min.js");
if (!existsSync(PHASER_FILE)) {
  mkdirSync(path.dirname(PHASER_FILE), { recursive: true });
  const url = `https://cdn.jsdelivr.net/npm/phaser@${PHASER_VERSION}/dist/phaser.min.js`;
  process.stderr.write(`取 Phaser ${PHASER_VERSION}（只此一次）…\n`);
  const res = await fetch(url);
  if (!res.ok) { console.error("下载 Phaser 失败 HTTP " + res.status); process.exit(2); }
  writeFileSync(PHASER_FILE, Buffer.from(await res.arrayBuffer()));
}

// 冒烟靶子（test/smoke/*）是官方示例游戏的原样拷贝，它们的资产不在本仓。
// /assets/* 本地没有时从官方 CDN 取一次并缓存——与 Phaser 本体同一套"首次联网、
// 之后离线"的口径。npm test 的四个验收页用不到它（资产都是页内合成）。
const ASSET_CDN = process.env.FR_ASSET_CDN ?? "https://cdn.phaserfiles.com/v410/";
const CDN_CACHE = path.join(tmpdir(), "fr_phaser_probe", "cdn");

async function cdnAsset(pathname) {
  const rel = decodeURIComponent(pathname.slice(1));
  const root = path.resolve(CDN_CACHE);
  const cached = path.resolve(root, rel);
  if (!cached.startsWith(root + path.sep)) throw Object.assign(new Error("路径越界"), { code: "ENOENT" });
  try { return await readFile(cached); } catch { /* 未缓存 */ }
  const res = await fetch(ASSET_CDN + rel);
  if (!res.ok) throw Object.assign(new Error("CDN " + res.status + " " + rel), { code: "ENOENT" });
  const body = Buffer.from(await res.arrayBuffer());
  mkdirSync(path.dirname(cached), { recursive: true });
  writeFileSync(cached, body);
  return body;
}

let doneResolve, report = null;
const pageLogs = [];            // 页面送来的控制台/异常日志
const served = [];              // 本服务实际响应过的请求（含状态码）
const done = new Promise((r) => { doneResolve = r; });

const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript",
  ".js": "text/javascript", ".fr": "text/plain; charset=utf-8",
  ".json": "application/json", ".ttf": "font/ttf", ".frag": "text/plain",
  ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".mp3": "audio/mpeg" };
const server = createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  try {
    if (req.method === "POST" && u.pathname === "/report") {
      let b = ""; for await (const c of req) b += c;
      report = JSON.parse(b); res.writeHead(204).end(); return;
    }
    if (req.method === "POST" && u.pathname === "/log") {
      // 页面把控制台错误/未捕获异常送过来：没回报时靠它定位，不靠猜
      let b = ""; for await (const c of req) b += c;
      pageLogs.push(b); res.writeHead(204).end(); return;
    }
    if (req.method === "POST" && u.pathname === "/done") {
      res.writeHead(204).end(); doneResolve(); return;
    }
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    // 只服务仓库内白名单路径（/ /src/* /test/* /phaser.min.js），防目录穿越
    const rel = u.pathname === "/" ? "test/" + PAGE : decodeURIComponent(u.pathname.slice(1));
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || rel.includes("..")) {
      res.writeHead(403).end(); return;
    }
    if (rel === "phaser.min.js") {
      const body = await readFile(PHASER_FILE);
      served.push(`${u.pathname} → 200`);
      res.writeHead(200, { "content-type": TYPES[".js"] });
      res.end(body); return;
    }
    const ext = path.extname(file);
    let body;
    try { body = await readFile(file); }
    catch (e) {
      if (e.code !== "ENOENT" || !u.pathname.startsWith("/assets/")) throw e;
      body = await cdnAsset(u.pathname);
    }
    served.push(`${u.pathname} → 200`);
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream" });
    res.end(body);
  } catch (e) {
    served.push(`${u.pathname} → ${e.code === "ENOENT" ? 404 : 500}`);
    res.writeHead(e.code === "ENOENT" ? 404 : 500).end(String(e));
  }
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const profile = mkdtempSync(path.join(tmpdir(), "phaser-fr-test-"));
const child = spawn(BROWSER, [
  "--headless=new", "--no-first-run", "--no-default-browser-check",
  "--disable-extensions", "--disable-background-networking", "--mute-audio",
  // 无头下 AudioContext 一出生就是 suspended，WebAudio 的 decodeAudioData 可能永不回调，
  // 真游戏的 Preloader 会卡在 LOADING（Snowmen Attack 实测）。这条让音频上下文无需
  // 手势就能启动——是驱动器的环境设置，不是改游戏。
  "--autoplay-policy=no-user-gesture-required",
  `--user-data-dir=${profile}`,
  `http://127.0.0.1:${port}/?fr=/${STREAM.replace(/\\/g, "/")}${EXTRA}`,
], { stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (b) => { stderr += b.toString(); });
const timer = setTimeout(doneResolve, 180000);
await done;
clearTimeout(timer);
child.kill();
server.close();

if (!report) {
  console.error("测试页没有回报。");
  console.error("— 页面日志 —\n" + (pageLogs.join("\n") || "（无）"));
  console.error("— 服务端响应过的请求 —\n  " + (served.join("\n  ") || "（无）"));
  console.error("— 浏览器 stderr 尾 —\n" + stderr.slice(-300));
  process.exit(2);
}
if (report.error) {
  console.error("页面内异常：\n" + report.error);
  if (report.diag) console.error("现场：\n" + JSON.stringify(report.diag, null, 1));
  // 出错时把页面控制台也带上：Phaser 的加载失败走 console.error，没它只能猜
  if (pageLogs.length) console.error("— 页面日志 —\n" + pageLogs.join("\n"));
  process.exit(1);
}

// 捕获页会把整条流带回来：指定了 FR_STREAM_OUT 就落盘，拿去喂主仓库的
// python tools/fr_lint.py / fr_check.py 做跨实现交叉验证（主仓工具零改动）。
if (report.stream && OUT_STREAM) {
  writeFileSync(OUT_STREAM, report.stream);
  console.log(`流已落盘 ${OUT_STREAM}`);
}

// 冒烟页：量出来的东西按类打印（这是测量报告，不是通过/失败）
if (report.smoke) {
  const s = report.smoke;
  const obj = (o) => JSON.stringify(o);
  console.log(`SMOKE ${s.game}  Phaser ${s.phaser}  ${s.renderer}  ${s.frames} 帧  场景 ${s.scenes.join(" → ")}`);
  console.log(`  出行合计        ${obj(s.rowsByOp)}`);
  console.log(`  渲染对象合计    ${obj(s.renderedTotal)}`);
  console.log(`  登记对象合计    ${obj(s.missedByType)}`);
  console.log(`  unsupported     ${obj(s.unsupportedCounts)}`);
  console.log(`  静默丢候选      ${s.silentMiss.length ? s.silentMiss.map((m) => `${m.type}(渲染 ${m.rendered}/出行 ${m.rows}/登记对象 ${m.missedObjects})`).join(", ") : "无"}`);
  console.log(`  带描边/阴影文字 ${s.textDecorated} 个（样式原始字段 ${obj(s.textStyleRaw)}；样本 ${obj(s.textSample)}）`);
  console.log(`  帧[1]样本       ${obj(s.frameSample2)}`);
  console.log(`  atlas 帧样本    ${obj(s.frameSample)}`);
  console.log(`  节点调用        ${obj(s.nodeCalls)}`);
  console.log(`  自洽            d_crc 重算 ${s.crcOk ? "OK" : "FAIL"} / dumpText 逐字节 ${s.roundTrip ? "OK" : "FAIL"} / 流指纹 ${s.hash}`);
  console.log(`  随机数          到达玩场景前 ${s.rndAtStart} 次 / 合计 ${s.rndTotal} 次（逐帧 ${JSON.stringify(s.rndPerFrame.slice(0, 12))}…）`);
  if (s.perFrame && s.perFrame[0] && s.perFrame[0].dbg) {
    console.log(`  逐帧诊断        ${JSON.stringify(s.perFrame.filter((f) => f.dbg).slice(28, 40).map((f) => [f.k, f.dbg.el, f.dbg.steps, f.dbg.wd, f.dbg.loopD, f.dbg.raw, f.dbg.x]))}`);
  }
  if (s.expect) {
    const e = s.expect;
    console.log(`${e.ok ? "OK  " : "FAIL"} 独立期望        前 ${e.frames} 帧（失配 ${e.bad}）资产行 ${e.assetsOk ? "OK" : "FAIL"}`
      + (e.assetsDiff ? `\n       资产 第 ${e.assetsDiff.i} 行：应 ${e.assetsDiff.want}\n                     得 ${e.assetsDiff.got}` : "")
      + (e.firstDiff ? `\n       帧 ${e.badFrame} 第 ${e.firstDiff.i} 行：应 ${e.firstDiff.want}\n                          得 ${e.firstDiff.got}` : ""));
  } else {
    console.log("---- 独立期望    （该靶子未写期望，只测量）");
  }
  console.log(`  首 3 帧首 6 行  ${obj(s.head)}`);
  // 冒烟是测量报告，但两条硬不变量决定退出码：不许静默丢；写了期望的必须对上
  const bad = s.silentMiss.length || (s.expect && !s.expect.ok) || !s.crcOk || !s.roundTrip;
  process.exit(bad ? 1 : 0);
}

// 语义验收页：每条用例一行（名 + 期望 + 结果）
if (report.results) {
  for (const r of report.results) {
    console.log(`${r.ok ? "OK  " : "FAIL"} ${r.name}  —  ${r.note || ""}`
      + (r.actual ? `\n       实际：${r.actual}` : "")
      + (r.error ? `\n       异常：${r.error}` : ""));
  }
  // 捕获页附带：产出的流（落盘给主仓工具交叉验证）、校准事实、节点调用计数
  if (report.streamHash !== undefined) console.log(`流指纹 ${report.streamHash}（${report.stream.split("\n").length - 1} 行）`);
  if (report.nodeCalls) console.log(`节点调用 ${JSON.stringify(report.nodeCalls)}`);
  if (report.replay) console.log(`回放像素CRC ${JSON.stringify(report.replay)}`);
  if (report.facts) console.log(`校准事实 ${JSON.stringify(report.facts)}`);
  console.log(`SEMANTICS ${report.verdict}  ${report.results.length} 条（失败 ${report.bad}）`);
  process.exit(report.verdict === "PASS" ? 0 : 1);
}

// 通用探针页：原样打印 JSON（带缩进），不假设字段
if (!report.frames && !report.results && !report.verdict) {
  console.log(JSON.stringify(report, null, 1));
  process.exit(0);
}

const f = report.frames || [];
for (const r of f) {
  const tag = r.ok ? "OK  " : "FAIL";
  console.log(`${tag} 帧 ${r.no}  执行 ${r.executed} 行 / 应画 ${r.expected} 行`
    + `  d_crc ${r.d_crc}（重算 ${r.recalc}）`
    + (r.firstDiff ? `\n       首个差异 第 ${r.firstDiff.i} 行\n         应 ${r.firstDiff.want}\n         得 ${r.firstDiff.got}` : ""));
}
if (report.geo) {
  console.log(`${report.geo.ok ? "OK  " : "FAIL"} 锚点语义  屏幕矩形 `
    + `${report.geo.x},${report.geo.y} ${report.geo.w}x${report.geo.h}（期望 8,19 8x4）`
    + (report.geo.kinds ? `  层内对象类型：${report.geo.kinds.join(",") || "（空）"}` : "")
    + (report.geo.dbg ? `\n     解析出的行：${report.geo.dbg.rows.join(" | ")}` : "")
    + (report.geo.executed ? `\n     实际执行：${report.geo.executed.join(" | ") || "（空）"}` : "")
    + (report.geo.unsupported && report.geo.unsupported.length
      ? `\n     未支持：${report.geo.unsupported.join(",")}` : ""));
}
console.log(report.unexpected.length
  ? `FAIL 回放器漏了 op：${report.unexpected.join(", ")}`
  : "OK   回放器无漏掉的 op");
for (const g of report.knownGaps || []) {
  console.log(`GAP  已知缺口：${g}（流用到了它，判 FAIL；见 replay.mjs 该分支注释）`);
}
console.log(`REPLAY ${report.verdict}  ${f.length} 帧`);
process.exit(report.verdict === "PASS" ? 0 : 1);
