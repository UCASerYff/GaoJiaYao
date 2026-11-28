# 搞佳肴

搞系列第九款应用。本机保存食谱、安排每周菜单，并将选中的餐次整理为可勾选的采购单。首版为 V1.00，Windows 和 macOS 构建号均为 1。

## 使用

1. 在「食谱」新建菜谱，输入原食谱人数、食材名称、用量、单位和制作步骤。可以用菜名、食材或步骤搜索，也可以只查看收藏。
2. 在食谱详情修改换算人数。编辑表单保存的是原食谱用量。在「每周菜单」按日期和餐次安排一道或多道菜，可分别设置人数和是否选入采购单。
3. 打开「采购单」，核对合计后逐项勾选。应用按周保存已购数量。同一食材的需求超过已勾选的数量时，该项恢复待买状态。

用量支持整数、小数和分数。质量换算支持 g、kg 及中文同义单位，体积换算支持 mL、L、大勺和小勺，分别按 15 mL 和 5 mL 换算两种勺量。其他单位只在写法一致时合并。以克和以个计量的同名食材分别列在采购单上。

空白资料库可点「载入示例」。示例包括四份食谱及当前周的菜单。采购单应显示番茄 800 g、鸡蛋 7 个和另一项鸡蛋 100 g。将番茄蛋花汤取消选入采购单后，番茄变为 600 g。

## 安装与资料

| 平台 | 入口 | 资料目录 | 发行目录 |
| --- | --- | --- | --- |
| Windows 10/11 x64 | 开始菜单、桌面快捷方式，本机系列目录 `D:\GaoSeries\GaoJiaYao` | `%APPDATA%\GaoSeries\GaoJiaYao` | `windows/dist/` |
| macOS 14+，Apple Silicon | `/Applications/搞佳肴.app` | `~/Library/Application Support/GaoSeries/GaoJiaYao` | `Release/` |

关闭窗口后可在 Windows 通知区域或 macOS 菜单栏重新打开。菜单中的「退出搞佳肴」结束应用。升级前请完全退出，再用同一平台的安装程序原位升级。资料由独立目录中的 `library.json` 保存，安装及卸载继续保留该文件。应用在资料损坏或结构不受支持时提示读取失败，便于处理原文件。

Windows 需要 Microsoft Edge WebView2 Runtime。安装指令和 SHA-256 核对方式见 [Windows 说明](windows/README.md)。Mac 正式构建和原签名 Mac 上的桌面验收见 [macOS 说明](macos/README.md)。

## 开发

Windows 和 macOS 从 `app/` 打包同一套界面、业务规则和示例，分别通过本机桌面宿主管理窗口和 `library.json`。正式图标素材和重建方法见 [品牌素材说明](branding/README.md)。共享测试使用 `node --test tests/core.test.cjs`。平台宿主可用 `--data-dir <独立目录>` 进行隔离测试。实测范围见 [首版验收](ACCEPTANCE.md)。
