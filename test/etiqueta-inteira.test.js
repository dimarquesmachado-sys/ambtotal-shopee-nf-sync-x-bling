'use strict';
// A ETIQUETA INTERROMPIDA (16/12/2026, auditoria do Codex A260): "um documento de 203 bytes com início de ZPL e sem término
// retornou formato ZPL e origem de documento disponível". Bastava um marcador de ZPL; o PDF só precisava começar com %PDF; no
// ZIP o nome .txt bastava e só o 1º arquivo era lido; o HTTP do download não decidia. Roda o código de PRODUÇÃO
// (modules/shopee-api: _extraiEtiqueta e o etiquetaPedido com a Shopee falsa), sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
const zlib = require('zlib');
const AdmZip = require('adm-zip');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etq-inteira-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
process.env.SHOPEE_ESPERA_DOC_MS = '1';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* o download falso devolve `dl` (status + corpo) */
let dl = { status: 200, corpo: Buffer.from('') };
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => String(corpo), buffer: async () => Buffer.isBuffer(corpo) ? corpo : Buffer.from(corpo), json: async () => JSON.parse(corpo) });
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: async (url) => {
  const p = new URL(url).pathname;
  if (p === '/api/v2/logistics/get_shipping_document_parameter') return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1', suggest_shipping_document_type: 'THERMAL_AIR_WAYBILL' }] } }));
  if (p === '/api/v2/order/get_order_detail') return resp(200, JSON.stringify({ error: '', response: { order_list: [{ package_list: [{ package_number: 'PKG1' }] }] } }));
  if (p === '/api/v2/logistics/download_shipping_document') return resp(dl.status, dl.corpo);
  return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1', status: 'READY' }] } }));
} };
const shopee = require('../modules/shopee-api');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const X = shopee._extraiEtiqueta;
const _zplLike = (b) => /\^XA[\s\S]*\^XZ/.test(b.toString('latin1'));

const LOGO = '~DGR:LOGO.GRF,400,10,' + 'F'.repeat(800) + '\n';
const ZPL = LOGO + '^XA^FO10,10^XGR:LOGO.GRF^FS^FD' + 'x'.repeat(150) + '^FS^XZ';
const CORTADO = ('^XA^FO10,10^FD' + 'x'.repeat(200)).slice(0, 203);
const PDF = Buffer.from('%PDF-1.4\n' + 'x'.repeat(300) + '\n%%EOF\n');
const PDF_CORTADO = Buffer.from('%PDF-1.4\n' + 'x'.repeat(300));
/* ZIP "streaming": tamanhos zerados no cabeçalho LOCAL (bit 3) e certos só no diretório central — como a Shopee manda */
function zipStreaming(arqs) {
  const locais = [], centrais = []; let off = 0;
  for (const [nome, dados] of arqs) {
    const comp = zlib.deflateRawSync(dados), n = Buffer.from(nome), crc = zlib.crc32(dados) >>> 0;
    const L = Buffer.alloc(30); L.writeUInt32LE(0x04034b50, 0); L.writeUInt16LE(20, 4); L.writeUInt16LE(8, 6); L.writeUInt16LE(8, 8); L.writeUInt16LE(n.length, 26);
    const D = Buffer.alloc(16); D.writeUInt32LE(0x08074b50, 0); D.writeUInt32LE(crc, 4); D.writeUInt32LE(comp.length, 8); D.writeUInt32LE(dados.length, 12);
    const C = Buffer.alloc(46); C.writeUInt32LE(0x02014b50, 0); C.writeUInt16LE(20, 4); C.writeUInt16LE(20, 6); C.writeUInt16LE(8, 8); C.writeUInt16LE(8, 10);
    C.writeUInt32LE(crc, 16); C.writeUInt32LE(comp.length, 20); C.writeUInt32LE(dados.length, 24); C.writeUInt16LE(n.length, 28); C.writeUInt32LE(off, 42);
    locais.push(L, n, comp, D); centrais.push(C, n); off += 30 + n.length + comp.length + 16;
  }
  const cd = Buffer.concat(centrais);
  const E = Buffer.alloc(22); E.writeUInt32LE(0x06054b50, 0); E.writeUInt16LE(arqs.length, 8); E.writeUInt16LE(arqs.length, 10); E.writeUInt32LE(cd.length, 12); E.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, E]);
}

