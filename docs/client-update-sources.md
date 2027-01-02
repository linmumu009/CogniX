# 桌面客户端的更新源与签名清单

## 当前状态

开发分支已保留 GitHub 更新通道，加入限流时的备用查询和可选的签名清单。**生产签名尚未启用**。[内置公钥](../desktop/client-update-keys.json) 当前为 `[]`。此时 GitHub 整体不可达，客户端会提示稍后重试，网站提供的普通 JSON 不能单独授权安装。

在 0.57.0 为最新版本时，只读核对了[官网手动下载列表](https://cognixdesk.com/releases/latest.json)里的四个安装包。网站提供的文件长度和列表摘要与 GitHub 一致，支持按字节续传。两种 Mac 更新 ZIP、六份差量和签名清单仍需随发布部署到官网对应位置。客户端只访问固定的 HTTPS 地址，未引入第三方代理，也不接受用户界面、项目配置或网上提供的新公钥和镜像地址。

本功能只更新 CogniX 正式版。八个智能体各自的稳定版和预览版仍通过各自的 CLI 管理入口更新。已有客户端要先升级到包含新代码的版本才能使用这些功能。

## 检查与下载

打开桌面设置中的「检查更新」。界面会显示获取版本信息的来源、签名验证状态和下载来源。下载来源与版本来源相同时只显示一次。用户可以在确认下载或重启前选择「重新检查」，失败后也可重试。应用沿用原来的自动下载开关、跳过版本和取消下载设置。

| 情况 | 客户端行为 |
| --- | --- |
| 未内置公钥，GitHub API 可用 | 使用正式版本的[发行资产元数据](https://docs.github.com/en/rest/releases/assets)，检查仓库、精确文件名、大小和 SHA-256。 |
| 未内置公钥，API 限流或网络失败 | 通过 [GitHub 最新正式版链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)核对同仓库的版本标签，从 GitHub 资产表读取与文件唯一对应的摘要，用 HEAD 核对字节数。此路径不读取网页更新说明。资产表格式改变、校验值缺失或有歧义时停止。 |
| 已内置公钥，两源正常 | 并行检查 GitHub API 和官网签名清单。两边的版本、所有安装文件与差量的大小、摘要和 GitHub 清单文件本身必须一致。 |
| 已内置公钥，GitHub 不可达 | 独立验证官网清单，优先从官网下载。 |
| 已内置公钥，官网不可达 | 通过 GitHub API 或同仓库的最新正式版标签取 GitHub 上的清单，再验签。 |
| 发现冲突、签名失败、清单过期或版本倒退 | 停止更新，作废旧提示。修正发布状态或系统时间后重新检查。 |
| 文件传输中断 | 对有备用来源的文件尝试另一个来源。支持 Range 时从已写入的位置继续。下载完成后仍校验完整文件。 |
| 本次差量下载没有收到新数据，所有可用来源都连不上或找不到文件 | 保留原有断点，尝试同版本、同架构的完整包。Windows 可用官网安装版或便携版，Mac 优先用更新 ZIP。 |
| Mac 的 ZIP 也在收到数据前遇到网络或资源不可用 | 仅在同一份发布记录中能独立核对对应 DMG 的文件名、大小和 SHA-256 时，优先尝试官网完整 DMG。 |

未启用签名时，官网只能提供 GitHub 已确认摘要的文件。已有四种手动安装文件可直接用作备用下载，不能假定官网也有 Mac 更新 ZIP 或差量。签名通道启用后，所有列入清单的文件均可在两源之间切换。官网必须直接响应，禁止重定向。

只要本次差量或 ZIP 下载已经写入新数据，遇到网络中断就保留进度供重试，避免再自动拉取另一种完整包。缓存目录异常、完整包摘要不符和签名冲突不会触发换源或切换为 DMG。已经开始下载的备用 DMG 支持断点续传。重启后先重新查询发行信息，再匹配已下载文件。安装前还会核对同版本、同架构、同格式的发布记录与本地文件，文件撤下、大小或摘要变化时停止安装。这些场景使用[四种客户端和两种签名配置的专项测试](../desktop/client-discovery.test.cjs)验证。

客户端优先选与当前版本、架构和格式匹配的差量。Mac 优先选更新 ZIP，签名清单提供旧 DMG 摘要时，可离线验证旧镜像再转换为 ZIP 基包。差量缺失、损坏或基包不匹配时，按[原有增量流程](incremental-updates.md)重新验证完整包。安装前重新查询发布状态并复验文件。用户目录只记录最近确认的版本、已签名文件集合的摘要和下载统计，不把旧清单存为离线安装许可。

## 首次启用签名通道

1. 由发布维护者在受控环境准备 Ed25519 密钥。将公钥以 SPKI DER 的 Base64 字符串放进 `desktop/client-update-keys.json` 的数组，最多四把。私钥只能进入受保护的签名环境，不能写入仓库、客户端、构建参数或日志。签名和验证使用 [Node.js crypto](https://nodejs.org/api/crypto.html#cryptoverifyalgorithm-data-key-signature-callback)。
2. 在正式仓库配置 GitHub 环境 `desktop-release-signing`，限制到受保护的 `codex/release-*` 发布分支并启用发布审核。在该环境设置密钥 `COGNIX_RELEASE_SIGNING_KEY`，值为 PKCS#8 DER 的 Base64。将仓库变量 `COGNIX_SIGNED_UPDATES` 设为 `true`。公钥与开关要在同一次发布准备中生效。运行 `node scripts/sign-client-release.cjs --check` 可检查公钥格式和开关是否一致，检查阶段无需私钥。
3. [发布工作流](../.github/workflows/desktop-release.yml)等待四种安装方式的构建和升级验证通过后，才在独立环境中运行[签名脚本](../scripts/sign-client-release.cjs)。此任务只生成名为 `CogniX-signed-manifest` 的制品，内含 `CogniX-stable.json`。工作流没有发布写权限。签名任务跳过、失败或缺少制品时，不得发布要求签名的版本。
4. 按下表将十二个文件部署到 `https://cognixdesk.com/downloads/<版本>/<文件名>`，并作为同一版本的 GitHub Release 附件。版本目录使用 `0.57.0` 这样的纯数字版本，GitHub 标签使用 `v0.57.0`。官网可将该固定路径代理到自有 OSS。确保 HTTPS 直接响应 HEAD、GET 和 Range，精确返回 Content-Length 及 Content-Range，不开启会改变文件字节的转码。
5. 先准备并验证文件。将同一份 `CogniX-stable.json` 作为 GitHub Release 附件，并在 `https://cognixdesk.com/releases/CogniX-stable.json` 提供完全相同的字节，保留末尾换行。官网的 `latest.json` 继续供手动下载页使用。切换最新版本时尽量同步更新两个清单，清除清单的旧缓存。若两端短暂不一致，客户端会阻止安装，待同步后可重试。

| 完整文件 | 对应差量 |
| --- | --- |
| Windows x64 安装版 `CogniX-<版本>-win-x64-setup.exe` | 在完整文件名后追加 `.from-<旧版本>.delta` |
| Windows x64 便携版 `CogniX-<版本>-win-x64.zip` | 同上 |
| Mac Apple 芯片和 Intel 各一份 `CogniX-<版本>-macos-<arm64或x64>.dmg` | 各一份 |
| Mac 两种架构各一份 `CogniX-<版本>-macos-<arm64或x64>.zip` | 各一份 |

## 维护与故障处理

清单外层包含 `payload` 和 `signature` 两个 Base64 字段。签名覆盖未经改写的 UTF-8 JSON 字节。清单中的产品名固定为 `CogniX`，渠道为 `stable`，格式为 `schema: 1`。清单还包含版本、发布时间与到期时间（Unix 毫秒）、更新说明及文件列表。每个文件都有文件名、长度与 SHA-256。差量还包含旧版本、旧文件长度及摘要。客户端不会从清单解析任意下载链接。

签名脚本默认签发 **60 天**，客户端接受的最长有效期为 90 天。若长期不发布新版，须提前用相同版本的十二个原始文件续签并同步替换两份清单。续签可以更新说明与有效期，不可更换同版本的安装文件或差量。若文件有误，应发布更高版本。发现已安装版本或之前确认的版本更高时，客户端拒绝旧版本。相关风险可参考 [The Update Framework 的安全目标](https://theupdateframework.io/docs/security/)。这里使用固定公钥和单签名，没有自动根密钥轮换。

换钥前先发布同时包含旧、新公钥且仍用旧钥签名的过渡版本，确认旧客户端有过渡路径后再换用新钥。只认识旧公钥的客户端无法验证仅由新钥签发的清单，必要时须提供人工更新路径。不要通过关闭签名检查解决冲突。

## 不打包验证

签名任务完成后，工作流会在私钥不可用的独立步骤中运行 `node scripts/verify-signed-channel.cjs build/verified`。它重新计算十二份文件的摘要，用桌面端真实的版本选择逻辑逐一模拟两源同时可达、仅官网可达和仅 GitHub 可达，检查四种客户端的目标文件、差量基线及 Mac 的备用 DMG。此时还没有对外发布。发布后仍需核对两处公开地址。

- `node --test desktop/client-discovery.test.cjs desktop/client-updates.test.cjs desktop/client-update-ui.test.cjs desktop/client-release-pipeline.test.cjs` 在临时目录验证故障切换、拒绝异常清单、续传、增量校验和界面操作。测试密钥仅在内存中生成。
- `node scripts/verify-client-updates.cjs --delta --signed` 使用开发环境的 Electron 和 Playwright、隔离用户目录、模拟发布服务及测试密钥。覆盖 API 403、官网签名、重新检查及续传。实际安装由测试替身接管。
- `node scripts/verify-update-sources.cjs 0.56.0 0.57.0` 是只读线上核对示例。应替换为上一版和当前最新正式版。脚本模拟 REST 403，核对备用查询与 GitHub 元数据，在官网只查响应头。开启签名时还会核对两份清单、Mac ZIP 和差量文件头。此检查不下载完整安装包，实际重启验收仍需执行正式发布流程。
- 在命令末尾加 `--ranges` 可验证公开文件的断点续传。脚本从 GitHub 和官网分别请求末尾 1 KiB，要求 HTTP 206、正确的区间与长度，并比对两份字节。若服务器返回整个文件，立即取消读取。抽样结果不能代替完整文件的 SHA-256 校验。
