use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Component, Path};
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Mutex, RwLock, Semaphore};
use tokio_tungstenite::accept_hdr_async_with_config;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{header, HeaderValue, StatusCode};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

mod auth;
mod host;

const MAX_WS_CONNECTIONS: usize = 16;
const MAX_PTY_SESSIONS: usize = 32;
const WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_WS_MESSAGE_BYTES: usize = 256 * 1024;
const MAX_PTY_WRITE_BYTES: usize = 64 * 1024;
const CLIENT_CHANNEL_CAPACITY: usize = 256;
const MIN_PTY_COLS: u64 = 2;
const MAX_PTY_COLS: u64 = 1000;
const MIN_PTY_ROWS: u64 = 1;
const MAX_PTY_ROWS: u64 = 1000;

// ─── CLI Args ───────────────────────────────────────────────────────────────

/// Without a subcommand: the WebSocket PTY terminal (JSON-RPC over
/// ws://127.0.0.1:<port>). `host-observe`: the macOS host observer.
#[derive(Parser, Debug)]
#[command(name = "egdesk-helper")]
struct Args {
    /// Port to bind (0 = OS assigns free port)
    #[arg(long, default_value = "0")]
    port: u16,

    /// Auth token for WebSocket connections. Prefer EGDESK_HELPER_TOKEN: a
    /// command-line value is visible to other local users in `ps`. With
    /// neither, a random token is generated and reported on the ready line.
    #[arg(long, default_value = "")]
    token: String,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// macOS host observer: front app, running apps, windows, permission
    /// preview, Codex computer-use service. Observation only, no OS input.
    HostObserve(host::HostObserveArgs),
}

// ─── JSON-RPC Types ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    jsonrpc: String,
    id: Option<serde_json::Value>,
    method: String,
    #[serde(default)]
    params: serde_json::Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: String,
    id: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i32,
    message: String,
}

#[derive(Debug, Serialize)]
struct JsonRpcNotification {
    jsonrpc: String,
    method: String,
    params: serde_json::Value,
}

// ─── PTY Session ────────────────────────────────────────────────────────────

struct PtySession {
    writer: Arc<std::sync::Mutex<Box<dyn Write + Send>>>,
    master: Box<dyn portable_pty::MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

type Sessions = Arc<RwLock<HashMap<String, Arc<Mutex<PtySession>>>>>;
type ClientTx = mpsc::Sender<String>;

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'@' || b == b'/') {
        return false;
    }
    let (name, port) = if let Some(rest) = trimmed.strip_prefix("[::1]") {
        ("[::1]", rest)
    } else if let Some((h, p)) = trimmed.split_once(':') {
        (h, p)
    } else {
        (trimmed, "")
    };
    let port_ok = if let Some(p) = port.strip_prefix(':') {
        p.parse::<u16>().is_ok_and(|n| n > 0)
    } else if port.is_empty() {
        true
    } else {
        port.parse::<u16>().is_ok_and(|n| n > 0)
    };
    if !port_ok {
        return false;
    }
    name.eq_ignore_ascii_case("localhost") || name == "127.0.0.1" || name == "[::1]"
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace()) {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        return is_loopback_host(rest);
    }
    for prefix in ["chrome://", "resource://", "moz-extension://"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return !rest.is_empty() && !rest.contains('/') && !rest.contains('@') && !rest.contains("..");
        }
    }
    false
}

fn reject_handshake(status: StatusCode, message: &str) -> ErrorResponse {
    let mut refusal = ErrorResponse::new(Some(message.to_string()));
    *refusal.status_mut() = status;
    refusal
}

