# marvis-guard —— native 指纹文件的自愈与开关

magpie 升级或重装 `magpie-marvis` 之后，`plugins/node_modules/magpie-marvis*/native/` 里的四个原生文件
（`beacon_napi.node`、`qimei.dll`、`beacon_sdk.dll`、`beacon_wrapper.dll`）可能变成缺失或 0 字节，
出票于是报 `4100404`，`fingerprintStatus()` 返回 `native=false`。

这个目录里的脚本把这件事变成自动的：

1. 首次跑的时候，把当时能用的四个文件镜像到 `%USERPROFILE%\.config\magpie\marvis-native-backup\`；
2. 之后每次跑，发现哪个包缺文件或文件为 0 字节，先从备份恢复；备份也没有时，
   按注册表、快捷方式、标准目录的顺序查找本机 Marvis 客户端的 `win32-native`，从客户端复制补齐；
3. 有恢复动作时，用 `magpie-bun.exe -e` 跑一次 `fingerprintStatus()`，把结果写进日志；
4. `qimei36.txt` 只备份、不回填，避免把 magpie 自己重新生成的标识盖掉。

失败不会弹窗：全部静默写日志，`%USERPROFILE%\.config\magpie\marvis-guard.log`。

## 文件和职责

| 文件 | 作用 |
|---|---|
| `marvis-guard.ps1` | 干活的脚本，计划任务调用的就是它 |
| `marvis-guard-toggle.ps1` | 开关：查看状态 / 开 / 关 / 立即跑一次 |
| `marvis-guard.cmd` | 双击入口，不带参数就进交互菜单 |
| `install.ps1` | 把上面三个文件装到 `~\.config\magpie\` 并注册计划任务 |

## 安装

在 PowerShell 里：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

它做三件事：复制脚本到 `%USERPROFILE%\.config\magpie\`、注册计划任务 `MagpieMarvisNativeGuard`
（登录后触发，之后每小时一次）、立刻跑一次把当前可用的文件存成基线。

## 开关

```powershell
.\marvis-guard.cmd          # 交互菜单
.\marvis-guard.cmd status   # 只看状态
.\marvis-guard.cmd on       # 开启
.\marvis-guard.cmd off      # 关闭
.\marvis-guard.cmd run      # 立即跑一次
```

开关改的是计划任务的启用状态，不碰已恢复的文件；关掉之后 magpie 再升级也不会被自动修复。

## 两点注意

- `marvis-native-backup` 里是从你本机 Marvis 客户端复制出的二进制，**别提交进仓库**，也不要外传。
- 这个守护只是把文件放回原位，不解决风控本身；如果四个文件都在、`native=true` 但仍持续 `4100404`，
  那是设备或出口被拦，参考 [FIX-4100404.md](../../FIX-4100404.md)。
