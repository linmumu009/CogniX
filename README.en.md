# CogniX

[简体中文](README.md) | English | [Download the latest release](https://github.com/linmumu009/CogniX/releases/latest)

CogniX is a desktop workspace for coding, writing, and research on Windows and macOS. Choose a CLI agent, model, and working folder for each conversation.

**[Download the Windows x64 installer 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-win-x64-setup.exe)** · [Windows portable ZIP 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-win-x64.zip) · [0.48.0 release notes](https://github.com/linmumu009/CogniX/releases/tag/v0.48.0)

**macOS preview** · [Apple silicon DMG 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-macos-arm64.dmg) · [Intel DMG 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-macos-x64.dmg)

**New in 0.48.0** · When you switch agents and continue in the same workspace, you can still see the original messages, files and run details. The first request to a different CLI includes text excerpts from up to four recent completed exchanges. [History and context (Chinese)](docs/user-guide.md#切换智能体后能看到什么)

While a task runs, use your send shortcut to queue up to 20 follow-ups. Edit, reorder or restore them above the composer. Supported versions of Codex, Step Code, Claude Code, Qwen Code 0.x, ZCode, DeepSeek Harness and Antigravity also let you **Steer** the current task. Gemini CLI queues follow-ups for the next turn. If a message shows **Not delivered**, restore it to your draft or queue it as a follow-up. [Versions and delivery conditions for eight agents (Chinese)](docs/agent-queue-audit.md)

Open Desktop settings to preview, import or export themes and customize colors and typography for light and dark modes. Set interface, chat and code sizes independently. Chat keeps the original letter spacing and uses 1.5× line spacing by default.

In development builds, open **Desktop settings → Appearance and reading → System icon appearance** to match CogniX (default), follow the system, or choose a fixed light or dark icon for the Windows taskbar and tray or the Mac Dock. The macOS menu bar symbol adapts to its background. Windows may retain the original icon on pinned shortcuts.

**Input history and file actions** · In the composer, press ↑ to recall your earlier messages in this chat, ↓ to move forward, or Esc to restore your draft. Choose the target connection and model while switching agents. Review the permission modes available for each CLI, change supported modes during a run or choose a mode for the next manual send. Click verified files to preview them, or right-click to open, reveal, save a copy or copy the path. [Behavior and limitations (Chinese)](docs/user-guide.md#运行中的批准与文件操作)

**Updating from 0.47.0 or 0.46.0** · CogniX checks on startup. Download the update from the sidebar and select **Restart to update**, or go to **Desktop settings → App maintenance** to check for updates, read release notes or enable automatic downloads. CogniX selects the package for your installation and architecture and waits for you to restart. **If you use 0.45.0 or earlier, install this release manually once.**

**New in 0.45.0** · Duplicate providers and choose which protocols each model can use. The model picker groups models by provider and explains why some are unavailable. Claude Code displays streaming text as it arrives.

**Sessions and branches** · A divider below the last inherited reply shows which chat the branch came from. Five agents can branch at a specific reply, rewind for edits and retries, and compact history. Verified versions of Codex, Claude Code and Step Code can switch models on the same saved API connection. In **Data controls**, preview and import managed transcripts as text or move unused records to recovery and restore them. [Version coverage and limitations for all eight agents (Chinese)](docs/session-lifecycle.md)

Enable **next message suggestions** separately for Codex, Claude Code, ZCode and Qwen Code in **Desktop settings → Shortcuts and desktop**. After a text reply, press Tab to fill the draft or Esc to dismiss the suggestion. All four switches default to off. Even ignored suggestions may cost extra. Qwen Code requires a compatible 0.x release and interactive approvals. Its 1.0 Preview is currently unsupported for suggestions. [Supported versions and limits (Chinese)](docs/native-capabilities.md#下一步建议)

![A project conversation in the CogniX desktop app](docs/preview.png)

## Quick start

1. On Windows, run the installer and open CogniX from the Start menu. For the portable edition, extract the entire ZIP and open `CogniX.exe`. On macOS, open the DMG for your Mac's processor, drag CogniX into Applications, and open it there.
2. Select **Set up your first model connection**, choose an agent and an existing connection, or add your own API provider. Codex supports signing in with a ChatGPT account. Qwen Code supports connecting a Qwen Plus or Pro subscription.
3. Start a new conversation. To work with project files, choose a project or working folder, then select the CLI, model, and approval mode in the composer.

Quit CogniX before switching from the portable edition to the installed edition. Both editions use `%APPDATA%\CogniX` by default under the same Windows account, so your settings, chat history, and library carry over. If you use a custom profile folder, launch CogniX with the same `--user-data-dir` argument. Uninstalling the app preserves your profile.

The macOS preview is ad-hoc signed and has yet to be notarized by Apple. You may need to approve it in **System Settings → Privacy & Security** the first time you open it. [Apple's instructions for opening apps](https://support.apple.com/en-us/102445)

## What you can do

- **Organize conversations and materials.** Group chats, documents, and working folders by project. Search history, preview and jump to turns in long chats, or branch into a new chat or a side chat from a reply.
- **Work in your project.** Choose an agent and model per conversation, preview files, use the terminal and Git, and review code changes. When extra permissions are requested, inspect the operation and its scope.
- **Bring sources into a conversation.** Reference library items, selected text from a webpage, or another chat. Then revisit sources, open output files, or save a reply.
- **Manage local data.** Use an isolated temporary chat, or export, back up, and restore saved data.

## Supported CLIs

CogniX supports eight agents on Windows and macOS. Open **Desktop settings → Agent management**, choose a CLI and select **Download and install**.

**Automatic protocol selection** · When adding a provider from a chat or testing a connection, CogniX filters protocols by agent and version. A single compatible protocol is selected automatically. DeepSeek Harness supports Chat Completions, Responses and the Gemini API alongside Messages. [Protocol matrix (Chinese)](docs/user-guide.md#智能体与协议)

**Multiple protocols per provider** · Open a provider under **Desktop settings → Model settings** and select **＋ Add protocol**. One Qwen Code chat can use OpenAI Responses while a Claude Code chat uses Anthropic Messages. Both share a model catalog and keep their own protocols. You can also assign Claude Code models, request a 1M context window for the main model, and check network access separately from model testing.

**Model settings** · Save an API provider before adding models. Edit a model to choose its allowed protocols. To use a different host or key, select **Duplicate provider** to reuse endpoints and model settings, then enter the key and save the copy.

The chat model picker groups enabled models by provider, with separate groups for the original and each copy. Models the current agent cannot use stay visible in gray, with a reason. Search includes them too.

You can download multiple agents at once. Claude Code falls back to Anthropic’s official npm package if the primary host is unavailable. Codex 0.178.0 offers four approval modes. DeepSeek Harness 0.3.0-rc.2 offers **Ask for approval**, **Read only**, **Workspace only** and **Full access**. Changing file access continues the chat with recent conversation text.

Starting with 0.41.0, open **Desktop settings → Agent manager → Agent installation folder**, select **Change folder**, and choose an empty local folder. Confirm to move installed CLIs and their rollback versions. Future downloads and updates use this folder. Sign-ins, preferences, and chats stay in place. Use **Restore default** to move the agents back.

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
- Architecture research · [Three open-source agent runtimes (Chinese)](reference/harness-study.md) · [Task handoff proposal and experiments (Chinese)](reference/harness-design.md)
- Theory · [What does an agent need to keep correcting its own mistakes? (Chinese)](reference/cognition-foundations.md) · [PDF with proofs and counterexamples (Chinese)](output/pdf/cognition-foundations.pdf)
- Theory, part two · [How can an agent start learning before it knows what matters? (Chinese)](reference/cognition-origins.md) · [Illustrated PDF with proofs and objections (Chinese)](output/pdf/cognition-origins.pdf)
- Theory, part three · [When do success, failure and error become a subject’s own? (Chinese)](reference/cognition-subject.md) · [Illustrated PDF with proofs and objections (Chinese)](output/pdf/cognition-subject.pdf)
- Theory, part four · [How should an agent choose its next action? (Chinese)](reference/cognition-commitments.md) · [PDF with proofs and a comparison of three runtimes (Chinese)](output/pdf/cognition-commitments.pdf) · [Offline checks](reference/cognition-commitments-check.mjs)
- Architecture proposal in Chinese · [An agent organized around commitments](reference/agent-architecture.md) · [Decision rules](reference/agent-decision-spec.md) · [Comparison with three CLIs and acceptance criteria](reference/agent-architecture-review.md) · [Illustrated PDF](output/pdf/agent-architecture.pdf)
- Standalone agent · [Offline simulation and optional model advice (Chinese)](standalone-agent/README.md) · [Stage one verification (Chinese)](standalone-agent/VERIFICATION.md) · Run `python standalone-agent --interactive` with Python 3.11 alone. In a desktop development checkout, `python standalone-agent --cognix` requests one suggestion through a saved API connection.
- Controlled copies · [Read, revise and recover files (Chinese)](standalone-agent/COPY.md) · [Stage two verification (Chinese)](standalone-agent/COPY-VERIFICATION.md) · Run `python standalone-agent copy --help` for the independent document experiment. All changes stay inside the new copy.
- Model proposals · [Revising a repair after contrary evidence (Chinese)](standalone-agent/STUDY.md) · [Stage three verification (Chinese)](standalone-agent/STUDY-VERIFICATION.md) · Run `python standalone-agent study --help` for new tasks and offline replay. The independent agent tests the model’s proposals and applies the existing checks to each copy.
- Matched comparisons · [Stage four findings](standalone-agent/COMPARISON.md) · [Interactive evidence](standalone-agent/COMPARISON.html) · [Offline replay](standalone-agent/checks/field/REPLAY.md) · Compare specialized rules, paired decisions using the same model and three native CLIs in isolation. Reports are in Chinese.
- Active inquiry · [Stage five guide](standalone-agent/INQUIRY.md) · [Results and limitations](standalone-agent/INQUIRY-VERIFICATION.md) · Run `python -B -S standalone-agent inquire` to see how the agent finds a gap, chooses a test and predicts what each response would change. Works offline with the Python 3.11 standard library. The guide and examples are in Chinese.
- Concept formation and transfer · [Stage 5C guide in Chinese](standalone-agent/CONCEPTS.md) · [Results and failure cases](standalone-agent/CONCEPTS-VERIFICATION.md) · In `standalone-agent`, run `python -B -S -m concepts learn` to watch the agent infer a rule and test its predictions on a new input length. Experience can change the order of inspections. Every verdict still requires fresh observations.
- Feature discovery and active checks · [Stage 5D guide](standalone-agent/DISCOVERY.md) · [Results and failures](standalone-agent/DISCOVERY-VERIFICATION.md) · [Offline demo](standalone-agent/DISCOVERY.html) · Run `python -X utf8 -B -S -m checks.cache_files` in `standalone-agent` to replay model advice against temporary files, learn from past errors and decide when a further check is worth its cost. The guide, report and demo are in Chinese.
- Engineering tasks · [Stage 6 findings](standalone-agent/ENGINEERING-VERIFICATION.md) · [Explore 168 runs](standalone-agent/ENGINEERING.html) · [Protocol](standalone-agent/checks/engineering/PROTOCOL.md) · [Offline replay](standalone-agent/ENGINEERING.md) (in Chinese). Compare the independent agent with Codex, DeepSeek Harness and ZCode on 12 module changes using the same model. Inspect the cost of file reads and recovery, and a queue handoff change that the acceptance tests missed.
- Reviewing green patches · [Stage 7 findings](standalone-agent/RESPONSIBILITY-VERIFICATION.md) · [Explore 146 starting points](standalone-agent/RESPONSIBILITY.html) · [Offline replay](standalone-agent/RESPONSIBILITY.md) (in Chinese). Compare existing acceptance, fixed checks and agent-designed experiments on the same patches. Examine controlled pairs, fresh submissions and earlier failures separately.
- Upstream replication · [Eight historical fixes and review costs](standalone-agent/RESPONSIBILITY-HISTORY.md) · [Explore 24 records](standalone-agent/RESPONSIBILITY-HISTORY.html) (in Chinese). Use later upstream tests to distinguish detecting an omission, fixing it and withholding an acceptable change.
- Standalone engineering agent · [CLI example](standalone-agent/INTEGRATED.md) · [Four agent loops and shared capabilities](standalone-agent/AGENT-LOOPS.html) · [Stage 10 comparison and ablations](standalone-agent/INTEGRATED-RESULTS.md) · [Offline viewer](standalone-agent/INTEGRATED.html) · [Reproduction guide](standalone-agent/INTEGRATED-REPLAY.md) (in Chinese). Locate source, edit an isolated copy, reconcile interrupted writes and check delivery.
- Coding agent architecture · [Research, design and offline comparisons](standalone-agent/research/harness/README.md) · [Revisiting prompts and orchestration after a model upgrade](standalone-agent/research/harness/MODEL-UPGRADE.md) (in Chinese). Compares seven projects, peer-reviewed work, preprints and archived CogniX runs to test where simpler orchestration helps.
- [Two-model crossover experiment and offline replay](standalone-agent/crossover/README.md) (in Chinese). Compares mandatory planning, repeated context and prompt wording across six coding tasks.
- Single-loop agent design · [Interactive diagram](standalone-agent/minimal/architecture.html) · [Executable specification](standalone-agent/minimal/README.md) · [Historical fixes](standalone-agent/minimal/HISTORY.md) · [Offline checks](standalone-agent/minimal/REPLAY.md) (in Chinese). Explore when an agent can submit a change, when it needs more evidence and which findings can block delivery.
- [Draft verification and delivery](standalone-agent/feedbacktrial/RESULTS.md) · [Inspect paired drafts](standalone-agent/feedbacktrial/RESULTS.html) (in Chinese). Separate an extra decision, measured feedback and withholding a submission across 12 projects, two deployments, two reasoning settings and two rounds.
- [Reasoning and action budgets](standalone-agent/actiontrial/RESULTS.md) · [Interactive comparison](standalone-agent/actiontrial/RESULTS.html) · [Offline replay](standalone-agent/actiontrial/REPLAY.md) (in Chinese). Compare first-call limits at a fixed total budget and test whether explicit argument errors lead to corrected experiments and successful delivery.
- [Engineering trial results](standalone-agent/fieldtrial/RESULTS.md) · [Interactive comparison](standalone-agent/fieldtrial/RESULTS.html) · [Offline replay](standalone-agent/fieldtrial/REPLAY.md) (in Chinese). Compare four repair strategies and three ways of retaining observations in isolated module copies from 11 open-source projects.
- Model-directed experiments · [Stage 12 guide and results](standalone-agent/MODEL-AGENT.md) · [Protocol](standalone-agent/checks/twelve/PROTOCOL.md) (in Chinese). The model writes candidates, designs inputs and revises its code. The host enforces budgets and tests. First-round selection matched the full loop on four deployments. A separate offline experiment tests conditional delivery.
- Decision making and correction · [Stage 11 results](standalone-agent/DELIBERATION.md) · [Interactive inquiry](standalone-agent/DELIBERATION.html) · [Offline replay](standalone-agent/DELIBERATION-REPLAY.md) · [Protocol](standalone-agent/checks/eleven/PROTOCOL.md) (in Chinese). Across 24 paired deployments, taking the first proposal passed 10, input coverage passed 18 and querying only disagreements passed 22. A separate case study tests how an independent implementation can expose a shared mistake.
- Testing assumptions · [Stage 9 results](standalone-agent/PREMISES.md) · [Offline viewer](standalone-agent/PREMISES.html) · [Replay](standalone-agent/PREMISES-REPLAY.md) (in Chinese). Check correlated inputs and regressions introduced by repairs against the original libraries.
- Release decisions · [Stage 8 results](standalone-agent/ADJUDICATION.md) · [Explore decisions and costs](standalone-agent/ADJUDICATION.html) · [Offline replay](standalone-agent/ADJUDICATION-REPLAY.md) (in Chinese). Trace mistaken predictions, confirmed violations and verified repairs across 16 historical fixes and fresh submissions.
- Caller scope · [Twelve possible contracts for one edit](standalone-agent/checks/authority/PROTOCOL.md) · [Replay existing consumer assertions](standalone-agent/checks/duty_review/CONSUMERS.md) (in Chinese). Check when a new experiment can change a release decision on isolated copies.

Running from source on Windows x64 requires Node.js 22.13 or later, stable Rust, and the MSVC C++ build tools. Run these commands from the repository root.

```powershell
npm ci
npm start
```
