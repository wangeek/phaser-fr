// capture.mjs —— Phaser → FR 流：在渲染管线里把"这一帧画了什么"记成行
//
// 这是 phaser-fr 存在的理由（回放只是验收手段）。挂点不是猜的，是探针实测的
// 结论（主仓 docs/plans/2026-11-27-multi-frontend-phaser.md「捕获挂点」一节，
// 探针在主仓 docs/probes/phaser/capture-hooks.html）：
//
//   Phaser 4 = 渲染节点图（renderer.renderNodes._nodes），节点**按类型共享实例**。
//   ─ 游戏对象层：每种对象的 renderWebGLStep(renderer, go, …) 每帧恰一次、
//     顺序 = 显示列表、第 2 个参数就是对象 → **身份**从这里来。
//   ─ 节点层：SubmitterQuad.run(…, go, …) **返回后**读参数里的变换节点才有
//     当前对象的几何（节点共享实例，早读一格就整体错位、且流照样合法）。
//   ─ 形状类（rect/…）在节点层**没有对象参数** → 靠对象层先记下"现在是谁"
//    （上下文），节点层取用。
//
// 坐标：节点层读到的是**相机变换之后的屏幕坐标**，正是 FR 要的绝对坐标
//（D4 树不进协议、D11 相机内核端结算——到协议层时相机已经结完）。
//
// v0 覆盖（每条都由 test/capture.html 与独立期望值对账）：
//   clear   游戏底色（game.config.backgroundColor），每帧第一行
//   draw    Image / Sprite：整帧纹理、无旋转；缩放与锚点按屏幕几何反推
//   print   Text：字体尺寸 = style.fontSize × resolution，颜色 = style.color
//   rect    Rectangle：填充走 FillRect 节点（quad）、描边走 StrokePath 节点
//           （变换矩阵 + 对象宽高）；两者都有 = 两行，画家序
// 不覆盖的**不静默丢**：Graphics 的 fill/stroke 路径、旋转对象、atlas 切片、
// 文字带 tint 等都进 unsupported（带原因），验收据此判 FAIL。
//
// 确定性：本文件只管"一帧里画了什么"；帧步长与帧边界由驱动器用已验证的
// 虚拟时钟配方控制，见 stepper.mjs。s_crc 固定记 0（浏览器侧没有 Lua 堆——
// 如实说明，不是假装算过）；d_crc 是真算的。

import { renderLine, crc32, isDrawOp, TBL_SHA256 } from "./codec.mjs";
import { dumpText } from "./session.mjs";

/** 节点层要包的"绘制提交"节点（存在才包）。SubmitterQuad / FillRect / StrokePath
 *  出行；其余只为登记"画了但 v0 不支持"——不包就会静默丢行。
 *  （FillCamera 实测只在相机设了底色时才 run；透明底色下不调。） */
const DRAW_NODES = ["SubmitterQuad", "FillRect", "StrokePath", "FillPath",
  "FillTri", "DrawLine", "FillCamera"];

/** 只做聚合、自己不出行的对象类型：它们的 renderWebGLStep 只是把子对象送去渲染，
 *  行由子对象出。帧末对账（endFrame）时跳过。 */
const AGGREGATES = new Set(["Container", "Layer"]);

/** 规格 §7.1：两列正交残差超过它即判为剪切（float32 复合变换噪声量级 [待实测]）。 */
const SHEAR_EPS = 1e-5;
/** 规格 §7.1：|rot| 小于它必须写 0（否则 :px 档 rot=0 的尾部省略永不命中）。 */
const ROT_EPS = 1e-6;

