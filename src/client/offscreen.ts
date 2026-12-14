/**
 * 「离屏内容跳过布局与绘制」的开关。
 *
 * ## 它解决什么
 *
 * 插件让本该折叠的内容保持展开，于是转录里常驻着大量正文（思考 Markdown、
 * 工具结果卡片）。它们对布局与绘制的成本与**总量**成正比，与是否在屏幕上无关：
 * 长会话打开、切换会话、滚动转录时，主线程都在为看不见的内容干活。
 *
 * `content-visibility: auto` 让浏览器跳过离屏元素的布局与绘制，只保留一个
 * 由 `contain-intrinsic-size` 给出的占位高度；元素靠近视口时再真正渲染。
 *
 * ## 为什么用全局属性而不是 CSS 变量
 *
 * CSS Modules 的规则是静态的，读不到插件设置。这里用
 * `<html data-dsh-auto-expand-offscreen="on|off">` 把设置投影成 CSS 能看见的
 * 状态，样式表里用 `html[data-dsh-auto-expand-offscreen='on'] …` 门控。
 *
 * 好处是零组件改动：不必给官方克隆的行加 prop，也不会因为属性缺失而误开
 * （默认 `off`，即未安装/未接管时行为与官方一致）。
 *
 * ## 为什么它是一个可以关掉的设置
 *
 * `contain-intrinsic-size` 在元素尚未渲染时给出的是**估算高度**。官方
 * `ChatViewport` 用 ResizeObserver 观察列高来决定是否跟随底部；估算值与真实值
 * 的差额可能让跟随出现轻微跳动。这条规则能大幅削峰，但真机手感必须可回退。
 */

import { settingsSource } from './settings.ts'

/** 投影到 `<html>` 上的属性名。 */
export const OFFSCREEN_ATTRIBUTE = 'data-dsh-auto-expand-offscreen'

/** `document.documentElement.dataset` 里对应的键（kebab-case 转驼峰）。 */
const OFFSCREEN_DATASET_KEY = 'dshAutoExpandOffscreen'

/**
 * 设置开关时写进属性的取值。
 * @param enabled - 是否跳过离屏内容的布局与绘制。
 * @returns 属性值。
 */
export function offscreenAttributeValue(enabled: boolean): string {
  return enabled ? 'on' : 'off'
}

/**
 * 把开关写到根元素上。
 *
 * 没有 `document`（Node 侧冒烟测试、单元测试）时静默跳过：本模块只负责浏览器
 * 表现，缺 DOM 不是错误。
 * @param enabled - 是否跳过离屏内容的布局与绘制。
 * @param root - 根元素；默认 `document.documentElement`。
 */
export function applyOffscreenSkip(enabled: boolean, root?: HTMLElement): void {
  if (typeof document === 'undefined' && root === undefined) return
  const target = root ?? document.documentElement
  target.dataset[OFFSCREEN_DATASET_KEY] = offscreenAttributeValue(enabled)
}

/**
 * 移除根元素上的属性（插件卸载时用）。
 */
export function clearOffscreenSkip(): void {
  if (typeof document === 'undefined') return
  delete document.documentElement.dataset[OFFSCREEN_DATASET_KEY]
}

/**
 * 按当前设置投影一次，并跟随后续设置变化。
 *
 * 订阅的是模块级 `settingsSource`，因此不依赖 `configForms` 是否就绪：
 * 设置服务缺失时它一直是默认值（开启），属性也一直是 `on`。
 * @returns 退订函数（不负责清属性，由调用方另行 `clearOffscreenSkip`）。
 */
export function installOffscreenSkip(): () => void {
  const apply = (): void => { applyOffscreenSkip(settingsSource.getSnapshot().offscreenSkip) }
  apply()
  return settingsSource.subscribe(apply)
}
