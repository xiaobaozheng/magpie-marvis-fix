# 腾讯 Marvis · Magpie 供应商插件

在 [Magpie](https://usemagpie.ai) 里用 **QQ 或微信** 登录腾讯 Marvis，就能对话、看图问答和生成图片。无需填写 API Key，也无需安装 Marvis 客户端。

- **并行工具调用**　模型同时调用多个工具时，流式回复也能保留每个工具的名称和参数。
- **自动排队与重试**　默认每台设备最多同时处理 2 个请求，其余请求排队等待。对话遇到临时网络故障时，默认重试 1 次。
- **Windows 组件修复**　升级后若原生组件丢失，可用随附的 [marvis-guard](./tools/marvis-guard/README.md) 从备份恢复。

> **本仓库目前以个人自用为主，更新不一定及时。** 本插件为非官方项目，与腾讯公司无关。

## 在 magpie 里安装

<p>
  <a href="https://usemagpie.ai/p/@xiaobaozheng/magpie-marvis-fix">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://usemagpie.ai/img/add-to-magpie-light.svg">
      <img src="https://usemagpie.ai/img/add-to-magpie.svg" alt="Add to magpie" width="176" height="40">
    </picture>
  </a>
</p>

点击上面的按钮会打开 magpie 的插件页并弹出 `@xiaobaozheng/magpie-marvis-fix` 的详情，确认后点「安装」即可（链接本身不会自动安装）。

1. 打开 magpie → **设置 → 插件 → 添加插件**
2. 填入 npm 包名 `@xiaobaozheng/magpie-marvis-fix`，或 GitHub 仓库地址 `https://github.com/xiaobaozheng/magpie-marvis-fix`
3. 装好后到 **设置 → 供应商**，启用 **腾讯 Marvis**
4. 在该供应商下点 **添加账号**，用 QQ / 微信登录（推荐自动打开的隔离浏览器）
5. 在模型列表里选一个 `marvis/...` 模型即可开始对话

命令行等价写法：

```bash
magpie plugin add @xiaobaozheng/magpie-marvis-fix
magpie plugin login marvis
magpie provider on marvis
```

如果是从本机源码安装，也可以在 magpie 里选择本地目录或填本地路径；更新后重新执行一次 `magpie plugin add` 覆盖即可。

如果已安装其他来源的 Marvis 插件，请先在 **设置 → 插件** 中停用它，避免两个插件同时提供 `marvis`。从 GitHub 安装仍然可用：`magpie plugin add github:xiaobaozheng/magpie-marvis-fix`，这个来源跟随本仓库的 `main` 分支更新。

如需离线安装，请从 [GitHub Releases](https://github.com/xiaobaozheng/magpie-marvis-fix/releases) 下载 `.tgz` 附件，解压后添加含有 `package.json` 和 `index.mjs` 的 `package` 目录。也可在该目录中用 PowerShell 执行 `magpie plugin add (Get-Location).Path`。

从旧版升级时，8、11 和 17 项无 ID 模型数组按各版本原有顺序迁移。遇到 `[marvis-config]` 警告时，请重新选择缺少名称和 ID 的条目。原首行替换面板及自动更换设备凭证选项已移除。

### 登录方式

| 登录方式 | 说明 |
|---|---|
| **QQ 登录 / 微信登录** | 自动打开隔离浏览器完成授权，适合 Windows / macOS / Linux 桌面 |
| **QQ / 微信登录（粘贴回调地址）** | 无浏览器环境；授权后把 `…marvis_oauth?…` 回调地址粘贴回来 |
| **从本机 Marvis 导入** | 可选，要求电脑上已安装并登录官方 Marvis 客户端 |
| **从本机 Marvis 登录日志导入** | 可选，需要本机客户端登录过并保留日志 |

普通使用不需要官方客户端；没有客户端时前两种登录方式和自动生成的机器凭证即可完成请求。

## 提供的模型

模型列表里以 `marvis/` 开头，请求里的 `model` 是逻辑槽位：

- `deepseek-v4.1-flash-official` — **默认 / 优先派遣**
- `deepseek-v4.1-flash-external`
- `deepseek-v4.1-flash-router`
- `deepseek-v4-flash-official` — 实际落点 `deepseek-v4.1-flash-1214`
- `main-auto` — 显示为 `auto`，服务端按任务难度动态路由
- `deepseek-v4-flash-volcengine` — 纯文本，不支持图片
- `hy4`
- `hy4-flash`
- `deepseek-v3.2` — 能力未实测，保守只声明纯文本
- `deepseek-v4-pro-official` — 能力沿用 0.5.0 模型表声明
- `deepseek-v4-pro-external` — 能力沿用 0.5.0 模型表声明
- `grounder-model` — 能力未实测，保守只声明纯文本
- `hunyuan-turbos-vision` — 显示名 `HY-Vision-2.0-instruct`，仅视觉
- `venus-vision-llm` — 显示名 `qwen3-vision`，视觉 + 工具
- `marvis-image` — 文生图，在「生图模型」里使用，不走对话

> [!IMPORTANT]
> **模型对应关系与不可用时的处理**
>
> - 请求体里的 `model` 只是槽位名；实际落点看响应头 `Marvis-Actual-Model` / `Marvis-Routed-Model` 或流式首帧的 `model`。
> - `main-auto` 没有固定模型，实际会在 DeepSeek / Hy / 其他服务端路由之间切换。
> - 若用最新版插件时模型不可用，尝试在供应商设置里打开 **「总是注入官方 system」**（`official_system_always`）。

### 图片输入

- 原生支持图片的槽位：`deepseek-v4.1-flash-official`、`deepseek-v4.1-flash-external`、`deepseek-v4.1-flash-router`、`deepseek-v4-flash-official`、`hy4`、`hy4-flash`、`hunyuan-turbos-vision`、`venus-vision-llm`
- 不支持图片：`deepseek-v4-flash-volcengine`；`main-auto` 的动态落点不保证原生识图
- 插件只做图片输入格式归一，不自动调用其他视觉模型做桥接
- `deepseek-v3.2` 能力未实测，保守只声明纯文本
- `grounder-model` 能力未实测，保守只声明纯文本

## 设备凭证与风控冷却

### 机器凭证是什么

`qimei36` 是申请 uskey 时使用的 36 位设备凭证。插件不再强制依赖本机 Marvis 客户端：

- 优先使用环境变量 `MARVIS_QIMEI36`
- 其次读取插件生成缓存 `~/.cache/magpie/marvis-qimei36.json`
- 再读取 `native/qimei36.txt` / `qimei.txt`
- 再尝试本机 Marvis 客户端数据（如果安装了客户端）
- 都没有时**自动生成**一份自洽的商用台式机设备画像并申请 qimei36

自动生成使用 `src/marvis/qimei-presets.json` 中的 **32 个商用台式机预设**（Lenovo / Dell / HP / ASUS / Acer 的常见企业采购机型），每次生成会随机化 MAC、UUID、设备编号等字段，然后向 snowflake 申请新的 qimei36 并缓存。

当上游返回明确的 `4100404` 时，插件返回 `403 risk_blocked` 并记录设备冷却。首次 10 分钟，重复触发按 20 / 40 / 80 / 120 分钟退避，封顶 2 小时。冷却期间同一设备不再出网。0.6.0 移除了风控后自动换凭证重试的选项，旧配置里的 `regen_qimei_on_risk` 会被忽略。

用量卡片仍提供手动 **生成机器凭证** 的按钮。显式设置 `MARVIS_QIMEI36` 时不会覆盖用户指定的凭证。

## 403、指令和稳定性

- Chat Completions 请求包含 3 个及以上标准函数工具时，插件按上游 0.5.10 的分发协议将其合为一个工具。历史调用同步转换，JSON 和 SSE 响应会还原原工具名、参数和调用 ID。指定函数时只提供该函数。混合类型工具、Responses 和 Messages 沿用各自的工具格式。
- 遇到 403 不再自动修改提示词或折叠角色。默认保留 `system` / `developer` 指令边界，其中 Chat Completions 的 `developer` 映射为同优先级的 `system`。
- 一般 403 返回 `request_rejected`，文生图路径采用相同分类。`4100406` 单独说明是上游拒绝请求，保留原始业务码，不重放。
- `official_system_always` 是显式选择，默认关闭。开启后只会前置官方模板，原指令保留在后面。
- JSON 响应保持 JSON 类型。`stream:true` 且上游用 `text/plain` 承载 SSE 时才改成事件流。
- 用户取消会作为 Abort 错误返回。并发名额一直持有到正文读完或被取消，每次真实上游尝试都经过设备队列。
- 对话遇到临时网络故障或 408 / 502 / 503 / 504 时默认额外尝试一次。上游要求等待的时间超过预算时，直接返回原响应。对话和生图均保留 429 的 `Retry-After`。
- 在响应头中查看 `x-marvis-request-id`。对话诊断按该 ID 关联每次尝试，包含协议、模型槽位、实际路由、排队耗时、HTTP 状态、业务码和分类。
- 文生图任务在提交、轮询和下载期间占一个并发名额，每次发起请求都计算频率并复查冷却。

### 排队与重试环境变量

在启动 Magpie 的环境中设置，重启后生效。队列按设备共享。

| 环境变量 | 默认值 | 含义 |
|---|---:|---|
| `MARVIS_REQ_MAX_CONCURRENT` | 2 | 同时进行的请求数，流式对话占用到正文结束或取消 |
| `MARVIS_REQ_WINDOW_MS` | 5000 | 统计发起次数的滑动窗口，单位为毫秒 |
| `MARVIS_REQ_MAX_STARTS` | 2 | 每个滑动窗口允许发起的次数 |
| `MARVIS_REQ_WAIT_MS` | 10000 | 单次排队的最长毫秒数，超时返回 429 `request_busy` |
| `MARVIS_TRANSIENT_RETRIES` | 1 | 临时错误的额外尝试次数，范围 0 到 3 |
| `MARVIS_MAX_RETRY_WAIT_MS` | 5000 | 单次重试可等待的最长毫秒数 |
| `MARVIS_DIAGNOSTICS` | 1 | 设为 0 关闭对话请求诊断日志 |
| `MARVIS_LOG_SERVED` | 1 | 设为 0 关闭单独的模型落点日志 |

## 文生图

`marvis-image` 是图像生成模型，走 `/v1/images/generations`（OpenAI images 形状），不走 `/v1/chat/completions`。

### 在 magpie 里配置

1. 安装插件后，模型列表里会出现 `marvis/marvis-image`
2. 打开 **设置 → 模型 → 生图模型**，选择 `marvis/marvis-image`
3. 可选：在 **设置 → 模型 → 生图超时** 调整等待时间；插件自身轮询上限为 15 分钟
4. 直接调用：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{"model":"marvis/marvis-image","prompt":"一只坐在窗台上的橘猫，水彩风","size":"1024x1024","n":1}'
```

返回 `{"created":…,"data":[{"b64_json":"…"}]}`（PNG base64）。

### 边界

- 生成较慢：实测 512×512 约 50 秒，尺寸越大越慢
- `size` 写 `宽x高`（如 `1024x1024`）；不写或写 `auto` 由上游决定
- `n` 最多 4（逐个排队生成，时间翻倍）
- 不支持 `/images/edits`（返回 400）
- 在对话里选 `marvis-image` 会返回本地 404，提示去「生图模型」里选

## 常见问题

**需要安装本地 Marvis 客户端吗？**
不需要。0.5.2 起机器凭证可以自动生成，请求使用纯 JS 524 uskey；只有「从本机 Marvis 导入 / 从客户端登录日志导入」这两个可选登录方式依赖客户端。

**被 4100404 拒绝了怎么办？**
本次请求已经停止出网并进入设备冷却。等待冷却结束，避免改并发起批量重试。需要更换设备凭证时可用卡片上的手动操作。

**为什么模型名和实际跑的不一样？**
请求里的名字是槽位；实际模型看响应头 `Marvis-Actual-Model` / `Marvis-Routed-Model`。`main-auto` 尤其会动态路由。

**机器凭证存在哪里？**
生成结果保存在 `~/.cache/magpie/marvis-qimei36.json`；也可以用 `MARVIS_QIMEI36` 手动指定一个 36 位 hex 值。

## 开发 / 测试

```bash
node scripts/check.mjs                    # 合规检查
node --test                               # 离线语义测试
node src/marvis/qimei-fullfake.mjs --list-presets  # 查看 32 个机器凭证预设
```

## 开发文档

模型指纹检测方法见 [modelprint-fingerprint-method.md](./scripts/modelprint-fingerprint-method.md)。

## 参考源

| 来源 | 用在哪 |
|---|---|
| [pigman18/magpie-marvis](https://github.com/pigman18/magpie-marvis)（MIT） | 0.5.9 运行核心、模型表、登录与设备冷却基础 |
| [zhuweiyou/magpie-marvis](https://github.com/zhuweiyou/magpie-marvis)（MIT） | 模型表、文生图流程、插件选项与 README 结构参考 |
| [unclecode/modelprint](https://github.com/unclecode/modelprint)（MIT） | 模型指纹探针集合（`scripts/modelprint/`） |
| 其他第三方声明 | 见 [NOTICE.md](./NOTICE.md) |

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

Windows 原生组件维护见 [`tools/marvis-guard/README.md`](./tools/marvis-guard/README.md)。普通设备凭证生成不要求安装官方客户端；只有导入本机客户端登录或显式启用组件守护时才依赖本地客户端。

## 许可

MIT。详见 [LICENSE](./LICENSE)。
