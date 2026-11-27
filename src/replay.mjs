// replay.mjs —— FR 流 → Phaser：把每帧的绘制行变成 Phaser 调用（一帧画一次）
//
// 这是"流轴"的消费者：流里每帧是**完整的一帧画面**（画家算法：行序即覆盖序），
// 所以回放 = 每帧清空 → 按行序重画。不做增量、不做对象复用——先把语义对齐，
// 性能不是这一版的问题。
//
// 坐标语义（对照 LÖVE 侧 fr_capture.cpp 的 Matrix4(x,y,rot,sx,sy,ox,oy)）：
//   FR 的 draw x,y 是**锚点**——图片上的 (ox,oy) 点落在 (x,y)。
//   Phaser 的 x,y 是**对象中心**；等价写法 = setOrigin(ox/w, oy/h) + 位置 (x,y)。
//   换算后对象中心 = (x + (w/2 − ox)·sx, y + (h/2 − oy)·sy)。
//
// 资产：流里的字节可能是占位（golden 用 00010203 这类非真实编码）。回放器
// **不解码像素**——按 asset 行声明的尺寸合成一张纹理（image 用纯白，便于 tint；
// 字体用等宽位图字）。要真图就换成真素材，行不变。
//
// v0 覆盖（都已验证，除 scissor）：
//   clear / draw（含 quad 切片、锚点、缩放）/ print / rect / line / poly /
//   circle / arc / points / rt（画布目标：行画进 RenderTexture，回屏幕后可被 draw 引用）
// 已知缺口：**scissor 的裁剪不生效**——行被处理、但画面不会被裁。原因见该分支注释。
//   用到的流会在 Replayer.unsupported 里登记，验收据此判 FAIL（不假装支持）。

import { ASSET_KIND, renderLine, isDrawOp } from "./codec.mjs";

/** 从会话的帧里收集资产登记表：id → { kind, w, h, ... }。 */
export function collectAssets(session) {
  const t = {};
  for (const e of session.entries) {
    if (e.kind !== "frame") continue;
    for (const { op, fields } of e.rows) {
      if (op === "asset") t[fields.id] = fields;
    }
  }
  return t;
}

let INSTANCE = 0;             // Replayer 实例计数：纹理名前缀，隔离不同流的同号资产

export class Replayer {
  /**
   * @param session  parseText 的输出
   * @param scene    Phaser 场景（用它来创建/销毁显示对象）
   */
  constructor(session, scene) {
    this.session = session;
    this.scene = scene;
    this.assets = collectAssets(session);
    this.texturePrefix = "fr" + (++INSTANCE) + "_";
    this.textures = new Map();      // asset id → Phaser 纹理 key
    this.canvases = new Map();      // canvas 资产 id → RenderTexture（rt N 的绘制目标）
    this._slices = new Map();       // (tex,quad) → 切片纹理名
    this._target = 0;               // 当前绘制目标（0 = 屏幕；流里 rt 行切换）
    this.frameNo = -1;
    this.unsupported = new Set();   // 遇到过但没实现的 op（报告用）
    this.executed = [];             // 本帧实际执行的绘制行原文（验收对账用）
    this._buildTextures();
  }