/// Validates Host / Origin (anti-DNS-rebinding & anti-CSWSH) and requires the
/// run's shared secret (see auth::authorize_ws) before upgrading.
#[allow(clippy::result_large_err)]
fn authorize_handshake(request: &Request, response: Response, expected: &str) -> Result<Response, ErrorResponse> {
    let headers = request.headers();
    if headers.get_all(header::HOST).iter().count() > 1 || headers.get_all(header::ORIGIN).iter().count() > 1 {
        return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
    }
    if let Some(host_hdr) = headers.get(header::HOST) {
        let Ok(host) = host_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        };
        if !is_loopback_host(host) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        }
    }
    if let Some(origin_hdr) = headers.get(header::ORIGIN) {
        let Ok(origin) = origin_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        };
        if !is_allowed_origin(origin) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "forbidden"));
        }
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() > 1 {
        return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    let authorization = match headers.get(header::AUTHORIZATION) {
        Some(value) => match value.to_str() {
            Ok(text) => Some(text),
            Err(_) => return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
        },
        None => None,
    };
    let mut proto_parts = Vec::new();
    for value in headers.get_all(header::SEC_WEBSOCKET_PROTOCOL) {
        match value.to_str() {
            Ok(text) => proto_parts.push(text),
            Err(_) => return Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
        }
    }
    let joined_protocols = (!proto_parts.is_empty()).then(|| proto_parts.join(", "));
    match auth::authorize_ws(authorization, joined_protocols.as_deref(), expected) {
        auth::WsAuth::Accepted { subprotocol } => {
            let mut response = response;
            if let Some(protocol) = subprotocol {
                response.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, HeaderValue::from_static(protocol));
            }
            Ok(response)
        }
        auth::WsAuth::Rejected => Err(reject_handshake(StatusCode::UNAUTHORIZED, "unauthorized")),
    }
}

/// Safe streaming UTF-8 decoder with zero `unsafe`.
/// Preserves valid multi-byte characters split across arbitrary reads (at most 3
/// trailing bytes in `incomplete`) while replacing genuinely invalid byte
/// sequences with U+FFFD so binary output can never freeze or OOM the stream.
fn decode_utf8_stream(incomplete: &mut Vec<u8>, bytes: &[u8]) -> String {
    let mut combined = std::mem::take(incomplete);
    combined.extend_from_slice(bytes);
    let mut out = String::new();
    let mut cursor = combined.as_slice();
    while !cursor.is_empty() {
        match std::str::from_utf8(cursor) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(valid) = std::str::from_utf8(&cursor[..valid_len]) {
                        out.push_str(valid);
                    }
                }
                match err.error_len() {
                    Some(bad_len) => {
                        out.push('\u{FFFD}');
                        let step = valid_len.saturating_add(bad_len).min(cursor.len());
                        cursor = &cursor[step..];
                    }
                    None => {
                        incomplete.extend_from_slice(&cursor[valid_len..]);
                        break;
                    }
                }
            }
        }
    }
    out
}

fn validate_pty_dimensions(params: &serde_json::Value) -> Result<(u16, u16), &'static str> {
    let cols = match params.get("cols") {
        None => 80u16,
        Some(v) => {
            let Some(n) = v.as_u64() else { return Err("Invalid cols") };
            if !(MIN_PTY_COLS..=MAX_PTY_COLS).contains(&n) {
                return Err("cols out of range (2..=1000)");
            }
            n as u16
        }
    };
    let rows = match params.get("rows") {
        None => 24u16,
        Some(v) => {
            let Some(n) = v.as_u64() else { return Err("Invalid rows") };
            if !(MIN_PTY_ROWS..=MAX_PTY_ROWS).contains(&n) {
                return Err("rows out of range (1..=1000)");
            }
            n as u16
        }
    };
    Ok((cols, rows))
}

#[cfg(unix)]
fn is_listed_shell(candidate: &str) -> bool {
    const STANDARD_SHELLS: [&str; 12] = [
        "/bin/zsh",
        "/bin/bash",
        "/bin/sh",
        "/usr/bin/zsh",
        "/usr/bin/bash",
        "/usr/bin/sh",
        "/opt/homebrew/bin/zsh",
        "/opt/homebrew/bin/bash",
        "/opt/homebrew/bin/fish",
        "/usr/local/bin/zsh",
        "/usr/local/bin/bash",
        "/usr/local/bin/fish",
    ];
    if STANDARD_SHELLS.contains(&candidate) {
        return true;
    }
    if let Ok(contents) = std::fs::read_to_string("/etc/shells") {
        for line in contents.lines() {
            let entry = line.trim();
            if entry.starts_with('/') && entry == candidate {
                return true;
            }
        }
    }
    false
}