export class Capture {
  /**
   * @param game     Phaser.Game
   * @param session  {width, height, sha, loglvl, seed} 会话头字段（都可省）
   */
  constructor(game, session = {}) {
    this.game = game;
    this.session = {
      width: session.width || game.config.width,
      height: session.height || game.config.height,
      sha: session.sha || TBL_SHA256,
      loglvl: session.loglvl || "base",
      seed: session.seed === undefined ? 0 : session.seed,
      prec: "full", delta: false, entries: [],
    };
    this.assets = new Map();      // 纹理/字体键 → 流内资产号（同一来源复用同号）
    this.assetRows = [];          // 资产行 {op, fields}（toText 时并进首帧）
    this.frames = [];             // [{kind:"frame", no, rows:[{op, fields}]}]
    this.rows = [];               // 当前帧的 {op, fields}
    this.frameNo = -1;            // < 0 = 未在录
    this.unsupported = new Set();
    this.unsupportedCounts = {};   // 原因 → 累计次数（Set 去重后看不出每帧丢了几笔）
    this.missedObjects = new Set();   // 本帧至少丢过一笔的对象（按对象计，不被多笔绘制放大）
    this._rendered = new Set();    // 本帧走过 renderWebGLStep 的对象（帧末对账用）
    this._accounted = new Set();   // 本帧出过行的对象
    this._erred = new Set();       // 本帧已发的 err 载荷（每类去重一行）
    this.nodeCalls = {};          // 节点名 → 调用次数（诊断）
    this._inStroke = 0;           // >0 = 正在 StrokePath.run 内部（其 DrawLine 子调用归它）
    this._installed = false;
    this._assetsEmitted = false;
    this._bg = null;
  }

  /** 装钩子。须在渲染节点建好之后、首帧渲染之前调（与探针同样的时机）。 */
  install() {
    if (this._installed) return;
    this._installed = true;
    this._bg = bgColorOf(this.game);     // 解析不了就在这里炸，不出错行
    Capture._active = this;
    this._wrapGameObjects();
    this._wrapNodes();
  }

  /** 卸钩子（同一页面要再跑第二个实例时用）。 */
  uninstall() {
    Capture._active = null;
    this._installed = false;
  }

  // ---- 游戏对象层：设"当前对象"上下文 ----

  /** 包显示列表上每种对象原型链里定义 renderWebGLStep 的那一层。幂等；
   *  每帧开头再扫一遍，把运行期新加入的对象类型也包上。 */
  _wrapGameObjects() {
    const wrapProto = (o) => {
      let p = Object.getPrototypeOf(o);
      while (p && p !== Object.prototype) {
        if (Object.prototype.hasOwnProperty.call(p, "renderWebGLStep")) {
          if (!Capture._wrapped.has(p)) {
            Capture._wrapped.add(p);
            const orig = p.renderWebGLStep;
            p.renderWebGLStep = function (...args) {
              const c = Capture._active;
              if (c && c.frameNo >= 0) c._rendered.add(this);   // 对象层记账：它渲染过了
              const prev = Capture._cur;
              Capture._cur = this;
              try { return orig.apply(this, args); }
              finally { Capture._cur = prev; }
            };
          }
          return;                    // 只包定义它的那一层原型
        }
        p = Object.getPrototypeOf(p);
      }
    };
    const walk = (o) => {             // 递归进容器：子对象也在这张显示列表上
      wrapProto(o);
      if (Array.isArray(o.list)) o.list.forEach(walk);
    };
    for (const sc of this.game.scene.getScenes(true)) {
      (sc.children.list || []).forEach(walk);
    }
  }

  // ---- 节点层：run 返回后读几何，产行 ----

  _wrapNodes() {
    const nodes = this.game.renderer.renderNodes
      && this.game.renderer.renderNodes._nodes;
    if (!nodes) throw new Error("渲染节点图不存在（需要 WebGL 渲染器）");
    for (const name of DRAW_NODES) {
      const inst = nodes[name];
      if (!inst || typeof inst.run !== "function") continue;
      const p = Object.getPrototypeOf(inst);
      if (Capture._wrappedNodes.has(p)) continue;
      Capture._wrappedNodes.add(p);
      const orig = p.run;
      // 走静态 _active 派发：原型是 Phaser 类共享的，同一页面先后跑两个
      // 实例时不能把钩子绑死在第一个上。
      p.run = function (...args) {
        const c = Capture._active;
        // StrokePath 内部会同步调 DrawLine 画每条边（实测：矩形 = 4 次）；
        // 这些子调用归 StrokePath 统一出（或统一登记），不各自计一行。
        if (c && name === "StrokePath") c._inStroke++;
        let r;
        try { r = orig.apply(this, args); }
        finally { if (c && name === "StrokePath") c._inStroke--; }
        if (c) c._onNode(name, args);   // 返回后：此刻变换节点才是当前对象的
        return r;
      };
    }
  }

