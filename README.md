# Download visual

为 DeepSeek Harness 提供会话内文件下载进度与断点续传的全局插件。安装后无需修改提示词，也不需要模型改用新的下载工具：会话中的普通 `pwsh` 下载命令会被自动接管；其他会话通过 `cua_run_code` 启动、并在代码中明确引用目标文件的外部下载/写入，会以“仅观察”方式显示文件增长。两者都显示在输入框上方一张不遮挡主界面的内嵌进度卡中。

## 安装

本目录已在当前机器的 `desktop` profile 中通过 DSH 插件管理器安装并启用（`dsh-download-visual@1.1.1`，指向本目录的本地链接）。在其他 profile 中，可以用 DSH 插件管理的“添加本地目录”选择本目录，或运行 `dsh plugin --profile <profile> add <本目录>`。安装后无需重启即可在已连接的页面生效。

## 显示什么

- 进度条，包括已知总大小时的百分比和总大小未知时的动态进度条
- 文件名、已下载 / 总大小、保存路径、来源主机、内容类型
- 当前下载速度、预计剩余时间和自动重试次数
- 失败/中断/取消的任务会保留记录并提供重试、从头重试或移除记录操作
- 本会话有过下载后，空闲时保留一个紧凑的“下载记录”入口，可随时重新展开查看历史并续传已取消/失败/中断的任务
- `cua_run_code` 启动的外部进程写入会标注“外部写入中（仅观察）”；显示已增长字节和实时速度，但总大小未知时使用动态进度条，不提供暂停、取消或续传

进度卡位于会话的 `conversation.input.dock` 槽位，沿用输入框宽度与 DSH 主题变量；不创建固定浮层、不覆盖聊天内容。没有下载且没有历史记录时不渲染任何节点；有历史记录但当前没有活动下载时只显示“下载记录”小条。

## 自动覆盖范围

### `pwsh`：自动接管

在任一 Agent 会话的 `pwsh` 工具中自动识别并接管以下 **HTTP(S) GET 写入本地文件** 的调用：

- `Invoke-WebRequest` / `iwr`，带 `-OutFile`；包括 Windows PowerShell 5.1 中 `curl`、`wget` 这两个别名对应的 `Invoke-WebRequest`
- `Invoke-RestMethod` / `irm`，当该 PowerShell 版本支持 `-OutFile` 且调用带该参数时
- `Start-BitsTransfer -Source <url> -Destination <file>`（同步的 Download 传输；`-Asynchronous`、`-PassThru`、认证/代理参数会原样回退）
- `curl`（PowerShell 7）、`curl.exe`，使用常见下载参数，如 `-L`、`-o`、`-O`、`-H`、`-A`、`-e`、`-b`、`-u`、`-f`、`-k`、`--fail`、`--location`、`--output`、`--header`、`--output-dir`、`--create-dirs`、`--retry`、`--max-redirs`、`--insecure` 等

无法确定语义的调用会原样交回原来的命令，例如：非 GET 请求、管道/上传、标准输出二进制、认证会话/token、显式代理、自定义证书或输出格式；`Invoke-WebRequest` 的 `-PassThru`、`-WebSession`、`-Credential`、`-Proxy`、`-InFile`、`-Body` 等。`wget.exe` 原生程序、异步 BITS、`.NET HttpClient`/`WebClient` 等不在此版本的“接管”范围内；其中若经 `cua_run_code` 启动且目标路径明确，仍可能被下面的观察方式覆盖。

拦截不改变工具的参数 schema、模型看到的调用参数或调用方式。命令行中的非下载部分原样保留；只对匹配到的下载调用替换传输实现。首次下载与暂停/继续期间的 helper 由原 `pwsh` 进程启动，因此原来的文件沙箱仍由操作系统作用在下载进程上。DSH 重启后如果在界面点击“继续/重试”，则改由 DSH Host 启动恢复进程（此时下载目标沿用此前已获授权的任务路径，不再受旧 `pwsh` 调用的沙箱限制）。

### `cua_run_code`：仅观察，不接管

使用 `tools/execute` 旁路观察 `cua_run_code`，不改变程序代码、参数、返回值，也不停止或控制其子进程。观察器只统计程序文本中明确出现的绝对文件路径，包括：

- 直接写出的绝对 Windows 路径（也支持 `path.join` / `path.resolve` 组合）
- 字符串赋值、变量拼接和相邻字符串字面量，例如 `const root = 'F:\\models'; const target = root + '\\weights\\model.safetensors'`
- 常见模型权重、压缩包、安装器、磁盘镜像、包文件与二进制文件（`.pth`、`.pt`、`.safetensors`、`.gguf`、`.onnx`、`.whl`、`.zip`、`.exe`、`.bin` 等）
- 代码或 `description` 含下载意图时，还观察明确引用的图片、音视频、文档和数据库目标
- 以点号开头的隐藏目标文件也会被观察；但同一文件的 `.part`、`.partial`、`.crdownload`、`.download`、`.tmp` 临时路径会合并到最终目标，只显示一条记录

文件在调用期间或调用结束后最多 2 分钟内新出现/继续增长，且增长至少 64 KiB 后，创建仅属于该调用 Agent 会话的观察任务。同一最终目标跨重命名、跨多次轮询复用同一条记录（记录被移除或超过 30 分钟除外）；不同目标文件各自保留一条记录。若同一段程序明确引用了一个已存在的源文件和一个目标文件，而目标在单次轮询内出现与源相同的大小（本地移动或复制），该目标不会被误报为下载。调用结束且文件连续约 12 秒不再增长时标记“外部写入已结束”；文件消失、DSH 重启或达到 2 小时观察上限时标记中断。观察任务没有 URL 和总大小，不能由界面暂停、取消或续传；原始外部进程仍由模型/用户自行控制。