  _buildTextures() {
    for (const [id, a] of Object.entries(this.assets)) {
      // 资产 id 是流内编号，不同流会撞名；纹理名带实例前缀做隔离。
      // （踩过：先前用固定的 "fr"+id 且 exists 即跳过——同一场景建第二个
      //   Replayer 时映射表是空的，所有 draw 都落"未登记资产"。）
      const key = this.texturePrefix + id;
      this.textures.set(+id, key);
      if (this.scene.textures.exists(key)) continue;
      if (a.kind === ASSET_KIND.IMAGE) {
        // 声明尺寸的纯白纹理（tint 决定最终颜色）
        const cv = this.scene.textures.createCanvas(key, a.w || 1, a.h || 1);
        const ctx = cv.getContext();
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, a.w || 1, a.h || 1);
        cv.refresh();
      } else if (a.kind === ASSET_KIND.FONT) {
        // 字体：print 走 Phaser Text，不需要真纹理；登记一张 1×1 占位，
        // 只为让"引用了已登记资产"这条成立。
        const cv = this.scene.textures.createCanvas(key, 1, 1);
        cv.getContext().fillRect(0, 0, 1, 1);
        cv.refresh();
      } else if (a.kind === ASSET_KIND.CANVAS) {
        // 画布资产：内容不在流里，是录制期由 rt N … rt 0 之间的行"画出来"的。
        // 回放时建一张同尺寸 RenderTexture，把那些行画进去（见 _addToTarget）。
        const rt = this.scene.make.renderTexture({ width: a.w, height: a.h }, false);
        this.canvases.set(+id, rt);
        this.textures.set(+id, rt.key);           // draw 引用它时当普通纹理用
        continue;
      }
    }
  }

  /** 给 (tex, quad) 组合合成一张只含切片的纹理（缓存在实例上）。
   *  纹理内容本就是按声明尺寸合成的（流里不解码像素），切片同理。 */
  _sliceTexture(texId, fullKey, q) {
    const ck = texId + ":" + q.x + "," + q.y + "," + q.w + "," + q.h;
    if (this._slices.has(ck)) return this._slices.get(ck);
    const name = this.texturePrefix + "q" + ck.replace(/[.,:]/g, "_");
    if (!this.scene.textures.exists(name)) {
      const cv = this.scene.textures.createCanvas(name, q.w, q.h);
      const ctx = cv.getContext();
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, q.w, q.h);
      cv.refresh();
    }
    this._slices.set(ck, name);
    return name;
  }

  /** 把刚建的对象送去"当前绘制目标"：屏幕层，或某张画布（rt N 期间）。 */
  _addToTarget(obj) {
    if (this._target === 0) {
      this._layer.add(obj);
      return;
    }
    const rt = this.canvases.get(this._target);
    if (!rt) { this.unsupported.add("rt:画布目标"); obj.destroy(); return; }
    rt.draw(obj);                                  // 画进画布后对象本身不再需要
    obj.destroy();
  }

  /** 回放第 frameNo 帧（清掉上一帧的对象，按行序重画）。 */
  replay(frameNo) {
    const frame = this.session.entries.find(
      (e) => e.kind === "frame" && e.no === frameNo);
    if (!frame) throw new Error(`流里没有第 ${frameNo} 帧`);

    if (this._layer) this._layer.destroy(true);
    this._layer = this.scene.add.container(0, 0);
    const L = this._layer;
    this.frameNo = frameNo;
    this.executed = [];
    this._target = 0;                          // 每帧从"画到屏幕"开始（流内状态不跨帧）
    for (const rt of this.canvases.values()) rt.clear();   // 画布内容每帧重画

    // 遍历时带上行原文：每个分支"真的画了"才登记一行，没画的落 unsupported。
    // 验收拿这份日志与流的绘制行逐行比——数量对但内容错位在这里会现形。
    for (const row of frame.rows) {
      const { op, fields } = row;
      const drew = () => this.executed.push(renderLine(op, fields));
      switch (op) {
        case "clear": {
          // 全屏底色：一张与画布同大的矩形垫在最底下
          const r = this.scene.add.rectangle(0, 0, this.session.width,
            this.session.height, rgb(fields.color)).setOrigin(0, 0);
          this._addToTarget(r);
          drew();
          break;
        }
        case "draw": {
          const a = this.assets[fields.tex];
          const key = this.textures.get(fields.tex);
          if (!key || !a) { this.unsupported.add("draw:未登记资产"); break; }
          // quad：只画纹理的子矩形（atlas 切片）。
          // 不用 setCrop——它只裁可见部分，对象的尺寸/原点仍按整张纹理算，
          // 定位和 getBounds 都会报整图（踩过：切片 4x2 报成 16x16、原点 -1）。
          // 改为给每个 (tex, quad) 组合单独合成一张只含切片的纹理，对象就是
          // 一张 qw×qh 的普通图，锚点换算与整图同一套，无需特判。
          let texKey = key, srcW = a.w, srcH = a.h, srcX = 0, srcY = 0;
          if (fields.quad !== 0) {
            const q = this.assets[fields.quad];
            if (!q) { this.unsupported.add("draw:未登记quad"); break; }
            srcX = q.x; srcY = q.y; srcW = q.w; srcH = q.h;
            texKey = this._sliceTexture(fields.tex, key, q);
            if (!texKey) { this.unsupported.add("draw:切片纹理"); break; }
          }
          const img = this.scene.add.image(0, 0, texKey);
          // 坐标语义对照 LÖVE 侧 Matrix4(x,y,rot,sx,sy,ox,oy)：FR 的 (x,y) 是
          // **锚点**——图上 (ox,oy) 这一点落在 (x,y)。LÖVE 的 ox/oy 相对**切片**
          // 左上角计；Phaser 的原点是 0..1 的比例。
          img.setOrigin(fields.ox / srcW, fields.oy / srcH);
          img.setPosition(fields.x, fields.y);
          img.setRotation(fields.rot);
          img.setScale(fields.sx, fields.sy);
          img.setTint(rgb(fields.color), rgb(fields.color), rgb(fields.color),
            rgb(fields.color));
          this._addToTarget(img);
          drew();
          break;
        }
        case "print": {
          if (!this.assets[fields.font]) { this.unsupported.add("print:未登记字体"); break; }
          const size = this.assets[fields.font].size || 14;
          const t = this.scene.add.text(fields.x, fields.y, fields.text, {
            fontFamily: "monospace", fontSize: size + "px", color: "#ffffff",
          });
          t.setOrigin(0, 0);                          // LÖVE 的 print 左上角在 (x,y)
          t.setTint(rgb(fields.color));
          t.setRotation(fields.rot);
          t.setScale(fields.sx, fields.sy);
          this._addToTarget(t);
          drew();
          break;
        }
        case "rect": {
          const c = rgb(fields.color);
          if (fields.mode === 0) {                     // fill
            const r = this.scene.add.rectangle(fields.x, fields.y, fields.w,
              fields.h, c).setOrigin(0, 0);
            this._addToTarget(r);
          } else {                                    // line
            const g = this.scene.add.graphics();
            g.lineStyle(fields.width, c, 1);
            g.strokeRect(fields.x, fields.y, fields.w, fields.h);
            this._addToTarget(g);
          }
          drew();
          break;
        }
        case "line": {
          const g = this.scene.add.graphics();
          g.lineStyle(fields.width, rgb(fields.color), 1);
          const p = fields.pts;
          g.beginPath().moveTo(p[0][0], p[0][1]);
          for (let i = 1; i < p.length; i++) g.lineTo(p[i][0], p[i][1]);
          g.strokePath();
          this._addToTarget(g);
          drew();
          break;
        }
        case "poly": {
          const g = this.scene.add.graphics();
          const p = fields.pts;
          if (fields.mode === 0) {                     // fill
            g.fillStyle(rgb(fields.color), 1);
            g.fillPoints(p.map(([x, y]) => ({ x, y })), true);
          } else {
            g.lineStyle(1, rgb(fields.color), 1);
            g.beginPath().moveTo(p[0][0], p[0][1]);
            for (let i = 1; i < p.length; i++) g.lineTo(p[i][0], p[i][1]);
            g.closePath().strokePath();
          }
          this._addToTarget(g);
          drew();
          break;
        }
        case "circle": {
          const g = this.scene.add.graphics();
          const c = rgb(fields.color);
          if (fields.mode === 0) { g.fillStyle(c, 1); g.fillCircle(fields.x, fields.y, fields.r); }
          else { g.lineStyle(1, c, 1); g.strokeCircle(fields.x, fields.y, fields.r); }
          this._addToTarget(g);
          drew();
          break;
        }
        case "arc": {
          // arctype：0=pie（扇形，两条半径闭合）1=open（只弧线）2=closed（弦闭合）
          // LÖVE 的角度以 12 点方向为 0、顺时针为正；Phaser/Graphics 的弧以 3 点
          // 方向为 0、同样顺时针——所以角度要减 90°（π/2）。
          const g = this.scene.add.graphics();
          const c = rgb(fields.color);
          const a1 = fields.a1 - Math.PI / 2, a2 = fields.a2 - Math.PI / 2;
          const anticlockwise = a2 < a1;            // Phaser 只认逆时针标志，不认负向区间
          if (fields.mode === 0) {
            g.fillStyle(c, 1);
            if (fields.arctype === 1) { this.unsupported.add("arc:open 填充"); break; }
            g.slice(fields.x, fields.y, fields.r, a1, a2, anticlockwise);
          } else {
            g.lineStyle(1, c, 1);
            g.beginPath();
            g.arc(fields.x, fields.y, fields.r, a1, a2, anticlockwise);
            if (fields.arctype === 2) g.closePath();   // closed：弦闭合
            g.strokePath();
          }
          this._addToTarget(g);
          drew();
          break;
        }
        case "points": {
          const g = this.scene.add.graphics();
          g.fillStyle(rgb(fields.color), 1);
          for (const [x, y] of fields.pts) g.fillRect(x, y, fields.size, fields.size);
          this._addToTarget(g);
          drew();
          break;
        }
        case "rt": {
          // rt 是**状态**：切换后续绘制行的目标。0 = 屏幕，N = canvas 资产 N。
          // 画布内容不在流里——由 rt N … rt 0 之间的行画进去（_addToTarget）。
          if (fields.target !== 0 && !this.canvases.has(fields.target)) {
            this.unsupported.add("rt:画布目标");
          }
          this._target = fields.target;
          drew();
          break;
        }
        case "scissor": {
          // 已知缺口（v0 不支持，如实登记而非假装）：scissor 是**状态**——从此行
          // 到下一个 scissor 行之间的对象都应被裁到该矩形内（全负值 = 关闭）。
          // 没做的原因：Phaser 4 的 WebGL 渲染器下，对象级 setMask 是空操作
          //（源码：`renderer.type===WEBGL ? console.warn(...) : this.mask=t`），
          // 几何遮罩套不上；相机级遮罩会改变渲染分层，而 FR 的行序是严格的
          // 画家算法，裁剪不该改变覆盖顺序。源码里另有 FilterMask/AddMaskShape
          // 一族，语义未查清——留给后续，不在没验证的情况下硬写。
          // 当前行仍算"已处理"（drew），但回放出来的画面**不会被裁剪**。
          if (fields.x >= 0 && fields.w > 0 && fields.h > 0) {
            this.unsupported.add("scissor:裁剪未生效（Phaser 4 WebGL 限制）");
          }
          drew();
          break;
        }
        default:
          break;                                     // dt/asset/ev/st/s_crc/d_crc 不是绘制
      }
    }
    return L;
  }

  destroy() {
    if (this._layer) this._layer.destroy(true);
    this._layer = null;
    for (const rt of this.canvases.values()) rt.destroy();
    this.canvases.clear();
    for (const key of new Set(this.textures.values())) {
      if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    }
    for (const name of this._slices.values()) {
      if (this.scene.textures.exists(name)) this.scene.textures.remove(name);
    }
    this._slices.clear();
  }
}

/** RGBA8（0-255 四整数）→ Phaser 的 0xRRGGBB。 */
function rgb(c) {
  return ((c[0] & 255) << 16) | ((c[1] & 255) << 8) | (c[2] & 255);
}
