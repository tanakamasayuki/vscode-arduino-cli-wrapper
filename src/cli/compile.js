'use strict';
// Run `arduino-cli compile` over gRPC from the same argument list the extension
// builds for the CLI, and produce CLI-compatible output for existing consumers.

/** Global flags that the daemon already received at startup (see daemon.js). */
const DAEMON_GLOBAL_VALUE_FLAGS = new Set(['--config-file', '--config-dir', '--additional-urls', '--log-level', '--log-file', '--log-format']);
const DAEMON_GLOBAL_BOOL_FLAGS = new Set(['--log', '--no-color']);

/**
 * Parse compile arguments (as passed to the CLI, global args first) into a
 * plain description. Unknown flags make `ok` false so the caller can run the
 * CLI instead of silently dropping an option.
 * @param {string[]} args e.g. [...cfg.extra, 'compile', '--profile', 'p', '/sketch']
 * @returns {{ok: boolean, unsupported: string[], sketchPath: string, profile: string, fqbn: string,
 *   buildPath: string, buildProperties: string[], warnings: string, verbose: boolean, clean: boolean,
 *   exportBinaries: boolean, showProperties: boolean, expandProperties: boolean, json: boolean}}
 */
function parseCompileArgs(args) {
  const parsed = {
    ok: true, unsupported: [], sketchPath: '', profile: '', fqbn: '', buildPath: '', buildProperties: [],
    warnings: '', verbose: false, clean: false, exportBinaries: false, showProperties: false, expandProperties: true, json: false
  };
  const list = Array.isArray(args) ? args.map(String) : [];
  let seenCompile = false;
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const takeValue = () => {
      if (inline !== undefined) return inline;
      i += 1;
      return i < list.length ? list[i] : '';
    };
    if (!seenCompile && arg === 'compile') { seenCompile = true; continue; }
    if (DAEMON_GLOBAL_VALUE_FLAGS.has(name)) { takeValue(); continue; }
    if (DAEMON_GLOBAL_BOOL_FLAGS.has(name)) continue;
    switch (name) {
      case '--profile': case '-m': parsed.profile = takeValue(); break;
      case '--fqbn': case '-b': parsed.fqbn = takeValue(); break;
      case '--build-path': parsed.buildPath = takeValue(); break;
      case '--build-property': parsed.buildProperties.push(takeValue()); break;
      case '--warnings': parsed.warnings = takeValue(); break;
      case '--verbose': case '-v': parsed.verbose = true; break;
      case '--clean': parsed.clean = true; break;
      case '--export-binaries': case '-e': parsed.exportBinaries = true; break;
      case '--json': parsed.json = true; break;
      case '--format': {
        const fmt = takeValue();
        if (fmt === 'json') parsed.json = true;
        else parsed.unsupported.push(`--format ${fmt}`);
        break;
      }
      case '--show-properties': {
        parsed.showProperties = true;
        if (inline === 'unexpanded') parsed.expandProperties = false;
        else if (inline !== undefined && inline !== 'expanded') parsed.unsupported.push(arg);
        break;
      }
      default:
        if (arg.startsWith('-')) parsed.unsupported.push(arg);
        else if (!parsed.sketchPath) parsed.sketchPath = arg;
        else parsed.unsupported.push(arg);
    }
  }
  if (!seenCompile) parsed.unsupported.push('(missing compile)');
  if (!parsed.sketchPath) parsed.unsupported.push('(missing sketch path)');
  parsed.ok = parsed.unsupported.length === 0;
  return parsed;
}

/** Build a CompileRequest for an instance. `fqbn` falls back to the profile's FQBN. */
function buildCompileRequest(parsed, { instance, profileFqbn = '' }) {
  return {
    instance,
    fqbn: parsed.fqbn || profileFqbn || '',
    sketchPath: parsed.sketchPath,
    buildPath: parsed.buildPath,
    buildProperties: parsed.buildProperties.slice(),
    warnings: parsed.warnings,
    verbose: parsed.verbose,
    clean: parsed.clean,
    exportBinaries: parsed.exportBinaries,
    showProperties: parsed.showProperties,
    doNotExpandBuildProperties: parsed.showProperties && !parsed.expandProperties
  };
}

