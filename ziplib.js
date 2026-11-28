'use strict';
/* RedFilm 自带的最小 ZIP（仅 store 模式，无压缩）
 * 用途：.redfilm 备份包 = manifest.json + media/...
 * 不依赖任何第三方库；单文件读入内存写出，峰值 = 最大单文件。
 */
const fs = require('fs');

let TABLE = null;
function crc32(buf) {
  if (!TABLE) {
    TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c;
    }
  }
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (~c) >>> 0;
}

function dosDateTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

/**
 * @param {string} dest 输出 .redfilm 路径
 * @param {Array<{name:string, data?:Buffer, filePath?:string}>} entries
 */
function writeZip(dest, entries) {
  const fd = fs.openSync(dest, 'w');
  let offset = 0;
  const central = [];
  const now = dosDateTime(new Date());
  try {
    for (const e of entries) {
      const data = e.data !== undefined ? Buffer.from(e.data) : fs.readFileSync(e.filePath);
      const name = Buffer.from(String(e.name).replace(/\\/g, '/'), 'utf8');
      const crc = crc32(data);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名
      lh.writeUInt16LE(0, 8); // store
      lh.writeUInt16LE(now.time, 10);
      lh.writeUInt16LE(now.date, 12);
      lh.writeUInt32LE(crc, 14);
      lh.writeUInt32LE(data.length, 18);
      lh.writeUInt32LE(data.length, 22);
      lh.writeUInt16LE(name.length, 26);
      lh.writeUInt16LE(0, 28);
      fs.writeSync(fd, lh);
      fs.writeSync(fd, name);
      fs.writeSync(fd, data);
      central.push({ name, crc, size: data.length, offset });
      offset += 30 + name.length + data.length;
    }
    const cdStart = offset;
    for (const c of central) {
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(20, 4);
      ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(0x0800, 8);
      ch.writeUInt16LE(0, 10);
      ch.writeUInt16LE(now.time, 12);
      ch.writeUInt16LE(now.date, 14);
      ch.writeUInt32LE(c.crc, 16);
      ch.writeUInt32LE(c.size, 20);
      ch.writeUInt32LE(c.size, 24);
      ch.writeUInt16LE(c.name.length, 28);
      ch.writeUInt16LE(0, 30);
      ch.writeUInt16LE(0, 32);
      ch.writeUInt16LE(0, 34);
      ch.writeUInt16LE(0, 36);
      ch.writeUInt32LE(0, 38);
      ch.writeUInt32LE(c.offset, 42);
      fs.writeSync(fd, ch);
      fs.writeSync(fd, c.name);
      offset += 46 + c.name.length;
    }
    const cdSize = offset - cdStart;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    fs.writeSync(fd, eocd);
  } finally {
    fs.closeSync(fd);
  }
  return { bytes: fs.statSync(dest).size, count: entries.length };
}

function readZipList(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65558);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let i = -1;
    for (let p = tail.length - 22; p >= 0; p--) {
      if (tail.readUInt32LE(p) === 0x06054b50) { i = p; break; }
    }
    if (i < 0) throw new Error('不是有效 zip');
    const count = tail.readUInt16LE(i + 10);
    const cdOffset = tail.readUInt32LE(i + 16);
    const cd = Buffer.alloc(size - cdOffset);
    fs.readSync(fd, cd, 0, cd.length, cdOffset);
    const out = [];
    let p = 0;
    for (let k = 0; k < count; k++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('中央目录损坏');
      const method = cd.readUInt16LE(p + 10);
      const compSize = cd.readUInt32LE(p + 20);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const cmtLen = cd.readUInt16LE(p + 32);
      const localOff = cd.readUInt32LE(p + 42);
      const name = cd.slice(p + 46, p + 46 + nameLen).toString('utf8');
      out.push({ name, method, compSize, localOff });
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return { fd, entries: out, close: () => fs.closeSync(fd) };
  } catch (e) {
    try { fs.closeSync(fd); } catch (_) {}
    throw e;
  }
}

function extractEntry(z, entry, dest) {
  if (entry.method !== 0) throw new Error('只支持未压缩条目：' + entry.name);
  const head = Buffer.alloc(30);
  fs.readSync(z.fd, head, 0, 30, entry.localOff);
  if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('本地头损坏：' + entry.name);
  const nameLen = head.readUInt16LE(26);
  const extraLen = head.readUInt16LE(28);
  const dataStart = entry.localOff + 30 + nameLen + extraLen;
  const fileSize = fs.fstatSync(z.fd).size;
  let remain = fileSize - dataStart;
  if (entry.compSize > 0) remain = Math.min(remain, entry.compSize);
  const chunk = 1 << 20;
  const buf = Buffer.alloc(Math.min(chunk, Math.max(1, remain)));
  const out = fs.openSync(dest, 'w');
  let pos = dataStart, left = remain;
  try {
    while (left > 0) {
      const n = fs.readSync(z.fd, buf, 0, Math.min(buf.length, left), pos);
      if (!n) break;
      fs.writeSync(out, buf, 0, n);
      pos += n; left -= n;
    }
  } finally {
    fs.closeSync(out);
  }
  return remain - left;
}

function readEntryData(z, entry) {
  if (entry.method !== 0) throw new Error('只支持未压缩条目：' + entry.name);
  const head = Buffer.alloc(30);
  fs.readSync(z.fd, head, 0, 30, entry.localOff);
  const nameLen = head.readUInt16LE(26);
  const extraLen = head.readUInt16LE(28);
  const dataStart = entry.localOff + 30 + nameLen + extraLen;
  const buf = Buffer.alloc(entry.compSize);
  fs.readSync(z.fd, buf, 0, entry.compSize, dataStart);
  return buf;
}

module.exports = { writeZip, readZipList, extractEntry, readEntryData, crc32 };
