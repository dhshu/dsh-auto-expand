/**
 * 自动状态 + 一次性手动覆盖的 disclosure。
 *
 * 为什么不用官方 `use-disclosure.ts`：官方语义是"重置版本变化时整体重置"，
 * 而本插件需要的是"自动状态变化时丢弃手动覆盖、之后由手动接管"。两者在
 * "折叠只触发一次"这一点上不同。
 *
 * ## 三条时序规则（性能版）
 *
 * | 方向 | 时机 | 原因 |
 * |---|---|---|
 * | 展开（`autoOpen` 变真） | **渲染期立即**生效 | 早一帧生效就少一帧闪烁，与官方观感一致 |
 * | 收起（`autoOpen` 变假），`collapseBatchSize > 0` | **分帧排队** | 一轮结束时几十行同时卸载正文 + 官方 motion 逐行强制重排，是"整屏冻结"的来源（见 `collapse-batch.ts`） |
 * | 收起，`collapseBatchSize = 0` | 立即生效 | 退回旧行为，给用户一个可回退的档位 |
 *
 * 为什么之前用派生态（渲染期 setState）而不是 `useEffect`：`useEffect` 会在自动
 * 转换后先渲染一帧旧状态，视觉上是一次闪烁。渲染期 setState 会让 React 立即
 * 重跑本组件，不产生额外帧。展开方向仍然保留这个做法；收起方向因为要排队，
 * 本来就要跨帧，用 effect 反而正确。
 *
 * 这与 `ui-renderer` 的 `useMaybeIncarnation`（scoped-slots.tsx:737-765）同源。
 */
import { useCallback, useEffect, useState } from 'react'
import { scheduleCollapse } from './collapse-batch.ts'
import { useAutoExpandSettings } from './settings.ts'

/** 自动状态 + 一次性手动覆盖的 disclosure。 */
export interface AutoDisclosure {
  /** 当前是否展开。 */
  readonly open: boolean
  /**
   * 当前展开状态是否仍跟随自动状态（即未被用户覆盖）。
   *
   * 用于区分"插件自动展开"与"用户手动展开"：前者需要补滚动定位，
   * 后者必须交给官方 `toggle`，否则已完成的 group 会被强行滚到底部。
   */
  readonly following: boolean
  /** 用户显式设置展开状态。 */
  setOpen(open: boolean): void
  /** 用户切换展开状态。 */
  toggle(): void
}

/**
 * 跟随自动状态的 disclosure，允许用户覆盖一次。
 *
 * `autoOpen` 一旦变化，手动覆盖立即丢弃，渲染回到新的 `autoOpen`。
 * 这条规则实现"折叠只触发一次"：group 从"未关闭"变"已关闭"时自动折叠，
 * 此后 `autoOpen` 恒为 false，用户手动展开即永久保持。
 *
 * 收起方向可以按 `collapseBatchSize` 分帧（见文件头）。排队期间 `open` 仍是
 * `true`——这正是分帧的意义：行还在屏幕上，只是晚几帧才收。
 *
 * @param autoOpen - 当前"应当处于"的自动状态。
 * @returns 当前展开状态、是否仍跟随自动，以及用户操作。
 */
export function useAutoDisclosure(autoOpen: boolean): AutoDisclosure {
  const { collapseBatchSize } = useAutoExpandSettings()
  // 已生效的 autoOpen。与当前值不同说明发生了一次尚未兑现的自动转换。
  const [seen, setSeen] = useState(autoOpen)
  // 用户覆盖。undefined 表示跟随自动。
  const [override, setOverride] = useState<boolean | undefined>(undefined)

  // 展开：渲染期立即同步（与旧实现一致，不产生额外帧）。
  if (autoOpen && !seen) {
    setSeen(true)
    setOverride(undefined)
  }

  // 收起：0 立即；>0 交给分帧调度器。排队期间的 `seen` 仍为 true，
  // 因此 `open` 不会提前变假——行要等轮到它那一帧才收。
  useEffect(() => {
    if (autoOpen || !seen) return
    const commit = (): void => { setSeen(false); setOverride(undefined) }
    if (collapseBatchSize <= 0) {
      commit()
      return
    }
    return scheduleCollapse(commit, collapseBatchSize)
  }, [autoOpen, seen, collapseBatchSize])

  const open = override ?? seen
  const setOpen = useCallback((next: boolean) => { setOverride(next) }, [])
  const toggle = useCallback(() => {
    // `prev` 可能是 undefined（跟随自动），此时以当前可见状态取反——
    // 用 `open` 而不是 `autoOpen`：分帧排队期间两者可能不同（见文件头）。
    setOverride(prev => !(prev ?? open))
  }, [open])

  return { open, following: override === undefined, setOpen, toggle }
}