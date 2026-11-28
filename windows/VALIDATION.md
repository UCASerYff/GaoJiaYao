# 搞佳肴 V1.00 Windows 验收

2026-11-28 在本机 Windows 11 x64 和 Explorer 会话验收 build 1。Windows Installer 以当前用户将应用安装到 `D:\GaoSeries\GaoJiaYao`。正式 EXE 与打包前验收的文件 SHA-256 相同，PE 产品版本为 `1.00+1`。

安装包 `GaoJiaYao-Windows-1.00-build1-x64.msi` 的 SHA-256 为 `58455bf446712eaaf4a9a2e5095434d6aa0d3662d460176d4014d8ce54f88bae`。安装包和 EXE 的 Authenticode 状态均为 `NotSigned`。

使用正式安装的 WebView2 窗口和隔离资料目录载入四份示例。实测搜索步骤并收藏、新建及编辑食谱、三人份换算、安排一周菜单、单位兼容检查、采购勾选。番茄从 800 g 合并到 1175 g，鸡蛋的 `7 个` 和 `100 g` 分列。完全退出并重启后，实际 `library.json` 内容与勾选状态一致。关窗保留通知区域，托盘回调及再次启动均恢复同一 HWND。完全退出清理窗口和通知区域登记。

| 入口 | 原生验证 |
| --- | --- |
| EXE | PE 图标组保留 20 帧，16 至 256 px。Windows Shell 在 16、20、24、28、32、40、48、56、64 px 加载的图标与源像素一致。 |
| 任务栏窗口 | 本机 150% 时，实际窗口 `WM_GETICON` 返回 24×24 和 48×48，均与对应源像素一致。 |
| 通知区域 | 正式应用在实际 Explorer 中成功注册。相同托盘实现的隔离原生验证将 24×24 HICON 交给 `Shell_NotifyIconW`，像素与源帧一致。 |
| 开始菜单 | 正式 `.lnk` 指向正式 EXE，身份为 `com.gaoseries.GaoJiaYao`。Installer 缓存保存完整 ICO，Windows Shell 取上述九种尺寸均与源像素一致。 |
| 桌面 | 正式 `.lnk` 使用相同身份与多尺寸图标源，独立核对了链接目标及九种大小的原生像素。 |

分别从开始菜单和桌面快捷方式启动并退出。空资料启动未创建默认资料目录。两项 Windows 资料保护用例通过，验证 UTF-8 原子保存和保留外部更改、损坏文件及未知资料目录。实机缩放为 150%，其余比例以 Shell 原生取图验证。本次为首版安装，跨版本升级和 Windows 10 实机仍需分别验证。
