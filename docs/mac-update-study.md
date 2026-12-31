# macOS 增量更新格式对照实验

用 0.51.0 和 0.52.0 的正式应用实测，保留手动安装的 DMG，改用逐文件压缩的 ZIP 作为应用内差量的计算基础，两种 Mac 都只需约 1.8 MB 差量。结果仅适用于这两版应用。0.52.0 已发布客户端仍然使用 DMG。

## 为什么差这么多

[现有算法](../scripts/update-delta.cjs)在旧包中寻找连续相同的字节，可以跨偏移复制。相同的文件压成不同的字节流时，能直接复制的部分就少了。

- **Windows 便携版**的 ZIP 逐个压缩文件。忽略带版本号的顶层目录和 ZIP 头，只比较同一路径的数据流，0.52.0 的 2,038 个非空条目中有 1,994 个与上版压缩字节完全相同，合计 205,378,666 字节。仅 CogniX.exe、Node 和 resources.pak 三项就超过 157 MB。
- **Mac** 的[发布脚本](../scripts/macos.mjs)使用 hdiutil 创建 UDZO 格式的压缩磁盘镜像。样本里的 APFS 文件系统按磁盘区段压缩。文件排布或压缩边界变化，会影响原本相同的文件内容在镜像中的压缩结果。逐文件比较挂载后的应用，Apple 芯片版有 98.11% 的普通文件字节来自同路径、同 SHA-256 的文件，Intel 版为 98.17%。这个比例按整个文件计算，不代表改变的每个文件都全部重写。

## 同一算法的对照结果

[第一轮 Mac 双架构实验](https://github.com/linmumu009/CogniX/actions/runs/52920499366)从 GitHub 分别下载、校验两版官方 DMG。保留原始镜像作基线，另外用其中的已签名应用制作 ZIP 和 HFS+ 镜像。三组都使用同一个 `makeDelta`，原始组生成的两份差量与已发布差量的 SHA-256 一致。每种格式还原后验证整个目标归档的 SHA-256、应用签名、普通文件内容、文件和目录权限、符号链接目标，每个应用共 2,746 项。

| 架构 | 更新格式 | 新版完整包（字节） | 差量（字节） | 比该格式完整包节省 |
| --- | --- | ---: | ---: | ---: |
| Apple 芯片 | 原始 DMG | 199,630,652 | 155,833,597 | 21.94% |
| Apple 芯片 | HFS+ DMG | 185,361,453 | 171,047,885 | 7.72% |
| Apple 芯片 | ZIP | 169,846,516 | 1,756,427 | 98.97% |
| Intel | 原始 DMG | 210,242,339 | 171,574,547 | 18.39% |
| Intel | HFS+ DMG | 196,607,891 | 180,528,336 | 8.18% |
| Intel | ZIP | 179,417,517 | 1,776,740 | 99.01% |

若直接与现有 DMG 差量相比，ZIP 差量分别再少 154,077,170 和 169,797,807 字节。HFS+ 组只代表这次重新制盘得到的样本，压缩镜像的结果还会随制盘环境和文件排布波动。升级 Electron、Node、大型原生组件时，ZIP 差量也可能明显增大。

## 同类桌面客户端

- [DeepSeek Harness 发布脚本](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/apps/desktop/scripts/desktop-upload-plan.ts#L244-L252)分别上传 DMG、ZIP 更新包和 ZIP 的块索引。其[桌面更新协调器](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/apps/desktop/src/update-coordinator.ts)使用 electron-updater。
- [ZCode 打包配置](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/packages/desktop/electron-builder.config.js#L1003-L1006)同时生成 DMG 和 ZIP。[更新清单](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/desktop/auto-update-service-manifest.md#L72-L98)中 Mac 更新指向 ZIP，配有块索引。[更新提供器](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/packages/desktop/src/main/manifestUpdateProvider.ts#L205-L207)禁用同一请求内的多段范围下载，仍可单段请求。
- [electron-updater 的 Mac 实现](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.10/packages/electron-updater/src/MacUpdater.ts#L96-L135)优先使用 ZIP。有可用的旧 ZIP 且允许差量时，才会[比较块索引](https://github.com/electron-userland/electron-builder/blob/electron-updater%406.8.10/packages/electron-updater/src/AppUpdater.ts#L819-L899)并请求变化部分。基包缺失或差量失败时会完整下载。以上是源代码路径，两家客户端线上实际节省比例未测量。

## 旧缓存能否复用

[第二轮双架构实验](https://github.com/linmumu009/CogniX/actions/runs/52921491544)在新测试机上执行。为排除 ZIP 本地时间字段的影响，测试环境时区设为 Asia/Shanghai，归档时固定使用 UTC。将旧版 DMG 再次只读挂载，独立生成 ZIP 并与差量头中的基包 SHA-256 比对。新版 ZIP 也必须匹配第一轮测试机生成的 SHA-256。

| 架构 | 从本地旧 DMG 重建基包耗时 | 差量请求数 | 实际传输字节 |
| --- | ---: | ---: | ---: |
| Apple 芯片 | 16.04 秒 | 1 | 1,756,427 |
| Intel | 42.74 秒 | 1 | 1,776,740 |

计时包含重新挂载、签名检查、遍历、压缩和卸载，耗时受硬件影响。文件按固定顺序使用系统 `zip -X -y -6` 归档。系统工具版本变化仍可能产生不同字节，需要始终核对基包摘要。建议首次准备更新时在后台转换，之后直接保留已验证的新版 ZIP。

上述传输使用 CogniX 下载器和本机 HTTP 服务，只允许请求差量。计数不含准备实验的两份原始镜像、清单及协议开销。实验绕过了正式版的 DMG 文件名选择环节，校验了重建、解压、文件一致性与签名，尚未在正式客户端中接入 ZIP 安装和重启流程。

## 如何落地

1. 继续提供四个用户下载入口。额外为每种 Mac 架构发布应用内更新用的 ZIP 和相应差量，先沿用现有单个差量文件的下载、续传和校验机制。无需先迁移到 electron-updater。
2. [0.52.0 的发布选择逻辑](../desktop/client-release.cjs)和[安装逻辑](../desktop/client-update-macos.cjs)只接受 DMG。首个支持 ZIP 的版本仍要给旧客户端提供 DMG 和相应差量。支持新版更新器后，才能优先使用 ZIP。
3. 优先使用已校验的 ZIP 缓存。只有匹配的旧 DMG 时，可在本地尝试重建 ZIP。先核对版本、架构、旧包和重建结果的摘要，无法匹配、磁盘不足或格式不支持时走原有兼容路径。避免为了生成差量基包额外下载旧 ZIP。
4. 正式接入前需限制 ZIP 解压路径、链接目标与展开体积。在独立目录复核包摘要、应用身份、版本、CPU 架构及签名，沿用现有启动确认和失败回滚，在两种 Mac 上复测安装、重启、数据保留和断点续传。当前实验不替换或运行已安装的应用。

## 复现

在对应架构的 Mac 上安装 Node.js 24，在仓库根目录执行以下命令。脚本会下载两版固定摘要的正式 DMG，所有实验归档都放在临时目录中。

```sh
npm ci --ignore-scripts
node scripts/compare-mac-updates.cjs
```

只测试 ZIP 缓存转换和传输时加上 `--zip-only`。详见[对照脚本](../scripts/compare-mac-updates.cjs)和[双架构测试工作流](../.github/workflows/mac-update-study.yml)。
