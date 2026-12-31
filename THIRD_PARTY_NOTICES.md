# 第三方许可声明 / Third-party notices

第三方软件、字体、图标及其他素材沿用各自的许可和版权声明。下表列出桌面发行包中查阅原文的位置。本文中的相对路径以本文件所在目录为准。

Third-party software, fonts and artwork retain their own licenses and copyright notices. The paths below locate the texts in desktop builds, relative to this file.

| 平台 / Platform | CogniX 文件目录 / Application directory | Electron 和 Chromium / Runtime notices |
| --- | --- | --- |
| Windows | `resources/app/` | `../../LICENSE`, `../../LICENSES.chromium.html` |
| macOS | `CogniX.app/Contents/Resources/app/` | `../LICENSE`, `../LICENSES.chromium.html` |

[Electron](https://github.com/electron/electron) (MIT) and Chromium include notices for bundled components. [Node.js](https://github.com/nodejs/node) and its dependencies are covered by `../harnesses/NODE-LICENSE.txt`.

## 应用依赖 / Application dependencies

版本以源码仓库中的 [package-lock.json](https://github.com/linmumu009/CogniX/blob/main/package-lock.json) 及随包的各模块 `package.json` 为准。下表涵盖打包的直接和间接 npm 依赖。

The table covers direct and transitive npm packages in the app. For an installed build, see each package's `package.json` for its exact version. License paths in the last column are relative to `node_modules/<package>/` unless linked.

| 包 / Package | 许可 / License | 原文 / License file |
| --- | --- | --- |
| `@xterm/xterm` | MIT | `LICENSE` |
| `commander` | MIT | `LICENSE` |
| `diff` | BSD-3-Clause | `LICENSE` |
| `image-size` | MIT | `LICENSE` |
| `jsonc-parser` | MIT | `LICENSE.md` |
| `katex` | MIT | `LICENSE` |
| `node-addon-api` | MIT | `LICENSE.md` |
| `node-pty` | MIT | `LICENSE` |
| `pend` | MIT | `LICENSE` |
| `saxes` | ISC | [6.0.0 license and prior notices](licenses/saxes-6.0.0.txt) |
| `smol-toml` | BSD-3-Clause | `LICENSE` |
| `unpdf` | MIT | `LICENSE` |
| `xmlchars` | MIT | `LICENSE` |
| `yaml` | ISC | `LICENSE` |
| `yauzl` | MIT | `LICENSE` |

## 附加组件和素材 / Additional components and assets

- **saxes**　The [upstream license](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE) accompanies the app separately because the npm package omits the text.
- **Terminal**　The winpty MIT license is in `node_modules/node-pty/deps/winpty/LICENSE`. Microsoft's [ConPTY 1.23.251008001](https://github.com/microsoft/terminal/releases/tag/v1.23.12811.0) includes `conpty.dll` and `OpenConsole.exe`. See the [MIT license](licenses/ConPTY-MIT.txt) and [upstream notices](licenses/ConPTY-NOTICE.md).
- **KaTeX fonts**　Design Science, Inc. and Khan Academy. The [SIL Open Font License 1.1 and reserved font names](licenses/KaTeX-fonts-OFL.txt) apply to the font files. Copyright information is also embedded in the fonts.
- **PDF rendering**　`node_modules/unpdf/dist/licenses/` contains the PDF.js, OpenJPEG and JBIG2 notices. The [PDF.js](https://github.com/mozilla/pdf.js) assets from `pdfjs-dist` are in `pdf-assets/`. See `LICENSE` (Apache-2.0), `cmaps/LICENSE` (Adobe), `standard_fonts/LICENSE_FOXIT` (PDFium) and `standard_fonts/LICENSE_LIBERATION` (Liberation fonts, GPLv2 with exceptions).
- **Agent icons**　[Lobe Icons, Qwen Code, Step Code, ZCode and DeepSeek Harness](renderer/agent-icons/SOURCES.md) provide the integration icons. Their MIT and Apache-2.0 texts are in `renderer/agent-icons/`. The respective owners retain their marks.

## 可选组件 / Optional components

默认桌面包按需下载智能体。离线包或预览包中的 CLI 许可和声明随各组件放在 `../harnesses/` 下。独立安装的 CLI、账号及模型服务适用各自的条款。

Standard builds download agents on demand. Offline and preview builds keep CLI notices with their components under `../harnesses/`. Separately installed clients and hosted services have their own terms. The source repository's reference submodules [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [ZCode](https://github.com/zai-org/ZCode) retain their upstream licenses.
