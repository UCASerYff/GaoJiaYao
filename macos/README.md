# 搞佳肴 macOS

支持 Apple Silicon 和 macOS 14 及以上。应用标识为 `com.gaoseries.GaoJiaYao`，正式入口为 `/Applications/搞佳肴.app`。资料存放于 `~/Library/Application Support/GaoSeries/GaoJiaYao/library.json`。关闭主窗口后应用仍在菜单栏，点击「打开搞佳肴」恢复窗口，点击「退出搞佳肴」完全退出。

AI 导入的 OpenAI API 密钥保存在 macOS 钥匙串，每个资料目录独立。确认生成草稿后，选中的文字和 JPEG 图片会发往 OpenAI。公开抓取支持网页、字幕、图片和直链 MP4/WebM。视频在本机选帧，原视频和音频不会发往模型。

## 编译验证与签名

使用 Apple Silicon Mac 和完整 Xcode，从已登录桌面会话的终端进入仓库根目录执行。

```bash
bash scripts/build-macos.sh --verify-only
bash scripts/build-macos.sh --check-signing
bash scripts/build-macos.sh
bash scripts/install-macos.sh --no-launch
```

原生验证会编译 ARM64 主程序、核对版本和资源，并测试目录互斥、首版资料升级、外部修改和损坏资料保护。AI 测试使用临时钥匙串和合成请求，覆盖凭据隔离、公开网址边界、重定向和下载大小。临时 WKWebView 验证 AI 桥的地址保护、每周采购和勾选恢复、烹饪步骤与计时器重开和烹饪历史登记。临时应用采用 ad hoc 验证签名，验证完成后随测试资料清理。GitHub Actions 的 Mac 任务另外读取一次公开示例网址。验证无需真实密钥或 OpenAI 调用。

正式构建使用原 Mac 钥匙串中的 Apple Development 身份，Team ID 为 `5G96498KGJ`。发布包采用该开发签名，未经过 Apple 公证。通过签名检查的 `GaoJiaYao-1.02.dmg` 和同名 `.sha256` 生成在本仓库的 `Release/`。安装器先校验 SHA-256、架构、版本和签名，升级时原子替换并清理旧程序，再核对资料摘要及两个系统入口。运行安装前先完全退出搞佳肴。默认在核验通过后打开应用，加 `--no-launch` 可单独完成安装。

## 在桌面会话验收

在独立 Mac 用户或独立资料目录运行。体验正式 Finder、Dock 和菜单栏入口时使用签名安装的应用。启动隔离资料需先完全退出已运行实例。

```bash
qa=$(mktemp -d "${TMPDIR:-/private/tmp}/gaojiayao-qa.XXXXXXXX")
open -a '/Applications/搞佳肴.app' --args --data-dir "$qa"
```

1. 核对 Finder 应用图标、Dock、Spotlight 和菜单栏。关闭窗口，从菜单栏和 Dock 重新打开，核对只有一份窗口和一个进程。
2. 用样例新建并编辑食谱，选择一份本地 Markdown、一张封面和一张烹饪照片，分别核对导入和保留。确认分享按钮能复制 Markdown。
3. 安排同餐的两道菜并按人数生成采购单，核对相容单位、不同单位、缺料模式、勾选、确认入库和撤销。
4. 进入烹饪，切换步骤、启动两个计时器，从菜单栏退出并按同一命令重开。核对原步骤和计时状态。登记烹饪并确认扣减库存，再撤销库存扣除。
5. 在 AI 导入中选择本地短视频和字幕，核对本机选帧以及提交素材预览。测试资料目录设置的 API 密钥可在 AI 设置内删除。
6. 完全退出后，核对隔离目录只包含 `library.json`。删除测试目录前，确认其路径为第一条命令创建的目录。
