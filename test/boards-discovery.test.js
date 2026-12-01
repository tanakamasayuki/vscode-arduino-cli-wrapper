'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const createBoards = require('../src/features/boards');

function setup(isWsl) {
  const calls = [];
  const local = { unary: async (m, req) => { calls.push(['local', m, req.timeout]); return { ports: [] }; } };
  const win = { unary: async (m, req) => { calls.push(['win', m, req.timeout]); return { ports: [] }; } };
  const boards = createBoards({
    _isWslEnv: isWsl,
    withDefaultInstance: (fn) => fn(local, { id: 1 }),
    withWindowsInstance: (fn) => fn(win, { id: 1 }),
    getOutput: () => ({ appendLine() { } }),
    grpcConvert: { boardListToCliJson: () => [] },
    t: (k) => k
  });
  return { boards, calls };
}

test('warmUpDiscovery starts discovery once, so later lists do not wait for it', async () => {
  const { boards, calls } = setup(true);
  await boards.warmUpDiscovery();
  assert.deepEqual(calls, [['local', 'boardList', '1000'], ['win', 'boardList', '1000']]);
});

test('warmUpDiscovery skips the Windows daemon outside WSL and ignores errors', async () => {
  const { boards, calls } = setup(false);
  await boards.warmUpDiscovery();
  assert.deepEqual(calls, [['local', 'boardList', '1000']]);
  const failing = createBoards({ _isWslEnv: true, withDefaultInstance: async () => { throw new Error('no daemon'); }, withWindowsInstance: async () => { throw new Error('no daemon'); } });
  await failing.warmUpDiscovery();
});