fn validate_shell(shell: &str) -> Result<String, &'static str> {
    if shell.is_empty() || shell.len() > 512 || shell.bytes().any(|b| b.is_ascii_control()) {
        return Err("Invalid shell");
    }
    #[cfg(unix)]
    {
        let path = Path::new(shell);
        if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
            return Err("Shell must be an absolute normalized path");
        }
        if !is_listed_shell(shell) {
            return Err("Shell is not in the allowed shell list");
        }
        let Ok(meta) = std::fs::metadata(path) else {
            return Err("Shell executable not found");
        };
        if !meta.is_file() {
            return Err("Shell must be a file");
        }
        Ok(shell.to_string())
    }
    #[cfg(windows)]
    {
        if matches!(shell.to_ascii_lowercase().as_str(), "cmd.exe" | "powershell.exe" | "pwsh.exe") {
            Ok(shell.to_string())
        } else {
            Err("Shell is not in the allowed shell list")
        }
    }
}

fn validate_cwd(cwd: &str) -> Result<Option<String>, &'static str> {
    if cwd.is_empty() {
        return Ok(None);
    }
    if cwd.len() > 4096 || cwd.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err("Invalid cwd");
    }
    let path = Path::new(cwd);
    if !path.is_absolute() || !path.is_dir() {
        return Err("cwd must be an existing absolute directory");
    }
    Ok(Some(cwd.to_string()))
}

async fn terminate_and_reap(session: Arc<Mutex<PtySession>>) {
    let mut guard = session.lock().await;
    let _ = guard.child.kill();
    drop(guard);
    let _ = tokio::task::spawn_blocking(move || {
        let mut guard = session.blocking_lock();
        let _ = guard.child.wait();
    })
    .await;
}

// ─── Main ───────────────────────────────────────────────────────────────────

fn main() {
    let args = Args::parse();
    match args.command {
        Some(Command::HostObserve(options)) => std::process::exit(host::run_observe(options)),
        None => {
            let env_token = std::env::var("EGDESK_HELPER_TOKEN").ok();
            std::env::remove_var("EGDESK_HELPER_TOKEN"); // not inherited by PTY children
            std::env::remove_var("EGDESK_HOST_NONCE");
            let token = match auth::resolve_terminal_token(&args.token, env_token.as_deref()) {
                Ok(token) => token,
                Err(message) => {
                    eprintln!("egdesk-helper: {message}");
                    std::process::exit(2);
                }
            };
            if token.from_argv {
                eprintln!("egdesk-helper: warning: --token is visible to other local users; prefer EGDESK_HELPER_TOKEN");
            }
            let runtime = tokio::runtime::Runtime::new().expect("Failed to start the async runtime");
            runtime.block_on(run_ws_terminal(args.port, token));
        }
    }
}