function platformRefToCli(ref) {
  if (!ref) return undefined;
  return { id: ref.id || '', version: ref.version || '', install_dir: ref.installDir || '', package_url: ref.packageUrl || '' };
}

/** BuilderResult -> `builder_result` of `arduino-cli compile --json`. */
function builderResultToCli(result) {
  if (!result) return {};
  const out = {
    build_path: result.buildPath || '',
    executable_sections_size: (result.executableSectionsSize || []).map(s => ({ name: s.name || '', size: Number(s.size || 0), max_size: Number(s.maxSize || 0) })),
    board_platform: platformRefToCli(result.boardPlatform),
    build_platform: platformRefToCli(result.buildPlatform),
    build_properties: (result.buildProperties || []).slice(),
    diagnostics: (result.diagnostics || []).map(d => ({ severity: d.severity || '', message: d.message || '', file: d.file || '', line: Number(d.line || 0), column: Number(d.column || 0) }))
  };
  // The CLI omits empty used_libraries from its JSON.
  if (Array.isArray(result.usedLibraries) && result.usedLibraries.length) {
    out.used_libraries = result.usedLibraries.map(l => ({ name: l.name || '', version: l.version || '', install_dir: l.installDir || '', location: l.location || '' }));
  }
  return out;
}

/**
 * Text the CLI would have printed on stdout, so consumers keep working:
 * --show-properties -> key=value lines; --json -> the compile JSON document.
 */
function cliStdoutFor(parsed, { out = '', err = '', result = null, success = true }) {
  if (parsed.showProperties && !parsed.json) {
    const props = result && Array.isArray(result.buildProperties) ? result.buildProperties : [];
    return props.length ? `${props.join('\n')}\n` : '';
  }
  if (parsed.json) {
    return JSON.stringify({ compiler_out: out, compiler_err: err, builder_result: builderResultToCli(result), upload_result: {}, success }, null, 2);
  }
  return out;
}

/**
 * Stream a Compile call. Output chunks are forwarded as they arrive.
 * @returns {Promise<{result: object|null, out: string, err: string}>} rejects with the gRPC error
 *   (its `out`/`err` properties hold what was printed before the failure).
 */
async function streamCompile(client, request, options = {}) {
  return streamOutputCall(client, 'compile', request, options);
}

/**
 * Stream any RPC whose responses carry out_stream / err_stream / progress / result
 * (Compile, Upload, BurnBootloader, ...).
 */
async function streamOutputCall(client, method, request, { onOut, onErr, onProgress, signal } = {}) {
  let out = '';
  let err = '';
  let result = null;
  const decode = (buf) => (Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || ''));
  try {
    await client.serverStream(method, request, {
      signal,
      onData: (msg) => {
        if (!msg) return;
        if (msg.outStream && msg.outStream.length) { const text = decode(msg.outStream); out += text; if (onOut) onOut(text); }
        if (msg.errStream && msg.errStream.length) { const text = decode(msg.errStream); err += text; if (onErr) onErr(text); }
        if (msg.progress && onProgress) onProgress(msg.progress);
        if (msg.result) result = msg.result;
      }
    });
  } catch (e) {
    e.out = out;
    e.err = err;
    e.result = result;
    throw e;
  }
  return { result, out, err };
}

/** True when the daemon asks for the instance to be re-initialized (e.g. after installs). */
function needsReinitialization(err) {
  if (!err) return false;
  if (String(err.statusDetails || '').includes('InstanceNeedsReinitializationError')) return true;
  return /needs to be reinitiali[sz]ed/i.test(String(err.message || ''));
}

module.exports = { parseCompileArgs, buildCompileRequest, builderResultToCli, cliStdoutFor, streamCompile, streamOutputCall, needsReinitialization };
