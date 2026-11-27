// stepper.mjs —— 把 Phaser 的游戏循环钉成"虚拟时钟 + 手动步进"（已验证配方）
//
// 配方来自探针实测（主仓 docs/probes/phaser/timestep.html；数据与结论见
// docs/plans/2026-11-27-multi-frontend-phaser.md「时间基准」一节），五步缺一不可：
//   1. 以**状态**为准等循环真跑起来（loop.started && loop.running）再 sleep——
//      READY 事件早于 loop.start()，在事件里 sleep 等于没调，随后两条循环
//      交替推进同一个 TimeStep；
//   2. 关平滑器（smoothStep=false）：它按 targetFps 截断 delta，重置后还有
//      120 拍冷却期，非 60Hz 的步长会被改写；
//   3. 虚拟时钟原点钉 0（lastTime=time=0）：否则传给 update 的 time
//      每次运行都不同，步长恒定也不等于运行确定；
//   4. 每拍 step(k × STEP)：乘法不累加——累加几百拍会漂出舍入误差。
//      但**相邻两拍的差并不恒等于 STEP**：k×STEP 的乘法取整让 delta 在 STEP 上下
//      浮动几个 ulp（实测 16.66666666666663 / 16.666666666666742 交替）。物理的固定
//      步进与 tween 的 gap 判定都是严格比较，delta 小 3e-14 就跳一步、余数累积，之后
//      相位永久偏开（Snowmen 实测：同一输入两次运行位置差 0.001～24px）。所以每拍前
//      把 lastTime 也钉成 t − STEP：两个相近 double 相减无舍入（Sterbenz），delta 才
//      恰好等于 STEP，且 STEP > 物理 _frameTimeMS 时每帧恰好走一步。
//   5. **墙钟也虚拟化**（Date.now 每拍 +STEP）。Phaser 4 的 TweenManager 不用游戏
//      delta，按 Date.now() 攒够 gap=1000/240 才 tick、推进量 = 墙钟间隔（源码
//      TweenManager.start / getDelta）。不钉它：tween 在手动步进下冻结，偶尔凑满
//      一个 gap 才跳一格——流照样合法，但两次运行不同（Snowmen/Stacker 实测，
//      物理照常每帧推进，所以很容易只怪到"游戏有随机"上）。
// TimeStep.step(time) 只有一个参数（第二个会被忽略）。
//
// 帧边界：step() 同步完成 update → render；捕获器在 step 前后 beginFrame/endFrame，
// 一拍就是一帧（与 LÖVE 侧 present 钩子逐帧追加同义）。
//
// 到达"玩"的场景之前也必须全程步进（boot / 加载 / 场景切换都只由 step 推进）：
// 网络回调在步与步之间跑，但不推进游戏时间；若让真 rAF 先跑一段再 sleep，
// 那段的帧数随网络/时序变，tween 的起点就带着不可控时间。

export const STEP_MS = 1000 / 60;

/** 等游戏循环真正启动后停掉 rAF，返回手动步进器。 */
export async function makeStepper(game, { stepMs = STEP_MS } = {}) {
  await new Promise((resolve) => {
    const wait = () => (game.loop.started && game.loop.running)
      ? resolve() : requestAnimationFrame(wait);
    wait();
  });
  game.loop.sleep();
  game.loop.smoothStep = false;
  game.loop.lastTime = 0;
  game.loop.time = 0;

  // 墙钟 → 虚拟钟：每拍恰好 +stepMs（乘法，不累加）。基数必须是 0 这种小数——曾用
  // "真实纪元 + k×stepMs"，纪元 ~1.8e12 让 double 的 ulp 只有 2.4e-4ms，TweenManager
  // 做差时噪声放大成 0.001px 的位置抖动，两次运行就不同（Snowmen 实测）。
  // Phaser 内对 Date.now 的用法全是做差（tween 计时、池的老化）或在游戏构造期
  // （配置种子），小基数不影响它们。
  const realNow = Date.now;
  let k = 0;
  Date.now = () => k * stepMs;

  return {
    stepMs,
    /** 步进一帧（update → render 同步完成），返回该拍的虚拟时间（ms）。 */
    step() {
      const t = (k + 1) * stepMs;
      // 钉 lastTime：让 Phaser 算出的 delta = t − lastTime 恰好等于 stepMs（见配方第 4 条）
      game.loop.lastTime = t - stepMs;
      game.loop.time = t - stepMs;
      game.loop.step(t);
      k++;
      return t;
    },
    /** 已步进的帧数。 */
    get frames() { return k; },
    /** 还原真实墙钟（同一页面要回到正常 rAF 运行时用）。 */
    restore() { Date.now = realNow; },
  };
}