async fn run_ws_terminal(port: u16, token: auth::TerminalToken) {
    let addr = format!("127.0.0.1:{}", port);
    let listener = TcpListener::bind(&addr).await.expect("Failed to bind");
    let local_addr = listener.local_addr().unwrap();

    // Print ready message for chrome JS to parse (stdout). A generated token
    // is reported here once, to the parent that reads our stdout.
    let mut ready = serde_json::json!({
        "port": local_addr.port(),
        "ready": true,
        "auth": "bearer-or-subprotocol",
    });
    if token.generated {
        ready["token"] = serde_json::Value::String(token.value.clone());
    }
    println!("{}", ready);

    let sessions: Sessions = Arc::new(RwLock::new(HashMap::new()));
    let expected: Arc<str> = Arc::from(token.value.as_str());
    let conn_limit = Arc::new(Semaphore::new(MAX_WS_CONNECTIONS));

    loop {
        let (stream, _) = match listener.accept().await {
            Ok(conn) => conn,
            Err(_) => continue,
        };
        let Ok(permit) = conn_limit.clone().try_acquire_owned() else {
            drop(stream);
            continue;
        };
        let sessions = sessions.clone();
        let expected = Arc::clone(&expected);

        tokio::spawn(async move {
            let _permit = permit;
            let mut ws_config = WebSocketConfig::default();
            ws_config.max_message_size = Some(MAX_WS_MESSAGE_BYTES);
            ws_config.max_frame_size = Some(MAX_WS_MESSAGE_BYTES);
            let check = move |request: &Request, response: Response| authorize_handshake(request, response, &expected);
            let ws_stream = match tokio::time::timeout(
                WS_HANDSHAKE_TIMEOUT,
                accept_hdr_async_with_config(stream, check, Some(ws_config)),
            )
            .await
            {
                Ok(Ok(ws)) => ws,
                Ok(Err(e)) => {
                    eprintln!("WebSocket handshake failed: {}", e);
                    return;
                }
                Err(_) => {
                    eprintln!("WebSocket handshake timed out");
                    return;
                }
            };

            let (mut ws_sender, mut ws_receiver) = ws_stream.split();

            // Bounded channel for sending messages back to this client
            let (tx, mut rx) = mpsc::channel::<String>(CLIENT_CHANNEL_CAPACITY);
            let mut owned_sessions: HashSet<String> = HashSet::new();

            // Spawn task to forward channel messages to WebSocket
            let send_task = tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    if ws_sender.send(Message::Text(msg)).await.is_err() {
                        break;
                    }
                }
            });

            // Process incoming messages
            while let Some(msg) = ws_receiver.next().await {
                let msg = match msg {
                    Ok(Message::Text(t)) => t,
                    Ok(Message::Close(_)) => break,
                    Err(_) => break,
                    _ => continue,
                };

                let request: JsonRpcRequest = match serde_json::from_str(&msg) {
                    Ok(r) => r,
                    Err(e) => {
                        let err_resp = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": null,
                            "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                        });
                        let _ = tx.send(err_resp.to_string()).await;
                        continue;
                    }
                };

                handle_request(request, &sessions, &mut owned_sessions, &tx).await;
            }

            // Clean up all PTY sessions owned by this disconnected client so no child leaks or zombies.
            for pty_id in owned_sessions.drain() {
                if let Some(session) = sessions.write().await.remove(&pty_id) {
                    terminate_and_reap(session).await;
                }
            }
            send_task.abort();
        });
    }
}

// ─── Request Handler ────────────────────────────────────────────────────────

async fn handle_request(
    req: JsonRpcRequest,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    let id = req.id.clone().unwrap_or(serde_json::Value::Null);
    if req.jsonrpc != "2.0" {
        send_error(tx, id, -32600, "Invalid Request: jsonrpc must be 2.0").await;
        return;
    }

    match req.method.as_str() {
        "pty.spawn" => handle_pty_spawn(id, req.params, sessions, owned_sessions, tx).await,
        "pty.write" => handle_pty_write(id, req.params, sessions, owned_sessions, tx).await,
        "pty.resize" => handle_pty_resize(id, req.params, sessions, owned_sessions, tx).await,
        "pty.kill" => handle_pty_kill(id, req.params, sessions, owned_sessions, tx).await,
        _ => {
            send_error(tx, id, -32601, "Method not found").await;
        }
    }
}

