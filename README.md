# phaser-fr

**English** · [中文](#中文)

> **The FR port to Phaser 4** (web 2D) — capture Phaser games into FR frame streams, replay FR streams back into Phaser. Not a standalone format: the protocol source of truth, criteria tooling and docs live in the main repository **[wangeek/AgentLove2d](https://github.com/wangeek/AgentLove2d)**; streams produced here feed its Python tools (`fr_lint` / `fr_check` / `fr_dump --geo`) **unchanged**.

FR (*Frame Record*) is a deterministic, checksummed text stream (`.fr`) recording what a game drew each frame — draw calls with positions, scales, rotations and colors — so game behavior can be verified with text tools (diff / grep / assertions) instead of screenshots.

## What it does

- **Capture**: hook Phaser 4's render-node graph and record what each frame actually drew (`clear` / `draw` incl. rotation & atlas quads / `print` / `rect`) into canonical FR streams
- **Replay**: read an FR stream and redraw it with Phaser (11 ops)

```js
import { Capture } from "./src/capture.mjs";
import { makeStepper, STEP_MS } from "./src/stepper.mjs";
const st = await makeStepper(game);          // freeze rAF, pin the virtual clock (see stepper.mjs)
const cap = new Capture(game, { seed: 1 });  // install before the first rendered frame
cap.install();
for (let k = 0; k < N; k++) { cap.beginFrame(k); st.step(); cap.endFrame(STEP_MS / 1000); }
const text = cap.toText();                   // canonical .fr
```

For a deterministic game (seeded RNG, no wall-clock reads), the draw rows of two captures are **byte-identical** — "what the game drew" becomes something diff, grep and anchor-line assertions can answer.

## Acceptance

```bash
npm test                  # conformance / semantics / replay / capture
npm run test:known-gaps   # full-op replay: red due to scissor (by design, see gaps)
```

Zero npm dependencies (pure ESM, `node >= 18`); needs a headless Chromium-family browser. Phaser 4.2.1 is fetched once from jsDelivr and cached.

- **conformance**: JS codec vs main-repo golden streams — byte-exact round-trip, per-frame d_crc recomputation
- **capture (8 criteria)**: captured rows == **independently hand-computed** expectations (incl. a 45° rotation case), double-run byte-identical, replay cross-check, pixel-CRC stability, **no silent drops**
- **Real-game smoke**: three official Phaser example games (Breakout / Stacker / Snowmen Attack) copied verbatim — zero silent drops; Breakout's first 36 frames match hand-computed expectations line-by-line

Captured streams cross-validate against the main repo's tools with zero changes: `fr_lint` green, `fr_check` OK, `fr_dump --geo` corner/edge-length/orthogonality correct (spec §7.1).

## Coverage & known gaps

| Row | Source | Notes |
|---|---|---|
| `clear` | `game.config.backgroundColor` | first row of every frame |
| `draw` | Image / Sprite | full frames & atlas frames (`asset quad`); **rotation supported** (decomposed from quad corners per spec §7.1 / D18); shear/degenerate → `err`, never silently approximated |
| `print` | Text | size = style.fontSize, color = style.color, `\n` kept. **Decorations not captured** (see gaps) |
| `rect` 0 | filled Rectangle | quad from the `FillRect` node |
| `rect` 1 | stroked Rectangle | transform **matrix** of the `StrokePath` node + object size (its quad is stale — belongs to the previous object) |

Unsupported things are **never silently dropped** (three gates): rejected at draw time into `unsupported`, **also written into the stream as `err` rows**, and an object-level reconciliation at frame end catches anything rendered but neither emitted nor recorded. Graphics paths, Shader, camera background color all land here — acceptance fails on them ("known" does not mean "excused").

Known gaps: replay `scissor` (Phaser 4 WebGL limitation; used = FAIL by design), text decorations (`shadowFill` / stroke / align / wordWrap have no FR `print` equivalent), Graphics paths, `:px` / `.frb` / delta expansion (text `.fr` full profile only).

One measured precision note: the quad is a `Float32Array` rounded *after* scaling, so a rotated 4×2 image reads `4.000004` wide → `sx=1.000001` — rotated rows carry ~1e-6 noise in the 6th decimal (acceptance uses a 2e-6 tolerance on those rows only). Details in the Chinese section.

## Verified / not verified

**Verified** (Windows x64, headless Edge + WebGL, Phaser 4.2.1): `npm test` four stages green; real-game smoke with zero silent drops and Breakout expectations line-exact; main-repo cross-validation with zero tool changes; deterministic double-runs byte-identical on the built-in scene; main repo's 203 pytest items green.

**Not verified / known not to hold**: byte-identical streams across runs of a *real* game — three causes measured and mitigated (game RNG, TweenManager wall clock, physics fixed-step strict float compare; see `src/stepper.mjs`), but async asset loading advances scenes by a variable frame count, so occasional drift remains; browsers outside the Chromium family; non-WebGL renderers.

Family: main repo [AgentLove2d](https://github.com/wangeek/AgentLove2d) (protocol truth, Python tools, criteria, docs) · LÖVE-side host [love-fr](https://github.com/wangeek/love-fr). License: this repo's own code MIT; protocol & generated artifacts follow the main repo.

---

# 中文

[English](#phaser-fr) · **中文**

> **这是 FR 工具链的 web 前端（宿主 = [Phaser](https://phaser.io) 4），不是独立格式。**
> FR 是什么、流长什么样、判据怎么写、工具族怎么用，都以主仓库
> **[wangeek/AgentLove2d](https://github.com/wangeek/AgentLove2d)** 为准。
>
> 本仓库只放**前端**改动：从 Phaser 捕获成流、把流回放进 Phaser。要用 FR 做验证，
> 请从主仓库入手；产出的流直接喂主仓库工具（格式相同，工具零改动）。

FR 的思路一句话：**在引擎边界把"这一帧画了什么"记成文本行，用符号比较代替看图**——
于是"改一处代码有没有改坏"可以用 diff 和断言回答，而不用截图猜。

## 它做什么

给 Phaser 游戏装上捕获器、把游戏循环钉进虚拟时钟，运行就被逐帧录成一份**文本流**
（`.fr`）：每帧记录步长、底色、绘制调用、状态校验和。

```js
import { Capture } from "./src/capture.mjs";
import { makeStepper, STEP_MS } from "./src/stepper.mjs";
const st = await makeStepper(game);          // 停 rAF，钉虚拟时钟（见 stepper.mjs 头注释）
const cap = new Capture(game, { seed: 1 });  // 须在首帧渲染前 install
cap.install();
for (let k = 0; k < N; k++) { cap.beginFrame(k); st.step(); cap.endFrame(STEP_MS / 1000); }
const text = cap.toText();                   // canonical .fr
```

录出来的流长这样（节选一帧）：

```
frame 0
dt 0.016667
asset image 1 4 2 00
clear 0 0 0 255
draw 1 0 30.000000 20.000000 0.000000 1.000000 1.000000 2.000000 1.000000 255 255 255 255
print 2 "HP 87" 30.000000 70.000000 0.000000 1.000000 1.000000 255 255 255 255
s_crc 0
d_crc 4097032936
```

游戏只要自身是确定性的（随机数有固定种子、不读墙钟），两条流的绘制行便**逐字节相同**；
于是"游戏画了什么"变成可以用 diff、grep、锚行断言回答的东西——给 AI agent 做验证用，
不靠看截图，靠读符号行。

## 验收

`npm test` 四段，零 npm 依赖（纯 ESM，`node >= 18`），需一个 Chromium 系浏览器（无头跑）。
Phaser 4.2.1 第一次跑时从 jsDelivr 取一次，缓存在系统临时目录。

```bash
npm test                      # conformance / semantics / replay / capture
npm run test:known-gaps       # 全 op 流回放：目前因 scissor 判 FAIL（见"已知缺口"）
```

| 验收页 | 验什么 | 判据 |
|---|---|---|
| `conformance.mjs` | JS 编解码 vs 主仓 golden 流 | 逐行 round-trip 逐字节、每帧 d_crc 重算 |
| `test/semantics.html` | 回放器各 op 的语义 | 锚点/缩放/quad 切片/tint/rect/line 解码/scissor 登记/rt，11 条 |
| `test/replay.html` | 回放器执行 vs 流 | 每帧 executed == 流的绘制行（逐行按序）、d_crc、无漏 op |
| `test/capture.html` | **捕获器产出的流可信** | 8 条，见下 |

捕获验收验的不是"流能生成"，是生成的**可信**：C1 逐帧捕获行 == **独立手算**期望
（与捕获器零共享；含 45° 旋转用例）；C2 流内 d_crc == 重算、parse→dump 逐字节；
C3 双实例双跑逐字节；C4 捕获的流喂回放器逐行对账；C5 同流回放两遍像素 CRC 稳定；
C6 **不静默丢**——v0 不支持的 Graphics 必须进 unsupported，且 unsupported 里只有它。

产出另经主仓库工具交叉验证（零改动）：`python tools/fr_lint.py` 全绿、`fr_check.py` OK、
`fr_dump.py --geo`（含 `--geo` 判据，规格 §7.1）派生的四角/边长/正交残差正确。

### 旋转行的精度边界（实测，勿当 bug）

`SubmitterQuad` 的 quad 是 `Float32Array`，四角是**乘完尺寸之后**才舍入的，相对误差被
尺寸放大——4×2 的图旋转后宽度读作 `4.000004`，反推 `sx=1.000001`。所以旋转行的
`sx/sy` 在 `%.6f` 第 6 位带 ~1e-6 噪声，本仓验收对该行用 2e-6 容差（其余字段仍逐字节比）。
试过优先取参数里的变换节点 `matrix` 但否决了：容器子图那笔的参数里那个 matrix 是**父容器
的局部矩阵**（算出的 x 多出容器偏移），而顶层对象又没有 matrix——quad 是唯一始终等于
最终屏幕几何的来源。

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

| 靶子 | 形态 | 120 帧出行合计 | 静默丢 | 独立期望 |
|---|---|---|---|---|
| Breakout | 单文件、atlas 帧（砖 60+球+拍）、arcade 物理、指针 | draw 7359（全部） | 0 | **前 36 帧逐行零失配**，资产行与 atlas JSON 逐行相等 |
| Stacker | 图片 + 带阴影文字 + Rectangle + Grid | draw 240 / print 410 / rect 590 | 0（Grid 120 个对象已登记） | 未写（只测量） |
| Snowmen Attack | 4 场景 ES module、atlas 动画、Shader、tween、物理、键盘 | draw 2135 / print 220 | 0（Shader 10 个已登记） | 未写（只测量） |

三条流都过主仓 `fr_lint` / `fr_check` 零改动。

## 捕获怎么挂（实测结论，不是猜的）

Phaser 4 的渲染是**渲染节点图**（`renderer.renderNodes._nodes`），节点**按类型共享实例**。
探针与数据在主仓 `docs/probes/phaser/` 与 `docs/plans/2026-11-27-multi-frontend-phaser.md`。

- **身份**来自游戏对象层：每种对象的 `renderWebGLStep(renderer, go, …)` 每帧恰一次、顺序 = 显示列表。
- **几何**来自节点层 `run` **返回后**读参数里的变换节点——早读一格整体错位、流照样合法。
- 坐标是相机变换之后的屏幕坐标，正是 FR 要的绝对坐标（相机在内核端结算）。
- quad 角序（实测）：左上 → 左下 → 右下 → 右上。
- 帧步长：虚拟时钟五步配方（`src/stepper.mjs` 头注释），每拍 delta 恒等、墙钟同步虚拟化。

冒烟暴露过三个洞，都已修：① atlas 切片是真游戏的主面 → 发 `asset quad`（Phaser 4 帧字段
口径按 `Frame.setSize`/`setTrim` 源码：`cutX/Y/W/H` = 源图矩形、`x/y` = trim 偏移、
`width/height` = **裁后**尺寸、未裁尺寸只在 `data.sourceSize`）；② 一个对象多笔绘制按
**对象**计而非按节点调用计（Grid 每帧 125 次 `FillRect`，按节点计会把缺口放大 150 倍）；
③ 渲染节点清单不可穷举 → **对象层对账**：每帧记录走过 `renderWebGLStep` 的对象，帧末
凡既没出行也没登记的一律登记 `渲染节点未覆盖`——静默丢从此结构上不可能。

## 捕获的覆盖

| 行 | 来源 | 备注 |
|---|---|---|
| `clear` | `game.config.backgroundColor` | 每帧第一行；Phaser Color 的 r/g/b/a 都是 0–255（实测） |
| `draw` | Image / Sprite | 整帧与 atlas 帧都支持：帧 ≠ 源图时发 `asset quad`；**旋转支持**（从 quad 四角按主仓规范 §7.1 / D18 分解出 `rot/sx/sy`）；剪切/退化不近似，发 `err` |
| `print` | Text | 字体尺寸 = style.fontSize；颜色 = style.color；多行 `\n` 原样进文本。**装饰未捕获**（见"已知缺口"） |
| `rect` 0 | Rectangle 填充 | `FillRect` 节点的 quad |
| `rect` 1 | Rectangle 描边 | `StrokePath` 节点的**变换矩阵**（平移 = 屏幕中心、a/d = 有效缩放）+ 对象宽高；该节点的 quad 是上一个对象的（过期），不能用 |

不支持的**不静默丢**（三道闸）：绘制时拒绝的进 `unsupported`；**同时 `err` 写进流**
（`err "draw:unsupported …"`，每帧每类一行——缺口只留在进程内集合里，流本身就看不出
这一笔丢了，判据也就无从发现）；帧末**对象层对账**兜底。Graphics 路径、Shader、
相机底色（`FillCamera`）都在此类。验收据此判 FAIL——"已知"不等于"放行"。

`s_crc` 固定记 0：FR 里它是 Lua 堆状态根的 CRC，浏览器侧没有 Lua 堆——如实说明，不是
假装算过。`d_crc` 是真算的（只算绘制行，`err` 属 log 段不进）。资产载荷是 1 字节占位、
尺寸是真的（浏览器里读回像素是另一件事，回放器按声明尺寸合成纹理）。

## 已知缺口（用了就判 FAIL）

- **回放 `scissor` 不生效**：Phaser 4 WebGL 下对象级 `setMask` 是空操作，相机级遮罩会改
  渲染分层。`npm run test:known-gaps` 跑全 op 流会因此红，修好它这条才会绿。
- **文字装饰未捕获**：`shadowFill`（Stacker 全部标题都带）、描边 `strokeThickness`、
  `align ≠ left`、`wordWrap` 在 FR 的 `print` 行里没有对应参数——现在折进无装饰的
  `print` 行且**没有登记**，与 D18"剪切必须留痕"同族的问题，待按同一条纪律补
  （无 blur 阴影可展开成第二条 print；无等价表达的发 `err`）。
- **Graphics 路径**（fill/stroke → line/poly/circle/arc/points）、旋转的对象级行为已支持、
  相机底色（`FillCamera`）：登记为 unsupported。

## 格式范围（有意收窄）

| 项 | 现状 | 说明 |
|---|---|---|
| canonical 文本 `.fr` | ✅ | 读与写都支持 |
| `.frb` 二进制容器 | ❌ | 只做文本；要二进制让主仓库生成器补字节层 |
| full 档（`%.6f` 定长） | ✅ | |
| `:px` 紧凑档（短名/省略） | ❌ | 先用主仓库 `fr_prec` 转 full 再进 |
| 帧间增量（`CP`/`SET`/`INS`/`DEL`/`MOVE`/`PLACE`/`POSE`/`ENTER`/`EXIT`） | 只识别不展开 | 需展开器；conformance 会报"不展开"并跳过该帧的 CRC |

## 已验证 / 未验证

**已验证**（Windows x64 + 无头 Edge + WebGL，Phaser 4.2.1）：

- `npm test` 四段全绿（2026-11-28，提交 `72ecfc6`；捕获验收 8 条、语义 11 条、golden 逐行一致）
- 真实靶子冒烟：Breakout 前 36 帧与独立手算期望逐行零失配、三靶子零静默丢（数字见上表）
- 主仓交叉验证：三条冒烟流 + 捕获流过 `fr_lint` / `fr_check` / `fr_dump --geo` 零改动
- 确定性（本仓自搭场景）：双实例双跑逐字节相同，跨进程两次启动流指纹相同
- 主仓全量 pytest 203 项通过（含 `fr_check --geo`、旋转判据负例）

**未验证 / 已知不成立**：

- **真游戏跨运行逐字节相同**——已量出三个坑并修（随机源、TweenManager 墙钟、物理固定
  步进的浮点严格比较，见 `src/stepper.mjs`），但资产异步加载期间场景已跑过可变帧数，
  仍偶发不一致。要把"加载"与"推进"彻底分离才治根，不在当前范围
- Chromium 系之外的浏览器；WebGL 之外的渲染器（捕获钩子挂在 WebGL 渲染节点图上）
- `:px` 档、`.frb`、帧间增量的展开（格式范围见上表）
- 回放 `scissor`、文字装饰、Graphics 路径（见"已知缺口"）

**性能特征**：捕获只是行构造 + 每帧一次 CRC，通道实测不是瓶颈（构造 ~368k 行/秒，
见主仓计划文档"通道选择"）；回放每帧全量重建显示列表，长流慢但不崩。`npm test`
四段合计约 1 分钟。

## 目录

```
src/
  fr_table.mjs        命令表数据面（生成物，勿手改）
  codec.mjs           行级编解码（手写单源在主仓 render/js/，同步而来，勿在本仓改）
  conformance.mjs     跨实现验收（同上）
  session.mjs         会话封装（本仓自有，与 Python fr_session.py 同口径）
  capture.mjs         捕获器：渲染节点图 → FR 行
  replay.mjs          回放器：FR 行 → Phaser 显示对象
  stepper.mjs         虚拟时钟步进器（五步配方）
test/
  run.mjs             零依赖无头浏览器驱动（FR_QUERY / FR_STREAM_OUT / FR_BROWSER）
  capture.html        捕获验收 8 条
  replay.html         回放对账验收
  semantics.html      回放器语义验收 11 条
  smoke.html          真实靶子冒烟（测量报告）
  smoke/              三个官方示例游戏的原样拷贝
  golden/             主仓 golden 流副本
```

`fr_table.mjs` / `codec.mjs` / `conformance.mjs` 与主仓库**逐字节相同**，由生成器在
`../phaser-fr/src/` 在场时自动同步。**不要在本仓改它们**——下次同步会被覆盖，而且你在改
一个"两端必须一致"的东西。

## 与主仓库的分工（硬边界）

- **协议真源**：`tables/cmd.tbl` 只在主仓库。本仓不得自带可手改的表。
- **判据语义**：`fr_check` / `fr_diff` / `fr_lint` / 判据文件格式归主仓库。
  **本仓不得自建判据方言**——本仓产出的流直接喂主仓库的工具，格式相同，工具零改动。
- **本仓只做两件事**：从 Phaser 捕获成流、把流回放进 Phaser。

主仓库那边日常用的：`python tools/fr_dump.py <流> [--geo]` 看内容、`fr_check <流> <判据> [--geo]`
跑判据、`fr_diff` 定位回归。详见主仓库 `docs/fr-agent-guide.md`。

## 上手

```bash
git clone git@github.com:wangeek/phaser-fr.git
cd phaser-fr
npm test                      # 不需要 npm install：零依赖；要有 Edge/Chrome（或设 FR_BROWSER）
```

## 相关仓库

- **[AgentLove2d](https://github.com/wangeek/AgentLove2d)** —— 协议真源、Python 工具族、
  判据、文档、生成器
- **[love-fr](https://github.com/wangeek/love-fr)** —— LÖVE 11.5 的魔改宿主（引擎侧捕获与回放）

## 许可

本仓自有代码 MIT。协议与生成物随主仓库。
