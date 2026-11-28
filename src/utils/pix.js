/**
 * Official Banco Central do Brasil Pix BR Code (EMVCo QRCPS-MPM) generator.
 * Pure JS, zero external dependencies.
 */

function emvField(id, value) {
  const str = String(value);
  return `${id}${String(str.length).padStart(2, '0')}${str}`;
}

function crc16Ccitt(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function normalizePixKey(key, keyType = 'random') {
  const raw = String(key || '').trim();
  if (!raw) return '';
  if (keyType === 'cpf' || keyType === 'cnpj') {
    return raw.replace(/\D/g, '');
  }
  if (keyType === 'phone') {
    if (raw.startsWith('+')) {
      return '+' + raw.slice(1).replace(/\D/g, '');
    }
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) {
      return `+55${digits}`;
    }
    if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
      return `+${digits}`;
    }
    return digits ? `+${digits}` : '';
  }
  if (keyType === 'email') {
    return raw.toLowerCase();
  }
  return raw;
}

function sanitizeEmvText(text, maxLen, fallback) {
  const cleaned = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeTxid(txid) {
  const cleaned = String(txid || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 25);
  return cleaned || '***';
}

function buildPixBrCode({ key, keyType = 'random', holder = 'Casarao do Luar', city = 'Cabo Frio', amount = null, txid = '' } = {}) {
  const normalizedKey = normalizePixKey(key, keyType);
  if (!normalizedKey) {
    throw new Error('Chave Pix não configurada.');
  }
  const merchantName = sanitizeEmvText(holder, 25, 'CASARAO DO LUAR');
  const merchantCity = sanitizeEmvText(city, 15, 'CABO FRIO');
  const cleanTxid = sanitizeTxid(txid);

  const merchantAccountInfo =
    emvField('00', 'br.gov.bcb.pix') +
    emvField('01', normalizedKey);

  let payload =
    emvField('00', '01') +
    emvField('26', merchantAccountInfo) +
    emvField('52', '0000') +
    emvField('53', '986');

  const numAmount = amount != null && amount !== '' ? Number(amount) : null;
  if (numAmount != null && Number.isFinite(numAmount) && numAmount > 0) {
    payload += emvField('54', numAmount.toFixed(2));
  }

  payload +=
    emvField('58', 'BR') +
    emvField('59', merchantName) +
    emvField('60', merchantCity) +
    emvField('62', emvField('05', cleanTxid)) +
    '6304';

  return payload + crc16Ccitt(payload);
}

module.exports = {
  emvField,
  crc16Ccitt,
  normalizePixKey,
  sanitizeEmvText,
  sanitizeTxid,
  buildPixBrCode,
};
