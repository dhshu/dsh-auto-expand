/**
 * 浏览器侧的设置源。
 *
 * 设置通过官方 `configForms` 读写（Host 设置文档），因此跨重启保留。
 *
 * 为什么用模块级单例而不是 React Context：
 *  - `AutoGroupSeat` 与 `AutoReasoningRow` 都深埋在克隆组件树里，
 *    用 Context 要逐层透传；
 *  - 本插件每个页面只有一个实例，单例不会串状态；
 *  - 组件通过 `useAutoExpandSettings()` 订阅，快照只在两个布尔真正变化时替换。
 *
 * 生命周期：模块加载时以默认值起步（默认全开），`apply()` 拿到
 * `configForms` 后接管真实值。因此即使设置服务缺失，插件仍以默认行为工作。
 */
import { useSyncExternalStore } from 'react'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { writeOptimistic } from './settings-write.ts'
import type { CollapseTiming } from './collapse-timing.ts'
import {
  DEFAULT_INSPECT_BUTTON_HIDE_SCOPE, type InspectButtonHideScope,
} from './inspect-button-scope.ts'
import { DEFAULT_GROUP_HEIGHT_PERCENT } from './group-height.ts'

/** 本插件设置命名空间（= Host 半边在 `cordis.patch.yml` 里的 entry id）。 */
export const AUTO_EXPAND_NAMESPACE = 'auto-expand'

/** 字段名（与 Host schema 一致）。 */
export const GROUP_AUTO_EXPAND_FIELD = 'groupAutoExpand'
export const REASONING_AUTO_EXPAND_FIELD = 'reasoningAutoExpand'
export const TOOL_AUTO_EXPAND_FIELD = 'toolAutoExpand'
export const REASONING_COLLAPSE_TIMING_FIELD = 'reasoningCollapseTiming'
export const TOOL_COLLAPSE_TIMING_FIELD = 'toolCollapseTiming'
export const INSPECT_BUTTON_HIDE_SCOPE_FIELD = 'inspectButtonHideScope'
// 高度三字段：**在这里再声明一次字面量**，而不是从 `group-height.ts` re-export。
//
// `contract-consistency` 的字段清单是靠正则匹配 `XXX_FIELD = '...'` 的，
// re-export 不带字面量，会让这三个字段绕过「两边逐字一致」的检查。
// 值必须与 `group-height.ts` 的同名常量相同（有一条测试守住）。
export const GROUP_HEIGHT_UNLIMITED_FIELD = 'groupHeightUnlimited'
export const GROUP_HEIGHT_PERCENT_FIELD = 'groupHeightPercent'
export const GROUP_HEIGHT_HISTORY_FIELD = 'groupHeightHistory'

// 性能三字段（0.4.2）。字面量同样必须写在这里，理由与高度三字段相同：
// `contract-consistency` 靠 `XXX_FIELD = '...'` 的正则收集字段清单。
export const MAX_EXPANDED_ROWS_FIELD = 'maxExpandedRows'
export const COLLAPSE_BATCH_SIZE_FIELD = 'collapseBatchSize'
export const OFFSCREEN_SKIP_FIELD = 'offscreenSkip'

/**
 * 同时展开上限的默认值：3。
 *
 * 一轮结束时「同时收起 N 行」是整屏冻结的来源（`collapse-batch.ts` 有成因），
 * 这个值就是 N 的天花板。`0` = 不限制（旧行为）。
 */
export const DEFAULT_MAX_EXPANDED_ROWS = 3

/** 分帧大小的默认值：每帧收起 6 行。`0` = 同一帧全部收起（旧行为）。 */
export const DEFAULT_COLLAPSE_BATCH_SIZE = 6

/** 离屏跳过的默认值：开启。 */
export const DEFAULT_OFFSCREEN_SKIP = true

/** 默认设置：三个开关默认全开；两个时机默认「下一批操作出现时」；查看按钮不隐藏。 */
export const DEFAULT_SETTINGS: AutoExpandSettings = {
  groupAutoExpand: true,
  reasoningAutoExpand: true,
  toolAutoExpand: true,
  reasoningCollapseTiming: 'next-node',
  toolCollapseTiming: 'next-node',
  inspectButtonHideScope: DEFAULT_INSPECT_BUTTON_HIDE_SCOPE,
  groupHeightUnlimited: false,
  groupHeightPercent: DEFAULT_GROUP_HEIGHT_PERCENT,
  groupHeightHistory: false,
  maxExpandedRows: DEFAULT_MAX_EXPANDED_ROWS,
  collapseBatchSize: DEFAULT_COLLAPSE_BATCH_SIZE,
  offscreenSkip: DEFAULT_OFFSCREEN_SKIP,
}

/** 本插件设置的可观察快照。 */
export interface AutoExpandSettings {
  readonly groupAutoExpand: boolean
  readonly reasoningAutoExpand: boolean
  readonly toolAutoExpand: boolean
  /** 思考的收起时机（与工具同一取值集合）。 */
  readonly reasoningCollapseTiming: CollapseTiming
  /** 工具的收起时机（与思考同一取值集合）。 */
  readonly toolCollapseTiming: CollapseTiming
  /** 工具行「查看」按钮的隐藏范围。 */
  readonly inspectButtonHideScope: InspectButtonHideScope
  /** 操作组是否**不限制**高度。 */
  readonly groupHeightUnlimited: boolean
  /** 高度百分比；100 = 官方默认，**逐像素相同**。 */
  readonly groupHeightPercent: number
  /** 历史轮次的操作组是否也应用自定义高度。 */
  readonly groupHeightHistory: boolean
  /** 同一操作组内最多同时自动展开多少条已开始的操作；0 = 不限制。 */
  readonly maxExpandedRows: number
  /** 收起时每帧最多处理多少行；0 = 同一帧全部收起。 */
  readonly collapseBatchSize: number
  /** 是否让浏览器跳过离屏展开内容的布局与绘制。 */
  readonly offscreenSkip: boolean
}

