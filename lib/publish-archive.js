'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}

// A standard UTF-8, DEFLATE ZIP. Limits are checked before constructing the HTTP body.
function createPublishArchive(files, digest) {
  const chunks = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const file of files) {
    const content = fs.readFileSync(file.source);
    if (content.length !== file.size || digest(content) !== file.sha256) {
      throw new Error('发布文件在预检后发生变化：' + file.source);
    }
    const compressed = zlib.deflateRawSync(content);
    const name = Buffer.from(file.path, 'utf8');
    if (name.length > 65535) throw new Error('ZIP 文件路径过长：' + file.path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12); // 1980-01-01
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directorySize += central.length + name.length;
    if (offset + directorySize + 22 >= 199000000) throw new Error('发布 ZIP 必须小于 199 MB。');
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}

module.exports = { createPublishArchive };
