# 一轮边界整屏冻结：成因与三项性能参数（0.4.2）

> 日期：2026-12-14
> 状态：**已实施**（0.4.2）
> 触发：真机反馈「0.4.0 轻微卡死；0.4.1 更严重，已整体回退」

## 0. 一句话

不是哪里写了死循环，而是**峰值规模**问题：插件让本该折叠的行保持展开，而官方
折叠容器收起时**卸载整棵正文**，于是「一轮结束」这一帧的代价与「同时展开的
行数」成正比。解决办法不是改官方代码，而是把三个规模参数变成设置项。

## 1. 症状（用户确认）

| 时机 | 表现 |
|---|---|
| 一轮刚开始 / 刚结束的瞬间 | 整屏完全不动，几百毫秒到数秒 |
| 打开 / 切换会话（尤其长会话） | 同上 |
| 手动滚动长转录 | 同上（更轻） |

「整屏完全不动」= 主线程长任务，不是掉帧、不是滚动跟随状态机。

## 2. 证据链

### 2.1 折叠 = 卸载

`build` 后的官方 `DisclosureRow` 最后一句是 `{open && children}`
（`node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx:122`）。
插件侧折叠态直接传 `undefined`：

- `src/client/assistant/AutoReasoningRow.tsx`：`content = expanded ? <div>…</div> : undefined`
- 工具行走官方 `ToolRow`，同样在 `open === false` 时卸载 children

因此「收起一行」不是隐藏，而是销毁整棵 Markdown / 代码高亮 / JSON 子树。

### 2.2 一轮结束时是「全部同时收起」

`AutoGroupSeat`：`autoOpen = groupAutoExpand && !(closed === true)`。轮次关闭瞬间
`group.auto` 变假，`AutoReasoningRow` 与 `use-tool-disclosure` 的 `enabled` 同时
失效 → 该轮**所有**已展开行在同一次 React 提交里翻成折叠。

### 2.3 每个折叠元素都强制一次重排

官方 motion 的 `collapse()` 逐个元素 `offsetHeight` + `parseFloat(getComputedStyle(el).marginTop)`
再写内联样式。读→写→读交错，N 个元素就是 N 次全文档布局。

官方之所以不卡：它的行本来就折叠着，高度是 0，这次读写几乎免费。

### 2.4 0.4.1 为什么更糟

0.4.1 给每个新行再加一次 `void offsetHeight` 强制重排 + 110ms 高度过渡
（已整体回退）。它与「新行挂载」这一峰值叠加，正是"更严重"的来源。

## 3. 三项参数

| 设置 | 默认 | 作用点 | 机制 |
|---|---|---|---|
| `maxExpandedRows` | 3 | `GroupOpenContext.windowAnchorSeq` | 组内只下发「最新 K 条已开始操作」的窗口下界，`anchorSeq >= 下界` 才展开。给"同时展开的行数"设上界 |
| `collapseBatchSize` | 6 | `auto-disclosure.ts` + `collapse-batch.ts` | 收起方向改为 rAF 分帧，每帧 K 行；展开方向仍在渲染期立即生效 |
| `offscreenSkip` | 开 | `<html data-dsh-auto-expand-offscreen>` + 两条 CSS | `content-visibility: auto` + `contain-intrinsic-size`，让浏览器跳过屏幕外正文的排版与绘制 |

三者都**不改变「展开什么」的语义**，都可回退：`0` / `0` / 关 就是 0.4.0 的行为。

## 4. 关键取舍

- **窗口下界而不是白名单**：一个数字就够，React 按 `Object.is` 比较，不会因为
  每次返回新数组而判定变化；`limit = 1` 恰好等于旧的「只留最新一条」。
- **分帧只作用于收起**：展开晚一帧就是可见闪烁，收起晚几帧恰好符合"进度条"
  直觉（旧的先收）。
- **离屏跳过必须是开关**：`contain-intrinsic-size` 给的是估算高度，官方
  `ChatViewport` 靠 ResizeObserver 观察列高做跟随，估算误差可能带来轻微跳动。
  能一键回退比"更快一点"更重要。
- **不碰官方克隆**：三项改动全部落在插件自有文件（`collapse-batch.ts`、
  `offscreen.ts`、`auto-disclosure.ts`、`collapse-timing.ts`）与两份自有 CSS 上，
  `pnpm drift` 不会新增偏离。

## 5. 未做（明确留给以后）

| 方案 | 为什么不做 |
|---|---|
| 折叠保留 DOM（克隆 `DisclosureRow`，把 `open && children` 改成 `hidden`） | 需新增一个 primitives 克隆面，且长期占据内存；先把峰值压到个位数行再说 |
| `startTransition` 包住收起 | 只切分 render 阶段，commit（DOM 卸载 + 布局）仍同步，收益小于分帧 |
| 只在溢出时才挂 ResizeObserver | 要改克隆文件 `use-process-scroll.ts`，收益远小于上面三项 |