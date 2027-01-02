# CogniX

[![License Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[简体中文](README.md) | English | [Download the latest release](https://github.com/linmumu009/CogniX/releases/latest)

CogniX is a desktop workspace for coding, writing, and research on Windows and macOS. Choose a CLI agent, model, and working folder for each conversation.

**[Download the Windows x64 installer 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-win-x64-setup.exe)** · [Windows portable ZIP 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-win-x64.zip) · [0.58.0 release notes](https://github.com/linmumu009/CogniX/releases/tag/v0.58.0)

**macOS preview** · [Apple silicon DMG 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-macos-arm64.dmg) · [Intel DMG 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-macos-x64.dmg)

**New in 0.58.0 · Team assignments** · Ask Codex to draft an outline and Claude Code to check the figures. Review each brief before dispatch and follow progress and results in the original chat. Only CLIs installed in CogniX are eligible.

**Right sidebar** · Click a file link in a reply to open a preview tab next to Summary. Drag to reorder tabs, switch between Markdown and source, or use **+** to open Files, Git and Terminal. Both Mac architectures can convert older update caches locally.

**Project threads** · All eight agents support independent threads in the same project. Ask in parallel, inspect each reply and follow up while the original chat waits for the answers and summarizes them.

**Isolation and recovery** · Assign a different brief and model to each thread. Use separate file copies or Git worktrees. Retry only failed assignments, redo a summary or combine selected file versions in a new folder. [Assignments and recovery](docs/project-thread-batches.md) · [Working folders](docs/project-thread-workspaces.md) · [Delivery history](docs/artifact-delivery.md) · [Update sources and activation](docs/client-update-sources.md) (Chinese)

Review a plan and approve only the assignments you want to run now. Expand **Task usage** to see reported tokens, missing reports and runtime across assignments, retries and summaries. Enter the applicable API prices for a cost estimate.

Referenced files and observed changes appear separately and do not count toward thread outputs. To keep the delivered version after the original changes, save a copy in the file preview when you mark it as delivered.

Open **Review turn changes** and choose **Check undo**. You can [undo file changes](docs/workspace-rewind.md) (Chinese) when every file in the turn passes verification. Later edits block the whole operation. The chat stays intact.

**System icons** · Open **Desktop settings → Appearance and reading → System icon appearance** to match CogniX (default), follow the system, or choose a fixed light or dark icon for the Windows taskbar and tray or the Mac Dock. The macOS menu bar symbol adapts to its background. Windows may retain the original icon on pinned shortcuts.

While a task runs, use your send shortcut to queue up to 20 follow-ups. Edit, reorder or restore them above the composer. Supported versions of Codex, Step Code, Claude Code, Qwen Code 0.x, ZCode, DeepSeek Harness and Antigravity also let you **Steer** the current task. Gemini CLI queues follow-ups for the next turn. If a message shows **Not delivered**, restore it to your draft or queue it as a follow-up. [Versions and delivery conditions for eight agents (Chinese)](docs/agent-queue-audit.md)

Open Desktop settings to preview, import or export themes and customize colors and typography for light and dark modes. Set interface, chat and code sizes independently. Chat keeps the original letter spacing and uses 1.5× line spacing by default.

**Menu density** · Open **Desktop settings → Appearance and reading → Menu density** to choose Compact, Standard (default), or Comfortable. This changes in-app menus such as the agent, model, and approval pickers. Native menus keep the system style.

**Conversation history** · Switching agents in the same workspace keeps messages, files and run details visible. Smart handoff fits recent completed turns to the target model’s context budget and summarizes earlier turns locally. Open **Handoff** before sending to review the text, reattach files or keep history for display only. Set budgets and @chat defaults in **Desktop settings → Context and handoff**. [History and context (Chinese)](docs/user-guide.md#切换智能体后能看到什么)

**Switching agents** · Select an installed, available CLI in the composer. Missing CLIs are grayed out. Download them from **Agent management** at the bottom of the menu. CogniX keeps the model and reuses a compatible connection under the same provider, adding a protocol on the same origin when needed. If you have no provider, the setup form opens directly. You can test custom gateway support in Model settings. [Switching rules (Chinese)](docs/user-guide.md#切换智能体后能看到什么)

Switching from Codex or Claude Code to Antigravity with Bailian’s `qwen4-max` reuses or adds a Chat Completions connection on the same provider and keeps the model ID. Switching back restores the original protocol. Switching alone sends no model request.

Under **Desktop settings → Model settings → Protocols and endpoints**, a note shows the protocols documented for the API host. Bailian and DeepSeek both offer Responses. Neither currently lists the Gemini API. You can now select OpenAI Responses in the DeepSeek preset. [Provider documentation and protocols (Chinese)](docs/user-guide.md#常见供应商与协议)

**API connections and usage** · ZCode supports OpenAI Chat Completions, Responses and Anthropic Messages. Antigravity supports the Gemini API and OpenAI Chat Completions. Both retain native sign-in. Markdown renders as replies arrive. In **Desktop settings → Accounts and connections → Account, plan and limits**, choose a period to see locally recorded token usage for the current API connection. [Setup and coverage (Chinese)](docs/user-guide.md#智能体-api-连接与用量)

**Input history and file actions** · In the composer, press ↑ to recall your earlier messages in this chat, ↓ to move forward, or Esc to restore your draft. Review the permission modes available for each CLI, change supported modes during a run or choose a mode for the next manual send. Click verified files to preview them, or right-click to open, reveal, save a copy or copy the path. [Behavior and limitations (Chinese)](docs/user-guide.md#运行中的批准与文件操作)

**Updating from versions 0.46.0 through 0.57.0** · CogniX checks on startup. Download the update from the sidebar and select **Restart to update**, or go to **Desktop settings → App maintenance** to check for updates, read release notes or enable automatic downloads. CogniX selects the package for your installation and architecture and waits for you to restart. **If you use 0.45.0 or earlier, install this release manually once.**

**Incremental updates and resumable downloads** · Both Windows editions and both Mac architectures can reuse a cached installer and download just the changes. The update dialog shows transfer size and savings. Clients running 0.50.0 or earlier still need a full download for their first upgrade. [Measurements and requirements (Chinese)](docs/incremental-updates.md)

Both Mac architectures prefer ZIP updates from 0.57.0 to 0.58.0. CogniX can convert a matching cached DMG locally before applying the patch. For manual installation, download the DMG. [Cache migration tests (Chinese)](docs/mac-update-study.md)

**New in 0.45.0** · Duplicate providers and choose which protocols each model can use. The model picker groups models by provider and explains why some are unavailable. Claude Code displays streaming text as it arrives.

**Sessions and branches** · A divider below the last inherited reply shows which chat the branch came from. Five agents can branch at a specific reply, rewind for edits and retries, and compact history. Verified versions of Codex, Claude Code and Step Code can switch models on the same saved API connection. In **Data controls**, preview and import managed transcripts as text or move unused records to recovery and restore them. [Version coverage and limitations for all eight agents (Chinese)](docs/session-lifecycle.md)

Enable **next message suggestions** separately for Codex, Claude Code, ZCode and Qwen Code in **Desktop settings → Shortcuts and desktop**. After a text reply, press Tab to fill the draft or Esc to dismiss the suggestion. All four switches default to off. Even ignored suggestions may cost extra. Qwen Code requires a compatible 0.x release and interactive approvals. Its 1.0 Preview is currently unsupported for suggestions. [Supported versions and limits (Chinese)](docs/native-capabilities.md#下一步建议)

![A project conversation in the CogniX desktop app](docs/preview.png)

## Quick start

1. On Windows, run the installer and open CogniX from the Start menu or the desktop shortcut. For the portable edition, extract the entire ZIP and open `CogniX.exe`. On macOS, open the DMG for your Mac's processor, drag CogniX into Applications, and open it there.
2. Select **Set up your first model connection**, choose an agent and an existing connection, or add your own API provider. Codex supports signing in with a ChatGPT account. Qwen Code supports connecting a Qwen Plus or Pro subscription.
3. Start a new conversation. To work with project files, choose a project or working folder, then select the CLI, model, and approval mode in the composer.

On first installation, the Windows installer selects **Create a desktop shortcut** by default. You can clear the checkbox. Automatic updates keep existing shortcuts and leave the desktop alone if you opted out or deleted the shortcut.

Quit CogniX before switching from the portable edition to the installed edition. Both editions use `%APPDATA%\CogniX` by default under the same Windows account, so your settings, chat history, and library carry over. If you use a custom profile folder, launch CogniX with the same `--user-data-dir` argument. Uninstalling the app preserves your profile.

The macOS preview is ad-hoc signed and has yet to be notarized by Apple. You may need to approve it in **System Settings → Privacy & Security** the first time you open it. [Apple's instructions for opening apps](https://support.apple.com/en-us/102445)

## What you can do

- **Organize conversations and materials.** Group chats, documents, and working folders by project. Search history, preview and jump to turns in long chats, or branch into a new chat or a side chat from a reply.
- **Independent project threads.** Type “Create a thread in this project and ask it who it is.” Click **New thread** or type `/thread` to ask one to four new chats. Use the same agent or choose a different agent per thread. Only agents installed in CogniX are eligible. Manage project threads and external requests in **Desktop settings → Data controls → Permissions and security**. Each chat has its own history. The original agent receives the questions and replies for a summary. Use `/threads` to check progress, open the exact reply or ask a follow-up. Each agent may use its own project memory and incur additional model usage.
- **Plan a team (development branch).** Try `/team Open three threads. Two research separately, then the third checks both replies.` Review the candidates and click **Generate plan** to use a configured API model. Approve the tasks before any threads start. Choose distinct agents, models or providers, and decide which replies a later task can read. Ordinary chat uses no extra planning request. [Planning and follow-ups (Chinese)](docs/project-thread-batches.md#让模型起草分工)
- **Right sidebar.** See changes, outputs and threads in Summary. Click a file link to read alongside the chat, drag tabs to reorder them and use **+** to open Files, Git or Terminal. Collapse and reopen the sidebar to pick up where you left off.
- **Work in your project.** Choose an agent and model per conversation, preview files, use the terminal and Git, and review code changes. When extra permissions are requested, inspect the operation and its scope.
- **Bring sources into a conversation.** Reference library items, selected text from a webpage, or another chat. Then revisit sources, open output files, or save a reply.
- **Manage local data.** Use an isolated temporary chat, or export, back up, and restore saved data.

## Supported CLIs

CogniX supports eight agents on Windows and macOS. Open **Desktop settings → Agent management**, choose a CLI and select **Download and install**.

**Automatic protocol selection** · When adding a provider from a chat or testing a connection, CogniX filters protocols by agent and version. A single compatible protocol is selected automatically. DeepSeek Harness supports Chat Completions, Responses and the Gemini API alongside Messages. [Protocol matrix (Chinese)](docs/user-guide.md#智能体与协议)

**Multiple protocols per provider** · Open a provider under **Desktop settings → Model settings** and select **＋ Add protocol**. One Qwen Code chat can use OpenAI Responses while a Claude Code chat uses Anthropic Messages. Both share a model catalog and keep their own protocols. You can also assign Claude Code models, request a 1M context window for the main model, and check network access separately from model testing.

**Model settings** · Save an API provider before adding models. Edit a model to choose its allowed protocols. To use a different host or key, select **Duplicate provider** to reuse endpoints and model settings, then enter the key and save the copy.

**Reasoning effort** · Expand **Reasoning effort** in the model editor to see available levels by installed agent and protocol. In a chat, open the model menu and choose **Reasoning level**. Leaving the default lets the CLI or model decide. Select **Off** to explicitly disable reasoning where supported. The menu explains when no level is available.

CogniX checks API model capabilities locally. Opening the menu does not send a test request for each level. For native Codex settings, CogniX reuses the model catalog for up to 30 seconds per working folder. Run CLI detection again in Agent Manager to refresh it immediately.

The chat model picker groups enabled models by provider, with separate groups for the original and each copy. Models the current agent cannot use stay visible in gray, with a reason. Search includes them too.

You can download multiple agents at once. Claude Code falls back to Anthropic’s official npm package if the primary host is unavailable.

**Approvals** · Select the shield in the composer to set permissions for the next send. **Approve for me** lets Codex review requests automatically. ZCode’s **Autonomous mode** may ask about risky actions. In DeepSeek Harness, **Workspace write** asks for additional permissions and **Workspace only** denies them automatically.

Starting with 0.41.0, open **Desktop settings → Agent manager → Agent installation folder**, select **Change folder**, and choose an empty local folder. Confirm to move installed CLIs and their rollback versions. Future downloads and updates use this folder. Sign-ins, preferences, and chats stay in place. Use **Restore default** to move the agents back.

**Storage management** · On Windows and macOS, open **Desktop settings → Storage management** to check disk usage and change the main data folder or individual locations for chats, attachments, the library and cache. Choose an empty local folder and confirm the restart. CogniX verifies copies before switching locations. Custom folders and agent installations stay in place when you change the main folder. Clear unused cache manually or every 7 or 30 days. [What moves and how to restore defaults (Chinese)](docs/user-guide.md#存储管理)

**New in 0.40.0** · DeepSeek Harness and Claude Code join Codex, Gemini CLI, Qwen Code, Step Code, Antigravity, and ZCode. All eight are available on demand.

- **Open source** · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) uses the standalone preview runtime. Add or reuse a compatible API connection in Model settings and select a model. Macs require macOS 14 or later.
- **Proprietary** · [Claude Code](https://code.claude.com/docs/en/setup) offers Stable and Latest. Sign in through the managed CLI or add an Anthropic Messages connection. For Alibaba Cloud Model Studio pay-as-you-go, use your region’s [Messages endpoint](https://help.aliyun.com/zh/model-studio/base-url) with the path `/apps/anthropic` and [add the model ID manually](https://help.aliyun.com/zh/model-studio/anthropic-api-messages).

CogniX keeps both installations and their sessions separate from your existing CLIs. Both support project chats, session resume, and tool approval prompts.

Each CLI updates independently. In **Agent management**, choose one of the release channels offered for that CLI and select **Check official releases**. You can install an untested release after reading the compatibility warning and restore the previous version when available. Downloaded CLIs persist across desktop upgrades. If you used a CLI that came only with the old app, download it once when you first need it.

CogniX handles the desktop interface, model connections, and run history. The selected CLI executes requests. Available models, accounts, and tools depend on the CLI and connection. [CLI distribution, updates, and rollback (Chinese)](docs/harness-bundles.md)

On Windows and macOS, choose **Preview** for Qwen Code to install 1.0 Preview. As of 0.37.1, you can start a new text conversation with either an OpenAI Chat or an OpenAI Responses connection. A separate installation of 1.0.0-preview.2 also supports images with vision models. Existing 0.x sessions, Qwen subscriptions and original PDFs still require a compatible 0.x version.

CogniX saves approval preferences separately for each CLI version. Switching back restores that version’s settings. Agent Manager lists available features, which also depend on your connection and model.

You can review commands and answer questions above the composer. **Allow once** applies only to the current request. If the agent offers **Allow similar commands**, open the arrow menu to check the scope.

Starting with CogniX 0.38.0, local text chats with Qwen Code 1.0.0-preview.2 show approval requests above the composer by default. Use the shield menu to select Ask for approval, Auto-approve edits, Review automatically, Full access, or Plan mode. Full access requires confirmation. Existing approval settings are preserved.

## Documentation and development

- [User guide (Chinese)](docs/user-guide.md) · [Desktop feature index (Chinese)](docs/desktop-feature-map.md) · [Account integrations (Chinese)](docs/account-integrations.md)
- [Development, packaging, and testing (Chinese)](docs/development.md) · [Changelog (Chinese)](CHANGELOG.md) · [Report an issue](https://github.com/linmumu009/CogniX/issues)

Running from source on Windows x64 requires Node.js 22.13 or later, stable Rust, and the MSVC C++ build tools. Run these commands from the repository root.

```powershell
npm ci
npm start
```

## License and branding

CogniX's original code and documentation are available under the [Apache License 2.0](LICENSE). Commercial use, modification and redistribution are permitted. When distributing a modified version, include the license, mark the files you changed and retain applicable [copyright and attribution notices](NOTICE).

The rights holders reserve trademark rights in the CogniX name, logos and app icons. Use your own branding for independent products. You can describe your project as “based on CogniX.” See the [brand guidelines](TRADEMARKS.md) and [third-party notices](THIRD_PARTY_NOTICES.md).
