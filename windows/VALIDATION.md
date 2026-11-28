# 搞佳肴 V1.03 Windows 验收

2026-11-28 在 Windows 11 x64 和实际 Explorer 会话验证构建 4。Windows Installer 从 `1.02+3` 原位升级为 `1.03+4`，保留 `D:\GaoSeries\GaoJiaYao` 和默认资料状态。

| 文件 | SHA-256 |
| --- | --- |
| `GaoJiaYao-Windows-1.03-build4-x64.msi` | `2476e53460d2a0c6a7efb5d708893b0952f086c40b2b7a678be3af8b2d076c81` |
| 已安装 `GaoJiaYao.exe` | `7897099e72ff1e892a69dbad422ad399d5a5538429f6a97a4fa37ba708cbc3ac` |

运行 `node windows/smoke-installed.mjs D:\GaoSeries\GaoJiaYao\GaoJiaYao.exe`，使用隔离资料和合成凭据。旧版食谱、每周菜单、采购勾选、库存扣除和撤销、烹饪历史、双计时器、关窗和重启全部复验。AI 密钥经过两次录入、固定遮罩、密文存储、重启读回和删除。合成密钥和请求正文均不写入诊断日志。

| 入口 | 150% 缩放下的复验 |
| --- | --- |
| EXE | PE 保留 20 帧，16–256 px，与源 ICO 一致。 |
| 任务栏窗口 | 真实 `WM_GETICON` 小图 24×24，大图 48×48，与对应源帧一致。 |
| 通知区域 | 正式程序在真实 Explorer 注册，两次 HICON 验证用同一个托盘实现，通知图标 24×24 与源帧一致。 |
| 安装器 | 开始菜单和桌面快捷方式的缓存 ICO 随本 MSI 更新。 |
| 开始菜单与桌面 | 两个真实 `.lnk` 分别核对目标、新 ICO 和 Shell 原生像素。桌面保留 48、60、72、84、96 px 帧。 |

各入口均使用搞行程同款 `#F7E7B6` 淡金。72 像素 Shell HICON 的 RGBA SHA-256 为 `e154d163bf36371c7c17833d31a33f44635ff30fcb2996602d19fee35560beed`。

MSI 和 EXE 未做 Authenticode 签名。没有单独使用 Windows 10 设备。 [深浅背景原尺寸对照](../branding/Icon-comparison.png)