  _onNode(name, args) {
    if (this.frameNo < 0) return;                    // 还没开始录
    this.nodeCalls[name] = (this.nodeCalls[name] || 0) + 1;
    if (name === "DrawLine" && this._inStroke) return;   // StrokePath 的子调用
    const go = args.find((a) => a && typeof a === "object"
      && typeof a.type === "string") || Capture._cur;
    if (!go) { this._miss(name + ":无对象身份"); return; }
    try {
      if (name === "StrokePath") {
        if (go.type !== "Rectangle") throw new Error("形状未支持");
        if (!go.isStroked) throw new Error("StrokePath 但对象未描边");
        this._rowRectStroke(go, args);
        return;
      }
      if (name !== "SubmitterQuad" && name !== "FillRect") {
        throw new Error("节点 " + name + " 未支持");
      }
      // 几何：取参数里带 quad 的那个节点（run 返回后读才对）
      const withQuad = args.filter((a) => a && a.quad);
      const quad = withQuad.length ? withQuad[withQuad.length - 1].quad : null;
      if (!quad) throw new Error("无几何");
      // 实测角序：左上 → 左下 → 右下 → 右上
      const LT = [quad[0], quad[1]], RB = [quad[4], quad[5]];
      if (name === "SubmitterQuad") {
        if (go.type === "Text") this._rowText(go, LT, RB);
        else this._rowImage(go, quad);           // 图像可能带旋转：从四角分解
      } else {
        this._rowRectFill(go, LT, RB);
      }
    } catch (e) {
      this._miss(go.type + ":" + (e && e.message || e), go);
    }
  }

  /** 登记一笔"画了但没出行"：去重集合（报告用）+ 计数（每帧丢了几笔）+ 涉及对象
 *  （一个 Graphics/Grid 对象一笔绘制可能是几十次节点调用，按对象计才不被放大）。
 *  同时**把 err 写进流**（规格 §7.1 / §5.2 纪律）：缺口只留在进程内集合里，
 *  流本身就看不出这一笔丢了——判据也就无从发现。每帧每类去重一行（err 属 log
 *  段、不进 d_crc，不影响既有判据与 golden）。 */
  _miss(reason, go) {
    this.unsupported.add(reason);
    this.unsupportedCounts[reason] = (this.unsupportedCounts[reason] || 0) + 1;
    if (go) this.missedObjects.add(go);
    const what = "draw:unsupported " + reason;
    if (!this._erred.has(what)) {
      this._erred.add(what);
      this.rows.push({ op: "err", fields: { what } });
    }
  }

  /** 产行。行对象带 type（来源对象类型，仅诊断用；renderLine / dumpText 不读它）。 */
  _push(op, fields, go) {
    this.rows.push({ op, fields, type: go.type });
    this._accounted.add(go);
  }

  /** 带纹理对象 → draw 行。锚点语义：FR 的 (x,y) 是图上 (ox,oy) 落的点；
   *  Phaser 的 (x,y) 恰好也是这个点（原点即锚点）。
   *
   *  帧的几何字段是 Phaser 4 源码口径（Frame.setSize / setTrim，勿凭记忆）：
   *  `cutX/cutY/cutWidth/cutHeight` = 源图里的矩形（真正画的那块）；`x/y` = trim
   *  偏移；`width/height` = **裁后**尺寸（== cut）；未裁的逻辑尺寸只在
   *  `data.sourceSize`。原点按未裁尺寸算，ox/oy 相对**切片**左上角计（LÖVE 同义）：
   *  原点 × 未裁尺寸 − trim 偏移。整帧（== 源图）→ quad 0；否则发 quad 资产
   *  （LÖVE newQuad(x,y,w,h,sw,sh)，sw/sh = 源图尺寸）。
   *
   *  几何只从 **quad 四角**分解（规格 §5.1 的 a,b,c,d,τ 由四角反推）：quad 是最终屏幕
   *  几何，语义恒定。**不要**优先取参数里的变换节点 matrix——容器子图那笔的参数里
   *  那个 matrix 是**父容器的局部矩阵**（实测：用它算出的 x 比屏幕位置多出容器偏移
   *  32,21），而顶层对象又没有 matrix，`SubmitterQuad` 参数形状随对象而变。
   *  代价：quad 是 Float32Array 且四角是乘完尺寸后才舍入的，旋转对象的 sx/sy 在
   *  %.6f 第 6 位带 ~1e-6 噪声（4×2 的图读作 4.000004 → sx=1.000001）。如实记录，
   *  不抹平。 */
  _rowImage(go, quad) {
    const { tex, quad: qid, fr } = this._textureOf(go);
    const un = (fr.data && fr.data.sourceSize) ? fr.data.sourceSize : { w: fr.width, h: fr.height };
    const ox = (go.originX ?? 0) * un.w - fr.x, oy = (go.originY ?? 0) * un.h - fr.y;
    const qw = fr.cutWidth, qh = fr.cutHeight;
    // 四角（实测角序）：LT(0,1) → LB(2,3) → RB(4,5) → RT(6,7)
    const L = [quad[0], quad[1]], B = [quad[2], quad[3]], R = [quad[4], quad[5]];
    const a = (R[0] - B[0]) / qw, b = (R[1] - B[1]) / qw;
    const c = (B[0] - L[0]) / qh, d = (B[1] - L[1]) / qh;
    const n0 = Math.hypot(a, b), n1 = Math.hypot(c, d);
    const det = a * d - b * c;
    if (!(n0 > 1e-9) || !(n1 > 1e-9) || !(Math.abs(det) > 1e-12)) {
      throw new Error("affine:degenerate");
    }
    const ortho = Math.abs(a * c + b * d) / (n0 * n1);
    if (ortho > SHEAR_EPS) {
      throw new Error("affine:shear " + ortho.toFixed(6));
    }
    const rot = Math.atan2(b, a);
    const sx = n0, sy = det / n0;
    // 支点：局部 (ox,oy) 落在 τ + A·(ox,oy)（§5.1 的 x = τx + a·ox + c·oy）
    const x = L[0] + a * ox + c * oy;
    const y = L[1] + b * ox + d * oy;
    this._push("draw", {
      tex, quad: qid, x, y, rot: Math.abs(rot) < ROT_EPS ? 0 : rot,
      sx, sy, ox, oy, color: tintOf(go),
    }, go);
  }

