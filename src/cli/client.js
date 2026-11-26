'use strict';
// Thin promise-based wrapper around the generated ArduinoCoreService client.
const grpc = require('@grpc/grpc-js');

const DEFAULT_UNARY_TIMEOUT_MS = 60000;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

/** Error raised for gRPC failures, keeping the status code and details. */
function toGrpcError(err, method) {
  if (!err) return new Error(`${method} failed`);
  const wrapped = new Error(err.details || err.message || `${method} failed`);
  wrapped.code = err.code;
  wrapped.method = method;
  wrapped.grpc = true;
  // Serialized google.rpc.Status details (type URLs identify typed errors such as
  // InstanceNeedsReinitializationError independently of the localized message).
  try {
    const details = err.metadata && typeof err.metadata.get === 'function' ? err.metadata.get('grpc-status-details-bin') : [];
    wrapped.statusDetails = Buffer.concat((details || []).map(d => (Buffer.isBuffer(d) ? d : Buffer.from(String(d))))).toString('latin1');
  } catch (_) {
    wrapped.statusDetails = '';
  }
  return wrapped;
}

class ArduinoClient {
  /**
   * @param {string} address host:port of the daemon
   * @param {{ArduinoCoreService: Function}} proto loaded definitions (see proto.js)
   */
  constructor(address, proto) {
    this.address = address;
    this.service = new proto.ArduinoCoreService(address, grpc.credentials.createInsecure(), {
      'grpc.max_receive_message_length': MAX_MESSAGE_BYTES,
      'grpc.max_send_message_length': MAX_MESSAGE_BYTES
    });
  }

  /** Wait until the channel is connected. */
  waitForReady(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      this.service.waitForReady(Date.now() + timeoutMs, (err) => (err ? reject(err) : resolve()));
    });
  }

  /**
   * Call a unary RPC, e.g. unary('version', {}).
   * @param {string} method lowerCamelCase method name
   */
  unary(method, request = {}, { timeoutMs = DEFAULT_UNARY_TIMEOUT_MS } = {}) {
    const fn = this.service[method];
    if (typeof fn !== 'function') return Promise.reject(new Error(`Unknown RPC: ${method}`));
    return new Promise((resolve, reject) => {
      const options = timeoutMs ? { deadline: Date.now() + timeoutMs } : {};
      fn.call(this.service, request, options, (err, response) => (err ? reject(toGrpcError(err, method)) : resolve(response)));
    });
  }

  /**
   * Call a server-streaming RPC (Init, Compile, Upload, BoardListWatch, ...).
   * Resolves with every received message when the stream ends.
   * @param {{onData?: (msg: object) => void, signal?: AbortSignal}} [options]
   */
  serverStream(method, request = {}, { onData, signal } = {}) {
    const fn = this.service[method];
    if (typeof fn !== 'function') return Promise.reject(new Error(`Unknown RPC: ${method}`));
    return new Promise((resolve, reject) => {
      const messages = [];
      const call = fn.call(this.service, request);
      let finished = false;
      const onAbort = () => { try { call.cancel(); } catch (_) { /* ignore */ } };
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
      call.on('data', (msg) => {
        messages.push(msg);
        if (typeof onData === 'function') {
          try { onData(msg); } catch (_) { /* listener errors must not break the stream */ }
        }
      });
      call.on('error', (err) => {
        if (finished) return;
        finished = true;
        cleanup();
        const wrapped = toGrpcError(err, method);
        if (err && err.code === grpc.status.CANCELLED) wrapped.cancelled = true;
        wrapped.messages = messages;
        reject(wrapped);
      });
      call.on('end', () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(messages);
      });
    });
  }

  /** Open a bidirectional stream (Monitor, Debug). Returns the raw call. */
  bidiStream(method) {
    const fn = this.service[method];
    if (typeof fn !== 'function') throw new Error(`Unknown RPC: ${method}`);
    return fn.call(this.service);
  }

  close() {
    try { this.service.close(); } catch (_) { /* ignore */ }
  }
}

module.exports = { ArduinoClient, toGrpcError };
