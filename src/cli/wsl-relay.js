'use strict';
// TCP relay from WSL to a Windows-side arduino-cli daemon.
//
// The Windows daemon only listens on 127.0.0.1 of the Windows host, which WSL in
// NAT networking mode cannot reach. A local TCP server is opened in WSL and each
// accepted connection is piped through a Windows PowerShell process (started via
// WSL interop) that connects to the daemon and copies bytes over stdin/stdout.
const net = require('net');
const cp = require('child_process');

/**
 * PowerShell script that relays stdin/stdout to 127.0.0.1:$env:ACW_RELAY_PORT.
 * It exits as soon as either direction ends (stdin closed or daemon disconnected).
 */
const RELAY_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$c=New-Object Net.Sockets.TcpClient',
  "$c.Connect('127.0.0.1',[int]$env:ACW_RELAY_PORT)",
  '$c.NoDelay=$true',
  '$n=$c.GetStream()',
  '$i=[Console]::OpenStandardInput()',
  '$o=[Console]::OpenStandardOutput()',
  '$a=$i.CopyToAsync($n)',
  '$b=$n.CopyToAsync($o)',
  '[void][Threading.Tasks.Task]::WaitAny(@($a,$b))',
  '$c.Close()'
].join(';');

/** Port number from a daemon address such as "127.0.0.1:55570". */
function portFromAddress(address) {
  const match = String(address || '').match(/:(\d+)$/);
  const port = match ? Number.parseInt(match[1], 10) : NaN;
  return Number.isFinite(port) && port > 0 ? port : 0;
}

/**
 * Start a relay to the Windows daemon listening at `address` (Windows-local host:port).
 * @param {string} address
 * @param {object} [options]
 * @param {string} [options.powershell] PowerShell executable (default powershell.exe)
 * @param {Function} [options.spawn] child_process.spawn replacement (tests)
 * @param {(text: string) => void} [options.onLog]
 * @returns {Promise<{address: string, close: () => void}>} local address for the gRPC client
 */
function createWindowsRelay(address, { powershell = 'powershell.exe', spawn = cp.spawn, onLog } = {}) {
  const port = portFromAddress(address);
  if (!port) return Promise.reject(new Error(`Invalid daemon address: ${address}`));
  const children = new Set();
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    let child;
    try {
      child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', RELAY_SCRIPT], {
        env: { ...process.env, ACW_RELAY_PORT: String(port), WSLENV: [process.env.WSLENV, 'ACW_RELAY_PORT'].filter(Boolean).join(':') },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      if (onLog) onLog(`relay spawn failed: ${err && err.message ? err.message : err}`);
      socket.destroy();
      return;
    }
    children.add(child);
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
    child.stderr.on('data', (chunk) => { if (onLog) onLog(String(chunk)); });
    child.stdin.on('error', () => { /* relay exited */ });
    socket.on('error', () => { /* client reset */ });
    socket.on('close', () => {
      sockets.delete(socket);
      try { child.stdin.end(); } catch (_) { /* ignore */ }
    });
    child.on('error', (err) => { if (onLog) onLog(`relay error: ${err && err.message ? err.message : err}`); socket.destroy(); });
    child.on('exit', () => { children.delete(child); socket.destroy(); });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const local = server.address();
      resolve({
        address: `127.0.0.1:${local.port}`,
        close() {
          server.close();
          for (const socket of sockets) socket.destroy();
          for (const child of children) {
            // Closing stdin lets the Windows process exit on its own; kill as a fallback.
            try { child.stdin.end(); } catch (_) { /* ignore */ }
            setTimeout(() => { try { if (child.exitCode === null) child.kill(); } catch (_) { /* ignore */ } }, 2000).unref();
          }
        }
      });
    });
  });
}

module.exports = { RELAY_SCRIPT, portFromAddress, createWindowsRelay };
