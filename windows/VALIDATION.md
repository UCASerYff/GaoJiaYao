# 搞佳肴 V1.02 Windows 验收

2026-11-28 在 Windows 11 x64 和实际 Explorer 会话验证构建 3。Windows Installer 从 `1.01+2` 原位升级为 `1.02+3`，保留 `D:\GaoSeries\GaoJiaYao` 和默认资料状态。

| 文件 | SHA-256 |
| --- | --- |
| `GaoJiaYao-Windows-1.02-build3-x64.msi` | `1d1f0a0c466ac6e602b229c2815b757ac4cc0a1367e05a2f0d7670f78330da29` |
| 已安装 `GaoJiaYao.exe` | `734f912e6bb6d55ab89927f05b4a0ba8c21caaa15bd1648f218170bf883a161d` |

运行 `node windows/smoke-installed.mjs D:\GaoSeries\GaoJiaYao\GaoJiaYao.exe`，使用隔离资料和合成凭据。旧版食谱、每周菜单、采购勾选、库存扣除和撤销、烹饪历史、双计时器、关窗和重启全部复验。AI 密钥经过两次录入、固定遮罩、密文存储、重启读回和删除。合成密钥和请求正文均不写入诊断日志。

| 入口 | 150% 缩放下的复验 |
| --- | --- |
| EXE | PE 保留 20 帧，16–256 px，与源 ICO 一致。 |
| 任务栏窗口 | 真实 `WM_GETICON` 小图 24×24，大图 48×48，与对应源帧一致。 |
| 通知区域 | 正式程序在真实 Explorer 注册，两次 HICON 验证用同一个托盘实现，通知图标 24×24 与源帧一致。 |
| 安装器 | 开始菜单和桌面快捷方式的缓存 ICO 随本 MSI 更新。 |
| 开始菜单与桌面 | 两个真实 `.lnk` 分别核对目标、新 ICO 和 Shell 原生像素。桌面保留 48、60、72、84、96 px 帧。 |

MSI 和 EXE 未做 Authenticode 签名。没有单独使用 Windows 10 设备。 [深浅背景原尺寸对照](../branding/Icon-comparison.png)