/** `configForms.get()` 返回的最小契约（只取本插件用到的部分）。 */
export interface ConfigFormLike {
  getSnapshot(): { readonly value: Partial<AutoExpandSettings> | undefined }
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
}

/**
 * 模块级设置源。
 *
 * 默认值起步；`attachSettingsForm()` 成功后跟随 Host 的真实值。
 */
export const settingsSource: SnapshotStore<AutoExpandSettings> = createSnapshotStore(DEFAULT_SETTINGS)

/** 已接管的表单，保证重复接管不会叠加订阅。 */
let attached: { form: ConfigFormLike; dispose: () => void } | undefined

/**
 * 订阅一个 `configForms` 表单，并在任一设置变化时更新 `settingsSource`。
 *
 * 只在**设置值真正变化**时替换快照，因此表单的 `status`/`revision`
 * 抖动不会引起下游重渲染。
 * @param form - 官方 configForms 表单，命名空间为本插件 entry id。
 * @returns 释放订阅的函数。
 */
export function attachSettingsForm(form: ConfigFormLike): () => void {
  attached?.dispose()

  const read = (): AutoExpandSettings => {
    const value = form.getSnapshot().value
    return {
      groupAutoExpand: value?.groupAutoExpand ?? DEFAULT_SETTINGS.groupAutoExpand,
      reasoningAutoExpand: value?.reasoningAutoExpand ?? DEFAULT_SETTINGS.reasoningAutoExpand,
      toolAutoExpand: value?.toolAutoExpand ?? DEFAULT_SETTINGS.toolAutoExpand,
      reasoningCollapseTiming:
        value?.reasoningCollapseTiming ?? DEFAULT_SETTINGS.reasoningCollapseTiming,
      toolCollapseTiming: value?.toolCollapseTiming ?? DEFAULT_SETTINGS.toolCollapseTiming,
      inspectButtonHideScope:
        value?.inspectButtonHideScope ?? DEFAULT_SETTINGS.inspectButtonHideScope,
      groupHeightUnlimited:
        value?.groupHeightUnlimited ?? DEFAULT_SETTINGS.groupHeightUnlimited,
      // 回到普通的 `??` 回落：百分比现在是纯数字（100 = 官方默认），
      // 不再需要「区分用户清空与从未设置」那套特殊处理。
      groupHeightPercent:
        value?.groupHeightPercent ?? DEFAULT_SETTINGS.groupHeightPercent,
      groupHeightHistory: value?.groupHeightHistory ?? DEFAULT_SETTINGS.groupHeightHistory,
      // 计数类字段：Host 侧接受小数（见 `src/index.ts` 的 schema 注释），
      // 在消费处向下取整；这里只做「缺失回落默认值」。
      maxExpandedRows: value?.maxExpandedRows ?? DEFAULT_SETTINGS.maxExpandedRows,
      collapseBatchSize: value?.collapseBatchSize ?? DEFAULT_SETTINGS.collapseBatchSize,
      offscreenSkip: value?.offscreenSkip ?? DEFAULT_SETTINGS.offscreenSkip,
    }
  }

  const sync = (): void => {
    const next = read()
    const current = settingsSource.getSnapshot()
    if (next.groupAutoExpand === current.groupAutoExpand
      && next.reasoningAutoExpand === current.reasoningAutoExpand
      && next.toolAutoExpand === current.toolAutoExpand
      && next.reasoningCollapseTiming === current.reasoningCollapseTiming
      && next.toolCollapseTiming === current.toolCollapseTiming
      && next.inspectButtonHideScope === current.inspectButtonHideScope
      && next.groupHeightUnlimited === current.groupHeightUnlimited
      && next.groupHeightPercent === current.groupHeightPercent
      && next.groupHeightHistory === current.groupHeightHistory
      && next.maxExpandedRows === current.maxExpandedRows
      && next.collapseBatchSize === current.collapseBatchSize
      && next.offscreenSkip === current.offscreenSkip) return
    settingsSource.set(next)
  }

  // 接管时立刻对齐一次：初始快照可能仍是默认值。
  sync()
  const unsubscribe = form.subscribe(sync)
  const dispose = (): void => {
    unsubscribe()
    if (attached?.form === form) attached = undefined
  }
  attached = { form, dispose }
  return dispose
}

/**
 * 写入一个开关。
 *
 * 乐观：先更新本地快照，再写 Host；写失败时回滚到 Host 的值。
 * 这样开关切换不会因为 RPC 往返而卡顿。具体规则与回滚时机见
 * `settings-write.ts`（那里是可单测的纯逻辑）。
 * @param field - 字段名。
 * @param value - 新值。
 * @returns 写入是否被 Host 接受。
 */
export async function setAutoExpandSetting<Field extends keyof AutoExpandSettings>(
  field: Field,
  value: AutoExpandSettings[Field],
): Promise<boolean> {
  return writeOptimistic(settingsSource, attached?.form, field, value)
}

/**
 * 订阅本插件的设置。
 * @returns 当前设置快照。
 */
export function useAutoExpandSettings(): AutoExpandSettings {
  return useSyncExternalStore(
    settingsSource.subscribe,
    settingsSource.getSnapshot,
    settingsSource.getSnapshot,
  )
}
