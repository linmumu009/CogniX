use std::{
    env,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const IDS: [&str; 8] = ["codex", "gemini", "stepcode", "qwen", "antigravity", "zcode", "deepseek", "claude"];
fn private_runtime(id: &str) -> bool { matches!(id, "antigravity" | "zcode" | "deepseek" | "claude") }

struct PrivateProfile {
    id: String,
    home: PathBuf,
    provider: Option<PathBuf>,
}

pub struct Program {
    bin: PathBuf,
    prefix: Vec<String>,
    pub source: &'static str,
    pub manifest: Option<PathBuf>,
    profile: Option<PrivateProfile>,
}

impl Program {
    fn native(bin: PathBuf, source: &'static str) -> Self {
        Self { bin, prefix: Vec::new(), source, manifest: None, profile: None }
    }

    pub fn interactive_command(&self) -> Command {
        let mut cmd = Command::new(&self.bin);
        cmd.args(&self.prefix);
        if let Some(profile) = &self.profile {
            for (name, _) in env::vars_os() {
                let upper = name.to_string_lossy().to_ascii_uppercase();
                if matches!(profile.id.as_str(), "deepseek" | "claude") &&
                    (["DSH_", "DEEPSEEK_", "CLAUDE_", "ANTHROPIC_", "COGNIX_PROVIDER_", "COGNIX_MODEL_",
                      "OPENAI_", "AWS_", "AZURE_", "BUN_"].iter().any(|p| upper.starts_with(p)) ||
                     matches!(upper.as_str(), "CLAUDECODE" | "DISABLE_AUTOUPDATER")) {
                    cmd.env_remove(&name);
                }
                if ["ZCODE_", "AGY_", "ANTIGRAVITY_", "GEMINI_", "GOOGLE_"].iter().any(|prefix| upper.starts_with(prefix)) ||
                    matches!(upper.as_str(), "HOMEDRIVE" | "HOMEPATH" | "GEMINI_HOME" | "NODE_OPTIONS" | "NODE_PATH") {
                    cmd.env_remove(name);
                }
            }
            for key in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"] {
                cmd.env(key, &profile.home);
            }
            if profile.id == "claude" {
                cmd.env("CLAUDE_CONFIG_DIR", &profile.home).env("DISABLE_AUTOUPDATER","1")
                    .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC","1");
            } else if profile.id == "deepseek" {
                cmd.env("DSH_HOME", &profile.home).env("DSH_TELEMETRY_MODE","DISABLED");
            } else if profile.id == "antigravity" {
                cmd.env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1").env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
            } else if profile.id == "qwen-native" {
                cmd.env("QWEN_HOME", &profile.home).env_remove("QWEN_CONFIG_DIR");
            } else if let Some(provider) = &profile.provider {
                cmd.env("ZCODE_DATA_BASE_DIR", &profile.home).env("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE", provider);
            }
        }
        cmd
    }

    pub fn command(&self) -> Command {
        let mut cmd = self.interactive_command();
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd
    }
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

fn filename(name: &str) -> String {
    format!("{name}{}", env::consts::EXE_SUFFIX)
}

fn library_root(variable: &str) -> Option<PathBuf> {
    env::var_os(variable).map(PathBuf::from).filter(|root| root.is_absolute())
}

fn library_entry(
    root: &Path,
    id: &str,
    entry_name: &str,
    packaged_node: Option<&Path>,
    source: &'static str,
) -> Option<Program> {
    let entry = root.join(entry_name);
    if entry.join(".cognix-pending").is_file() {
        // The staged package moved into place, but its live startup check did
        // not commit. Continue using the last verified selection.
        return None;
    }
    let mut native = entry.join(filename(id));
    if id == "codex" && !is_executable(&native) {
        native = entry.join("package/vendor/x86_64-pc-windows-msvc/bin/codex.exe");
        if !is_executable(&native) {
            native = entry.join("package/vendor/x86_64-pc-windows-msvc/codex/codex.exe");
        }
    }
    let metadata = entry.join("distribution.json");
    let manifest = metadata.is_file().then_some(metadata);
    if id == "zcode" {
        let script = entry.join("resources/glm/zcode.cjs");
        let provider = entry.join("resources/config/provider/zcode-builtin.json");
        let node = root.join(filename("node"));
        let bin = std::iter::once(node.as_path()).chain(packaged_node).find(|file| is_executable(file))?;
        return (script.is_file() && provider.is_file() && manifest.is_some()).then(|| Program {
            bin:bin.to_owned(), prefix:vec![script.to_string_lossy().into_owned()], source, manifest, profile:None,
        });
    }
    if private_runtime(id) && manifest.is_none() { return None; }
    if id == "deepseek" {
        let platform = if cfg!(windows) { "win-x64" } else if cfg!(target_arch="aarch64") { "macos-arm64" } else { "macos-x64" };
        native = entry.join("deepseek_harness_runtime/runtime")
            .join(filename(&format!("deepseek-harness-sdk-runtime-{platform}")));
    }
    if is_executable(&native) {
        return Some(Program {bin:native, prefix:Vec::new(), source, manifest, profile:None});
    }
    if id == "stepcode" || private_runtime(id) {
        return None;
    }
    // Per-ID installs publish the whole directory atomically. Distribution
    // bundles can also share one launchers/ directory and one Node executable.
    let launcher = std::iter::once(entry.join("launch.cjs")).chain(
        (id == entry_name).then(|| root.join("launchers").join(format!("{id}.cjs")))
    ).find(|path| path.is_file())?;
    let node = root.join(filename("node"));
    let node = std::iter::once(node.as_path()).chain(packaged_node)
        .find(|path| is_executable(path))?;
    Some(Program {
        bin: node.to_owned(),
        prefix: vec![launcher.to_string_lossy().into_owned()],
        source,
        manifest, profile:None,
    })
}

fn managed_program(id: &str) -> Option<Program> {
    let packaged = library_root("COGNIX_HARNESS_DIR");
    if let Some(user) = library_root("COGNIX_USER_HARNESS_DIR") {
        let shared_node = packaged.as_ref().map(|root| root.join(filename("node")));
        if let Some(program) = library_entry(&user, id, id, shared_node.as_deref(), "已安装到 CogniX") {
            return Some(program);
        }
        if let Some(program) = library_entry(&user, id, &format!(".repair-{id}"), shared_node.as_deref(), "重装前的受管版本") {
            return Some(program);
        }
        // A power loss during directory replacement can leave only the previous
        // slot. Use its working runtime immediately, before the next install.
        if let Some(program) = library_entry(&user, id, &format!(".previous-{id}"), shared_node.as_deref(), "上一个受管版本") {
            return Some(program);
        }
    }
    // These profiles are opt-in. Ignore stale binaries next to the application
    // as well as system installs, while still allowing a managed recovery slot.
    if private_runtime(id) || on_demand() { return None; }
    library_entry(packaged.as_deref()?, id, id, None, "随应用安装")
}

fn on_demand() -> bool {
    env::var_os("COGNIX_MANAGED_ONLY").is_some_and(|flag| flag == "1") ||
        library_root("COGNIX_HARNESS_DIR").is_some_and(|dir| dir.join(".on-demand").is_file())
}

// npm's .cmd shims use cmd.exe for argument expansion. Instead, start Node
// directly and import the bin entry declared in the installed official package.
#[cfg(windows)]
const NPM_LAUNCH: &str = r#"
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const [directory, id, ...args] = process.argv.slice(1);
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
const binary = path.resolve(directory, typeof manifest.bin === 'string' ? manifest.bin : manifest.bin[id]);
process.argv = [process.execPath, binary, ...args];
import(pathToFileURL(binary).href).catch(error => { console.error(error.message); process.exitCode = 1; });
"#;

#[cfg(windows)]
fn npm_shim(name: &str, dir: &PathBuf, paths: &[PathBuf]) -> Option<Program> {
    if !dir.join(format!("{name}.cmd")).is_file() {
        return None;
    }
    let package = match name {
        "codex" => "@openai/codex",
        "gemini" => "@google/gemini-cli",
        "qwen" => "@qwen-code/qwen-code",
        _ => return None,
    };
    let package_dir = dir.join("node_modules").join(package);
    if !package_dir.join("package.json").is_file() {
        return None;
    }
    let bin = std::iter::once(dir).chain(paths.iter())
        .map(|dir| dir.join("node.exe"))
        .find(|node| is_executable(node))?;
    Some(Program {
        bin,
        prefix: vec![
            "-e".into(), NPM_LAUNCH.into(), "--".into(),
            package_dir.to_string_lossy().into_owned(), name.into(),
        ],
        source: "本机 npm",
        manifest: Some(package_dir.join("package.json")),
        profile: None,
    })
}

fn isolate_program(id: &str, mut program: Program) -> Result<Program, String> {
    let root = library_root("COGNIX_USER_HARNESS_DIR").ok_or("未配置 CogniX 的独立 CLI 数据目录。")?;
    let home = library_root("COGNIX_HARNESS_PROFILE_DIR")
        .unwrap_or_else(|| root.join(".profiles")).join(id);
    fs::create_dir_all(&home).map_err(|e| format!("无法创建 CogniX CLI 数据目录：{e}"))?;
    let provider = if id == "zcode" {
        program.manifest.as_deref().and_then(Path::parent)
            .map(|directory| directory.join("resources/config/provider/zcode-builtin.json"))
    } else { None };
    program.profile = Some(PrivateProfile {id:id.into(), home, provider});
    Ok(program)
}

fn native_qwen_entry(program: &Program) -> bool {
    program.bin.parent().is_some_and(|dir| dir.join(".cognix-native-qwen").is_file())
}

// Provider homes are selected by the desktop, never read from CLI discovery or login.
pub fn turn_program(id: &str, directory: Option<PathBuf>) -> Result<Program, String> {
    let mut program = resolve(id)?;
    if let Some(directory) = directory {
        if !directory.is_absolute() || !directory.is_dir() { return Err("无效的模型连接目录。".into()); }
        program.profile.as_mut().ok_or("需要独立的 CLI 档案。")?.home = directory;
    }
    Ok(program)
}

pub fn native_qwen(custom_config: bool) -> Result<Program, String> {
    let program = managed_program("qwen").ok_or("未安装 CogniX 管理的 Qwen Code。")?;
    if !native_qwen_entry(&program) { return Err("请重新检测 Qwen Code 版本。".into()); }
    if custom_config { Ok(program) } else { isolate_program("qwen-native", program) }
}

pub fn resolve(id: &str) -> Result<Program, String> {
    let name = match id {
        "stepcode" => "step",
        "antigravity" => "agy",
        "codex" | "qwen" | "gemini" | "zcode" | "claude" | "deepseek" => id,
        _ => return Err("未知的 CLI".into()),
    };
    if let Some(program) = managed_program(id) {
        if id == "qwen" && native_qwen_entry(&program) {
            return isolate_program("qwen-native", program);
        }
        return if private_runtime(id) { isolate_program(id, program) } else { Ok(program) };
    }
    if private_runtime(id) || on_demand() { return Err("尚未安装 CogniX 专用 CLI。请在智能体管理中下载安装。".into()); }
    let paths: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|path| path.is_absolute()).collect();
    for dir in &paths {
        let bin = dir.join(filename(name));
        if is_executable(&bin) {
            return Ok(Program::native(bin, "系统 PATH"));
        }
        #[cfg(windows)]
        if let Some(program) = npm_shim(name, dir, &paths) {
            return Ok(program);
        }
    }
    Err(format!("未找到 {name}，请安装 CLI 并重启 CogniX，或使用包含该 CLI 的发行包。"))
}

