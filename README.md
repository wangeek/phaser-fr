# phaser-fr —— FR 帧流在 Phaser（web 2D）上的前端

> 这是 **[AgentLove2d](https://github.com/wangeek/AgentLove2d) FR 工具链**的一个**前端**，
> 不是独立格式。FR 是什么、流长什么样、判据怎么写，都以主仓库为准。

FR 的思路一句话：**在引擎边界把"这一帧画了什么"记成文本行，用符号比较代替看图**——
于是"改一处代码有没有改坏"可以用 diff 和断言回答，而不用截图猜。

本仓库做的事：让 **Phaser 游戏**也能产出、回放这种文本流。

## 现在的状态（说清边界，别指望没有的东西）

**v0 已交付：编解码 + 跨实现一致性验收。** 零运行时依赖（纯 ESM，`node >= 18`）。

```bash
npm test        # = node src/conformance.mjs test/golden/l0_session.fr
```

它会验三条：会话头的表指纹与本 codec 一致、每一行 round-trip 逐字节相等、每帧
`d_crc` 重算相等。

**还没做：捕获与回放**（`capture.js` / `replay.js`）。这两件要接 Phaser 的渲染入口，
得配一个真实的 Phaser 靶游戏才能验——没验过的代码不放进仓库，所以先空着。

## v0 的覆盖范围（有意收窄）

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
| `capture.js` / `replay.js` | 本仓自有 | ✅ |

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
npm test                      # 不需要 npm install：零依赖
```

主仓库那边需要的：`python tools/fr_dump.py <流>` 看内容、`fr_check` 跑判据、
`fr_diff` 定位回归。详见主仓库 `docs/fr-agent-guide.md`。

## 相关仓库

- **[AgentLove2d](https://github.com/wangeek/AgentLove2d)** —— 协议真源、Python 工具族、
  判据、文档、生成器
- **[love-fr](https://github.com/wangeek/love-fr)** —— LÖVE 11.5 的魔改宿主（引擎侧捕获与回放）

## 许可

本仓自有代码 MIT。协议与生成物随主仓库。
