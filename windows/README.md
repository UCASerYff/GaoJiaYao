# 搞佳肴 Windows

适用于 Windows 10/11 x64，使用当前用户安装和 Microsoft Edge WebView2 Runtime。当前 Windows 版为 V1.02，构建 3。发行文件为 `GaoJiaYao-Windows-1.02-build3-x64.msi`，附同名 `.sha256`。程序与 MSI 均未做 Authenticode 签名。

## 安装

先核对安装包的 SHA-256。双击 MSI，首次默认使用 `%LOCALAPPDATA%\GaoJiaYao`。已有 `D:\GaoSeries` 的系列工作站首次安装可执行下列命令。

```powershell
Get-FileHash -Algorithm SHA256 .\GaoJiaYao-Windows-1.02-build3-x64.msi
msiexec.exe /i .\GaoJiaYao-Windows-1.02-build3-x64.msi INSTALLFOLDER=D:\GaoSeries\GaoJiaYao
```

安装会建立桌面和开始菜单入口。后续升级先从通知区域退出应用，再运行新版安装包。安装和卸载均保留 `%APPDATA%\GaoSeries\GaoJiaYao\library.json`。窗口关闭后留驻通知区域。点击托盘图标恢复窗口，从托盘菜单选择「退出搞佳肴」可完全结束应用。图标可能在 Windows 的隐藏图标区域。缺少 WebView2 Runtime 时，安装应用后可从微软获取运行时再启动。 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

## 构建和验收

使用干净的 Windows x64 Python 3.11 或 3.12 环境。构建脚本验证 WiX 3.14.1 官方二进制压缩包的 SHA-256。`-WixArchive` 可复用本机已有的同一版本压缩包。

```powershell
python -m pip install -r .\windows\requirements-build.txt
python -B .\windows\test_storage.py
python -B .\windows\test_ai_import.py
pwsh -File .\windows\build.ps1
```

使用 Node.js 22+ 和 Python 在有 Explorer 的 Windows 会话验收。指定候选或安装后的 EXE，测试使用隔离资料目录，验证实际 WebView2、旧资料迁移、菜谱与采购、库存扣除和撤销、计时恢复、进程重启和系统托盘。

```powershell
node .\windows\smoke-installed.mjs D:\GaoSeries\GaoJiaYao\GaoJiaYao.exe
```
