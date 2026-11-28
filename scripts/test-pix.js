const assert = require('assert');
const {
  crc16Ccitt,
  normalizePixKey,
  buildPixBrCode,
} = require('../src/utils/pix');

// 1. Phone normalization to E.164 (+55...)
assert.strictEqual(normalizePixKey('(22) 99782-2626', 'phone'), '+5522997822626');
assert.strictEqual(normalizePixKey('5522997822626', 'phone'), '+5522997822626');
assert.strictEqual(normalizePixKey('+5522997822626', 'phone'), '+5522997822626');

// 2. CNPJ / CPF normalization (digits only)
assert.strictEqual(normalizePixKey('12.345.678/0001-99', 'cnpj'), '12345678000199');
assert.strictEqual(normalizePixKey('123.456.789-01', 'cpf'), '12345678901');

// 3. Email normalization
assert.strictEqual(normalizePixKey('  Financeiro@Casarao.com.br ', 'email'), 'financeiro@casarao.com.br');

// 4. BR Code structure + valid CRC16
const code = buildPixBrCode({
  key: '12.345.678/0001-99',
  keyType: 'cnpj',
  holder: 'Casarão do Luar',
  city: 'Cabo Frio',
  amount: 600,
  txid: 'CONCHAS0812',
});
assert(code.startsWith('000201'), 'BR Code must start with 000201');
assert(code.includes('br.gov.bcb.pix'), 'BR Code must contain GUI br.gov.bcb.pix');
assert(code.includes('011412345678000199'), 'BR Code must contain normalized CNPJ key');
assert(code.includes('5406600.00'), 'BR Code must contain formatted amount 600.00');
assert(code.includes('5915CASARAO DO LUAR'), 'BR Code must contain uppercase ASCII holder');
assert(code.includes('6009CABO FRIO'), 'BR Code must contain uppercase ASCII city');
assert(code.includes('CONCHAS0812'), 'BR Code must contain txid');

// Verify CRC16 matches last 4 chars
const payloadWithoutCrc = code.slice(0, -4);
const expectedCrc = crc16Ccitt(payloadWithoutCrc);
assert.strictEqual(code.slice(-4), expectedCrc, 'CRC16 suffix must match payload');

// 5. Missing key throws cleanly
let threw = false;
try {
  buildPixBrCode({ key: '', amount: 100 });
} catch (_) {
  threw = true;
}
assert.strictEqual(threw, true, 'empty key must throw');

console.log('All Pix BR Code tests passed!');
