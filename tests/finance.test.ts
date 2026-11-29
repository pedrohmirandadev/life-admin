// Finance unit tests: statement parsing, categorisation helpers, no-float guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parseAmount, parseCsv, parseNubankAccountCsv, parseNubankCardCsv, parseOfx, detectSource } from '../worker/modules/finance-parse.ts';
import { builtinCategory } from '../worker/modules/finance-categorize.ts';
import { occurrencesBetween, nextOccurrence } from '../worker/modules/finance-recurring.ts';

test('parseAmount: dot and comma decimals become integer minor units', () => {
  assert.equal(parseAmount('-45.90'), -4590);
  assert.equal(parseAmount('45,90'), 4590);
  assert.equal(parseAmount('1.234,56'), 123456);
  assert.equal(parseAmount('1,234.56'), 123456);
  assert.equal(parseAmount('R$ -1.000,5'), -100050);
  assert.equal(parseAmount('+12'), 1200);
  assert.equal(parseAmount('0.07'), 7);
  assert.equal(parseAmount('1.234.567'), 123456700);
  assert.equal(parseAmount('-0,01'), -1);
  // too precise or ambiguous values are rejected, never guessed
  assert.throws(() => parseAmount('1.234'));
  assert.throws(() => parseAmount('12.3456'));
  assert.throws(() => parseAmount('abc'));
  assert.throws(() => parseAmount(''));
  // big values stay exact (no float rounding)
  assert.equal(parseAmount('90071992547409.91'), 9007199254740991);
});

test('csv reader handles quotes, BOM, CRLF and semicolons', () => {
  const rows = parseCsv('﻿a;b;c\r\n1;"x;y";"he said ""hi"""\r\n');
  assert.deepEqual(rows.map((r) => r.cells), [['a', 'b', 'c'], ['1', 'x;y', 'he said "hi"']]);
  assert.deepEqual(rows.map((r) => r.line), [1, 2]);
});

const ACCOUNT_CSV = [
  'Data,Valor,Identificador,Descrição',
  '03/11/2026,-45.90,aaaa-0001,Compra no débito - Padaria Exemplo',
  '04/11/2026,3500.00,aaaa-0002,Transferência recebida pelo Pix - Empresa Ficticia SA - 12.345.678/0001-90',
  '05/11/2026,"-1200,00",aaaa-0003,Pagamento de fatura',
  '06/11/2026,abc,aaaa-0004,Linha quebrada',
  '',
].join('\n');

test('Nubank account CSV: signed amounts, ids, payee cleaning, bad rows flagged', () => {
  assert.equal(detectSource(ACCOUNT_CSV), 'nubank_account_csv');
  const p = parseNubankAccountCsv(ACCOUNT_CSV);
  assert.equal(p.rows.length, 4);
  assert.deepEqual([p.rows[0]!.date, p.rows[0]!.amountMinor, p.rows[0]!.ref, p.rows[0]!.payee], ['2026-11-03', -4590, 'aaaa-0001', 'Padaria Exemplo']);
  assert.equal(p.rows[1]!.amountMinor, 350000);
  assert.equal(p.rows[1]!.payee, 'Empresa Ficticia SA');
  assert.equal(p.rows[2]!.amountMinor, -120000); // comma decimal in the same file
  assert.equal(p.rows[2]!.payee, 'Pagamento de fatura');
  assert.ok(p.rows[3]!.error);
  assert.equal(p.rows[3]!.line, 5);
});

const CARD_NEW = [
  'date,title,amount',
  '2026-11-02,Mercado Exemplo,152.30',
  '2026-11-02,Mercado Exemplo,152.30',
  '2026-11-05,Pagamento recebido,-1200.00',
  '2026-11-06,Estorno Loja,-20.00',
].join('\n');
const CARD_OLD = [
  'date,category,title,amount',
  '2026-11-02,supermercado,Mercado Exemplo,"152,30"',
  '2026-11-05,pagamento,Pagamento recebido,-1200.00',
].join('\n');

test('Nubank card CSV: both header variants, purchases negative, payments positive', () => {
  assert.equal(detectSource(CARD_NEW), 'nubank_card_csv');
  assert.equal(detectSource(CARD_OLD), 'nubank_card_csv');
  const a = parseNubankCardCsv(CARD_NEW);
  assert.deepEqual(a.rows.map((r) => r.amountMinor), [-15230, -15230, 120000, 2000]);
  assert.equal(a.rows[0]!.ref, null); // no ids in card files: the import layer hashes
  const b = parseNubankCardCsv(CARD_OLD);
  assert.deepEqual(b.rows.map((r) => [r.date, r.payee, r.amountMinor]), [['2026-11-02', 'Mercado Exemplo', -15230], ['2026-11-05', 'Pagamento recebido', 120000]]);
  // even if a payment is written positive it stays a positive credit
  const c = parseNubankCardCsv('date,title,amount\n2026-11-05,Pagamento recebido,1200.00');
  assert.equal(c.rows[0]!.amountMinor, 120000);
});

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252