  /** Text → print 行（左上角 = LT + 原点 × 缩放）。 */
  _rowText(go, LT, RB) {
    if (go.tintTopLeft !== undefined && go.tintTopLeft !== 0xffffff) {
      throw new Error("文字带 tint 未支持");
    }
    const font = this._fontOf(go);
    const { fw, fh } = frameSize(go);
    const sx = (RB[0] - LT[0]) / fw, sy = (RB[1] - LT[1]) / fh;
    const ox = (go.originX ?? 0) * fw, oy = (go.originY ?? 0) * fh;
    this._push("print", {
      font, text: go.text, x: LT[0] + ox * sx, y: LT[1] + oy * sy, rot: 0,
      sx, sy, color: cssColor(go.style.color),
    }, go);
  }

  /** 填充的 Rectangle → rect 行（只认 Rectangle：它就是 FR 的 rect）。
   *  坐标用**节点层读到的屏幕矩形**（相机已结算）——不用对象自身的 x/y：
   *  那是世界坐标，相机一滚就错。 */
  _rowRectFill(go, LT, RB) {
    if (go.type !== "Rectangle") throw new Error("形状未支持");
    if (!go.isFilled) throw new Error("FillRect 但对象未填充");
    this._push("rect", {
      mode: 0, x: LT[0], y: LT[1], w: RB[0] - LT[0], h: RB[1] - LT[1],
      rx: 0, ry: 0, width: go.lineWidth || 1, color: fillOf(go),
    }, go);
  }

