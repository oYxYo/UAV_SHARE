/**
 * UAV 序列号（SN）格式：PP-MMMM-YYMM-NNNNNN-C
 * - PP：厂商/品牌（2，字母数字）
 * - MMMM：型号代码（4，字母数字）
 * - YYMM：生产年月（4，数字；MM=01–12）
 * - NNNNNN：流水号（6，数字）
 * - C：校验位（1，0-9A-Z；对前 16 位加权求和 mod 36）
 *
 * 不含分隔符共 17 字符；规范存储/比较使用带分隔符的大写形式。
 */

'use strict';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SN_BODY_RE = /^([A-Z0-9]{2})-([A-Z0-9]{4})-(\d{4})-(\d{6})-([A-Z0-9])$/;

function charValue(ch) {
  const i = ALPHABET.indexOf(String(ch).toUpperCase());
  return i;
}

/**
 * 对 16 位载荷（无分隔符、无校验位）计算校验位。
 * @param {string} payload16
 * @returns {string}
 */
function computeCheckDigit(payload16) {
  const s = String(payload16 || '').toUpperCase();
  if (!/^[A-Z0-9]{16}$/.test(s)) {
    throw new Error('invalid_sn_payload');
  }
  let sum = 0;
  for (let i = 0; i < s.length; i += 1) {
    sum += charValue(s[i]) * (i + 1);
  }
  return ALPHABET[sum % 36];
}

/**
 * 去掉分隔符并大写。
 * @param {string} raw
 * @returns {string}
 */
function stripSerialSeparators(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[-\s]/g, '');
}

/**
 * 将任意输入规范为 PP-MMMM-YYMM-NNNNNN-C；非法则返回 null。
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeSerialNumber(raw) {
  if (raw == null) return null;
  const compact = stripSerialSeparators(raw);
  if (compact.length !== 17) return null;
  const formatted = `${compact.slice(0, 2)}-${compact.slice(2, 6)}-${compact.slice(6, 10)}-${compact.slice(10, 16)}-${compact.slice(16, 17)}`;
  return isValidSerialNumber(formatted) ? formatted : null;
}

/**
 * @param {unknown} raw
 * @returns {boolean}
 */
function isValidSerialNumber(raw) {
  const s = String(raw || '')
    .trim()
    .toUpperCase();
  const m = SN_BODY_RE.exec(s);
  if (!m) return false;
  const yymm = m[3];
  const month = Number(yymm.slice(2, 4));
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  const payload16 = `${m[1]}${m[2]}${m[3]}${m[4]}`;
  try {
    return computeCheckDigit(payload16) === m[5];
  } catch {
    return false;
  }
}

/**
 * 生成合法 SN（用于 mock / 测试）。
 * @param {{ pp?: string, mmmm?: string, yymm?: string, nnnnnn?: string | number }} parts
 * @returns {string}
 */
function buildSerialNumber(parts = {}) {
  const pp = String(parts.pp || 'UA')
    .toUpperCase()
    .padEnd(2, '0')
    .slice(0, 2);
  const mmmm = String(parts.mmmm || '6F04')
    .toUpperCase()
    .padEnd(4, '0')
    .slice(0, 4);
  let yymm = String(parts.yymm || '');
  if (!/^\d{4}$/.test(yymm)) {
    const d = new Date();
    yymm = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  const n = Number(parts.nnnnnn);
  const nnnnnn = Number.isFinite(n)
    ? String(Math.max(0, Math.floor(n))).padStart(6, '0').slice(-6)
    : String(parts.nnnnnn || '000001')
        .replace(/\D/g, '')
        .padStart(6, '0')
        .slice(-6);
  const payload16 = `${pp}${mmmm}${yymm}${nnnnnn}`;
  const c = computeCheckDigit(payload16);
  return `${pp}-${mmmm}-${yymm}-${nnnnnn}-${c}`;
}

module.exports = {
  ALPHABET,
  computeCheckDigit,
  stripSerialSeparators,
  normalizeSerialNumber,
  isValidSerialNumber,
  buildSerialNumber,
};
