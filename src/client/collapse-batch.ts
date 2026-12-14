/**
 * 收起动作的分帧调度器。
 *
 * ## 为什么需要它
 *
 * 一轮结束时，官方语义是「该轮所有自动展开的行一起收起」。而官方的折叠容器
 * 是 `{open && children}`（`DisclosureRow.tsx:122`）：收起 = **卸载整棵正文
 * 子树**。于是同一帧里会发生两件事，代价都与「本轮回展开过多少行」成正比：
 *
 * 1. React 同步提交 N 个组件的 DOM 卸载（Markdown / 代码高亮 / JSON 树全部销毁）；
 * 2. 官方 motion 的 `collapse()` 对每个折叠元素读一次 `offsetHeight` 与
 *    `getComputedStyle().marginTop` 再写内联样式——读→写→读交错，N 行就是
 *    N 次全文档布局。
 *
 * 真机表现是「整屏完全不动几百毫秒到数秒」（见 `spec/PERF-PLAN.md`）。
 *
 * ## 它做什么
 *
 * 把「同一帧收起 N 行」改成「每帧收起 K 行」：N 行仍会全部收起，只是摊到
 * 若干帧里。观感从「整屏冻结」变成「行依次收起」——而后者本来就更接近
 * 进度条的语义（旧的先收，最新的最后收）。
 *
 * ## 为什么是 rAF 而不是 setTimeout
 *
 * 每一批的工作量本身就含一次布局；在帧边界前提交，浏览器仍能把这一批的
 * 渲染并进同一帧，不会为了「排下一批」而额外掉一帧。
 *
 * ## 与 React 的关系
 *
 * 同一帧里调用的多个 `setState` 会被 React 自动批处理成**一次**提交，
 * 因此「每帧 K 个回调」= 「每帧一次提交、卸载 K 棵子树」。这正是我们要的粒度。
 */

/** 一个待收起的动作（通常是几个 `setState`）。 */
export type CollapseJob = () => void

/** 队列里的一个任务：动作 + 它所属的分帧大小（调用时刻的快照）。 */
interface QueuedCollapse {
  readonly run: CollapseJob
  /** 处理本任务的那一帧最多执行多少个任务；0/负数按 1 处理。 */
  readonly batchSize: number
}

/** 默认分帧实现：浏览器里用 rAF，Node（测试/冒烟）里退化为 16ms 定时器。 */
function defaultScheduler(callback: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback)
  else setTimeout(callback, 16)
}

/** 当前分帧实现。 */
let scheduleFrame: (callback: () => void) => void = defaultScheduler

/** 待处理队列（FIFO：先出现的行先收）。 */
const queue: QueuedCollapse[] = []

/** 是否已经排了一帧。 */
let frameRequested = false

/**
 * 替换分帧实现，供测试手动推进。
 * @param next - 新的分帧实现（通常把回调推进一个可手动 flush 的队列）。
 * @returns 恢复原实现的函数。
 */
export function setCollapseFrameScheduler(next: (callback: () => void) => void): () => void {
  const previous = scheduleFrame
  scheduleFrame = next
  return () => { scheduleFrame = previous }
}

/**
 * 当前排队中的收起动作数量。
 * @returns 尚未执行的任务数。
 */
export function pendingCollapseCount(): number {
  return queue.length
}

/**
 * 清空队列（测试之间隔离状态用）。
 */
export function clearCollapseQueue(): void {
  queue.length = 0
  frameRequested = false
}

/** 排一帧（已排过就不重复排）。 */
function pump(): void {
  if (frameRequested || queue.length === 0) return
  frameRequested = true
  scheduleFrame(runFrame)
}

/** 执行一帧：取下 K 个任务跑掉，队列还有剩就再排一帧。 */
function runFrame(): void {
  frameRequested = false
  // 分帧大小取队首任务登记的值：同一轮里的行用的一定是同一个设置值。
  const size = Math.max(1, queue[0]?.batchSize ?? 1)
  const batch = queue.splice(0, size)
  for (const item of batch) item.run()
  if (queue.length > 0) pump()
}

/**
 * 登记一个收起动作。
 *
 * 调用方必须保证同一个组件在同一时刻只登记一个任务（`auto-disclosure.ts`
 * 用 effect 的清理函数回收前一个），否则会重复提交。
 * @param run - 真正执行收起的动作。
 * @param batchSize - 每帧最多执行多少个；`0` 表示调用方要求立即执行，
 *   此时本函数同步执行并返回空的取消函数。
 * @returns 取消函数：撤销尚未执行的任务。
 */
export function scheduleCollapse(run: CollapseJob, batchSize: number): () => void {
  if (!(batchSize > 0)) {
    run()
    return () => {}
  }
  const item: QueuedCollapse = { run, batchSize }
  queue.push(item)
  pump()
  return () => {
    const index = queue.indexOf(item)
    if (index !== -1) queue.splice(index, 1)
  }
}