// stepper.mjs —— 把 Phaser 的游戏循环钉成"虚拟时钟 + 手动步进"（已验证配方）
//
// 配方来自探针实测（主仓 docs/probes/phaser/timestep.html；数据与结论见
// docs/plans/2026-11-27-multi-frontend-phaser.md「时间基准」一节），四步缺一不可：
//   1. 以**状态**为准等循环真跑起来（loop.started && loop.running）再 sleep——
//      READY 事件早于 loop.start()，在事件里 sleep 等于没调，随后两条循环
//      交替推进同一个 TimeStep；
//   2. 关平滑器（smoothStep=false）：它按 targetFps 截断 delta，重置后还有
//      120 拍冷却期，非 60Hz 的步长会被改写；
//   3. 虚拟时钟原点钉 0（lastTime=time=0）：否则传给 update 的 time 每次运行
//      都不同，步长恒定也不等于运行确定；
//   4. 每拍 step(k × STEP)：乘法不累加——累加几百拍会漂出舍入误差。
// TimeStep.step(time) 只有一个参数（第二个会被忽略）。
//
// 帧边界：step() 同步完成 update → render；捕获器在 step 前后 beginFrame/endFrame，
//   一拍就是一帧（与 LÖVE 侧 present 钩子逐帧追加同义）。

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
  let k = 0;
  return {
    stepMs,
    /** 步进一帧（update → render 同步完成），返回该拍的虚拟时间（ms）。 */
    step() {
      const t = ++k * stepMs;
      game.loop.step(t);
      return t;
    },
    /** 已步进的帧数。 */
    get frames() { return k; },
  };
}
