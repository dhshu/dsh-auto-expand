/**
 * 收起分帧调度器的单元测试。
 *
 * 被测对象是 `src/client/collapse-batch.ts` 的纯逻辑，走**真实 import**。
 * 分帧实现本身被替换成可手动推进的队列，因此断言的是"哪一帧跑了几个"，
 * 不是时间。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearCollapseQueue, pendingCollapseCount, scheduleCollapse, setCollapseFrameScheduler,
} from '../src/client/collapse-batch.ts'

/**
 * 造一个手动分帧器。
 * @returns 队列与推进工具。
 */
function manualFrames() {
  /** @type {Array<() => void>} */
  let pending = []
  return {
    /** 交给 `setCollapseFrameScheduler` 的分帧实现。 */
    schedule(callback) { pending.push(callback) },
    /** 推进一帧：执行当前排队的帧回调。 */
    flush() {
      const due = pending
      pending = []
      for (const callback of due) callback()
    },
    /** 当前是否有排队的帧。 */
    get scheduled() { return pending.length },
  }
}

/**
 * 在隔离环境里跑一段断言。
 * @param {object} frames - 手动分帧器。
 * @param {() => void} body - 测试体。
 */
function withFrames(frames, body) {
  const restore = setCollapseFrameScheduler(frames.schedule)
  clearCollapseQueue()
  try {
    body()
  } finally {
    clearCollapseQueue()
    restore()
  }
}

test('batchSize = 0：同步执行，不进队列', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    const cancel = scheduleCollapse(() => done.push('a'), 0)
    assert.deepEqual(done, ['a'], '0 表示调用方要求立即执行')
    assert.equal(pendingCollapseCount(), 0)
    assert.equal(frames.scheduled, 0, '不应排队等帧')
    cancel()
  })
})

test('分帧：每帧最多执行 batchSize 个，其余留到下一帧', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    for (const id of [1, 2, 3, 4, 5]) {
      scheduleCollapse(() => done.push(id), 2)
    }
    assert.equal(pendingCollapseCount(), 5)
    assert.equal(frames.scheduled, 1, '多任务只需排一帧')

    frames.flush()
    assert.deepEqual(done, [1, 2], '第一帧只跑 2 个')

    frames.flush()
    assert.deepEqual(done, [1, 2, 3, 4])

    frames.flush()
    assert.deepEqual(done, [1, 2, 3, 4, 5], '最后一帧把剩下的跑完')
    assert.equal(pendingCollapseCount(), 0)
    assert.equal(frames.scheduled, 0, '队列空了就不再排帧')
  })
})

test('FIFO：先登记的行先收起（旧的先收，最新的最后收）', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    for (const id of ['old', 'mid', 'new']) scheduleCollapse(() => done.push(id), 1)
    frames.flush()
    frames.flush()
    frames.flush()
    assert.deepEqual(done, ['old', 'mid', 'new'])
  })
})

test('取消：尚未执行的任务被撤下，不会误收', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    const cancel = scheduleCollapse(() => done.push('x'), 1)
    scheduleCollapse(() => done.push('y'), 1)
    cancel()
    assert.equal(pendingCollapseCount(), 1)
    frames.flush()
    assert.deepEqual(done, ['y'], '被取消的任务不执行')
    // 再取消一次是幂等的。
    cancel()
    assert.equal(pendingCollapseCount(), 0)
  })
})

test('clearCollapseQueue：清空后不再执行积压任务', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    scheduleCollapse(() => done.push('a'), 1)
    scheduleCollapse(() => done.push('b'), 1)
    clearCollapseQueue()
    assert.equal(pendingCollapseCount(), 0)
    frames.flush()
    assert.deepEqual(done, [], '清空后任何残留帧都不产生收起')
  })
})

test('每帧大小取队首登记值（同一轮的行必然同值）', () => {
  const frames = manualFrames()
  withFrames(frames, () => {
    const done = []
    scheduleCollapse(() => done.push('a'), 1)
    scheduleCollapse(() => done.push('b'), 9)
    // 队首登记的是 1，因此这一帧只跑一个。
    frames.flush()
    assert.deepEqual(done, ['a'])
    frames.flush()
    assert.deepEqual(done, ['a', 'b'])
  })
})