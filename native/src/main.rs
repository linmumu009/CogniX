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

fn probe() {
    let items: Vec<_> = discovery::IDS.iter().map(|id| {
        let status = discovery::readiness(id);
        let available = status.is_ok();
        let detail = status.map(str::to_owned).unwrap_or_else(|e| e);
        format!(r#"{{"id":"{id}","available":{available},"detail":{}}}"#, quote(&detail))
    }).collect();
    println!(r#"{{"harnesses":[{}]}}"#, items.join(","));
}

#[derive(Default)]
struct Options {
    harness: String,
    model: Option<String>,
    session: Option<String>,
    images: Vec<String>,
}

impl Options {
    fn parse(mut args: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut options = Self::default();
        while let Some(flag) = args.next() {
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
                "--model" if value.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@+-".contains(c)) => {
                    options.model = Some(value);
                }
                "--session" if value.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c)) => {
                    options.session = Some(value);
                }
                _ => return Err(format!("不支持的选项或参数 {flag}")),
            }
        }
        if !discovery::IDS.contains(&options.harness.as_str()) {
            return Err("请选择支持的 CLI".into());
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
            "gemini" | "qwen" => vec!["--output-format", "stream-json"],
            "stepcode" => vec!["--mode", "json"],
            _ => unreachable!(),
        };
        let mut args: Vec<_> = flags.into_iter().map(str::to_owned).collect();
        if self.harness == "codex" {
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

    let program = discovery::resolve(&options.harness)?;
    let mut child = program.command().args(options.cli_args())
        .stdin(Stdio::inherit()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("无法启动 {}：{e}", options.harness))?;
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
        return Err(if detail.is_empty() { format!("{} 已退出 ({status})", options.harness) } else { detail });
    }
    println!(r#"{{"type":"done"}}"#);
    Ok(())
}

fn main() -> ExitCode {
    let mut args = env::args().skip(1);
    let result = match args.next().as_deref() {
        Some("probe") => { probe(); Ok(()) }
        Some("run") => Options::parse(args).and_then(run),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_resume_uses_exact_session_and_stdin() {
        let args = ["--harness", "codex", "--session", "abc-123", "--model", "model-id"];
        let options = Options::parse(args.into_iter().map(str::to_owned)).unwrap();
        assert_eq!(options.cli_args(), ["exec", "resume", "--json", "--skip-git-repo-check", "--model", "model-id", "abc-123", "-"]);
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