fn check_output(program: &Program, option: &str, timeout: Duration, stderr: bool) -> Result<String, String> {
    let mut command = program.command();
    command.arg(option).stdin(Stdio::null());
    if stderr { command.stderr(Stdio::piped()).stdout(Stdio::null()); }
    else { command.stdout(Stdio::piped()).stderr(Stdio::null()); }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let output: Box<dyn Read + Send> = if stderr { Box::new(child.stderr.take().unwrap()) }
        else { Box::new(child.stdout.take().unwrap()) };
    let (send, receive) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = output.take(1024 * 1024).read_to_end(&mut bytes).map(|_| bytes);
        let _ = send.send(result);
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(status)) => return Err(format!("CLI 启动失败 ({status})")),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("CLI 检测超时，请在终端检查 {option}。"));
            }
        }
    }
    let bytes = receive.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| "无法在限定时间内读取 CLI 输出")?.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn version_output(program: &Program, seconds: u64) -> Option<String> {
    let output = check_output(program, "--version", Duration::from_secs(seconds), false).ok()?;
    let version = output.lines().map(str::trim).find(|line| {
        let Some(word) = line.split_whitespace().last() else { return false };
        let value = word.strip_prefix('v').unwrap_or(word);
        line.len() <= 128 && value.as_bytes().first().is_some_and(u8::is_ascii_digit) &&
            value.bytes().all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c)) &&
            value.split('.').count() >= 3
    })?.split_whitespace().last()?.trim_start_matches('v');
    Some(version.to_owned())
}

