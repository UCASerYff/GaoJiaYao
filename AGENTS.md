# 搞佳肴发布约定

- 搞佳肴是独立应用，技术名 `GaoJiaYao`，应用标识 `com.gaoseries.GaoJiaYao`。版本以根目录 `VERSION` 和 `BUILD` 为准，首版 `1.00` / `1`，每次后续正式发行递增 `0.01` 和 `1`。同一次尚未交付的构建可修正后重新验收。
- 更改前核对工作区、已装版本和资料路径。Windows 本机正式入口为 `D:\GaoSeries\GaoJiaYao\GaoJiaYao.exe`，macOS 正式入口为 `/Applications/搞佳肴.app`。按平台约定核对可执行图标、系统快捷入口和后台驻留。主窗关闭后可从 Windows 通知区域或 macOS 菜单栏重开，明确退出时等待资料写入并结束进程。
- 用户资料为 `%APPDATA%\GaoSeries\GaoJiaYao\library.json` 或 `~/Library/Application Support/GaoSeries/GaoJiaYao/library.json`。升级和卸载保留原资料。资料损坏、版本过新或目录中存在其他文件却缺少主资料时，停止写入。使用独立目录进行合成资料验收。遵循系列无备份约定，更新过程不生成备份、快照或旧程序回滚包。
- 共享功能验收运行 `node --test tests/core.test.cjs`。安装包与同名 SHA-256 文件位于 Windows `windows/dist/` 和 Mac `Release/`，保留当前发行产物。macOS 正式包沿用已授权 Apple Development 身份和团队 `5G96498KGJ`。临时构建及合成资料验收完成后清理。
- Git 只包含源码、品牌素材、文档和测试。公开远端、发行和官网更新按该轮实际授权执行，范围限搞佳肴。正式标签为 `v<版本>`（macOS Latest）和 `windows-v<版本>-build.<构建号>`（独立 Windows 发行）。
