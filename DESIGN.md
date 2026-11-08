---
name: Power
description: 可切换的本地 Agent 工作台外观
colors:
  classic-night: "#0a0c18"
  classic-ink: "#11142499"
  classic-surface: "#161a2e"
  classic-line: "#2a2f4d"
  classic-text: "#ece8f4"
  classic-dim: "#8f8cab"
  classic-bomb: "#ff5a36"
  classic-pink: "#ff4f9a"
  classic-violet: "#8b6cff"
  classic-unread: "#4c9bff"
  chainsaw-night: "#151413"
  chainsaw-ink: "#171615"
  chainsaw-surface: "#211f1c"
  chainsaw-line: "#45413b"
  chainsaw-text: "#ece7dd"
  chainsaw-dim: "#b0a798"
  chainsaw-blood: "#d52d3c"
  chainsaw-amber: "#ecac45"
  chainsaw-paper: "#d9d2c3"
  chainsaw-unread: "#72b6ff"
typography:
  display:
    fontFamily: "Dela Gothic One, sans-serif"
  cjk:
    fontFamily: "PingFang SC, Hiragino Sans GB, Zen Kaku Gothic New, sans-serif"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, monospace"
  classic-body:
    fontFamily: "Zen Kaku Gothic New, -apple-system, PingFang SC, sans-serif"
    fontSize: "15px"
    lineHeight: 1.6
  chainsaw-body:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, monospace, PingFang SC, Hiragino Sans GB, Zen Kaku Gothic New, sans-serif"
    fontSize: "15px"
    lineHeight: 1.6
  chainsaw-headline:
    fontFamily: "Dela Gothic One, sans-serif, PingFang SC, Hiragino Sans GB, Zen Kaku Gothic New, sans-serif"
    fontSize: "clamp(34px,4vw,58px)"
    fontWeight: 900
    lineHeight: 1.15
    letterSpacing: "-1px"
rounded:
  classic-button: "10px"
  classic-card: "14px"
  chainsaw-control: "2px"
  chainsaw-card: "0px"
spacing:
  chainsaw-card-gap: "12px"
  chainsaw-card-padding: "16px 14px"
  chainsaw-nav-padding: "8px 12px"
components:
  classic-button:
    backgroundColor: "#ffffff0d"
    textColor: "{colors.classic-text}"
    rounded: "{rounded.classic-button}"
    padding: "5px 10px"
  chainsaw-send:
    backgroundColor: "{colors.chainsaw-blood}"
    textColor: "#fff"
    rounded: "{rounded.chainsaw-card}"
    padding: "11px 22px"
  chainsaw-card:
    backgroundColor: "#25211def"
    textColor: "{colors.chainsaw-text}"
    rounded: "{rounded.chainsaw-card}"
    padding: "{spacing.chainsaw-card-padding}"
---

# Design System: Power

## Overview

**Creative North Star: "可随时合上的公安档案"**

Power 采用 Operate 模式：任务、输入与真实执行状态先于装饰。电锯人主题以炭黑、血红和橙黄建立粗粝漫画档案感；原版继续使用既有霓虹雨夜外观。两套主题共享聊天功能，不能把新主题规则追溯成原版规则。

规范提取自 `ui.html` 最终生效样式；前置同名 CSS 变量可能被后续覆盖。颜色和基础尺度以前置 token 为准，扩展 token 与组件预览位于 `.impeccable/design.json`。

**Key Characteristics:**
- 两套外观，随时切回原版。
- 任务优先，装饰不拦截点击或遮挡内容。
- 新主题使用折角、硬阴影和局部动态反馈。

## Colors

原版的冷夜底色、粉紫霓虹与角色色保留；新主题的暖炭黑底色、纸色文字、血红主操作和橙黄状态构成独立色组。

- **Primary:** `classic-bomb` 延续原版动作色；`chainsaw-blood` 用于新主题发送与错误边框。
- **Secondary:** `classic-pink`、`classic-violet` 保留既有用途；`chainsaw-amber` 用于导航、焦点、执行状态与链接。
- **Neutral:** 每套 `night`、`ink`、`surface`、`line`、`text`、`dim` 分别表达背景、面板、次级表面、边界、正文和辅助信息；新主题 `paper` 用于入口标题。
- **Status:** 两套 `unread` 都是蓝色圆点，表示完成后未读；不能替换为运行或错误标记。角色色仍来自角色数据，不固定成血红。

## Typography

展示标题沿用 Dela Gothic One，中文标题使用既有 CJK 字体栈。原版保留 Zen Kaku Gothic New 正文；新主题正文与元信息偏向 JetBrains Mono，中文由系统字体补齐。

新主题入口标题使用 `chainsaw-headline`，任务卡标题为粗体中文（13px），元信息为等宽字（10px）。聊天正文行高（1.85）保障长回复阅读。粗粝效果集中于标题和边角，不用于整段回复。

## Layout

原版基础布局为左栏（280px）加主内容；记忆、契约等面板沿用原布局。新主题左栏（250px）、弹性主内容与可关闭右档案（260px）组成工作区。左侧为任务、契约、档案、设置；右侧档案展示角色及其真实配置。

新主题在窗口宽度至少（1400px）时启动显示档案；浏览器、工作台、记忆、契约优先占用右侧。宽度不超过（1250px）时左栏收为（220px），档案作为可关闭浮层；（1000px）进入单栏并提供移动入口；（600px）以下任务卡单列。正文与输入保持同一阅读轴。

## Elevation & Depth

原版保留半透明面板、背景模糊与角色色光晕。新主题采用低透明度印刷颗粒、硬边界及短距离黑色实投影；城市背景只服务于任务入口。背景纹理不获取指针事件，不浮在可操作内容上。精确阴影见 sidecar。

## Shapes

原版保留既有圆角。新主题普通控件为小圆角，卡片方角；发送按钮使用切角轮廓，工具任务单与角色卡使用折角。形状装饰不得裁掉正文、键盘焦点或操作目标。

## Components

- **主题切换：** 顶栏「切回原版 / 电锯人主题」及设置选择器共用设备偏好。`classic` 停用新主题整张样式表，`chainsaw` 启用；不重载页面，保留输入与聊天。
- **导航与档案：** 使用既有按钮及角色数据；选中状态和键盘焦点可识别，右档案可关闭，为功能面板让位。
- **任务卡与工具任务单：** 纸张折角、细边框；悬停仅轻微抬升。工具详情可展开，真实内容与确认操作优先。
- **状态：** 待命、契约执行中、契约成立、契约失败与实际运行状态绑定。有任务步骤时显示完成数量；没有步骤时使用不定进度，不能虚构百分比。加载采用链条纹理进度及锯齿旋转提示，减少动态时保留静态状态。
- **输入与发送：** 炭黑输入框、血红切角发送按钮、橙黄键盘焦点；运行中显示停止动作。点击反馈为短暂局部动画，不遮住回复或确认卡。
- **偏好：** `powerTheme`、`powerThemeSound`、`powerThemeMotion` 存于 localStorage。音效默认关闭；新主题动态独立开关并服从 `prefers-reduced-motion`。原版雨夜开关维持既有行为。

## Do's and Don'ts

### Do:
- **Do** 同时保留原版和新主题，并保证入口随时可用。
- **Do** 使用实际状态、蓝色未读点和清晰焦点反馈。
- **Do** 让减少动态、关闭音效及关闭档案始终有效。

### Don't:
- **Don't** 将外观偏好写入聊天、Agent、模型或登录配置。
- **Don't** 让纹理、折角、动画遮挡任务或截获点击。
- **Don't** 将新主题的颜色、字体与直角组件强加给原版。
