'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const b = require('../src/debug/gdb-wsl-bridge');

test('WSL and Windows paths convert both ways', () => {
  assert.equal(b.toWindowsPath('/mnt/c/dev/proj/a.ino', 'Ubuntu'), 'C:\\dev\\proj\\a.ino');
  assert.equal(b.toWindowsPath('/home/mt/x.elf', 'Ubuntu'), '\\\\wsl.localhost\\Ubuntu\\home\\mt\\x.elf');
  assert.equal(b.toWindowsPath('relative/x', 'Ubuntu'), 'relative/x');
  assert.equal(b.toWslPath('C:\\dev\\proj\\a.ino'), '/mnt/c/dev/proj/a.ino');
  assert.equal(b.toWslPath('\\\\wsl.localhost\\Ubuntu\\home\\mt\\x.elf'), '/home/mt/x.elf');
  assert.equal(b.toWslPath('\\\\wsl$\\Ubuntu\\home'), '/home');
  assert.equal(b.toWslPath('/already/wsl'), '/already/wsl');
});

test('MI commands that take files are rewritten for the Windows GDB', () => {
  assert.equal(b.translateMiLine('12-file-exec-and-symbols /home/mt/x.elf', 'U'), '12-file-exec-and-symbols "\\\\\\\\wsl.localhost\\\\U\\\\home\\\\mt\\\\x.elf"');
  assert.equal(b.translateMiLine('3-environment-cd "/mnt/c/my dir"', 'U'), '3-environment-cd "C:\\\\my dir"');
  // Breakpoints keep WSL source paths (the ELF built in WSL records them).
  assert.equal(b.translateMiLine('4-break-insert -f /mnt/c/a.ino:8', 'U'), '4-break-insert -f /mnt/c/a.ino:8');
  assert.equal(b.translateMiLine('5-exec-continue', 'U'), '5-exec-continue');
});

test('Windows paths in GDB output are mapped back to WSL paths', () => {
  const line = String.raw`*stopped,frame={func="loop",file="/mnt/c/a.ino",fullname="C:\\dev\\a.ino",line="8"}`;
  assert.equal(b.translateMiOutput(line), String.raw`*stopped,frame={func="loop",file="/mnt/c/a.ino",fullname="/mnt/c/dev/a.ino",line="8"}`);
  const unc = String.raw`^done,fullname="\\\\wsl.localhost\\U\\home\\mt\\s.ino"`;
  assert.equal(b.translateMiOutput(unc), '^done,fullname="/home/mt/s.ino"');
  assert.equal(b.translateMiOutput('~"text C:\\\\x"'), '~"text C:\\\\x"');
});

test('the end of the GDB session is detected so the Windows OpenOCD can be shut down', () => {
  assert.equal(b.isGdbExit('1042-gdb-exit'), true);
  assert.equal(b.isGdbExit('-gdb-exit'), true);
  assert.equal(b.isGdbExit('12-gdb-set confirm off'), false);
  assert.equal(b.isGdbExit('13-exec-continue'), false);
});
