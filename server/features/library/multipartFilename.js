'use strict';

/**
 * Busboy 在分片未声明 charset 时，把 Content-Disposition 的 filename 按 Latin-1 读取。
 * 浏览器实际发送的是 UTF-8 字节，中文因此变成乱码，随后被文件名清理收成下划线。
 * 已经是 Unicode 或纯 ASCII 的名字保持不变。
 */
function decodeMultipartFilename(name) {
  const raw = String(name || '');
  if (!raw || !/[\u0080-\u00ff]/.test(raw)) return raw;
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD')) return raw;
  if (Buffer.from(decoded, 'utf8').toString('latin1') !== raw) return raw;
  return decoded;
}

module.exports = { decodeMultipartFilename };
