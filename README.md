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

## 捕获怎么挂（实测结论，不是猜的）

Phaser 4 的渲染是**渲染节点图**（`renderer.renderNodes._nodes`），节点**按类型共享实例**。
探针与数据在主仓 `docs/probes/phaser/` 与 `docs/plans/2026-11-27-multi-frontend-phaser.md`。

- **身份**来自游戏对象层：每种对象的 `renderWebGLStep(renderer, go, …)` 每帧恰一次、顺序 = 显示列表。
- **几何**来自节点层 `run` **返回后**读参数里的变换节点——早读一格整体错位、流照样合法。
- 坐标是相机变换之后的屏幕坐标，正是 FR 要的绝对坐标（相机在内核端结算）。
- quad 角序（实测）：左上 → 左下 → 右下 → 右上。
- 帧步长：虚拟时钟四步配方（`src/stepper.mjs` 头注释），每拍 delta 恒等于 1/60。

## v0.1 捕获的覆盖

| 行 | 来源 | 备注 |
|---|---|---|
| `clear` | `game.config.backgroundColor` | 每帧第一行；Phaser Color 的 r/g/b/a 都是 0–255（实测） |
| `draw` | Image / Sprite | 整帧纹理、无旋转；缩放与锚点按屏幕几何反推（含相机 zoom） |
| `print` | Text | 字体尺寸 = style.fontSize × resolution；颜色 = style.color；带 tint 拒绝 |
| `rect` 0 | Rectangle 填充 | `FillRect` 节点的 quad |
| `rect` 1 | Rectangle 描边 | `StrokePath` 节点的**变换矩阵**（平移 = 屏幕中心、a/d = 有效缩放）+ 对象宽高；该节点的 quad 是上一个对象的（过期），不能用 |

不支持的**不静默丢**：Graphics 的 fill/stroke 路径、旋转对象、atlas 切片、相机底色
（`FillCamera`）等都进 `Capture.unsupported`（带原因）。验收据此判 FAIL——"已知"不等于"放行"。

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