// The account route depends on the verified --bare and subscription daemon
// contracts. Honor the installed choice and never fall back to the system CLI.
pub fn qwen_subscription_program() -> Result<Program, String> {
    let program = managed_program("qwen")
        .ok_or("千问订阅需要随包或通过 CogniX 安装的官方 Qwen Code 0.28.6。")?;
    if version_output(&program, 16).as_deref() != Some("0.28.6") {
        return Err("当前受管 Qwen Code 未通过 0.28.6 版本验证，无法使用千问订阅连接。".into());
    }
    Ok(program)
}

pub fn verify_cli(id: &str) -> Result<(), String> {
    #[cfg(windows)]
    crate::windows_job::bind_turn().map_err(|e| e.to_string())?;
    let program = resolve(id)?;
    readiness(id,&program)?;
    let version = version_output(&program, 4).ok_or("无法从实际 CLI 获取版本")?;
    let location = program.manifest.as_ref().unwrap_or(&program.bin);
    let origin = match program.source {
        "随应用安装" => "bundle",
        "本机 npm" => "npm",
        "系统 PATH" => "path",
        _ => "managed",
    };
    let location = fs::canonicalize(location).map_err(|e| e.to_string())?;
    println!(r#"{{"kind":"{origin}","version":{},"location":{}}}"#,
        crate::quote(&version),crate::quote(&location.to_string_lossy()));
    Ok(())
}

