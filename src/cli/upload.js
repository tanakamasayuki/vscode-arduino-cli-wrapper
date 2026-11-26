'use strict';
// Run `arduino-cli upload` over gRPC from the CLI-style argument list.

const DAEMON_GLOBAL_VALUE_FLAGS = new Set(['--config-file', '--config-dir', '--additional-urls', '--log-level', '--log-file', '--log-format']);
const DAEMON_GLOBAL_BOOL_FLAGS = new Set(['--log', '--no-color']);

/**
 * Parse upload arguments ([...globalArgs, 'upload', ...]). Unknown flags make
 * `ok` false so the caller runs the CLI instead.
 */
function parseUploadArgs(args) {
  const parsed = {
    ok: true, unsupported: [], sketchPath: '', profile: '', fqbn: '', port: '', protocol: '', programmer: '',
    inputDir: '', inputFile: '', verbose: false, verify: false, userFields: {}, uploadProperties: []
  };
  const list = Array.isArray(args) ? args.map(String) : [];
  let seenUpload = false;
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
    if (!seenUpload && arg === 'upload') { seenUpload = true; continue; }
    if (DAEMON_GLOBAL_VALUE_FLAGS.has(name)) { takeValue(); continue; }
    if (DAEMON_GLOBAL_BOOL_FLAGS.has(name)) continue;
    switch (name) {
      case '--profile': case '-m': parsed.profile = takeValue(); break;
      case '--fqbn': case '-b': parsed.fqbn = takeValue(); break;
      case '--port': case '-p': parsed.port = takeValue(); break;
      case '--protocol': case '-l': parsed.protocol = takeValue(); break;
      case '--programmer': case '-P': parsed.programmer = takeValue(); break;
      case '--input-dir': parsed.inputDir = takeValue(); break;
      case '--input-file': case '-i': parsed.inputFile = takeValue(); break;
      case '--verbose': case '-v': parsed.verbose = true; break;
      case '--verify': case '-t': parsed.verify = true; break;
      case '--upload-property': parsed.uploadProperties.push(takeValue()); break;
      case '--upload-field': {
        const field = takeValue();
        const idx = field.indexOf('=');
        if (idx > 0) parsed.userFields[field.slice(0, idx)] = field.slice(idx + 1);
        else parsed.unsupported.push(`--upload-field ${field}`);
        break;
      }
      default:
        if (arg.startsWith('-')) parsed.unsupported.push(arg);
        else if (!parsed.sketchPath) parsed.sketchPath = arg;
        else parsed.unsupported.push(arg);
    }
  }
  if (!seenUpload) parsed.unsupported.push('(missing upload)');
  if (!parsed.sketchPath && !parsed.inputDir && !parsed.inputFile) parsed.unsupported.push('(missing sketch path)');
  parsed.ok = parsed.unsupported.length === 0;
  return parsed;
}

/**
 * Resolve the upload port like the CLI does: the explicit or profile address is
 * looked up among detected ports (to get its protocol and properties); an
 * unknown address without protocol is assumed to be serial; no address means
 * the "default" protocol (tools that find the board themselves).
 * @param {(address: string) => Promise<object|null>} findDetectedPort
 */
async function resolveUploadPort(parsed, profile, findDetectedPort) {
  let address = parsed.port;
  let protocol = parsed.protocol;
  if (!address && profile && (profile.port || profile.protocol)) {
    address = profile.port || '';
    protocol = profile.protocol || '';
  }
  if (!address) return { protocol: protocol || 'default' };
  const detected = await findDetectedPort(address, protocol);
  if (detected) return detected;
  if (!protocol) return { address, protocol: 'serial' };
  return { address, protocol };
}

/** Build an UploadRequest (FQBN and programmer fall back to the profile). */
function buildUploadRequest(parsed, { instance, profile, port }) {
  return {
    instance,
    fqbn: parsed.fqbn || (profile && profile.fqbn) || '',
    sketchPath: parsed.sketchPath,
    port,
    verbose: parsed.verbose,
    verify: parsed.verify,
    importFile: parsed.inputFile,
    importDir: parsed.inputDir,
    programmer: parsed.programmer || (profile && profile.programmer) || '',
    userFields: { ...parsed.userFields },
    uploadProperties: parsed.uploadProperties.slice()
  };
}

/** Find a detected port by address (and protocol when given) in a BoardList response. */
function findPortInBoardList(response, address, protocol) {
  const ports = response && Array.isArray(response.ports) ? response.ports : [];
  for (const dp of ports) {
    const port = dp && dp.port;
    if (!port || port.address !== address) continue;
    if (protocol && port.protocol !== protocol) continue;
    return port;
  }
  return null;
}

module.exports = { parseUploadArgs, resolveUploadPort, buildUploadRequest, findPortInBoardList };
