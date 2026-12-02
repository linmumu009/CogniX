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
        _ => Err("Usage: cognix-bridge login --harness <codex|gemini|qwen|stepcode>".into()),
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

pub fn open(args: impl Iterator<Item = String>) -> Result<(), String> {
    let id = parse_harness(args)?;
    let program = discovery::resolve(&id)?;
    let mut cmd = program.interactive_command();
    if id == "codex" {
        cmd.arg("login");
    }
    let mut ready = ready_channel().map_err(|e| e.to_string())?;
    attach_terminal(&mut cmd).map_err(|e| format!("无法打开登录终端：{e}"))?;
    let mut child = cmd.spawn().map_err(|e| format!("无法启动 {id}：{e}"))?;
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
