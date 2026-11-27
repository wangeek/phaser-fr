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

let doneResolve, report = null;
const pageLogs = [];            // 页面送来的控制台/异常日志
const served = [];              // 本服务实际响应过的请求（含状态码）
const done = new Promise((r) => { doneResolve = r; });

const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript",
  ".js": "text/javascript", ".fr": "text/plain; charset=utf-8" };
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
    const body = await readFile(file);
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
  `--user-data-dir=${profile}`,
  `http://127.0.0.1:${port}/?fr=/${STREAM.replace(/\\/g, "/")}`,
], { stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (b) => { stderr += b.toString(); });
const timer = setTimeout(doneResolve, 60000);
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
  process.exit(1);
}

// 捕获页会把整条流带回来：指定了 FR_STREAM_OUT 就落盘，拿去喂主仓库的
// python tools/fr_lint.py / fr_check.py 做跨实现交叉验证（主仓工具零改动）。
if (report.stream && process.env.FR_STREAM_OUT) {
  writeFileSync(process.env.FR_STREAM_OUT, report.stream);
  console.log(`流已落盘 ${process.env.FR_STREAM_OUT}`);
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
