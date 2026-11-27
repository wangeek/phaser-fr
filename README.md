# phaser-fr —— FR 帧流在 Phaser（web 2D）上的前端

> 这是 **[AgentLove2d](https://github.com/wangeek/AgentLove2d) FR 工具链**的一个**前端**，
> 不是独立格式。FR 是什么、流长什么样、判据怎么写，都以主仓库为准。

FR 的思路一句话：**在引擎边界把"这一帧画了什么"记成文本行，用符号比较代替看图**——
于是"改一处代码有没有改坏"可以用 diff 和断言回答，而不用截图猜。

本仓库做的事：让 **Phaser 游戏**也能产出、回放这种文本流。

## 现在的状态（说清边界，别指望没有的东西）

**v0.1 已交付：编解码 + 捕获 + 回放 + 各自的验收页。** 零 npm 依赖（纯 ESM，`node >= 18`），
验收需要一个 Chromium 系浏览器（无头跑）。

```bash
npm test                      # 四段：conformance / semantics / replay / capture
npm run test:known-gaps       # 全 op 流回放：目前因 scissor 判 FAIL（见下）
```

没装 `npm install` 也不需要。Phaser 4.2.1 第一次跑时从 jsDelivr 取一次，缓存在系统临时目录。

| 验收页 | 验什么 | 判据 |
|---|---|---|
| `conformance.mjs` | JS 编解码 vs 主仓 golden 流 | 逐行 round-trip 逐字节、每帧 d_crc 重算 |
| `test/semantics.html` | 回放器各 op 的语义 | 锚点/缩放/quad 切片/tint/rect/line 解码/scissor 登记/rt，11 条 |
| `test/replay.html` | 回放器执行 vs 流 | 每帧 executed == 流的绘制行（逐行按序）、d_crc、无漏 op |
| `test/capture.html` | **捕获器产出的流可信** | 见下表，8 条 |

### 捕获验收（`test/capture.html`）验的不是"流能生成"，是生成的可信

| 判据 | 内容 |
|---|---|
| C1 | 逐帧：捕获的绘制行 == **独立手算**的期望行（按场景配置算，与捕获器零共享） |
| C2 | 流内 d_crc == 重算；`parseText → dumpText` 逐字节相等 |
| C3 | **双跑**：两个独立游戏实例各捕一遍，文本逐字节相同（跨进程再跑一遍指纹也相同） |
| C4 | 捕获的流喂回放器：executed == 流的绘制行，无 unsupported |
| C5 | 同一流回放两遍，逐帧像素 CRC 相同 |
| C6 | **不静默丢**：场景里 v0 不支持的 Graphics 必须进 unsupported，且 unsupported 里只有它 |

产出另经主仓库工具交叉验证（零改动）：`python tools/fr_lint.py` 全绿、`fr_check.py` OK、
`fr_dump.py --geo` 派生的屏幕矩形正确。

## 真实靶子冒烟（`test/smoke.html`）

`test/smoke/` 是 **Phaser 官方示例游戏的原样拷贝**（一个字不改；来自
[phaserjs/examples](https://github.com/phaserjs/examples) 的 `public/src/games/`）。
冒烟页把它们的渲染管线接上捕获器，回答的是**测量**问题：捕获面在真游戏上有多大洞？

```bash
FR_QUERY=game=breakout node test/run.mjs smoke.html     # atlas 帧 + 物理 + 指针
FR_QUERY=game=stacker  node test/run.mjs smoke.html     # 图片 + 带阴影文字 + Rectangle + Grid
FR_QUERY=game=snowmen  node test/run.mjs smoke.html     # 多场景 ES module + 动画 + Shader + 物理 + 键盘
FR_QUERY=game=snowmen&debug=1 ...                       # 附逐帧物理/tween 内部量
```

资产不在本仓：`/assets/*` 本地缺失时从官方 CDN 取一次并缓存在系统临时目录（与 Phaser
本体同一套"首次联网、之后离线"口径）。冒烟**不在 `npm test` 里**（要联网、要几十秒）。

退出码只有两条硬不变量：**不许静默丢**、**写了独立期望的靶子必须对上**。测量数字只打印。

### 量到的结果（2026-11-28，Phaser 4.2.1 + 无头 Edge + WebGL）

| 靶子 | 形态 | 100/120 帧出行 | 静默丢 | 独立期望 |
|---|---|---|---|---|
| Breakout | 单文件、atlas 帧（砖 60+球+拍）、arcade 物理、指针 | draw 7359（全部） | 0 | **前 36 帧逐行零失配**，资产行与 atlas JSON 逐行相等 |
| Stacker | 图片 + 带阴影文字 + Rectangle + Grid | draw 240 / print 410 / rect 590 | 0（Grid 120 个对象已登记） | 未写（只测量） |
| Snowmen Attack | 4 场景 ES module、atlas 动画、Shader、tween、物理、键盘 | draw 2135 / print 220 | 0（Shader 10 个已登记） | 未写（只测量） |

三条流都过主仓 `fr_lint` / `fr_check` 零改动。

### 这轮暴露的洞（都已修）

- **atlas 切片**：真游戏的图几乎全是 atlas 帧（Breakout 100%、Snowmen 全部精灵）。
  现在发 `asset quad`（LÖVE `newQuad(x,y,w,h,sw,sh)` 同义），锚点按 cut 尺寸与 trim
  偏移换算。Phaser 4 的帧字段口径（`Frame.setSize`/`setTrim` 源码）：`cutX/Y/Width/Height`
  = 源图矩形，`x/y` = trim 偏移，`width/height` = **裁后**尺寸，未裁尺寸只在 `data.sourceSize`。
- **一个对象多笔绘制**（Grid 每帧 125 次节点调用、Graphics 一整条路径）：按对象计而不是
  按节点调用计，否则缺口被放大 150 倍。
- **渲染节点清单不全**（Snowmen 的 Shader 走的节点不在清单里 → 一笔都没登记）：改成
  **对象层对账**——每帧记录走过 `renderWebGLStep` 的对象，帧末凡既没出行也没登记的
  一律登记 `渲染节点未覆盖`。静默丢从此结构上不可能，不依赖枚举节点。

### 还没做到的：跨运行逐字节相同

捕获器能保证"一帧里画了什么"记对（上面全部为证），但**真游戏两次运行产出相同的流**
还要游戏自身与环境配合，这轮量出三个坑（都记在 `src/stepper.mjs` 与计划文档里）：

1. 游戏的随机源（`Phaser.Math.Between` 底层就是全局 `Math.random`）→ 冒烟页把
   `Math.random` 换成 `mulberry32(seed)`，`FR_QUERY=seed=random` 可关；
2. **TweenManager 用墙钟**（`Date.now` 攒 gap 才 tick）→ 虚拟钟同时虚拟 `Date.now`；
3. **delta 不是常数**（`k×STEP` 的相邻差差几个 ulp）+ 物理固定步进的严格浮点比较
   → 钉 `lastTime` 让 delta 恒等，并把物理累加器归零。

这三条修完后仍偶发不一致（同一指纹重复出现、间歇性离群），差异落在物理位置的末位到
几十像素（取决于跑过多少帧相位），源头是**资产异步加载期间场景已经跑过可变帧数**。
彻底解决要把"加载"与"推进"彻底分离（或让游戏提供确定性入口），不在 v0.1 范围内——
这里如实登记，不声称真游戏逐字节可复现。

Phaser 4 的渲染是**渲染节点图**（`renderer.renderNodes._nodes`），节点**按类型共享实例**。
探针与数据在主仓 `docs/probes/phaser/` 与 `docs/plans/2026-11-27-multi-frontend-phaser.md`。

- **身份**来自游戏对象层：每种对象的 `renderWebGLStep(renderer, go, …)` 每帧恰一次、顺序 = 显示列表。
- **几何**来自节点层 `run` **返回后**读参数里的变换节点——早读一格整体错位、流照样合法。
- 坐标是相机变换之后的屏幕坐标，正是 FR 要的绝对坐标（相机在内核端结算）。
- quad 角序（实测）：左上 → 左下 → 右下 → 右上。
- 帧步长：虚拟时钟五步配方（`src/stepper.mjs` 头注释），每拍 delta 恒等、墙钟同步虚拟化。

## v0.1 捕获的覆盖

| 行 | 来源 | 备注 |
|---|---|---|
| `clear` | `game.config.backgroundColor` | 每帧第一行；Phaser Color 的 r/g/b/a 都是 0–255（实测） |
| `draw` | Image / Sprite | 整帧与 atlas 帧都支持：帧 ≠ 源图时发 `asset quad`；**旋转支持**（从 quad 四角按主仓规范 §7.1 / D18 分解出 `rot/sx/sy`）；剪切/退化不近似，发 `err` |
| `print` | Text | 字体尺寸 = style.fontSize；颜色 = style.color；带 tint 拒绝 |
| `rect` 0 | Rectangle 填充 | `FillRect` 节点的 quad |
| `rect` 1 | Rectangle 描边 | `StrokePath` 节点的**变换矩阵**（平移 = 屏幕中心、a/d = 有效缩放）+ 对象宽高；该节点的 quad 是上一个对象的（过期），不能用 |

不支持的**不静默丢**（三道闸）：绘制时拒绝的进 `unsupported`；**同时 `err` 写进流**
（`err "draw:unsupported …"`，每帧每类一行——缺口只留在进程内集合里，流本身就看不出
这一笔丢了，判据也就无从发现）；帧末在**对象层对账**，渲染过却既没出行也没登记的对象
一律登记 `渲染节点未覆盖`。Graphics 路径、Shader、相机底色（`FillCamera`）都在此类。
验收据此判 FAIL——"已知"不等于"放行"。

**旋转的精度边界（实测，勿当 bug）**：`SubmitterQuad` 的 quad 是 `Float32Array`，四角是
**乘完尺寸之后**才舍入的，相对误差被尺寸放大——4×2 的图旋转后宽度读作 `4.000004`，反推
`sx=1.000001`。所以旋转行的 `sx/sy` 在 `%.6f` 第 6 位带 ~1e-6 噪声，本仓验收对该行用 2e-6
容差（其余字段仍逐字节比）。试过优先取参数里的变换节点 `matrix` 但否决了：容器子图那笔
的参数里那个 matrix 是**父容器的局部矩阵**（算出的 x 多出容器偏移），而顶层对象又没有
matrix——quad 是唯一始终等于最终屏幕几何的来源。

`s_crc` 固定记 0：FR 里它是 Lua 堆状态根的 CRC，浏览器侧没有 Lua 堆——如实说明，不是假装算过。
`d_crc` 是真算的。资产载荷是 1 字节占位、尺寸是真的（浏览器里读回像素是另一件事，回放器按声明尺寸合成纹理）。

## 已知缺口（用了就判 FAIL）

- **回放 `scissor` 不生效**：Phaser 4 WebGL 下对象级 `setMask` 是空操作，相机级遮罩会改渲染分层。
  `npm run test:known-gaps` 跑全 op 流会因此红，修好它这条才会绿。

## v0 的格式范围（有意收窄）

| 项 | v0 | 说明 |
|---|---|---|
| canonical 文本 `.fr` | ✅ | 读与写都支持 |
| `.frb` 二进制容器 | ❌ | 只做文本；要二进制让主仓库生成器补字节层 |
| full 档（`%.6f` 定长） | ✅ | |
| `:px` 紧凑档（短名/省略） | ❌ | 先用主仓库 `fr_prec` 转 full 再进 |
| 帧间增量（`CP`/`SET`/`INS`/`DEL`/`MOVE`/`PLACE`/`POSE`/`ENTER`/`EXIT`） | 只识别不展开 | 需展开器；conformance 会报"不展开"并跳过该帧的 CRC |

## 文件与来源（重要：哪些不能手改）

| 文件 | 来源 | 能改吗 |
|---|---|---|
| `src/fr_table.mjs` | **生成物**：主仓库 `python -m tools.fr_gen.gen_js` 从 `tables/cmd.tbl` 生成 | ❌ 改表后重生成 |
| `src/codec.mjs` | 手写**单一真源**在主仓库 `render/js/codec.mjs`，同步而来 | ❌ 去主仓库改 |
| `src/conformance.mjs` | 同上（主仓库 `render/js/conformance.mjs`） | ❌ 同上 |
| `test/golden/*.fr` | 主仓库 `tests/golden/` 的副本 | ❌ 同上 |
| `src/session.mjs` `src/stepper.mjs` `src/capture.mjs` `src/replay.mjs` `test/*` | 本仓自有 | ✅ |

`src/` 下那三个文件与主仓库**逐字节相同**，由生成器在 `../phaser-fr/src/` 在场时
自动同步。所以：**不要在本仓改它们**——下次同步会被覆盖，而且你在改一个
"两端必须一致"的东西。

## 为什么要有跨实现验收

FR 的判据体系建立在"两端对同一份流理解完全一致"之上。如果 JS 侧把 `11.000020`
读成 `11.00002`、或把 `-0.0` 渲染成 `0.000000`，判据就会在没人注意的地方漂移。
`conformance.mjs` 就是防这个的闸：它拿主仓库产的 golden 流，逐行 round-trip、
逐帧重算 CRC。

这条闸本身验过能红（不是摆设）：改一个坐标值 → 报 `d_crc X ≠ 重算 Y`；
少写一位小数 → 报 `round-trip 不一致` 并打出原文与回渲染的差异。

## 与主仓库的分工（硬边界）

- **协议真源**：`tables/cmd.tbl` 只在主仓库。本仓不得自带可手改的表。
- **判据语义**：`fr_check` / `fr_diff` / `fr_lint` / 判据文件格式归主仓库。
  **本仓不得自建判据方言**——本仓产出的流直接喂主仓库的工具，格式相同，工具零改动。
- **本仓只做两件事**：从 Phaser 捕获成流、把流回放进 Phaser。

## 上手

```bash
git clone git@github.com:wangeek/phaser-fr.git
cd phaser-fr
npm test                      # 不需要 npm install：零依赖；要有 Edge/Chrome（或设 FR_BROWSER）
```

在自己的游戏里捕获（浏览器侧）：

```js
import { Capture } from "./src/capture.mjs";
import { makeStepper, STEP_MS } from "./src/stepper.mjs";
const st = await makeStepper(game);          // 停 rAF，钉虚拟时钟
const cap = new Capture(game, { seed: 1 });  // 须在首帧渲染前 install
cap.install();
for (let k = 0; k < N; k++) { cap.beginFrame(k); st.step(); cap.endFrame(STEP_MS / 1000); }
const text = cap.toText();                   // canonical .fr；cap.unsupported 里有没覆盖的东西
```

主仓库那边需要的：`python tools/fr_dump.py <流>` 看内容、`fr_check` 跑判据、
`fr_diff` 定位回归。详见主仓库 `docs/fr-agent-guide.md`。

## 相关仓库

- **[AgentLove2d](https://github.com/wangeek/AgentLove2d)** —— 协议真源、Python 工具族、
  判据、文档、生成器
- **[love-fr](https://github.com/wangeek/love-fr)** —— LÖVE 11.5 的魔改宿主（引擎侧捕获与回放）

## 许可

本仓自有代码 MIT。协议与生成物随主仓库。