// Reuse the installed CLI help already needed for readiness. A missing flag
// takes precedence over the release catalog, even for a familiar version.
fn native_approval(id: &str, help: &str) -> Option<bool> {
    let flag = |name: &str| help.split_whitespace().any(|word| word == name);
    match id {
        "claude" => Some(flag("--permission-mode") && help.contains("\"bypassPermissions\"")),
        "antigravity" => Some(flag("--dangerously-skip-permissions")),
        "gemini" => Some(flag("--acp") && flag("--approval-mode") && help.contains("\"yolo\"")),
        _ => None,
    }
}

pub fn readiness(id: &str, program: &Program) -> Result<Option<bool>, String> {
    let (commands, message): (&[&str], _) = match id {
        "gemini" => (&["stream-json", "--resume"], "已安装的 Gemini CLI 不支持流式输出或恢复会话，请升级后刷新。"),
        "antigravity" => (&["acp"], "请指定支持 ACP 的官方 Antigravity CLI（agy）。"),
        "claude" => (&["stream-json", "--resume", "--permission-prompts"], "当前 Claude Code 不支持交互批准或续聊。"),
        "deepseek" => (&["--profile", "--patch"], "当前 DeepSeek Harness 不支持独立配置。"),
        "zcode" => (&["app-server"], "请指定支持 app-server 的官方 ZCode Agent CLI。"),
        _ => return Ok(None),
    };
    let help = check_output(program, "--help", Duration::from_secs(16), id == "antigravity")?;
    if commands.iter().all(|command| help.contains(command)) { Ok(native_approval(id, &help)) }
    else { Err(message.into()) }
}

#[test]
fn high_approval_flags_are_specific_to_the_active_cli() {
    assert_eq!(native_approval("claude", "--permission-mode \"bypassPermissions\""), Some(true));
    assert_eq!(native_approval("claude", "--permission-mode \"acceptEdits\""), Some(false));
    assert_eq!(native_approval("antigravity", "--dangerously-skip-permissions"), Some(true));
    assert_eq!(native_approval("antigravity", "--allow-dangerously-skip-permissions"), Some(false));
    assert_eq!(native_approval("gemini", "--acp --approval-mode \"yolo\""), Some(true));
    assert_eq!(native_approval("gemini", "--approval-mode \"yolo\""), Some(false));
    assert_eq!(native_approval("zcode", "--approval-mode \"yolo\""), None);
}
