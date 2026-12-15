use crate::discovery;
use std::io::{self, Write};
use std::process::Command;
#[cfg(not(windows))]
use std::process::Stdio;

fn parse_harness(mut args: impl Iterator<Item = String>) -> Result<String, String> {
    let flag = args.next();
    let id = args.next();
    match (flag.as_deref(), id, args.next()) {
        (Some("--harness"), Some(id), None) if discovery::IDS.contains(&id.as_str()) => Ok(id),
        _ => Err("Usage: cognix-bridge login --harness <codex|gemini|qwen|stepcode|antigravity|zcode|claude>".into()),
    }
}

#[cfg(windows)]
fn attach_terminal(cmd: &mut Command) -> io::Result<()> {
    use std::fs::OpenOptions;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleCP() -> u32;
        fn AllocConsole() -> i32;
    }
    // SAFETY: neither Win32 call takes pointers. Detached Electron launches
    // have no console, while command-line launches can reuse their terminal.
    unsafe {
        if GetConsoleCP() == 0 && AllocConsole() == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let input = OpenOptions::new().read(true).write(true).open("CONIN$")?;
    let output = OpenOptions::new().read(true).write(true).open("CONOUT$")?;
    cmd.stdin(input).stdout(output.try_clone()?).stderr(output);
    Ok(())
}

#[cfg(not(windows))]
fn attach_terminal(cmd: &mut Command) -> io::Result<()> {
    cmd.stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    Ok(())
}

// AllocConsole may replace standard handles. Preserve the desktop IPC channel
// before opening the interactive console, then acknowledge the actual spawn.
#[cfg(windows)]
fn ready_channel() -> io::Result<impl Write> {
    use std::{fs::File, os::windows::io::AsHandle};
    Ok(File::from(io::stdout().as_handle().try_clone_to_owned()?))
}

#[cfg(not(windows))]
fn ready_channel() -> io::Result<impl Write> {
    Ok(io::stdout())
}

#[cfg(windows)]
fn runtime_lease(id: &str, exclusive: bool) -> Result<Option<std::fs::File>, String> {
    use std::{env, fs, os::windows::fs::OpenOptionsExt, path::PathBuf};
    let Some(root) = env::var_os("COGNIX_USER_HARNESS_DIR").map(PathBuf::from) else { return Ok(None) };
    if root.as_os_str().is_empty() { return Ok(None); }
    if !root.is_absolute() { return Err("CLI 安装目录必须使用绝对路径。".into()); }
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    // Multiple login windows share this handle; the provisioner opens the
    // very same file with FileShare.None before it touches a runtime.
    fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .share_mode(if exclusive { 0 } else { 0x1 | 0x2 }) // FILE_SHARE_READ | FILE_SHARE_WRITE
        .open(root.join(format!(".install-{id}.lock")))
        .map(Some).map_err(|e| match e.raw_os_error() {
            Some(32 | 33) => "该 CLI 正在维护，请稍后再打开官方登录。".into(),
            _ => format!("无法锁定 CLI 安装目录：{e}"),
        })
}

#[cfg(unix)]
fn runtime_lease(id: &str, exclusive: bool) -> Result<std::fs::File, String> {
    use std::{env, fs, path::PathBuf};
    let root = env::var_os("COGNIX_USER_HARNESS_DIR").map(PathBuf::from)
        .filter(|root| root.is_absolute()).ok_or("CLI 安装目录必须使用绝对路径。")?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let file = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(root.join(format!(".install-{id}.lock"))).map_err(|e| e.to_string())?;
    if exclusive { file.try_lock() } else { file.try_lock_shared() }
        .map_err(|_| "此 CLI 正在登录或维护，请稍后再试。".to_owned())?;
    Ok(file)
}

// A login in Terminal can outlive Electron. Keep the exclusive lock only
// while the main process owns the pipe, including during a directory swap.
pub fn maintenance(args: impl Iterator<Item = String>) -> Result<(), String> {
    let argv: Vec<_> = args.collect();
    let ids = if argv == ["--all"] {
        discovery::IDS.iter().map(|id| id.to_string()).collect()
    } else { vec![parse_harness(argv.into_iter())?] };
    let mut leases = Vec::new();
    for id in ids {
        let lease = runtime_lease(&id, true)?;
        #[cfg(windows)]
        if lease.is_none() { return Err("缺少 CLI 安装目录。".into()); }
        leases.push(lease);
    }
    println!("ready");
    io::stdout().flush().map_err(|e| e.to_string())?;
    io::copy(&mut io::stdin().lock(), &mut io::sink()).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn protect_child(lease: &std::fs::File, child: &std::process::Child) -> io::Result<()> {
    use std::{ffi::c_void, os::windows::io::AsRawHandle, ptr};
    type Handle = *mut c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> Handle;
        fn DuplicateHandle(source: Handle, file: Handle, target: Handle, copy: *mut Handle,
                           access: u32, inherit: i32, options: u32) -> i32;
    }
    // The official foreground process also owns the lease if its supervisor
    // exits unexpectedly. The handle is non-inheritable, so browsers opened for
    // OAuth can outlive the login without keeping the install directory busy.
    let mut copy = ptr::null_mut();
    // SAFETY: both owned handles remain alive for the call. Windows closes
    // the remote handle when the target exits, even if it was force-terminated.
    let ok = unsafe { DuplicateHandle(GetCurrentProcess(), lease.as_raw_handle(),
        child.as_raw_handle(), &mut copy, 0, 0, 0x2 /* DUPLICATE_SAME_ACCESS */) };
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

pub fn open(args: impl Iterator<Item = String>) -> Result<(), String> {
    let id = parse_harness(args)?;
    #[cfg(windows)]
    let lease = runtime_lease(&id, false)?;
    #[cfg(unix)]
    let _lease = runtime_lease(&id, false)?;
    let program = discovery::resolve(&id)?;
    if id == "deepseek" { return Err("请在模型设置中添加 DeepSeek API 连接。".into()); }
    let mut cmd = program.interactive_command();
    if id == "claude" { cmd.args(["auth","login"]); }
    if matches!(id.as_str(), "codex" | "stepcode" | "antigravity" | "zcode") {
        cmd.arg("login");
    }
    let mut ready = ready_channel().map_err(|e| e.to_string())?;
    attach_terminal(&mut cmd).map_err(|e| format!("无法打开登录终端：{e}"))?;
    let mut child = cmd.spawn().map_err(|e| format!("无法启动 {id}：{e}"))?;
    #[cfg(windows)]
    if let Some(file) = &lease {
        if let Err(error) = protect_child(file, &child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("无法保护官方登录进程：{error}"));
        }
    }
    writeln!(ready, "ready").and_then(|_| ready.flush()).map_err(|e| e.to_string())?;
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("{id} 退出 ({status})"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_accepts_only_a_known_harness_pair() {
        for args in [vec!["--harness", "other"], vec!["--harness", "qwen", "--other"], vec!["codex"]] {
            assert!(parse_harness(args.into_iter().map(str::to_owned)).is_err());
        }
        assert_eq!(parse_harness(["--harness", "codex"].into_iter().map(str::to_owned)).unwrap(), "codex");
    }
}
