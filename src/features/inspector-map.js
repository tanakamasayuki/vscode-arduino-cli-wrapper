'use strict';
// Parse linker map files (GNU ld and LLVM lld) for the Inspector.

/** True when the map text was produced by LLVM lld (`VMA LMA Size Align Out In Symbol` table). */
function isLldMapText(text) {
  const firstLine = String(text || '').split(/\r?\n/).find((line) => line.trim()) || '';
  return /^\s*VMA\s+LMA\s+Size\s+Align\s+Out\s+In\s+Symbol\s*$/.test(firstLine);
}

/**
 * Parse an LLVM lld map file into the same entry shape as `buildMapEntry`.
 * Column layout: VMA, LMA, Size, Align, then the Out/In/Symbol column whose
 * indentation tells the row kind (0 = output section, 8 = input section,
 * 16 = symbol). Input sections become entries; when an input section carries
 * several sized symbols (e.g. LTO's `.L_MergedGlobals`), each symbol becomes
 * its own entry so that variables stay visible.
 */
function parseLldMapEntries(text) {
  const lines = String(text || '').split(/\r?\n/);
  const rowPattern = /^\s*([0-9a-fA-F]+)\s+[0-9a-fA-F]+\s+([0-9a-fA-F]+)\s+\d+ (.*)$/;
  const linkerOnlySections = new Set(['.symtab', '.strtab', '.shstrtab']);
  const entries = [];
  let current = null;
  const makeEntry = (sectionName, address, size, objectFile, symbolName) => {
    const raw = sectionName.startsWith('.') ? sectionName.slice(1) : sectionName;
    const dotIdx = raw.indexOf('.');
    const root = dotIdx >= 0 ? raw.slice(0, dotIdx) : raw;
    const suffix = dotIdx >= 0 ? raw.slice(dotIdx + 1) : raw;
    return { root, section: sectionName, symbol: symbolName || suffix, address, size, objectFile };
  };
  const flush = () => {
    if (!current || current.size <= 0) { current = null; return; }
    const sized = current.symbols.filter((sym) => sym.size > 0);
    if (sized.length >= 2) {
      let covered = 0;
      for (const sym of sized) {
        entries.push(makeEntry(current.section, sym.address, sym.size, current.objectFile, sym.name));
        covered += sym.size;
      }
      if (current.size > covered) {
        entries.push(makeEntry(current.section, current.address, current.size - covered, current.objectFile, ''));
      }
    } else {
      const named = sized[0] || current.symbols[0];
      entries.push(makeEntry(current.section, current.address, current.size, current.objectFile, named ? named.name : ''));
    }
    current = null;
  };
  for (const line of lines) {
    const row = rowPattern.exec(line || '');
    if (!row) continue;
    const address = parseInt(row[1], 16);
    const size = parseInt(row[2], 16);
    const column = row[3];
    const body = column.trim();
    const indent = column.length - column.trimStart().length;
    if (indent < 8) {
      // Output section or top-level linker assignment.
      flush();
      continue;
    }
    if (indent < 16) {
      flush();
      const input = body.match(/^(.*):\((\S+)\)$/);
      if (!input) continue; // linker script assignment such as ". = ALIGN(4)"
      const objectFile = input[1].trim();
      const sectionName = input[2];
      if (objectFile === '<internal>' && linkerOnlySections.has(sectionName)) continue;
      current = { section: sectionName, address, size, objectFile, symbols: [] };
      continue;
    }
    // Symbol row; skip assembler-local labels and mapping symbols.
    if (current && body && !body.startsWith('.L') && !body.startsWith('$')) {
      current.symbols.push({ name: body, address, size: Number.isFinite(size) ? size : 0 });
    }
  }
  flush();
  return entries;
}

function parseMapEntries(text) {
  if (isLldMapText(text)) return parseLldMapEntries(text);
  const lines = String(text || '').split(/\r?\n/);
  const entries = [];
  let pendingSection = '';
  for (const raw of lines) {
    const line = raw || '';
    const full = line.match(/^\s+\.(\S+)\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+)\s+(.+)$/);
    if (full) {
      const entry = buildMapEntry(full[1], full[2], full[3], full[4]);
      if (entry) entries.push(entry);
      pendingSection = '';
      continue;
    }
    const header = line.match(/^\s+\.(\S+)\s*$/);
    if (header) {
      pendingSection = header[1];
      continue;
    }
    const cont = line.match(/^\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+)\s+(.+)$/);
    if (pendingSection && cont) {
      const entry = buildMapEntry(pendingSection, cont[1], cont[2], cont[3]);
      if (entry) entries.push(entry);
      pendingSection = '';
    }
  }
  return entries;
}

function buildMapEntry(sectionName, addrHex, sizeHex, tail) {
  const size = parseInt(sizeHex, 16);
  if (!Number.isFinite(size) || size <= 0) return null;
  const address = parseInt(addrHex, 16);
  const objectMatch = (tail || '').match(/^(.*?)(?:\s+\(([^()]+)\))?\s*$/);
  const objectFile = objectMatch ? String(objectMatch[1] || '').trim() : String(tail || '').trim();
  const symSuffix = objectMatch && objectMatch[2] ? objectMatch[2].trim() : '';
  const raw = sectionName.startsWith('.') ? sectionName.slice(1) : sectionName;
  const dotIdx = raw.indexOf('.');
  const root = dotIdx >= 0 ? raw.slice(0, dotIdx) : raw;
  const symbol = dotIdx >= 0 ? raw.slice(dotIdx + 1) : raw;
  return {
    root,
    section: sectionName,
    symbol: symSuffix || symbol,
    address,
    size,
    objectFile
  };
}

module.exports = { isLldMapText, parseLldMapEntries, parseMapEntries, buildMapEntry };
