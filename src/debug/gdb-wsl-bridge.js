#!/usr/bin/env node
'use strict';
// Bridge between the Microsoft C/C++ debugger running in WSL and a Windows gdb.exe.
//
// Used when a WSL window debugs a board attached to Windows: OpenOCD and GDB run on
// Windows (they reach the probe and each other on localhost), while cpptools runs in
// WSL. cpptools passes file paths such as the ELF as WSL paths, which a Windows GDB
// cannot open, so MI commands that take a file are rewritten to Windows paths.
// Source paths in breakpoints are left alone: the ELF built in WSL records WSL paths.
//
// Usage: node gdb-wsl-bridge.js <gdb.exe path> [gdb args...]
const cp = require('child_process');
const readline = require('readline');

/** WSL path -> Windows path ("/mnt/c/x" -> "C:\x", others -> "\\wsl.localhost\<distro>\x"). */
function toWindowsPath(p, distro = process.env.WSL_DISTRO_NAME || '') {
  const value = String(p || '');
  const drive = value.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
  if (drive) return `${drive[1].toUpperCase()}:\\${(drive[2] || '').replace(/\//g, '\\')}`;
  if (!value.startsWith('/') || !distro) return value;
  return `\\\\wsl.localhost\\${distro}${value.replace(/\//g, '\\')}`;
}

/** Quote a path for an MI command argument when needed. */
function quoteMi(p) {
  return /[\s"\\]/.test(p) ? `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : p;
}

/** Remove MI quoting from a single argument. */
function unquoteMi(arg) {
  const value = String(arg || '').trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return value.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return value;
}

// MI commands whose (single) argument is a file or directory path.
const PATH_COMMANDS = /^(\d*)-(file-exec-and-symbols|file-exec-file|file-symbol-file|environment-cd)\s+(.+)$/;
// CLI commands passed through MI ("-interpreter-exec console ...") are left as is.

/** Rewrite one MI line sent by cpptools; other lines pass through unchanged. */
function translateMiLine(line, distro) {
  const match = String(line).match(PATH_COMMANDS);
  if (!match) return line;
  const [, token, command, rawArg] = match;
  const arg = unquoteMi(rawArg);
  if (!arg.startsWith('/')) return line;
  return `${token}-${command} ${quoteMi(toWindowsPath(arg, distro))}`;
}

/** Windows path -> WSL path ("C:\\x" -> "/mnt/c/x", "\\\\wsl.localhost\\<distro>\\x" -> "/x"). */
function toWslPath(p) {
  const value = String(p || '');
  const unc = value.match(/^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/][^\\/]+([\\/].*)?$/i);
  if (unc) return (unc[1] || '/').replace(/\\/g, '/');
  const drive = value.match(/^([a-zA-Z]):[\\/]?(.*)$/);
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, '/')}`.replace(/\/+$/, '') || '/';
  return value;
}

/**
 * Rewrite Windows paths in GDB's MI output (fullname="C:\\..." and similar) to WSL
 * paths so cpptools in WSL can open the source files.
 */
function translateMiOutput(line) {
  return String(line).replace(/(\b(?:fullname|file|filename|path|from)=")((?:[a-zA-Z]:|\\\\\\\\)(?:[^"\\]|\\.)*)"/g, (all, key, escaped) => {
    const raw = escaped.replace(/\\(.)/g, '$1');
    const converted = toWslPath(raw);
    if (converted === raw) return all;
    return `${key}${converted.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  });
}

/** Token for the injected shutdown command; cpptools ignores results it did not request. */
const SHUTDOWN_TOKEN = 990001;

/** True for the MI command cpptools sends to end the GDB session. */
function isGdbExit(line) {
  return /^\d*-gdb-exit\b/.test(String(line).trim());
}

function main(argv) {
  const [gdb, ...args] = argv;
  if (!gdb) {
    process.stderr.write('usage: gdb-wsl-bridge.js <gdb.exe> [args...]\n');
    process.exit(2);
  }
  const child = cp.spawn(gdb, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const out = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  out.on('line', (line) => { process.stdout.write(`${translateMiOutput(line.replace(/\r$/, ''))}\n`); });
  // OpenOCD runs on Windows too; when the session ends, WSL cannot stop that process,
  // so ask OpenOCD to shut down through GDB before GDB exits.
  let shutdownSent = false;
  const sendShutdown = () => {
    if (shutdownSent) return;
    shutdownSent = true;
    try { child.stdin.write(`${SHUTDOWN_TOKEN}-interpreter-exec console "monitor shutdown"\n`); } catch (_) { /* gdb gone */ }
  };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (isGdbExit(line)) sendShutdown();
    child.stdin.write(`${translateMiLine(line)}\n`);
  });
  rl.on('close', () => {
    sendShutdown();
    try { child.stdin.write('-gdb-exit\n'); child.stdin.end(); } catch (_) { /* gdb gone */ }
  });
  child.stdin.on('error', () => { /* gdb exited */ });
  child.on('error', (err) => { process.stderr.write(`gdb-wsl-bridge: ${err.message}\n`); process.exit(1); });
  // Exit once GDB has exited and its remaining output has been forwarded.
  let outClosed = false;
  let exitCode = null;
  out.on('close', () => { outClosed = true; if (exitCode !== null) process.exit(exitCode); });
  child.on('exit', (code, signal) => {
    exitCode = code === null ? (signal ? 1 : 0) : code;
    if (outClosed) process.exit(exitCode);
  });
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { toWindowsPath, toWslPath, translateMiLine, translateMiOutput, quoteMi, unquoteMi, isGdbExit, SHUTDOWN_TOKEN };
