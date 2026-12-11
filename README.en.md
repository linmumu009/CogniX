# CogniX

[简体中文](README.md) | English

CogniX is a Windows desktop workspace for coding, writing, and research. Choose a CLI agent, model, and working folder for each conversation.

**[Download the Windows x64 installer](https://github.com/linmumu009/CogniX/releases/download/v0.34.0/CogniX-0.34.0-win-x64-setup.exe)** · [Release notes and portable edition](https://github.com/linmumu009/CogniX/releases/tag/v0.34.0) · [User guide (Chinese)](docs/user-guide.md)

![A project conversation in the CogniX desktop app](docs/preview.png)

## Quick start

1. Run the Windows installer, then open CogniX from the Start menu. For the portable edition, extract the entire ZIP and open `CogniX.exe` from the extracted folder.
2. Select **Set up your first model connection**, choose an agent and an existing connection, or add your own API provider. Codex supports signing in with a ChatGPT account. Qwen Code supports connecting a Qwen Plus or Pro subscription.
3. Start a new conversation. To work with project files, choose a project or working folder, then select the CLI, model, and approval mode in the composer.

Quit CogniX before switching from the portable edition to the installed edition. Both editions use `%APPDATA%\CogniX` by default under the same Windows account, so your settings, chat history, and library carry over. If you use a custom profile folder, launch CogniX with the same `--user-data-dir` argument. Uninstalling the app preserves your profile.

## What you can do

- **Organize conversations and materials.** Group chats, documents, and working folders by project. Search your history, branch from a reply, or open a side chat in a separate tab.
- **Work in your project.** Choose an agent and model per conversation, preview files, use the terminal and Git, and review code changes. When extra permissions are requested, inspect the operation and its scope.
- **Bring sources into a conversation.** Reference library items, selected text from a webpage, or another chat. Then revisit sources, open output files, or save a reply.
- **Manage local data.** Use an isolated temporary chat, or export, back up, and restore saved data.

## Supported CLIs

| Included in the Windows release | Available on demand in Agent manager |
| --- | --- |
| Codex, Gemini CLI, Qwen Code, Step Code | Antigravity, ZCode |

CogniX handles the desktop interface, model connections, and run history. The selected CLI executes requests. Available models, accounts, and tools depend on the CLI and connection. [CLI distribution, updates, and rollback (Chinese)](docs/harness-bundles.md)

## Documentation and development

- [User guide (Chinese)](docs/user-guide.md) · [Desktop feature index (Chinese)](docs/desktop-feature-map.md) · [Account integrations (Chinese)](docs/account-integrations.md)
- [Development, packaging, and testing (Chinese)](docs/development.md) · [Changelog (Chinese)](CHANGELOG.md) · [Report an issue](https://github.com/linmumu009/CogniX/issues)

Running from source on Windows x64 requires Node.js 22.13 or later, stable Rust, and the MSVC C++ build tools. Run these commands from the repository root.

```powershell
npm ci
npm start
```
