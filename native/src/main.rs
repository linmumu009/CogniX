mod discovery;
mod login;
#[cfg(windows)]
mod windows_job;

use std::{
    env,
    fmt::Write as _,
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{ExitCode, Stdio},
    thread,
};

fn quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c < ' ' => { let _ = write!(out, "\\u{:04x}", c as u32); }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// Catalog refresh shares a 25 s bridge deadline. CLI adapters which already
// run --help (up to 16 s) only get a short second probe. For the other three
// --version is the only process, including on a cold system PATH lookup.
fn version_probe_policy(id: &str, catalog: bool, source: &str) -> (bool, u64) {
    let version_only = catalog && matches!(id, "codex" | "stepcode" | "qwen");
    let require_live = version_only && !matches!(source, "系统 PATH" | "本机 npm");
    (require_live, if version_only { 16 } else { 4 })
}

fn probe_entry(id: &str, catalog: bool) -> String {
    let program = match discovery::resolve(id) {
        Ok(program) => program,
        Err(reason) => return format!(r#"{{"id":"{id}","available":false,"detail":{}}}"#, quote(&reason)),
    };
    let (check_version, version_seconds) = version_probe_policy(id, catalog, program.source);
    let live_version = if check_version { discovery::version_output(&program, version_seconds) } else { None };
    let status = if check_version && live_version.is_none() {
        Err("当前 CLI 无法启动或返回版本，请重新安装后检测。".to_owned())
    } else { discovery::readiness(id, &program) };
    let available = status.is_ok();
    let native_approval = status.as_ref().ok().copied().flatten();
    let detail = status.err().unwrap_or_else(|| program.source.to_owned());
    let mut item = format!(r#"{{"id":"{id}","available":{available},"detail":{}"#, quote(&detail));
    if let Some(supported) = native_approval {
        let _ = write!(item, r#","nativeApproval":{supported}"#);
    }
    if !available {
        let _ = write!(item, r#","source":{}"#, quote(program.source));
    }
    if let Some(version) = live_version {
        let _ = write!(item, r#","version":{}"#, quote(&version));
    } else if let Some(manifest) = &program.manifest {
        let _ = write!(item, r#","versionManifest":{}"#, quote(&manifest.to_string_lossy()));
    } else if let Some(version) = (!check_version).then(|| discovery::version_output(&program, version_seconds)).flatten() {
        let _ = write!(item, r#","version":{}"#, quote(&version));
    }
    item.push('}');
    item
}

fn managed_probe_ids(args: impl Iterator<Item = String>) -> Result<Vec<&'static str>, String> {
    let mut ids = Vec::new();
    for name in args {
        let id = discovery::IDS.into_iter().find(|id| *id == name)
            .ok_or_else(|| "未知的项目智能体。".to_owned())?;
        if !ids.contains(&id) { ids.push(id); }
    }
    if ids.is_empty() { return Err("项目线程需要指定智能体。".to_owned()); }
    Ok(ids)
}

fn probe(ids: &[&'static str]) {
    // The separate CLI processes have independent startup times. Keep the
    // desktop deadline bounded by the slowest CLI.
    let workers: Vec<_> = ids.iter().map(|&id| thread::spawn(move || probe_entry(id, true))).collect();
    let items: Vec<_> = workers.into_iter().map(|worker| worker.join().expect("CLI probe worker")).collect();
    println!(r#"{{"harnesses":[{}]}}"#, items.join(","));
}

#[derive(Default)]
struct Options {
    harness: String,
    provider_protocol: Option<String>,
    web_search: Option<String>,
    approval_mode: Option<String>,
    effort: Option<String>,
    context_window: Option<u64>,
    model: Option<String>,
    session: Option<String>,
    images: Vec<String>,
    ephemeral: bool,
    qwen_subscription: bool,
    protocol_stdio: bool,
}

impl Options {
    fn parse(mut args: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut options = Self::default();
        while let Some(flag) = args.next() {
            if flag == "--ephemeral" {
                options.ephemeral = true;
                continue;
            }
            let value = args.next().ok_or("选项缺少参数")?;
            if flag == "--image" {
                if !Path::new(&value).is_absolute() || options.images.len() >= 5 {
                    return Err("图片路径无效或超过 5 份附件上限".into());
                }
                options.images.push(value);
                continue;
            }
            if value.is_empty() || value.starts_with('-') || value.len() > 256 {
                return Err("CLI 参数无效".into());
            }
            match flag.as_str() {
                "--harness" => options.harness = value,
                "--account" if value == "qwen-subscription" => options.qwen_subscription = true,
                "--provider-protocol" => options.provider_protocol = Some(value),
                "--web-search" if matches!(value.as_str(), "live" | "disabled") => options.web_search = Some(value),
                "--approval-mode" => options.approval_mode = Some(value),
                "--reasoning-effort" if matches!(value.as_str(), "off" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max") => options.effort = Some(value),
                "--context-window" => options.context_window = Some(value.parse::<u64>().ok().filter(|n| *n > 0 && *n <= 9_007_199_254_740_991).ok_or("模型上下文窗口无效")?),
                "--model" if value.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@+-".contains(c)) => {
                    options.model = Some(value);
                }
                "--session" if value.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c)) => {
                    options.session = Some(value);
                }
                _ => return Err(format!("不支持的选项或参数 {flag}")),
            }
        }
        if !matches!(options.harness.as_str(), "codex" | "gemini" | "qwen" | "stepcode") {
            return Err("请选择支持的 CLI".into());
        }
        if options.web_search.is_some() && options.harness != "codex" {
            return Err("当前仅支持为 Codex 设置检索模式".into());
        }
        if let Some(mode) = options.approval_mode.as_deref() {
            let supported = match options.harness.as_str() {
                "gemini" => matches!(mode, "default" | "auto_edit"),
                "qwen" => matches!(mode, "default" | "auto-edit" | "auto" | "plan"),
                "stepcode" => matches!(mode, "confirm" | "step-auto"),
                _ => false,
            };
            if !supported { return Err("此智能体不支持所选批准方式".into()); }
        }
        if let Some(level) = options.effort.as_deref() {
            if !match options.harness.as_str() {
                "codex" => level != "off",
                "stepcode" => level != "none",
                _ => false,
            } { return Err("此智能体不支持该推理强度参数".into()); }
        }
        if options.context_window.is_some() && options.harness != "codex" {return Err("不支持此上下文窗口参数".into());}
        if options.ephemeral && (options.harness != "codex" || options.session.is_some()) {
            return Err("临时运行需要新的 Codex 会话".into());
        }
        if let Some(protocol) = options.provider_protocol.as_deref() {
            let supported = match options.harness.as_str() {
                "codex" => protocol == "openai-responses",
                "gemini" => protocol == "gemini",
                "stepcode" => matches!(protocol, "openai-chat" | "openai-responses" | "anthropic-messages"),
                _ => matches!(protocol, "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini"),
            };
            if !supported || options.model.is_none() {
                return Err("智能体不支持此供应商协议，或尚未选择模型".into());
            }
        }
        if options.qwen_subscription && (options.harness != "qwen" || options.model.is_none() ||
            options.provider_protocol.is_some() || options.ephemeral) {
            return Err("千问订阅需要 Qwen Code、已授权的模型及独立档案。".into());
        }
        if !options.images.is_empty() && options.harness != "codex" {
            return Err("当前智能体适配器仅接收文本".into());
        }
        Ok(options)
    }

    fn cli_args(&self) -> Vec<String> {
        let flags = match self.harness.as_str() {
            "codex" if self.session.is_some() => vec!["exec", "resume", "--json"],
            "codex" => vec!["exec", "--json"],
            "gemini" | "qwen" if self.protocol_stdio => vec!["--acp"],
            "gemini" | "qwen" => vec!["--output-format", "stream-json"],
            "stepcode" if self.protocol_stdio => vec!["--mode", "rpc", "--include-live-events"],
            "stepcode" => vec!["--mode", "json"],
            _ => unreachable!(),
        };
        let mut args: Vec<_> = flags.into_iter().map(str::to_owned).collect();
        if self.qwen_subscription {
            args.extend(["--bare".into(), "--auth-type".into(), "qwen-subscription".into()]);
        }
        if let Some(mode) = &self.approval_mode {
            let cli_mode = if mode == "step-auto" { "auto" } else { mode };
            args.extend(["--approval-mode".into(), cli_mode.into()]);
            if self.harness == "stepcode" {
                args.extend(["--non-interactive-approval".into(), "deny".into()]);
            }
        }
        if let Some(window) = self.context_window {
            args.extend(["-c".into(),format!("model_context_window={window}")]);
        }
        if let Some(effort) = &self.effort {
            if self.harness == "codex" {
                args.extend(["-c".into(), format!("model_reasoning_effort={}", quote(effort))]);
            } else {
                args.extend(["--thinking".into(), effort.clone()]);
            }
        }
        if let Some(protocol) = self.provider_protocol.as_deref() {
            match self.harness.as_str() {
                "codex" => {
                    args.extend(custom_codex_options());
                }
                "qwen" => {
                    let auth = match protocol { "gemini" => "gemini", "anthropic-messages" => "anthropic", _ => "openai" };
                    args.extend(["--auth-type".into(), auth.into()]);
                }
                "stepcode" => args.extend(["--provider".into(), "cognix".into()]),
                _ => {}
            }
        }
        if self.harness == "codex" {
            if let Some(mode) = &self.web_search {
                args.extend(["-c".into(), format!("web_search={}", quote(mode))]);
            }
            if self.ephemeral {
                args.extend(["--ephemeral".into(), "--sandbox".into(), "read-only".into()]);
            }
            for image in &self.images {
                args.extend(["--image".into(), image.clone()]);
            }
            // An option after --image delimits the variadic paths in exec.
            args.push("--skip-git-repo-check".into());
        }
        if let Some(model) = &self.model {
            args.extend(["--model".into(), model.clone()]);
        }
        if let Some(session) = &self.session {
            match self.harness.as_str() {
                "stepcode" => args.push("--session".into()),
                "gemini" | "qwen" => args.push("--resume".into()),
                _ => {}
            }
            args.push(session.clone());
        }
        if self.harness == "codex" {
            args.push("-".into());
        }
        args
    }
}

// Preserve the most recent stderr without letting verbose tools fill memory.
fn diagnostic(stream: impl Read) -> String {
    let mut last = Vec::new();
    let mut reader = BufReader::new(stream);
    while let Ok(chunk) = reader.fill_buf() {
        if chunk.is_empty() {
            break;
        }
        let size = chunk.len();
        last.extend_from_slice(chunk);
        if last.len() > 8192 {
            last.drain(..last.len() - 8192);
        }
        reader.consume(size);
    }
    String::from_utf8_lossy(&last).trim().to_owned()
}

const MAX_LINE: u64 = 8 * 1024 * 1024;

fn forward(stream: impl Read) -> Result<(), String> {
    let mut stream = BufReader::new(stream);
    let mut out = io::stdout().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = (&mut stream).take(MAX_LINE + 1).read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?;
        if size == 0 {
            return Ok(());
        }
        if size as u64 > MAX_LINE {
            return Err("CLI 单条事件超过 8 MiB 上限。".into());
        }
        let record = std::str::from_utf8(&line).map_err(|_| "CLI 未输出 UTF-8 文本。")?.trim();
        if !record.is_empty() {
            writeln!(out, r#"{{"type":"record","line":{}}}"#, quote(record))
                .and_then(|_| out.flush()).map_err(|e| e.to_string())?;
        }
    }
}

fn run(options: Options) -> Result<(), String> {
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;

    let program = if options.qwen_subscription {
        discovery::qwen_subscription_program()?
    } else {
        discovery::resolve(&options.harness)?
    };
    run_stream(program.command().args(options.cli_args()), &options.harness)
}

fn run_stream(command: &mut std::process::Command, label: &str) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::inherit()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("无法启动 {label}：{e}"))?;
    let stderr = child.stderr.take().unwrap();
    let diagnostics = thread::spawn(move || diagnostic(stderr));
    let result = forward(child.stdout.take().unwrap());
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    result?;
    let detail = diagnostics.join().unwrap_or_default();
    if !status.success() {
        return Err(if detail.is_empty() { format!("{label} 已退出 ({status})") } else { detail });
    }
    println!(r#"{{"type":"done"}}"#);
    Ok(())
}

fn run_managed_qwen(args: impl Iterator<Item = String>) -> Result<(), String> {
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;
    let args: Vec<_> = args.collect();
    let program = discovery::native_qwen(args.iter().any(|a| a == "--config-dir"))?;
    run_stream(program.command().args(args), "Qwen Code")
}

#[cfg(windows)]
fn run_qwen_preview(args: impl Iterator<Item = String>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;
    let root = env::var_os("COGNIX_HARNESS_DIR").map(std::path::PathBuf::from)
        .filter(|root| root.is_absolute()).ok_or("未找到随包 CLI 目录。")?;
    let mut command = std::process::Command::new(root.join("qwen-preview").join("qwen.exe"));
    command.args(args).creation_flags(0x08000000); // CREATE_NO_WINDOW
    run_stream(&mut command, "Qwen Code 1.0 Preview")
}

// Preserve the official protocol's stdout framing and bidirectional stdin.
// The Rust process still owns the CLI and its descendants for cancellation.
fn agent_protocol(harness: &str, args: impl Iterator<Item = String>) -> Result<(), String> {
    let mut args: Vec<_> = args.collect();
    // This native preset requires an interactive risk dialog. Never pass it
    // through run/headless or translate it to the lower-level auto flag.
    let full_access = harness == "stepcode" && args.get(..2).is_some_and(|pair| pair == ["--permission-preset", "full-access"]);
    if full_access { args.drain(..2); }
    for pair in args.chunks(2) {
        if pair.len() != 2 || !match pair[0].as_str() {
            "--model" | "--provider-protocol" => true,
            "--session" | "--reasoning-effort" => harness == "stepcode",
            "--approval-mode" => harness == "stepcode" && !full_access,
            _ => false,
        } { return Err("无效的智能体协议参数".into()); }
    }
    let mut options = Options::parse(["--harness".to_owned(), harness.to_owned()].into_iter().chain(args))?;
    options.protocol_stdio = true;
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;
    let mut cmd = discovery::resolve(harness)?.command();
    if full_access {
        cmd.env_remove("STEP_APPROVAL_MODE").env_remove("STEP_PERMISSION_MODE")
           .env("STEP_PERMISSION_PRESET", "full-access");
    }
    let status = cmd.args(options.cli_args())
        .stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map_err(|e| format!("无法启动 {harness}：{e}"))?;
    if status.success() { Ok(()) } else { Err(format!("{harness} 已退出 ({status})")) }
}

fn external_protocol(harness: &str, cli_args: &[&str], stdin: Stdio) -> Result<(), String> {
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;
    let mut command = if harness == "qwen" {
        discovery::qwen_subscription_program()?.command()
    } else {
        let home = env::var_os("COGNIX_PROVIDER_PROFILE").map(std::path::PathBuf::from);
        let mut cmd = discovery::turn_program(harness, home.clone())?.command();
        if let Some(home) = home {
            if harness == "antigravity" {
                let key = env::var_os("COGNIX_MODEL_API_KEY").ok_or("缺少 Antigravity API 凭据。")?;
                let url = env::var_os("COGNIX_PROVIDER_BASE_URL").ok_or("缺少 Antigravity API 地址。")?;
                if env::var("COGNIX_PROVIDER_PROTOCOL").as_deref() == Ok("openai-chat") {
                    cmd.env("AGY_LLM_GATEWAY_API_KEY", key).env("AGY_LLM_GATEWAY_URL", url);
                } else {
                    cmd.env("GEMINI_API_KEY", key).env("GOOGLE_GEMINI_BASE_URL", url);
                }
            } else {
                let file = env::var_os("COGNIX_PROVIDER_ZCODE_CONFIG").map(std::path::PathBuf::from)
                    .filter(|file| file.parent() == Some(home.as_path()) && file.is_file())
                    .ok_or("缺少本轮 ZCode 连接设置。")?;
                cmd.env("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE", file);
            }
        }
        cmd.env_remove("COGNIX_PROVIDER_PROFILE").env_remove("COGNIX_MODEL_API_KEY")
            .env_remove("COGNIX_PROVIDER_BASE_URL").env_remove("COGNIX_PROVIDER_PROTOCOL")
            .env_remove("COGNIX_PROVIDER_ZCODE_CONFIG");
        cmd
    };
    let status = command.args(cli_args)
        .stdin(stdin).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map_err(|e| format!("无法启动 {harness}：{e}"))?;
    if status.success() { Ok(()) } else { Err(format!("{harness} 已退出 ({status})")) }
}

fn deepseek_permissions(mode: &str) -> Result<(&'static str, &'static str), String> {
    match mode {
        "ask" => Ok(("workspace-write", "ask")),
        "deepseek-read-only" => Ok(("read-only", "ask")),
        "never" => Ok(("workspace-write", "ask")),
        "deepseek-full-access" => Ok(("danger-full-access", "never")),
        _ => Err("不支持的 DeepSeek 权限设置。".into()),
    }
}

fn managed_turn(id: &str, project_threads: bool) -> Result<(), String> {
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建可取消的 CLI 进程组：{e}"))?;
    let directory = env::var_os("COGNIX_PROVIDER_PROFILE").map(std::path::PathBuf::from);
    let mut cmd = discovery::turn_program(id, directory.clone())?.command();
    if let Some(home) = directory {
        let key = env::var_os("COGNIX_MODEL_API_KEY").ok_or("缺少 API Key。")?;
        let url = env::var_os("COGNIX_PROVIDER_BASE_URL").ok_or("缺少 API 地址。")?;
        if id == "claude" {
            cmd.env("ANTHROPIC_API_KEY",key).env("ANTHROPIC_BASE_URL",url);
            // Native built-ins only. Do not implicitly activate workspace hooks or MCP servers.
            if env::var("COGNIX_PROVIDER_CLAUDE_NATIVE_TOOLS").as_deref() == Ok("1") {
                cmd.args(["--safe-mode","--strict-mcp-config"]);
            } else {
                cmd.arg("--bare");
            }
            // Install role mappings after discovery has cleared inherited CLI settings.
            for (source, target) in [
                ("COGNIX_MODEL_NAME", "ANTHROPIC_MODEL"),
                ("COGNIX_PROVIDER_CLAUDE_HAIKU", "ANTHROPIC_DEFAULT_HAIKU_MODEL"),
                ("COGNIX_PROVIDER_CLAUDE_SONNET", "ANTHROPIC_DEFAULT_SONNET_MODEL"),
                ("COGNIX_PROVIDER_CLAUDE_OPUS", "ANTHROPIC_DEFAULT_OPUS_MODEL"),
                ("COGNIX_PROVIDER_CLAUDE_SUBAGENT", "CLAUDE_CODE_SUBAGENT_MODEL"),
            ] {
                if let Some(value) = env::var_os(source) { cmd.env(target, value); }
            }
        } else {
            let mode = env::var("COGNIX_MODEL_MODE").unwrap_or_else(|_| "ask".into());
            let (sandbox, approval) = deepseek_permissions(&mode)?;
            if env::var("COGNIX_PROVIDER_DSH_CUSTOM").as_deref() == Ok("1") {
                cmd.env("DSH_COGNIX_API_KEY",key).env("DSH_COGNIX_BASE_URL",url);
            } else {
                cmd.env("DEEPSEEK_API_KEY",key).env("DEEPSEEK_BASE_URL",url);
            }
            let patch = if env::var("COGNIX_PROVIDER_DSH_GUIDANCE").as_deref() == Ok("1") {
                "cognix-guidance.yml"
            } else {
                "cognix.yml"
            };
            cmd.env("DSH_PERMISSION_MODE",sandbox).env("DSH_COGNIX_APPROVAL",approval)
               .env("DSH_COGNIX_WORKSPACE",env::current_dir().map_err(|e| e.to_string())?)
               .args(["--profile","acp","--patch"]).arg(home.join(patch));
        }
    } else if id == "deepseek" { return Err("请先配置 DeepSeek API 连接。".into()); }
    if id == "claude" {
        // In-process SDK transport over this turn's existing stdio. The host
        // selects this fixed declaration, never an MCP command or user file.
        if project_threads {
            cmd.args(["--mcp-config",r#"{"mcpServers":{"cognix":{"type":"sdk","name":"cognix"}}}"#]);
        }
        if let Ok(level) = env::var("COGNIX_PROVIDER_CLAUDE_EFFORT") {
            if !matches!(level.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
                return Err("Claude Code 推理强度无效。".into());
            }
            cmd.args(["--effort", &level]);
        }
        cmd.args(["--print","--verbose","--input-format","stream-json","--output-format","stream-json","--include-partial-messages",
                  "--permission-prompts","host","--permission-prompt-tool","stdio","--setting-sources","user"]);
        if env::var("COGNIX_PROVIDER_CLAUDE_STEERING").as_deref() == Ok("1") {
            cmd.arg("--replay-user-messages");
        }
        if env::var("COGNIX_PROVIDER_CLAUDE_PREDICTIONS").as_deref() == Ok("1") {
            cmd.arg("--prompt-suggestions");
        }
        let mode = match env::var("COGNIX_MODEL_MODE").as_deref() {
            Ok("auto-edit") => "acceptEdits", Ok("plan") => "plan",
            Ok("claude-full-access") => "bypassPermissions", _ => "manual",
        };
        cmd.args(["--permission-mode",mode]);
        if let Ok(turn) = env::var("COGNIX_MODEL_FORK_AT") {
            if env::var_os("COGNIX_MODEL_SESSION").is_none() || turn.len() != 36 ||
                !turn.bytes().enumerate().all(|(i,c)| if matches!(i,8|13|18|23) {c == b'-'} else {c.is_ascii_hexdigit()}) {
                return Err("无效的 Claude 分支位置。".into());
            }
            cmd.args(["--fork-session","--resume-session-at",&turn]);
        }
        for (name,flag) in [("COGNIX_MODEL_NAME","--model"), ("COGNIX_MODEL_SESSION","--resume")] {
            if let Ok(value) = env::var(name) {
                if value.starts_with('-') || value.is_empty() {return Err("无效的 Claude 参数。".into());}
                cmd.arg(flag).arg(value);
            }
        }
    } else {
        // dsh's Windows snapshot resolves native modules against the startup
        // drive. ACP session/new and session/resume carry the actual workspace.
        #[cfg(windows)]
        cmd.current_dir(env::var_os("SystemRoot").ok_or("缺少 Windows 系统目录。")?);
    }
    let status=cmd.stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map_err(|e| format!("无法启动 {id}：{e}"))?;
    if status.success() { Ok(()) } else { Err(format!("{id} 已退出 ({status})")) }
}

fn main() -> ExitCode {
    let mut args = env::args().skip(1);
    let result = match args.next().as_deref() {
        Some("deepseek-acp") if args.next().is_none() => managed_turn("deepseek",false),
        Some("claude-stream") if args.next().is_none() => managed_turn("claude",false),
        Some("claude-thread-stream") if args.next().is_none() => managed_turn("claude",true),
        Some("probe") => { probe(&discovery::IDS); Ok(()) }
        // Never broaden an empty, unknown or unscoped group to a full scan.
        // Keep the same live version and approval checks as the full catalog.
        Some("probe-managed") if env::var_os("COGNIX_MANAGED_ONLY").is_some_and(|v| v == "1") =>
            managed_probe_ids(args).map(|ids| probe(&ids)),
        Some("maintenance-lock") => login::maintenance(args),
        Some("run-managed-qwen") => run_managed_qwen(args),
        Some("run") => Options::parse(args).and_then(run),
        #[cfg(windows)]
        Some("run-qwen-preview") => run_qwen_preview(args),
        Some(mode @ ("stepcode-rpc" | "gemini-acp" | "qwen-acp")) => return match agent_protocol(mode.split('-').next().unwrap(), args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        Some("qwen-subscription-serve") if args.next().is_none() => return match qwen_subscription_serve() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        Some(mode @ ("antigravity-acp" | "zcode-app-server")) => {
            let result = if mode == "antigravity-acp" {
                let options = args.collect::<Vec<_>>();
                if options.is_empty() {
                    external_protocol("antigravity", &["acp"], Stdio::inherit())
                } else if options == ["--skip-tool-approvals"] {
                    external_protocol("antigravity", &["--dangerously-skip-permissions", "acp"], Stdio::inherit())
                } else { Err("无效的 Antigravity 参数".into()) }
            } else if args.next().is_none() {
                external_protocol("zcode", &["app-server", "--stdio"], Stdio::inherit())
            } else { Err("无效的 ZCode 参数".into()) };
            return match result {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
            };
        },
        Some("extension-cli") => return match extension_cli(args) {
            Ok(code) => ExitCode::from(code),
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        Some("terminal-host") => return match terminal_host(args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        Some(command) if command.strip_suffix("-info").is_some_and(|id| discovery::IDS.contains(&id)) && args.next().is_none() => {
            println!("{}", probe_entry(command.trim_end_matches("-info"), false)); Ok(())
        }
        Some("verify-cli") => match (args.next(),args.next()) {
            (Some(id),None) => discovery::verify_cli(&id),
            _ => Err("Usage: verify-cli <harness>".into()),
        },
        Some(mode @ ("chatgpt-app-server" | "custom-app-server" | "codex-app-server")) if args.next().is_none() => return match codex_app_server(mode) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        Some("login") => return match login::open(args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
        },
        _ => Err("Usage: cognix-bridge probe | login --harness <id> | run --harness <id> [--model <model>] [--session <id>] [--image <absolute-path>]...".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            println!(r#"{{"type":"error","text":{}}}"#, quote(&error));
            ExitCode::FAILURE
        }
    }
}

fn qwen_subscription_serve() -> Result<(), String> {
    #[cfg(unix)]
    extern "C" {
        fn getpgrp() -> i32;
        fn kill(pid: i32, signal: i32) -> i32;
    }
    // Node spawns this command detached on POSIX. Never signal the invoking
    // shell's process group if somebody calls the bridge by hand.
    #[cfg(unix)]
    if unsafe { getpgrp() } != std::process::id() as i32 {
        return Err("Qwen 订阅服务需要独立的进程组。".into());
    }
    // Only the bridge receives the desktop's lifetime pipe. After EOF, the
    // Windows kill-on-close job or our private POSIX group reclaims the CLI.
    thread::spawn(|| {
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        #[cfg(unix)]
        unsafe { kill(0, 9); } // SIGKILL the verified private group, including this bridge.
        std::process::exit(0);
    });
    external_protocol("qwen", &["serve", "--hostname", "127.0.0.1", "--port", "0",
        "--require-auth", "--no-web", "--no-token-qr"], Stdio::null())
}

// Use the same installed executable as a chat, without npm's shell shim.
fn extension_cli(mut args: impl Iterator<Item = String>) -> Result<u8, String> {
    if args.next().as_deref() != Some("--harness") { return Err("缺少扩展所属的 CLI".into()); }
    let harness = args.next().ok_or("缺少扩展所属的 CLI")?;
    let command = args.next().ok_or("缺少扩展操作")?;
    let args: Vec<_> = args.collect();
    let supported = match harness.as_str() {
        "codex" => command == "mcp" && args.len() == 2 && args[0] == "logout" &&
            !args[1].is_empty() && args[1].len() <= 80 && !args[1].starts_with('-') &&
            args[1].bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'),
        "gemini" | "qwen" => matches!(command.as_str(), "mcp" | "extensions" | "skills"),
        "stepcode" => matches!(command.as_str(), "mcp" | "list" | "install" | "remove" | "update"),
        _ => false,
    };
    if !supported { return Err("不支持此 CLI 扩展操作".into()); }
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建扩展进程组：{e}"))?;
    let status = discovery::resolve(&harness)?.command().arg(command).args(args)
        .stdin(Stdio::null()).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map_err(|e| format!("无法启动 {harness}：{e}"))?;
    Ok(status.code().and_then(|n| u8::try_from(n).ok()).unwrap_or(1))
}

// The PTY host, shell and its descendants share a private Windows job. Killing
// the bridge closes the job even if a command detached its child from the PTY.
fn terminal_host(mut args: impl Iterator<Item = String>) -> Result<(), String> {
    let runtime = args.next().ok_or("缺少终端运行时")?;
    let host = args.next().ok_or("缺少终端宿主脚本")?;
    if !Path::new(&runtime).is_absolute() || !Path::new(&host).is_absolute() || args.next().is_some() {
        return Err("终端宿主路径无效".into());
    }
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建终端进程组：{e}"))?;
    let status = std::process::Command::new(runtime).arg(host).env("ELECTRON_RUN_AS_NODE", "1")
        .status().map_err(|e| format!("无法启动终端宿主：{e}"))?;
    if status.success() { Ok(()) } else { Err(format!("终端宿主已退出 ({status})")) }
}

fn custom_codex_options() -> Vec<String> {
    let url = env::var("COGNIX_PROVIDER_BASE_URL").unwrap_or_default();
    let mut settings = vec![
        "model_provider=\"cognix\"".to_owned(),
        "model_providers.cognix.name=\"CogniX\"".to_owned(),
        format!("model_providers.cognix.base_url={}", quote(&url)),
        "model_providers.cognix.env_key=\"COGNIX_MODEL_API_KEY\"".to_owned(),
        "model_providers.cognix.wire_api=\"responses\"".to_owned(),
        "model_providers.cognix.requires_openai_auth=false".to_owned(),
        "shell_environment_policy.exclude=[\"COGNIX_MODEL_API_KEY\"]".to_owned(),
    ];
    if env::var("COGNIX_PROVIDER_EXPLICIT_EFFORT").as_deref() == Ok("1") {
        settings.push("model_supports_reasoning_summaries=true".into());
    }
    settings.into_iter().flat_map(|setting| ["-c".to_owned(), setting]).collect()
}

fn codex_app_server(mode: &str) -> Result<(), String> {
    #[cfg(windows)]
    windows_job::bind_turn().map_err(|e| format!("无法创建 Codex 进程组：{e}"))?;
    let program = discovery::resolve("codex")?;
    let mut cmd = program.command();
    cmd.args(["app-server", "--listen", "stdio://"]);
    if mode == "custom-app-server" {
        cmd.args(custom_codex_options());
    } else if mode == "chatgpt-app-server" {
        // OAuth credentials are confined to the fixed official endpoint.
        for value in [
            "model_provider=\"openai_chatgpt_plan\"",
            "model_providers.openai_chatgpt_plan.name=\"ChatGPT plan\"",
            "model_providers.openai_chatgpt_plan.base_url=\"https://api.openai.com/v1\"",
            "model_providers.openai_chatgpt_plan.env_key=\"ACCESS_TOKEN\"",
            "model_providers.openai_chatgpt_plan.wire_api=\"responses\"",
            "model_providers.openai_chatgpt_plan.requires_openai_auth=false",
            "model_providers.openai_chatgpt_plan.supports_websockets=false",
            "shell_environment_policy.exclude=[\"ACCESS_TOKEN\"]",
        ] {
            cmd.args(["-c", value]);
        }
    }
    let status = cmd.stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit())
        .status().map_err(|e| format!("无法启动 Codex app-server：{e}"))?;
    if !status.success() { return Err(format!("Codex app-server 已退出 ({status})")); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_allows_cold_version_probes_without_trusting_external_tools() {
        for id in ["codex", "stepcode", "qwen"] {
            assert_eq!(version_probe_policy(id, true, "随应用安装"), (true, 16));
            for source in ["系统 PATH", "本机 npm"] {
                assert_eq!(version_probe_policy(id, true, source), (false, 16));
            }
        }
        for id in ["claude", "deepseek", "gemini", "antigravity", "zcode"] {
            assert_eq!(version_probe_policy(id, true, "系统 PATH"), (false, 4));
        }
        for id in discovery::IDS {
            assert_eq!(version_probe_policy(id, false, "随应用安装"), (false, 4));
        }
    }

    #[test]
    fn project_probe_checks_only_the_participants_once() {
        let ids = |names: &[&str]| managed_probe_ids(names.iter().map(|name| name.to_string()));
        assert_eq!(ids(&["qwen", "codex", "qwen"]).unwrap(), ["qwen", "codex"]);
        assert_eq!(ids(&discovery::IDS).unwrap(), discovery::IDS);
        assert!(ids(&[]).is_err());
        assert!(ids(&["claude", "external-agent"]).is_err());
    }

    #[test]
    fn deepseek_keeps_sandbox_and_approval_separate() {
        for (mode, sandbox, approval) in [
            ("ask", "workspace-write", "ask"),
            ("deepseek-read-only", "read-only", "ask"),
            ("never", "workspace-write", "ask"),
            ("deepseek-full-access", "danger-full-access", "never"),
        ] {
            assert_eq!(deepseek_permissions(mode).unwrap(), (sandbox, approval));
        }
        assert!(deepseek_permissions("codex-full-access").is_err());
    }

    #[test]
    fn codex_resume_uses_exact_session_and_stdin() {
        let args = ["--harness", "codex", "--session", "abc-123", "--model", "model-id"];
        let options = Options::parse(args.into_iter().map(str::to_owned)).unwrap();
        assert_eq!(options.cli_args(), ["exec", "resume", "--json", "--skip-git-repo-check", "--model", "model-id", "abc-123", "-"]);
    }

    #[test]
    fn qwen_subscription_pins_auth_and_model_on_new_and_resumed_sessions() {
        let mut args = vec!["--harness", "qwen", "--account", "qwen-subscription", "--model", "qwen4"];
        let expected = ["--output-format", "stream-json", "--bare", "--auth-type", "qwen-subscription", "--model", "qwen4"];
        assert_eq!(Options::parse(args.iter().copied().map(str::to_owned)).unwrap().cli_args(), expected);
        args.extend(["--session", "saved-123"]);
        assert_eq!(Options::parse(args.into_iter().map(str::to_owned)).unwrap().cli_args(), [expected.as_slice(), &["--resume", "saved-123"]].concat());
        for args in [
            vec!["--harness", "qwen"],
            vec!["--harness", "codex", "--model", "qwen4"],
            vec!["--harness", "qwen", "--model", "qwen4", "--provider-protocol", "openai-chat"],
            vec!["--harness", "qwen", "--model", "qwen4", "--ephemeral"],
        ] {
            assert!(Options::parse(args.into_iter().chain(["--account", "qwen-subscription"]).map(str::to_owned)).is_err());
        }
    }

    #[test]
    fn rejects_session_paths_and_option_injection() {
        for (flag, value) in [("--session", "../x"), ("--model", "--help"), ("--session", "a/b"), ("--model", "a|b")] {
            let args = ["--harness", "qwen", flag, value];
            assert!(Options::parse(args.into_iter().map(str::to_owned)).is_err());
        }
    }

    #[test]
    fn record_can_carry_quoted_utf8_and_control_characters() {
        assert_eq!(quote("中文\t\"a\"\u{0001}"), r#""中文\t\"a\"\u0001""#);
    }
}