async fn handle_pty_spawn(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    if sessions.read().await.len() >= MAX_PTY_SESSIONS {
        send_error(tx, id, -32000, "Maximum PTY session limit reached").await;
        return;
    }
    let default_shell = if cfg!(target_os = "windows") { "cmd.exe" } else { "/bin/zsh" };
    let raw_shell = match params.get("shell") {
        None => default_shell,
        Some(v) => match v.as_str() {
            Some(s) => s,
            None => {
                send_error(tx, id, -32602, "Invalid shell").await;
                return;
            }
        },
    };
    let shell = match validate_shell(raw_shell) {
        Ok(s) => s,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };
    let (cols, rows) = match validate_pty_dimensions(&params) {
        Ok(dims) => dims,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };
    let raw_cwd = match params.get("cwd") {
        None => "",
        Some(v) => match v.as_str() {
            Some(s) => s,
            None => {
                send_error(tx, id, -32602, "Invalid cwd").await;
                return;
            }
        },
    };
    let cwd = match validate_cwd(raw_cwd) {
        Ok(c) => c,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };

    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(pair) => pair,
        Err(e) => {
            send_error(tx, id, -32000, &format!("Failed to open PTY: {}", e)).await;
            return;
        }
    };

    let mut cmd = CommandBuilder::new(&shell);
    cmd.env_remove("EGDESK_HELPER_TOKEN");
    cmd.env_remove("EGDESK_HOST_NONCE");
    cmd.env("LANG", "en_US.UTF-8");
    cmd.env("LC_ALL", "en_US.UTF-8");
    cmd.env("TERM", "xterm-256color");
    if let Some(dir) = cwd {
        cmd.cwd(dir);
    }

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(child) => child,
        Err(e) => {
            send_error(tx, id, -32000, &format!("Failed to spawn: {}", e)).await;
            return;
        }
    };
    drop(pair.slave);

    let writer = match pair.master.take_writer() {
        Ok(w) => Arc::new(std::sync::Mutex::new(w)),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            send_error(tx, id, -32000, &format!("Failed to acquire PTY writer: {}", e)).await;
            return;
        }
    };
    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            send_error(tx, id, -32000, &format!("Failed to acquire PTY reader: {}", e)).await;
            return;
        }
    };

    let pty_id = format!("pty-{}", uuid::Uuid::new_v4().simple());

    let session = Arc::new(Mutex::new(PtySession {
        writer,
        master: pair.master,
        child,
    }));

    {
        let mut map = sessions.write().await;
        if map.len() >= MAX_PTY_SESSIONS {
            drop(map);
            terminate_and_reap(session).await;
            send_error(tx, id, -32000, "Maximum PTY session limit reached").await;
            return;
        }
        map.insert(pty_id.clone(), session);
    }
    owned_sessions.insert(pty_id.clone());

    // Spawn output reader task (blocking I/O in dedicated thread)
    let tx_clone = tx.clone();
    let pty_id_clone = pty_id.clone();
    let sessions_clone = sessions.clone();

    tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        let mut incomplete = Vec::<u8>::new();
        let mut disconnected = false;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    if !incomplete.is_empty() {
                        let notification = JsonRpcNotification {
                            jsonrpc: "2.0".to_string(),
                            method: "pty.output".to_string(),
                            params: serde_json::json!({
                                "ptyId": pty_id_clone,
                                "data": "\u{FFFD}"
                            }),
                        };
                        if let Ok(line) = serde_json::to_string(&notification) {
                            let _ = tx_clone.blocking_send(line);
                        }
                    }
                    break;
                }
                Ok(n) => {
                    let data = decode_utf8_stream(&mut incomplete, &buf[..n]);
                    if !data.is_empty() {
                        let notification = JsonRpcNotification {
                            jsonrpc: "2.0".to_string(),
                            method: "pty.output".to_string(),
                            params: serde_json::json!({
                                "ptyId": pty_id_clone,
                                "data": data
                            }),
                        };
                        if let Ok(line) = serde_json::to_string(&notification) {
                            if tx_clone.blocking_send(line).is_err() {
                                disconnected = true;
                                break;
                            }
                        }
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }

        // Remove and reap the child process so it never lingers as a zombie.
        let removed = tokio::runtime::Handle::current().block_on(async {
            sessions_clone.write().await.remove(&pty_id_clone)
        });
        let exit_code = if let Some(session) = removed {
            let mut guard = session.blocking_lock();
            if disconnected {
                let _ = guard.child.kill();
            }
            guard.child.wait().map(|status| status.exit_code()).unwrap_or(0)
        } else {
            0
        };
        if !disconnected {
            let notification = JsonRpcNotification {
                jsonrpc: "2.0".to_string(),
                method: "pty.exit".to_string(),
                params: serde_json::json!({
                    "ptyId": pty_id_clone,
                    "code": exit_code
                }),
            };
            if let Ok(line) = serde_json::to_string(&notification) {
                let _ = tx_clone.blocking_send(line);
            }
        }
    });

    // Send success response
    let response = JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: Some(serde_json::json!({ "ptyId": pty_id })),
        error: None,
    };
    if let Ok(line) = serde_json::to_string(&response) {
        let _ = tx.send(line).await;
    }
}

