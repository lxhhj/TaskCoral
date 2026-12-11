# TaskCoral · 任务夹

Windows 桌面四象限（艾森豪威尔矩阵）任务小组件。Electron + 原生 HTML/CSS/JS，除 electron 外零依赖。

> 前身「柳晓任务夹」，更名后首次启动会自动把旧数据目录迁移到新位置。

## 运行

```bash
npm install
npm start
```

网络受限导致 Electron 二进制下载失败时，先设置镜像再安装：

```bash
# Git Bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install

# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
```

## 功能

- **四象限**：紧急+重要（珊瑚红）/ 重要+不紧急（海蓝）/ 紧急+不重要（金黄）/ 不紧急+不重要（雾灰）
- **快捷输入解析**：输入框直接写「明天17点 提交周报」「周五 交稿」「12月20日 结账」，自动识别截止时间
- **截止时间与提醒**：卡片显示三态时间徽章（逾期红/今天黄/未来灰）；到点触发 Windows 原生 Toast 通知，点击唤起窗口；设截止未设提醒时自动补「提前 30 分钟」
- **任务详情抽屉**：悬停卡片点 ⓘ 或双击打开——标题、备注、截止/提醒时间、重复规则、所属象限、删除
- **重复任务**：每天（每 N 天）/ 工作日 / 每周（多选周几）/ 每月（N 号）；完成时自动生成下一次任务并保留提醒提前量
- **搜索过滤**：Ctrl+K 或点 🔍 展开搜索条，按文字（标题+备注）实时过滤，支持 全部/未完成/已完成/今天/已逾期 筛选，卡片保留原象限
- **任务卡片**：单击行内编辑（Enter 保存 / Esc 取消 / 失焦保存），复选框完成划线变淡，悬停显示详情/删除，Ctrl+Z 撤销删除
- **拖拽**：HTML5 原生拖拽跨象限并按鼠标位置插入，目标象限高亮
- **窗口**：无边框深海玻璃、默认置顶、头部可拖动、右下角手柄缩放，位置与大小重启还原
- **托盘**：左键单击显隐切换；右键弹钉钉风自绘菜单（浅色圆角、文字居中、带图标与状态圆点）＝显示/隐藏、置顶显示、开机自启、导出数据、导入数据…、关于（跳转 [lxhhj.bond](https://lxhhj.bond)）、退出
- **数据安全**：改动 300ms 防抖写盘；启动时自动备份到 `backups/`（保留最近 7 份），导入前强制备份；导入支持合并/覆盖两种模式
- **自启**：`app.setLoginItemSettings`，勾选态与系统实际状态双向同步
- **安全**：`contextIsolation: true`、`nodeIntegration: false`，Node 能力仅经 `preload.cjs` 的 contextBridge 暴露
- **品牌**：窗口左上角使用用户头像 Logo；托盘和 exe 使用专门的小尺寸深海四象限罗盘徽章

## 数据位置

```text
%APPDATA%\TaskCoral · 任务夹\tasks.json   # 任务数据
%APPDATA%\TaskCoral · 任务夹\config.json  # 窗口位置/大小、置顶状态
%APPDATA%\TaskCoral · 任务夹\backups\     # 自动备份
```

旧版「柳晓任务夹」目录的数据会在新版首次启动时自动迁移过来。

## 结构

```text
task-widget/
├─ package.json
├─ main.js        # 窗口 / 托盘 / 自启 / IPC / 持久化 / 导出
├─ preload.cjs    # contextBridge 暴露 api
├─ scripts/
│  └─ make-icon.cjs # 零依赖生成深海四象限罗盘图标
├─ build/
│  └─ icon.png     # electron-builder 的 exe 图标源
└─ src/
   ├─ index.html
   ├─ style.css
   ├─ renderer.js  # 渲染 / 增删改 / 拖拽 / 防抖保存
   └─ assets/logo.jpg
```

## 打包发版

```bash
npm run icon   # 生成 build/icon.png
npm run dist   # 生成 NSIS 安装包 + portable 绿色版，产物在 release/
```

产物：

- `release/TaskCoral · 任务夹 Setup 1.2.0.exe` —— NSIS 安装包，可选目录、桌面快捷方式、卸载项
- `release/TaskCoral · 任务夹-绿色版-1.2.0.exe` —— 单文件免安装版，双击直接运行，数据跟随 exe 旁的 `Data/` 目录
- `release/win-unpacked/` —— 目录版，适合开发调试

国内网络打包时：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
npm run dist
```

## 图标设计说明

参考 Todoist、TickTick、Microsoft To Do 的小尺寸图标策略后，托盘图标没有直接缩小头像 Logo，而采用专门的深海四象限罗盘徽章：

- 深海墨蓝圆角徽章底，适配 Windows 深色/浅色任务栏
- 四个低饱和象限色块，保留四象限产品语义
- 中央暖白四向罗盘符号，提高 16px/32px 下的识别度
- 窗口左上角继续使用头像 Logo，保留个性品牌识别

`main.js` 和 `scripts/make-icon.cjs` 使用同一套几何设计：前者运行时生成托盘 PNG，后者生成 `build/icon.png`，由 electron-builder 转换为 Windows exe 图标。

## 注意事项

- 未签名产物首次运行可能弹 SmartScreen「未知发布者」警告；点击「仍要运行」即可
- Windows 可能缓存旧托盘图标；更新后若仍显示旧图标，退出应用并重启 Windows 资源管理器
- 无边框透明窗口在 Windows 上原生边缘缩放不稳定，因此提供右下角缩放手柄
- `electron-builder` 仅为构建期依赖，运行时不需要额外安装 Node.js
