// session.mjs —— canonical .fr 文本 ↔ 会话结构（JS 侧；手写单源，勿在其他仓改）
//
// 与 codec.mjs 的分工：codec 管**行**（op + 字段），本文件管**会话封装**——
// 会话头、cmnt、frame 定界。两者都对应 Python 侧 tools/fr_session.py 的职责切分
// （结构行不随 cmd.tbl 变，是手写库；行级编解码才由表生成）。
//
// 错误口径与 Python 侧一致：SessionError 带行号（1 起计，会话头是第 1 行）。
//
// v0 范围（与 conformance 相同，明确收窄）：只做 full 档文本；:px 头与 +d 增量
// 能**读**（识别并登记），但增量行不展开——需要展开器的调用方自己判 `delta`。

import { parseLine, renderLine, isDrawOp, crc32, FrCodecError } from "./codec.mjs";

export class SessionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SessionError";
  }
}

const LOGLVL = ["off", "base", "full"];
const PREC = ["full", "px", "q64"];

function _fail(no, msg) {
  throw new SessionError(`第 ${no} 行：${msg}`);
}

/** canonical 文本 → Session。 */
export function parseText(text) {
  if (text.endsWith("\r\n")) text = text.replace(/\r\n/g, "\n");   // CRLF 容忍
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  else _fail(lines.length, "文本必须以单个 LF 结尾");
  if (!lines.length) _fail(1, "空文本");

  // 会话头：frb1 <w> <h> <sha> <loglvl> <seed> [:prec] [+d]
  const head = lines[0].split(" ");
  if (head[0] !== "frb1") _fail(1, "会话头必须以 frb1 开头");
  if (head.length < 6) _fail(1, "会话头至少 6 列：frb1 w h sha loglvl seed");
  const [w, h, sha, loglvl, seed] = head.slice(1, 6);
  if (!/^\d+$/.test(w) || !/^\d+$/.test(h) || !(+w > 0 && +h > 0))
    _fail(1, "几何非法");
  if (!/^[0-9a-f]{64}$/.test(sha)) _fail(1, "sha 必须为 64 位小写十六进制");
  if (!LOGLVL.includes(loglvl)) _fail(1, `loglvl 非法 ${loglvl}`);
  if (!/^\d+$/.test(seed)) _fail(1, "seed 非法");

  let prec = "full", delta = false;
  for (const tok of head.slice(6)) {
    if (tok.startsWith(":")) {
      prec = tok.slice(1);
      if (!PREC.includes(prec)) _fail(1, `精度档非法 ${tok}`);
    } else if (tok === "+d") {
      delta = true;
    } else {
      _fail(1, `会话头多余 token ${tok}`);
    }
  }

  const s = { width: +w, height: +h, sha, loglvl, seed: seed, prec, delta, entries: [] };
  let cur = null;                       // 当前帧的行（null = 帧外）
  let idx = 0;                          // 期望的下一个帧号
  for (let no = 2; no <= lines.length; no++) {
    const line = lines[no - 1];
    if (!line.trim()) _fail(no, "空行禁入 canonical");
    if (line.startsWith("cmnt ")) {
      const body = line.slice(5);
      if (body.includes("\r")) _fail(no, "cmnt 禁含 \\r");
      cur = null;                       // cmnt 行即宣告帧块结束
      s.entries.push({ kind: "cmnt", text: body });
    } else if (line.startsWith("frame ")) {
      const n = line.slice(6);
      if (!/^\d+$/.test(n) || +n !== idx) _fail(no, `帧号必须为 ${idx}（连续）`);
      cur = { kind: "frame", no: idx, rows: [] };
      idx++;
      s.entries.push(cur);
    } else {
      if (cur === null) _fail(no, "帧外只能有 cmnt / frame 行");
      try {
        cur.rows.push(parseLine(line));
      } catch (e) {
        if (e instanceof FrCodecError) _fail(no, e.message);
        throw e;
      }
    }
  }
  return s;
}

/** Session → canonical 文本（parseText 的逆；单 LF 结尾）。 */
export function dumpText(s) {
  const head = ["frb1", s.width, s.height, s.sha, s.loglvl, s.seed];
  if (s.prec && s.prec !== "full") head.push(":" + s.prec);
  if (s.delta) head.push("+d");
  const out = [head.join(" ")];

  // 未物化的增量行原样回写（parseText 把它登记为 {op, fields:{raw}}）
  const rowText = (op, fields) => (fields && typeof fields.raw === "string")
    ? fields.raw : renderLine(op, fields);

  for (const e of s.entries) {
    if (e.kind === "cmnt") { out.push("cmnt " + e.text); continue; }
    out.push("frame " + e.no);
    for (const { op, fields } of e.rows) out.push(rowText(op, fields));
  }
  return out.join("\n") + "\n";
}

// ---- 帧级派生量（与 Python 侧同口径）----------------------------------

/** 一帧里"算进 d_crc 的行"的原文：out 段、非增量编辑动词。
 * （哪些 op 算绘制行由 codec.isDrawOp 按表判定——不在另起一份名单。） */
export function drawRows(frame) {
  return frame.rows.filter(({ op }) => isDrawOp(op))
    .map(({ op, fields }) => renderLine(op, fields));
}

/** 帧的 end 段：{ s_crc, d_crc }（缺则 null）。 */
export function endOf(frame) {
  const out = { s_crc: null, d_crc: null };
  for (const { op, fields } of frame.rows) {
    if (op === "s_crc") out.s_crc = fields.crc;
    else if (op === "d_crc") out.d_crc = fields.crc;
  }
  return out;
}

/** 重算一帧的 d_crc（绘制行 join("\\n") 的 CRC32）。 */
export function recomputeDCrc(frame) {
  return crc32(drawRows(frame).join("\n"));
}
