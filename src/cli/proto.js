'use strict';
// Load the arduino-cli gRPC service definitions from .proto files at runtime.
const fs = require('fs');
const path = require('path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const COMMANDS_PROTO = 'cc/arduino/cli/commands/v1/commands.proto';
const BUNDLED_PROTO_ROOT = path.join(__dirname, '..', '..', 'proto');

const LOADER_OPTIONS = Object.freeze({
  keepCase: false,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true
});

const cache = new Map();

/** True when `dir` contains the arduino-cli commands proto. */
function isProtoRoot(dir) {
  return !!dir && fs.existsSync(path.join(dir, ...COMMANDS_PROTO.split('/')));
}

/** Version string stored next to the bundled proto files ('' when unknown). */
function readBundledProtoVersion() {
  try { return fs.readFileSync(path.join(BUNDLED_PROTO_ROOT, 'VERSION'), 'utf8').trim(); } catch { return ''; }
}

/**
 * Pick the proto root: the first existing candidate (e.g. the managed CLI's
 * version-matched proto), otherwise the bundled copy.
 */
function resolveProtoRoot(candidates = []) {
  for (const dir of candidates) {
    if (isProtoRoot(dir)) return dir;
  }
  return BUNDLED_PROTO_ROOT;
}

/**
 * Load `cc.arduino.cli.commands.v1` from a proto root (cached per root).
 * @returns {{ArduinoCoreService: Function, root: string}}
 */
function loadArduinoProto(protoRoot = BUNDLED_PROTO_ROOT) {
  if (cache.has(protoRoot)) return cache.get(protoRoot);
  const definition = protoLoader.loadSync(COMMANDS_PROTO, { ...LOADER_OPTIONS, includeDirs: [protoRoot] });
  const pkg = grpc.loadPackageDefinition(definition).cc.arduino.cli.commands.v1;
  const loaded = { ArduinoCoreService: pkg.ArduinoCoreService, root: protoRoot };
  cache.set(protoRoot, loaded);
  return loaded;
}

module.exports = {
  BUNDLED_PROTO_ROOT,
  COMMANDS_PROTO,
  LOADER_OPTIONS,
  isProtoRoot,
  readBundledProtoVersion,
  resolveProtoRoot,
  loadArduinoProto
};