<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<CURDEF>BRL
<BANKTRANLIST>
<DTSTART>20261101
<DTEND>20261130
<STMTTRN>
<TRXTYPE>DEBIT
<DTPOSTED>20261103120000[-3:BRT]
<TRNAMT>-45.90
<FITID>F001
<MEMO>COMPRA PADARIA EXEMPLO
</STMTTRN>
<STMTTRN>
<TRXTYPE>CREDIT
<DTPOSTED>20261104
<TRNAMT>3.500,00
<FITID>F002
<NAME>EMPRESA FICTICIA
<MEMO>SALARIO
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1234.56<DTASOF>20261130</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

const OFX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>BRL</CURDEF>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261102000000</DTPOSTED><TRNAMT>-152,30</TRNAMT><FITID>C1</FITID><NAME>MERCADO EXEMPLO &amp; CIA</NAME></STMTTRN>
<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261105000000</DTPOSTED><TRNAMT>1200.00</TRNAMT><FITID>C2</FITID><MEMO>Pagamento recebido</MEMO></STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>-980.50</BALAMT><DTASOF>20261106120000</DTASOF></LEDGERBAL>
</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

test('OFX 1.x SGML: transactions, FITID, comma and dot decimals, LEDGERBAL', () => {
  assert.equal(detectSource(OFX_SGML), 'ofx');
  const p = parseOfx(OFX_SGML);
  assert.deepEqual(p.rows.map((r) => [r.date, r.amountMinor, r.ref]), [['2026-11-03', -4590, 'F001'], ['2026-11-04', 350000, 'F002']]);
  assert.equal(p.rows[0]!.payee, 'COMPRA PADARIA EXEMPLO');
  assert.equal(p.rows[1]!.payee, 'EMPRESA FICTICIA');
  assert.deepEqual(p.balance, { amountMinor: 123456, date: '2026-11-30' });
});

test('OFX 2.x XML (credit card): entities decoded, negative LEDGERBAL', () => {
  assert.equal(detectSource(OFX_XML), 'ofx');
  const p = parseOfx(OFX_XML);
  assert.deepEqual(p.rows.map((r) => [r.date, r.amountMinor, r.ref]), [['2026-11-02', -15230, 'C1'], ['2026-11-05', 120000, 'C2']]);
  assert.equal(p.rows[0]!.payee, 'MERCADO EXEMPLO & CIA');
  assert.deepEqual(p.balance, { amountMinor: -98050, date: '2026-11-06' });
});

test('detectSource rejects unknown files', () => {
  assert.throws(() => detectSource('hello,world\n1,2'));
});

test('built-in categoriser: Brazilian keywords and card payments', () => {
  assert.equal(builtinCategory('IFD*iFood Restaurante', -3000), 'cat_eating_out');
  assert.equal(builtinCategory('Uber *Trip', -1800), 'cat_transport');
  assert.equal(builtinCategory('Posto Ipiranga', -9000), 'cat_transport');
  assert.equal(builtinCategory('Supermercado Carrefour', -9000), 'cat_groceries');
  assert.equal(builtinCategory('Pão de Açúcar', -9000), 'cat_groceries');
  assert.equal(builtinCategory('Netflix.com', -4490), 'cat_subscriptions');
  assert.equal(builtinCategory('Drogasil 123', -4490), 'cat_health');
  assert.equal(builtinCategory('Pagamento de fatura', -120000), 'cat_card_payment');
  assert.equal(builtinCategory('Pagamento recebido', 120000), 'cat_card_payment');
  assert.equal(builtinCategory('Qualquer coisa', 5000), 'cat_income');
  assert.equal(builtinCategory('Qualquer coisa', -5000), 'cat_other');
  assert.equal(builtinCategory('Loja 99 Ofertas', -5000), 'cat_other'); // "99" alone is not the ride app
  assert.equal(builtinCategory('99 Pop', -1500), 'cat_transport');
});

test('recurrence: monthly on the 31st clamps; yearly keeps its month; next-due', () => {
  assert.deepEqual(occurrencesBetween({ day: 31, interval: 1, start: '2026-01-31' }, '2026-02-01', '2026-04-30'), ['2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(occurrencesBetween({ day: 15, interval: 12, start: '2025-03-15' }, '2026-01-01', '2027-12-31'), ['2026-03-15', '2027-03-15']);
  assert.deepEqual(occurrencesBetween({ day: 10, interval: 1, start: '2026-12-01' }, '2026-11-01', '2027-01-31'), ['2026-12-10', '2027-01-10']);
  assert.equal(nextOccurrence({ day: 31, interval: 1, start: '2026-01-31' }, '2026-02-28'), '2026-02-28');
  assert.equal(nextOccurrence({ day: 31, interval: 1, start: '2026-01-31' }, '2026-03-01'), '2026-03-31');
  assert.equal(nextOccurrence({ day: 5, interval: 12, start: '2026-06-05' }, '2026-11-29'), '2027-06-05');
});

test('no float money: finance code never calls parseFloat or toFixed on amounts', () => {
  const dir = new URL('../worker/modules/', import.meta.url);
  const files = readdirSync(dir).filter((f) => /^finance.*\.ts$/.test(f));
  assert.ok(files.length >= 4);
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /parseFloat|\.toFixed\(|Number\.parseFloat/, `${f} must not use float parsing/formatting`);
  }
});