async fn handle_pty_write(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &HashSet<String>,
    tx: &ClientTx,
) {
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.contains(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let data = match params.get("data").and_then(|v| v.as_str()) {
        Some(d) => d.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing data").await;
            return;
        }
    };
    if data.len() > MAX_PTY_WRITE_BYTES {
        send_error(tx, id, -32602, "Write payload exceeds maximum byte limit").await;
        return;
    }

    let sessions_read = sessions.read().await;
    let session = match sessions_read.get(&pty_id) {
        Some(s) => s.clone(),
        None => {
            send_error(tx, id, -32000, "Session not found").await;
            return;
        }
    };
    drop(sessions_read);

    let writer = {
        let session_lock = session.lock().await;
        Arc::clone(&session_lock.writer)
    };
    let write_result = tokio::task::spawn_blocking(move || {
        let mut w = writer.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        w.write_all(data.as_bytes())?;
        w.flush()
    })
    .await;

    match write_result {
        Ok(Ok(())) => {
            let response = JsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id,
                result: Some(serde_json::json!(null)),
                error: None,
            };
            if let Ok(line) = serde_json::to_string(&response) {
                let _ = tx.send(line).await;
            }
        }
        Ok(Err(e)) => {
            send_error(tx, id, -32000, &format!("Write failed: {}", e)).await;
        }
        Err(_) => {
            send_error(tx, id, -32000, "Write task aborted").await;
        }
    }
}

