# 搞佳肴首版验收

V1.00，构建 1。验收使用合成菜谱和独立资料目录。

## 共享功能

- Node 核心测试覆盖整数、小数、分数换算，食谱查找，周界，兼容单位合并，未知单位保留，采购状态隔离，以及坏资料保护。运行 `node --test tests/core.test.cjs`。
- Edge 从本地文件加载同一前端，使用隔离测试接口获得资料，实测新建、编辑、搜索、收藏、按人数换算、安排菜单、排除菜单、勾选跨重载、损坏资料及保存失败保留草稿。三页和编辑框在 300、360、680、1180 像素宽度下通过布局检查。运行 `node tests/browser.test.mjs`。
- 样例中番茄从克和千克汇合为 800 g，鸡蛋以 7 个和 100 g 单独列出。勾选番茄后，增加菜单人数使总量达到 1000 g，该项恢复待买。取消一份菜单使需求降至 600 g 时，已有已购数量覆盖该项。

## Windows

- MSI 已在 Windows 11 x64 安装到 `D:\GaoSeries\GaoJiaYao`，包摘要与同名 SHA-256 文件一致。MSI 和 EXE 未经过 Authenticode 签名。Windows 10 未单独实机验收。
- 安装后的 WebView2 通过示例、采购状态写盘及重开验证，关闭主窗后保持托盘驻留，从托盘或第二次启动可重开，完全退出后进程和托盘项消失。
- EXE 保留 16–256 像素的 20 个原生分辨率。PE 和 Windows Shell 在这 20 个尺寸的实际像素均与源 ICO 一致。150% 缩放下任务栏窗口小图为 24 像素，大图为 48 像素，通知区域实际用图为 24 像素。开始菜单和桌面快捷方式分别核对安装目标、应用标识和 Shell 原生像素。见 [Windows 验收记录](windows/VALIDATION.md)。

## macOS

- 已核验构建及安装脚本语法、应用标识和图标文件结构。ICNS 含 11 个标准或 Retina 位图段。共享功能由 Windows 上的 Edge 回归覆盖。
- 原生编译和 WebKit 冒烟由 `bash scripts/build-macos.sh --verify-only` 执行。流程调用真实资料桥和资料库，包含样例、采购清单、勾选和重载复查。
- 仍待 Apple Silicon 实际执行。正式签名 DMG 和 Finder、Dock、Spotlight、菜单栏入口验收需要原签名 Mac。见 [原签名 Mac 交接](macos/README.md)。