这不是全系统下载嗅探器：`pip` 的临时解包文件/内部缓存、未在代码中点名的浏览器或桌面应用下载、纯标准输出、以及没有暴露目标路径的任意后台进程不会单独形成任务。若 `cua_run_code` 仅启动一个脚本而程序文本中没有目标文件路径，该次调用无法推断下载目标；之后会话再次读出明确路径并等待时，观察会从那个时点开始。

## 断点续传与恢复

- 下载中的字节先写入目标旁边的 `<文件名>.dsh-dv.part`，完成后原子改名为目标文件。
- 网络断开、超时或 5xx/429 时自动退避重试；重试优先使用 `Range` 和 `If-Range`（ETag / Last-Modified），并校验 206 的 `Content-Range`。
- 服务器不支持 Range 时，下载仍可进行；在进程存活期间点击暂停/继续会保留连接。如果连接中断或 DSH 重启，这类下载只能从头重新开始；界面会明确显示“服务器不支持断点续传”，并把重试按钮标为“从头重试”。
- 暂停、继续、取消、重试的操作会写到宿主状态机；helper 在传输过程中轮询宿主控制通道。取消和失败会保留 `.part` 与元数据以便之后续传。
- 插件/宿主重启后，旧任务显示为“已中断”。点击“重试/继续”会从 `.part` 恢复；没有自定义鉴权头的任务可续传。带 `Authorization`、`Cookie`、token 等敏感头的下载在磁盘上不保存这些头，重启后需要在会话中重新执行原下载命令。

断点续传依赖服务器实际支持 Range 且文件在服务端未变化。若服务器返回 200（忽略 Range）或 200 的新表示，当前实现会从头重新下载，避免拼接出损坏的文件。

## 数据与安全

- 队列状态保存在 `%USERPROFILE%\.dsh\download-visual\jobs.json`（或 `$DSH_HOME/download-visual/jobs.json`）。同一目录下的 `diagnostics.log` 记录插件加载、首个浏览器状态请求和错误，供排障使用。可用插件配置 `stateDir` 覆盖。
- 目标目录里的 `.dsh-dv.part` 是未完成的数据，`.dsh-dv.part.json` 是续传元数据（URL、ETag、总大小等，不含鉴权头）。成功后两个文件都会移除；失败/取消时保留用于续传。
- 不读取或保存下载文件内容。持久化的记录包含 URL（外部观察任务为空）、目标路径、大小、耗时、错误信息、来源工具和“仅观察”标记；观察任务只调用文件元数据统计，不读取内容。
- helper 与宿主通信使用仅监听 `127.0.0.1` 的临时端口和每次启动随机生成的 Bearer token；浏览器侧状态/操作走 DSH 已验证的连接路由（`/api/download-visual/...`），不是匿名接口。

## 使用

安装并启用 bundle 后直接正常让模型下载文件即可，例如：

```powershell
Invoke-WebRequest -Uri "https://example.com/file.zip" -OutFile ".\file.zip" -UseBasicParsing
curl.exe -L --fail -o ".\file.zip" "https://example.com/file.zip"
```

下载时输入框上方出现进度卡；点击摘要行展开详情；详情内可暂停、继续、取消、重试/继续失败或中断的任务，完成或失败后也可以移除记录。卡片收起且超过短暂展示时间后，本会话的“下载记录”入口仍可重新打开详情。

`cua_run_code` 中启动并在程序里明确点名目标文件的下载，例如等待 `sam_vit_b_01ec64.pth` 写入完成，会在对应会话中显示仅观察进度卡；它不会干扰原程序的下载、安装或启动流程。

## 兼容性

- 运行中的 DSH：`0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）
- 宿主：Windows Desktop / 带 `webServer` + `connection` 的 DSH Web profile
- 下载工作进程需要在沙箱内可执行的 Node 运行时（找不到独立 `node.exe` 时回退到 `DSH_NODE_EXECUTABLE` 的 Electron `ELECTRON_RUN_AS_NODE` 模式）
- `pwsh` 工具由 `dsh-pwsh-local` / PowerShell 5.1 或 7 提供；Linux/macOS 的 Bash 工具不在本版本自动拦截范围

## 配置

`cordis.patch.yml` 的 `download-visual` 行可通过 profile 配置覆盖 `stateDir`；其余行为为插件内置（默认每个任务最多 4 次自动重试，单次连接/传输空闲超时 60 秒）。不依赖 npm 运行时包。

## 验证

仓库自带不依赖外网的本地验证：`node test/helper.test.mjs` 覆盖下载、暂停/继续、断线 Range 续传、自动重试、重启恢复、服务器忽略 Range 时安全重下、鉴权头不落盘与移除记录；`node test/proxy.test.mjs` 在 Windows 上启动真实 Windows PowerShell，验证 `Invoke-WebRequest`、`curl.exe`、`Start-BitsTransfer` 的自动拦截，以及不支持的命令形态会原样交回原命令；`node test/observer.test.mjs` 验证 `cua_run_code` 路径提取、隐藏目标、`.part`/最终目标跨重命名合并、多个轮询共享同一记录、本地移动不误报、真实字节增长、未知总大小、无控制操作、文件消失中断与重启后的观察中断；`node test/client.test.mjs` 验证中英文界面词条完整、客户端注册成功及插件说明包含外部观察能力。测试均使用本机临时目录或 `127.0.0.1` 上的临时测试服务器。

## 卸载

在 DSH 的插件管理中关闭或移除 `Download visual`（包名 `dsh-download-visual`）。卸载会恢复原来的 `pwsh` 工具定义、停止 `cua_run_code` 的文件增长观察和宿主控制通道；不会停止或修改已经由外部程序启动的下载进程。目标目录里残留的 `.part` 文件可以手工删除。