async fn handle_pty_resize(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &HashSet<String>,
    tx: &ClientTx,
) {
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.contains(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let (cols, rows) = match validate_pty_dimensions(&params) {
        Ok(dims) => dims,
        Err(msg) => {
            send_error(tx, id, -32602, msg).await;
            return;
        }
    };

    let sessions_read = sessions.read().await;
    let session = match sessions_read.get(&pty_id) {
        Some(s) => s.clone(),
        None => {
            send_error(tx, id, -32000, "Session not found").await;
            return;
        }
    };
    drop(sessions_read);

    let session_lock = session.lock().await;
    match session_lock.master.resize(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(_) => {
            let response = JsonRpcResponse {
                jsonrpc: "2.0".to_string(),
                id,
                result: Some(serde_json::json!(null)),
                error: None,
            };
            if let Ok(line) = serde_json::to_string(&response) {
                let _ = tx.send(line).await;
            }
        }
        Err(e) => {
            send_error(tx, id, -32000, &format!("Resize failed: {}", e)).await;
        }
    }
}

async fn handle_pty_kill(
    id: serde_json::Value,
    params: serde_json::Value,
    sessions: &Sessions,
    owned_sessions: &mut HashSet<String>,
    tx: &ClientTx,
) {
    let pty_id = match params.get("ptyId").and_then(|v| v.as_str()) {
        Some(id_str) => id_str.to_string(),
        None => {
            send_error(tx, id, -32602, "Missing ptyId").await;
            return;
        }
    };
    if !owned_sessions.remove(&pty_id) {
        send_error(tx, id, -32000, "Session not found").await;
        return;
    }

    let removed = sessions.write().await.remove(&pty_id);
    if let Some(session) = removed {
        terminate_and_reap(session).await;
        let response = JsonRpcResponse {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(serde_json::json!(null)),
            error: None,
        };
        if let Ok(line) = serde_json::to_string(&response) {
            let _ = tx.send(line).await;
        }
    } else {
        send_error(tx, id, -32000, "Session not found").await;
    }
}

async fn send_error(tx: &ClientTx, id: serde_json::Value, code: i32, message: &str) {
    let response = JsonRpcResponse {
        jsonrpc: "2.0".to_string(),
        id,
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.to_string(),
        }),
    };
    if let Ok(line) = serde_json::to_string(&response) {
        let _ = tx.send(line).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[allow(clippy::result_large_err)]
    fn handshake(headers: &[(&str, &str)]) -> Result<Response, ErrorResponse> {
        let mut builder = Request::builder().uri("ws://127.0.0.1:1/");
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        authorize_handshake(&builder.body(()).unwrap(), Response::new(()), TOKEN)
    }

    #[test]
    fn websocket_without_the_token_is_refused_with_401() {
        assert_eq!(handshake(&[]).unwrap_err().status(), StatusCode::UNAUTHORIZED);
        let wrong = handshake(&[("Authorization", "Bearer ffffffffffffffffffffffffffffffff")]);
        assert_eq!(wrong.unwrap_err().status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn websocket_with_the_token_is_accepted() {
        let bearer = handshake(&[("Authorization", &format!("Bearer {TOKEN}"))]).unwrap();
        assert!(bearer.headers().get(header::SEC_WEBSOCKET_PROTOCOL).is_none());
        let browser = handshake(&[("Sec-WebSocket-Protocol", &format!("egdesk.v1, egdesk.token.{TOKEN}"))]).unwrap();
        assert_eq!(browser.headers().get(header::SEC_WEBSOCKET_PROTOCOL).unwrap(), "egdesk.v1");
    }

    #[test]
    fn websocket_rejects_evil_origin_host_and_duplicate_auth_headers() {
        let auth_hdr = format!("Bearer {TOKEN}");
        for evil_origin in ["https://evil.example", "http://evil.example", "null", "http://127.0.0.1.evil.example", "http://localhost@evil.com"] {
            let err = handshake(&[("Authorization", &auth_hdr), ("Origin", evil_origin)]).unwrap_err();
            assert_eq!(err.status(), StatusCode::FORBIDDEN, "origin={evil_origin}");
        }
        for good_origin in ["http://127.0.0.1:39218", "http://localhost:8080", "http://[::1]:39218", "chrome://browser", "resource://egdesk"] {
            assert!(handshake(&[("Authorization", &auth_hdr), ("Origin", good_origin)]).is_ok(), "origin={good_origin}");
        }
        let bad_host = handshake(&[("Authorization", &auth_hdr), ("Host", "evil.example:80")]).unwrap_err();
        assert_eq!(bad_host.status(), StatusCode::FORBIDDEN);
        assert!(handshake(&[("Authorization", &auth_hdr), ("Host", "127.0.0.1:9999")]).is_ok());

        let dup_auth = handshake(&[("Authorization", &auth_hdr), ("Authorization", &auth_hdr)]).unwrap_err();
        assert_eq!(dup_auth.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn utf8_stream_recovers_from_invalid_bytes_and_preserves_split_korean_emoji() {
        // Invalid byte must NOT stall subsequent valid output or grow `incomplete` unboundedly.
        let mut incomplete = Vec::new();
        let first = decode_utf8_stream(&mut incomplete, &[0xff, b'o', b'k']);
        assert_eq!(first, "\u{FFFD}ok");
        assert!(incomplete.is_empty());

        // Split Korean + emoji across every possible boundary.
        let text = "한글😀끝";
        for split in 0..=text.len() {
            let mut carry = Vec::new();
            let mut combined = decode_utf8_stream(&mut carry, &text.as_bytes()[..split]);
            combined.push_str(&decode_utf8_stream(&mut carry, &text.as_bytes()[split..]));
            assert_eq!(combined, text, "split={split}");
            assert!(carry.is_empty());
        }
    }

    #[test]
    fn pty_params_reject_truncation_unlisted_shells_and_bad_cwd() {
        assert_eq!(validate_pty_dimensions(&serde_json::json!({})), Ok((80, 24)));
        assert_eq!(validate_pty_dimensions(&serde_json::json!({"cols": 120, "rows": 40})), Ok((120, 40)));
        for bad in [
            serde_json::json!({"cols": 0, "rows": 24}),
            serde_json::json!({"cols": 65536, "rows": 24}),
            serde_json::json!({"cols": 80, "rows": 0}),
            serde_json::json!({"cols": 80, "rows": 65537}),
            serde_json::json!({"cols": 1001, "rows": 24}),
            serde_json::json!({"cols": "80", "rows": 24}),
        ] {
            assert!(validate_pty_dimensions(&bad).is_err(), "{bad}");
        }
        assert!(validate_shell("/bin/sh").is_ok());
        assert!(validate_shell("/usr/bin/python3").is_err());
        assert!(validate_shell("zsh").is_err());
        assert!(validate_shell("/bin/../bin/sh").is_err());
        assert!(validate_shell("/bin/sh\0evil").is_err());
        assert!(validate_cwd("").is_ok());
        assert!(validate_cwd("relative/dir").is_err());
        assert!(validate_cwd("/tmp\0bad").is_err());
        assert!(validate_cwd("/nonexistent-egdesk-audit-path-1216").is_err());
    }
}