(async () => {
  /* a régua */
  ok(X(Buffer.from(ZPL)).formato === 'zpl', 'ZPL inteiro, com o logotipo (~DG) antes do 1º ^XA, segue valendo');
  let r = X(Buffer.from(CORTADO));
  ok(!r.formato && /cortado/.test(r.erro), 'Codex A260: o ZPL de 203 bytes sem o ^XZ não é etiqueta (' + JSON.stringify(r.erro) + ')');
  ok(!X(Buffer.from('^XA^FDa^FS^XZ^XA^FDb')).formato, 'ZPL com o 2º volume cortado não é etiqueta');
  ok(!X(Buffer.from('^FO10,10^FD' + 'x'.repeat(100))).formato, 'um marcador solto (^FO/^FD) não é etiqueta');
  ok(X(PDF).formato === 'pdf' && !X(PDF_CORTADO).formato, 'Codex A260: PDF só com o %%EOF do fim');

  /* o ZIP */
  ok(X(zipStreaming([['thermal_zpl_shipping_label.txt', Buffer.from(ZPL)]])).formato === 'zpl', 'o ZIP em modo streaming (tamanhos só no diretório central) continua funcionando');
  r = X(zipStreaming([['aviso.txt', Buffer.from('Atencao: confira o pacote antes de postar.')], ['thermal_zpl_shipping_label.txt', Buffer.from(ZPL)]]));
  ok(r.formato === 'zpl' && r.arquivo === 'thermal_zpl_shipping_label.txt', 'Codex A260: o aviso em texto ANTES da etiqueta não ganha — acha a etiqueta no conjunto (' + JSON.stringify(r.arquivo || r.erro) + ')');
  r = X(zipStreaming([['label.txt', Buffer.from(CORTADO)]]));
  ok(!r.formato, 'Codex A260: o NOME .txt não basta — o ZPL cortado dentro do ZIP não é etiqueta');
  const zipBom = zipStreaming([['label.txt', Buffer.from(ZPL)]]);
  r = X(zipBom.slice(0, zipBom.length - 30));
  ok(!r.formato && /zip/.test(r.erro), 'Codex A260: ZIP cortado (sem o diretório central) não vira etiqueta (' + JSON.stringify(r.erro) + ')');
  { const z = Buffer.from(zipBom); const cd = z.readUInt32LE(z.length - 22 + 16); z.writeUInt32LE((z.readUInt32LE(cd + 16) ^ 1) >>> 0, cd + 16);
    ok(!X(z).formato, 'ZIP com CRC que não confere não é etiqueta'); }
  { /* o fluxo comprimido interrompido, com o diretório "conferindo" com o pedaço (tamanho e CRC do pedaço): só a descompressão
       INTEIRA percebe — a de antes ("sync flush") devolvia o pedaço */
    const cauda = Array.from({ length: 400 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7919 + 13) % 36]).join('');   /* o que vem depois do ^XZ some no corte */
    const dados = Buffer.from(ZPL + '\n' + cauda), comp = zlib.deflateRawSync(dados), corte = comp.slice(0, comp.length - 6);
    const pedaco = zlib.inflateRawSync(corte, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    const z = zipStreaming([['label.txt', dados]]);
    const n = 'label.txt'.length, ini = 30 + n;
    const novo = Buffer.concat([z.slice(0, ini), corte, z.slice(ini + comp.length)]);
    const cd2 = novo.readUInt32LE(novo.length - 22 + 16) - (comp.length - corte.length);
    novo.writeUInt32LE(cd2, novo.length - 22 + 16);
    novo.writeUInt32LE((zlib.crc32(pedaco) >>> 0), cd2 + 16); novo.writeUInt32LE(corte.length, cd2 + 20); novo.writeUInt32LE(pedaco.length, cd2 + 24);
    ok(_zplLike(pedaco) && !X(novo).formato, 'Codex A260: fluxo comprimido interrompido não vira etiqueta (mesmo com o diretório conferindo com o pedaço)'); }
  { /* Codex #39: ZIP "stored" (sem compressão) com o ZPL dentro e um campo extra grande — o corpo tem ^XA...^XZ, mas é o
       contêiner: sai a etiqueta de dentro, não o ZIP */
    const z = new AdmZip(); z.addFile('label.txt', Buffer.from(ZPL)); const e0 = z.getEntries()[0]; e0.header.method = 0; e0.extra = Buffer.alloc(9004, 0x20);
    const b = z.toBuffer(); const r2 = X(b);
    ok(b.toString('latin1').indexOf('^XA') >= 0 && r2.formato === 'zpl' && r2.conteudo.toString() === ZPL, 'Codex #39: o ZIP com o ZPL guardado sem compressão sai como a etiqueta de dentro (' + (r2.conteudo ? r2.conteudo.length : r2.erro) + ' bytes)'); }
  { const z = new AdmZip(); z.addFile('label.pdf', PDF); ok(X(z.toBuffer()).formato === 'pdf', 'o ZIP comum (adm-zip) com PDF inteiro segue'); }

  /* o download inteiro: o HTTP decide */
  dl = { status: 500, corpo: Buffer.from(ZPL) };
  let e = null; try { await shopee.etiquetaPedido(loja, 'SN1', null, true); } catch (x) { e = x; }
  ok(e, 'Codex A260: corpo com cara de etiqueta e HTTP 500 não é etiqueta');
  dl = { status: 200, corpo: Buffer.from(CORTADO) };
  e = null; try { await shopee.etiquetaPedido(loja, 'SN1', null, true); } catch (x) { e = x; }
  ok(e, 'Codex A260: o documento interrompido não sai do etiquetaPedido como disponível');
  dl = { status: 200, corpo: Buffer.from(ZPL) };
  const bom = await shopee.etiquetaPedido(loja, 'SN1', null, true);
  ok(bom && bom.formato === 'zpl' && bom.conteudo.toString() === ZPL, 'a etiqueta inteira com HTTP 200 sai');

  if (falhas) { console.log('\n=== ' + falhas + ' FALHA(S)'); process.exit(1); }
  console.log('\n=== TODOS OS CASOS PASSARAM — etiqueta da Shopee só inteira (ZPL fechado, PDF com %%EOF, ZIP íntegro, HTTP 2xx)');
})().catch((e) => { console.error('FALHOU:', e && e.stack || e); process.exit(1); });