  /** 描边的 Rectangle → rect 行。几何来自 StrokePath 参数里的**变换节点**
   *  （args[1].matrix = [a,b,c,d,tx,ty]，实测 tx/ty 是形状的屏幕中心、a/d 是
   *  含相机 zoom 的有效缩放）+ 对象自身宽高。该节点的 quad 是**上一个对象**
   *  的（过期），不能用；b/c 非零 = 旋转，v0 不做。线宽取 args[3]（实际画的）。 */
  _rowRectStroke(go, args) {
    const tn = args.find((a) => a && a.matrix);
    const m = tn && tn.matrix;
    if (!m || m.length < 6) throw new Error("描边无变换矩阵");
    if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6) throw new Error("旋转未支持");
    const a = m[0], d = m[3];
    if (!(Math.abs(a) > 0 && Math.abs(d) > 0)) throw new Error("描边缩放为零");
    const w = go.width * Math.abs(a), h = go.height * Math.abs(d);
    const lw = typeof args[3] === "number" && args[3] > 0 ? args[3] : (go.lineWidth || 1);
    this._push("rect", {
      mode: 1, x: m[4] - w / 2, y: m[5] - h / 2, w, h,
      rx: 0, ry: 0, width: lw, color: strokeOf(go),
    }, go);
  }

  /** 对象的帧 → { tex: 图像资产号, quad: quad 资产号（整帧 = 0）, fr, src }（同源复用）。
   *  图像资产按纹理键登记（尺寸 = 源图），quad 资产按（纹理键, 帧名）登记。
   *  旋转帧（Texture Packer 的 rotated）没有等价的 LÖVE quad 表达，v0 拒绝。 */
  _textureOf(go) {
    const fr = go.frame;
    const key = fr && fr.texture && fr.texture.key;
    const tex = key && this.game.textures.get(key);
    const src = tex && tex.source && (tex.source[fr.sourceIndex] || tex.source[0]);
    if (!key || !fr || !src || !(src.width > 0 && src.height > 0)) throw new Error("无源图");
    const whole = fr.cutX === 0 && fr.cutY === 0 && fr.x === 0 && fr.y === 0
      && fr.cutWidth === src.width && fr.cutHeight === src.height;
    let texId = this.assets.get("img:" + key);
    if (!texId) {
      texId = this.assets.size + 1;
      this.assets.set("img:" + key, texId);
      // 载荷：v0 不取真字节（浏览器里读回 ImageBitmap 像素是另一件事）；
      // 记一个 1 字节占位，尺寸是真的——回放器按声明尺寸合成纹理。
      this.assetRows.push({ op: "asset", fields: {
        kind: 0, id: texId, w: src.width, h: src.height, data: new Uint8Array([0]),
      } });
    }
    if (whole) return { tex: texId, quad: 0, fr, src };
    if (fr.rotated) throw new Error("旋转帧未支持");
    const qk = "quad:" + key + "/" + fr.name;
    let quadId = this.assets.get(qk);
    if (!quadId) {
      quadId = this.assets.size + 1;
      this.assets.set(qk, quadId);
      this.assetRows.push({ op: "asset", fields: {
        kind: 2, id: quadId, x: fr.cutX, y: fr.cutY, w: fr.cutWidth, h: fr.cutHeight,
        sw: src.width, sh: src.height,
      } });
    }
    return { tex: texId, quad: quadId, fr, src };
  }

  /** 文字样式 → 字体资产号。size = 字号 × resolution：Phaser 按 size×resolution
   *  渲染字到纹理再缩小画，FR 的字体尺寸应是渲染时的像素字号。 */
  _fontOf(go) {
    const st = go.style;
    const px = parseFloat(st.fontSize);
    if (!(px > 0)) throw new Error("字号非法 " + st.fontSize);
    const res = go.resolution || 1;
    const key = [st.fontFamily, px, st.fontStyle, res].join("|");
    let id = this.assets.get("font:" + key);
    if (id) return id;
    id = this.assets.size + 1;
    this.assets.set("font:" + key, id);
    this.assetRows.push({ op: "asset", fields: {
      kind: 3, id, size: px * res, data: new Uint8Array([0]),
    } });
    return id;
  }

  // ---- 帧边界（由驱动器调）----

  beginFrame(no) {
    this.frameNo = no;
    this.rows = [];
    this.missedObjects = new Set();
    this._rendered = new Set();
    this._accounted = new Set();
    this._erred = new Set();
    this._wrapGameObjects();                        // 幂等：收运行期新类型
    this.rows.push({ op: "clear", fields: { color: this._bg } });
  }

  /** 结束一帧，返回该帧（dt / 绘制行 / s_crc / d_crc）。帧末在对象层对账：
   *  渲染过、却既没出行也没登记的对象 → 登记"渲染节点未覆盖"。这条让"静默丢"
   *  在结构上不可能——不管 Phaser 以后把哪种对象接到哪个节点上（Snowmen 的 Shader
   *  就是这样被抓到的：它走的节点不在节点层清单里）。 */
  endFrame(dt) {
    for (const go of this._rendered) {
      if (this._accounted.has(go) || this.missedObjects.has(go) || AGGREGATES.has(go.type)) continue;
      this._miss(go.type + ":渲染节点未覆盖", go);
    }
    const drawn = this.rows;
    // s_crc：FR 里是"注册状态根子图"的 CRC（LÖVE 侧遍历 Lua 堆）。浏览器侧
    // 没有 Lua 堆，v0 **固定记 0**——如实说明，不是假装算过。d_crc 是真算的。
    // d_crc = 当帧**绘制行**（out 段、非增量）的 CRC32——口径与主仓 fr_lint /
    // session.recomputeDCrc 一致。err 属 log 段，不进 d_crc（加 err 落流后若不过滤
    // 就会出现"流内 d_crc ≠ 重算"）。
    const d = crc32(drawn.filter(({ op }) => isDrawOp(op))
      .map(({ op, fields }) => renderLine(op, fields)).join("\n"));
    const frame = { kind: "frame", no: this.frameNo, rows: [
      { op: "dt", fields: { val: dt } }, ...drawn,
      { op: "s_crc", fields: { crc: 0 } }, { op: "d_crc", fields: { crc: d } },
    ] };
    this.frames.push(frame);
    this.frameNo = -1;
    return frame;
  }

  /** 整个会话 → canonical 文本（资产行并进首帧 dt 之后；幂等）。 */
  toText() {
    if (!this._assetsEmitted && this.frames.length) {
      this.frames[0].rows.splice(1, 0, ...this.assetRows);
      this._assetsEmitted = true;
    }
    return dumpText({ ...this.session, entries: this.frames });
  }
}

// 类级状态：钩子里拿不到实例（原型是共享的），同一时刻只有一个捕获在跑
Capture._cur = null;
Capture._active = null;
Capture._wrapped = new Set();         // 已包的游戏对象原型
Capture._wrappedNodes = new Set();    // 已包的节点原型

/** 对象的帧尺寸（纹理像素，未缩放）。 */
function frameSize(go) {
  const fw = go.frame ? go.frame.width : go.width;
  const fh = go.frame ? go.frame.height : go.height;
  if (!(fw > 0 && fh > 0)) throw new Error("帧尺寸非正 " + fw + "x" + fh);
  return { fw, fh };
}

/** 游戏底色 → RGBA8。 */
function bgColorOf(game) {
  const v = game.config.backgroundColor;
  const c = toRGBA(v);
  if (!c) throw new Error("无法解析游戏底色: " + JSON.stringify(v));
  return c;
}

/** 颜色值 → RGBA8；认 0xRRGGBB 数字、"#"十六进制串、Phaser Color 对象
 *  （r/g/b/a 或 red/green/blue/alpha，四个都是 0–255——实测 Phaser 4 如此，
 *  不是 3.x 记忆里的 alpha 0–1）。 */
function toRGBA(v) {
  if (typeof v === "number" && Number.isFinite(v)) {
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
  }
  if (typeof v === "string") {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }
  if (v && typeof v === "object") {
    const k = ("r" in v && "g" in v && "b" in v) ? ["r", "g", "b", "a"]
      : ("red" in v && "green" in v && "blue" in v) ? ["red", "green", "blue", "alpha"] : null;
    if (!k) return null;
    const a = v[k[3]];
    return [Math.round(v[k[0]]), Math.round(v[k[1]]), Math.round(v[k[2]]),
      a === undefined ? 255 : Math.round(a)];
  }
  return null;
}

function alphaOf(go) {
  return Math.round((go.alpha === undefined ? 1 : go.alpha) * 255);
}

/** tint → RGBA8。Phaser 的 tint 是 0xRRGGBB，白 = 不染色。 */
function tintOf(go) {
  const t = go.tintTopLeft;
  if (t === undefined || t === 0xffffff) return [255, 255, 255, alphaOf(go)];
  return [(t >> 16) & 255, (t >> 8) & 255, t & 255, alphaOf(go)];
}

/** 文字颜色（style.color，CSS 串或数字）→ RGBA8。 */
function cssColor(v) {
  const c = toRGBA(v);
  if (!c) throw new Error("无法解析文字颜色 " + JSON.stringify(v));
  return c;
}

/** 形状填充色 → RGBA8。 */
function fillOf(go) {
  const c = go.fillColor;
  if (c === undefined) return [255, 255, 255, 255];
  const a = go.fillAlpha === undefined ? 1 : go.fillAlpha;
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255, Math.round(a * 255)];
}

/** 形状描边色 → RGBA8。 */
function strokeOf(go) {
  const c = go.strokeColor;
  if (c === undefined) return [255, 255, 255, 255];
  const a = go.strokeAlpha === undefined ? 1 : go.strokeAlpha;
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255, Math.round(a * 255)];
}
