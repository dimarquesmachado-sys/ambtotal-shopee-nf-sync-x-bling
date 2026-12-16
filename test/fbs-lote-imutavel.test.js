'use strict';
/* 16/12/2026 — auditoria do Codex (A237, A238, A239, A240, A246): a importação dos XMLs do Shopee Full.
   - A237: a confirmação de um lote dava baixa nas notas do lote SEGUINTE (o ZIP era sobrescrito no mesmo nome);
   - A238: uma busca curta substituía as pendentes antigas;
   - A239: a falha no disco era confirmada como "marcado" e o registro cortado virava histórico vazio;
   - A240: ZIP ilegível virava "zero notas, em dia";
   - A246: falha de geração, consulta ou download aparecia como rodada limpa.
   Exercita o módulo de produção (modules/fbs-nf.js) com a Shopee e o download simulados. */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const AdmZip = require('adm-zip');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fbs-lote-'));
process.env.FBS_STATUS_ESPERA_MS = '1';
process.env.FBS_STATUS_MAX_TENT = '3';
delete process.env.FBS_ENVIAR_CNPJ;

/* o download do ZIP (node-fetch) — trocado ANTES de carregar o módulo */
let baixar = () => null;   // (link) => Buffer | null (null = HTTP 500)
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true,
  exports: async (link) => { const b = baixar(link); return b ? { ok: true, status: 200, arrayBuffer: async () => b } : { ok: false, status: 500 }; } };

const shopee = require('../modules/shopee-api');
const fbs = require('../modules/fbs-nf');
const NF_DIR = fbs.NF_DIR;
const LOJA = { key: 'amb', prefixo: 'AMB_SYNC', fbs: 'sim' };

const CNPJ = '12345678000199';
const chave = (n) => ('35261' + '2' + CNPJ + '55' + '001' + String(n).padStart(9, '0') + '1' + '12345678').slice(0, 44).padEnd(44, '0');
const xml = (n, tp = '1') => Buffer.from(`<NFe><infNFe Id="NFe${chave(n)}"><ide><tpNF>${tp}</tpNF></ide><emit><CNPJ>${CNPJ}</CNPJ><xNome>AMB</xNome></emit><det><prod><xProd>x</xProd><xPed>2612PED${n}</xPed></prod></det></infNFe></NFe>`);
const zipDe = (ns) => { const z = new AdmZip(); for (const n of ns) z.addFile('NFe' + chave(n) + '.xml', xml(n)); return z.toBuffer(); };

/* a Shopee: cada tipo vira uma tarefa; o comportamento de cada etapa é configurável */
let cfg;
function shopeeNormal(notas) {
  cfg = { gerarRecusa: new Set(), consultaRecusa: 0, downloadRecusa: 0, zips: { 41: zipDe(notas) } };
}
shopee.shopeeApiCall = async (loja, api, metodo, body) => {
  if (/generate_fbs_invoices$/.test(api)) {
    const t = body.batch_download.document_type;
    if (cfg.gerarRecusa.has(t)) return { ok: false, data: { error: 'error_param', message: 'tipo ' + t + ' recusado' } };
    return { ok: true, data: { result_list: [{ request_id: t === 4 ? 41 : 50 + t }] } };
  }
  if (/get_fbs_invoices_result$/.test(api)) {
    if (cfg.consultaRecusa > 0) { cfg.consultaRecusa--; return { ok: false, data: { error: 'error_server' } }; }
    return { ok: true, data: { result_list: body.request_id_list.request_id.map((id) => ({ request_id: id, status: 'AVAILABLE' })) } };
  }
  if (/download_fbs_invoices$/.test(api)) {
    if (cfg.downloadRecusa > 0) { cfg.downloadRecusa--; return { ok: false, data: { error: 'error_server' } }; }
    return { ok: true, data: { response: body.request_id_list.request_id.map((id) => ({ request_id: id, file_link: 'http://cdn/' + id })) } };
  }
  throw new Error('chamada inesperada ' + api);
};
baixar = (link) => { const id = Number(link.split('/').pop()); return cfg.zips[id] === undefined ? null : cfg.zips[id]; };

const lotes = () => fbs.lotesDe('amb', 'saida');
const chavesDe = (nome) => { const l = fbs.lerLote(nome); assert.ok(l.ok, 'lote legível: ' + nome); return l.chaves.slice().sort(); };

(async () => {
  process.env.FBS_DOC_TYPES = '4';

  /* ═══ A237 — a confirmação de um lote dá baixa só no que ele tem ═══ */
  shopeeNormal([1]);
  let r = await fbs.rotina(LOJA, { dias: 1 });
  assert.strictEqual(r.rodada.estado, 'completa', 'rodada sem falta é completa: ' + JSON.stringify(r.rodada));
  assert.strictEqual(r.alerta, null);
  const L1 = r.arquivos.saida.nome;
  assert.ok(/^amb-saida-v\d+-[0-9a-z]+\.zip$/.test(L1), 'o lote tem a versão no nome: ' + L1);
  let e = fbs.estadoAtual(LOJA);
  assert.ok(e.precisa && e.novas_saida === 1 && e.arquivo_saida === L1, 'a extensão vê o lote 1');

  shopeeNormal([1, 2]);                               // o cron acha a 2 enquanto a extensão processa o lote 1
  r = await fbs.rotina(LOJA, {});
  const L2 = r.arquivos.saida.nome;
  assert.notStrictEqual(L2, L1, 'a busca seguinte publica OUTRO lote (o 1 não muda)');
  assert.deepStrictEqual(chavesDe(L1), [chave(1)], 'o lote 1 continua só com a nota 1');
  assert.deepStrictEqual(chavesDe(L2), [chave(1), chave(2)].sort());

  let c = fbs.confirmarLote('amb', L1);               // a extensão confirma o que ELA baixou
  assert.ok(c.ok && c.marcadas.adicionadas === 1, 'Codex A237: a confirmação do lote 1 marcou ' + JSON.stringify(c));
  e = fbs.estadoAtual(LOJA);
  assert.ok(e.precisa && e.novas_saida === 1 && e.arquivo_saida === L2, 'Codex A237: a nota 2 segue pendente: ' + JSON.stringify(e));
  c = fbs.confirmarLote('amb', L1);
  assert.ok(c.ok && c.marcadas.adicionadas === 0, 'confirmar de novo (outra aba) não soma');

  c = fbs.confirmarLote('amb', 'amb-saida-v1-zzzz.zip');
  assert.ok(!c.ok && c.status === 409 && c.expirado, 'lote desconhecido/expirado pede nova conferência: ' + JSON.stringify(c));

  /* ═══ A238 — a busca curta não substitui as pendentes ═══ */
  shopeeNormal([3]);                                  // um dia, só a nota 3 — a 2 segue pendente
  r = await fbs.rotina(LOJA, { dias: 1 });
  const L3 = r.arquivos.saida.nome;
  assert.deepStrictEqual(chavesDe(L3), [chave(2), chave(3)].sort(), 'Codex A238: o lote novo leva a pendente anterior + a nova');
  e = fbs.estadoAtual(LOJA);
  assert.ok(e.novas_saida === 2, 'as duas pendentes aparecem');
  shopeeNormal([3]);                                  // nada novo: não publica outro lote
  r = await fbs.rotina(LOJA, { dias: 1 });
  assert.ok(!r.arquivos.saida && lotes()[0] === L3, 'sem nota nova, o lote vigente segue o mesmo');
  c = fbs.confirmarLote('amb', L3);
  assert.ok(c.ok && c.marcadas.adicionadas === 2);
  e = fbs.estadoAtual(LOJA);
  assert.ok(!e.precisa && e.novas_saida === 0, 'tudo confirmado: nada pendente');

  /* os mais velhos saem do disco (ficam LOTES_MANTER) */
  for (let i = 10; i < 10 + fbs.LOTES_MANTER + 2; i++) { shopeeNormal([i]); await fbs.rotina(LOJA, {}); }
  assert.strictEqual(lotes().length, fbs.LOTES_MANTER, 'ficam só os últimos ' + fbs.LOTES_MANTER + ' lotes');
  assert.ok(!fs.existsSync(path.join(NF_DIR, L1)), 'o lote 1 saiu do disco');
  for (const n of lotes()) fbs.confirmarLote('amb', n);

  /* ═══ A239 — o registro que não grava sobe como erro; o ilegível fica intacto ═══ */
  shopeeNormal([30]);
  r = await fbs.rotina(LOJA, {});
  const L30 = r.arquivos.saida.nome;
  const arqImp = path.join(NF_DIR, '_importado-amb.json');
  const antes = fs.readFileSync(arqImp, 'utf8');
  const ren = fs.renameSync;
  fs.renameSync = (a, b) => { if (String(b).endsWith('_importado-amb.json')) { const x = new Error('ENOSPC: no space left on device'); x.code = 'ENOSPC'; throw x; } return ren(a, b); };
  assert.throws(() => fbs.confirmarLote('amb', L30), /não consegui gravar o registro/, 'Codex A239: disco cheio não vira "marcado"');
  fs.renameSync = ren;
  assert.strictEqual(fs.readFileSync(arqImp, 'utf8'), antes, 'o registro ficou como estava');
  assert.ok(!fs.existsSync(arqImp + '.tmp'), 'o temporário não fica pra trás');
  assert.strictEqual(fbs.estadoAtual(LOJA).novas_saida, 1, 'a nota segue pendente (repetir só o registro)');

  fs.writeFileSync(arqImp, antes.slice(0, Math.floor(antes.length / 2)));   // cortado
  const cortado = fs.readFileSync(arqImp, 'utf8');
  assert.throws(() => fbs.lerImportadas('amb'), /ilegível/, 'Codex A239: registro cortado NÃO é histórico vazio');
  assert.throws(() => fbs.confirmarLote('amb', L30), /ilegível/);
  assert.throws(() => fbs.estadoAtual(LOJA), /ilegível/, 'o estado não diz "tudo novo" com o registro ilegível');
  assert.strictEqual(fs.readFileSync(arqImp, 'utf8'), cortado, 'o arquivo ilegível fica intacto, pra recuperação');
  fs.writeFileSync(arqImp, antes);
  fs.unlinkSync(arqImp);
  assert.deepStrictEqual(fbs.lerImportadas('amb').saida, [], 'só o arquivo que NÃO existe é histórico vazio');
  fs.writeFileSync(arqImp, antes);

  /* ═══ A240 — ZIP ilegível não vira "em dia" ═══ */
  shopeeNormal([31]);
  cfg.zips[41] = Buffer.from('isto não é um zip');
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado !== 'completa' && /ilegível/.test(r.alerta || ''), 'Codex A240: ZIP baixado ilegível acusa: ' + JSON.stringify(r.rodada));
  assert.strictEqual(lotes()[0], L30, 'nada publicado: o lote anterior segue');

  shopeeNormal([32]);                                 // Codex #38: o ZIP abre, mas um XML não tem chave e outro não tem tpNF
  { const z = new AdmZip(); z.addFile('ok.xml', xml(32)); z.addFile('semchave.xml', Buffer.from('<NFe><ide><tpNF>1</tpNF></ide>'));
    z.addFile('semtipo.xml', Buffer.from('<NFe><infNFe Id="NFe' + chave(33) + '"><ide>')); cfg.zips[41] = z.toBuffer(); }
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'parcial' && r.rodada.faltantes.ilegivel.length === 2 && /ilegível/.test(r.alerta || ''), 'Codex #38: XML sem chave/tpNF não deixa a rodada "completa": ' + JSON.stringify(r.rodada));
  const L32 = r.arquivos.saida.nome;
  fbs.confirmarLote('amb', L32);
  fs.unlinkSync(path.join(NF_DIR, L32));

  fs.writeFileSync(path.join(NF_DIR, L30), Buffer.from('PK cortado'));      // o lote em disco corrompe
  e = fbs.estadoAtual(LOJA);
  assert.ok(e.ok && !e.arquivo_saida && e.lote_ilegivel && /ilegível/.test(e.alerta || ''), 'Codex A240: o estado acusa o lote ilegível e não oferece download: ' + JSON.stringify(e));
  c = fbs.confirmarLote('amb', L30);
  assert.ok(!c.ok && c.status === 409 && c.ilegivel, 'Codex A240: lote ilegível não dá baixa');

  /* ═══ A246 — falha de geração, consulta ou download não é rodada limpa ═══ */
  process.env.FBS_DOC_TYPES = '4,1';
  shopeeNormal([40]);
  cfg.gerarRecusa.add(1);                             // um tipo recusado, o outro baixa
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'parcial' && r.rodada.faltantes.gerar[0].tipo === 1 && /tipo 1/.test(r.alerta), 'Codex A246: tipo recusado na geração = rodada parcial: ' + JSON.stringify(r.rodada));
  assert.ok(r.arquivos.saida, 'o que baixou é publicado mesmo assim');
  const integra = fbs.lerRodada('amb').ultima_integra;

  process.env.FBS_DOC_TYPES = '4';
  shopeeNormal([41]);
  cfg.downloadRecusa = 2;                             // o download recusado (e a nova tentativa também)
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'falha' && r.rodada.faltantes.download.length === 1 && /FALHOU/.test(r.alerta), 'Codex A246: download recusado = falha, mesmo com zero novas: ' + JSON.stringify(r.rodada));
  assert.strictEqual(r.rodada.ultima_integra, integra, 'a última íntegra não anda com rodada falha');
  e = fbs.estadoAtual(LOJA);
  assert.ok(/FALHOU/.test(e.alerta || '') && 'aviso_prazo' in e && e.rodada.estado === 'falha', 'Codex A246: com lote em disco, o estado diz a falha (e leva o aviso de prazo)');

  shopeeNormal([41]);
  cfg.downloadRecusa = 1;                             // só a 1ª recusa: a nova tentativa da tarefa resolve
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'completa' && r.arquivos.saida, 'a nova tentativa do download que falhou fecha a rodada: ' + JSON.stringify(r.rodada));
  assert.ok(r.rodada.ultima_integra > integra);

  shopeeNormal([42]);
  cfg.consultaRecusa = 99;                            // a consulta da tarefa recusada sempre
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'falha' && r.rodada.faltantes.consulta > 0 && /consulta/.test(r.alerta), 'Codex A246: consulta recusada não é "nada baixado no período": ' + JSON.stringify(r.rodada));

  shopeeNormal([]);
  cfg.gerarRecusa.add(4);                             // nenhuma tarefa gerada por recusa
  r = await fbs.rotina(LOJA, {});
  assert.ok(r.rodada.estado === 'falha' && r.alerta, 'geração recusada sem tarefa = falha');

  console.log('OK: Shopee Full — lote imutável (baixa só no que foi baixado, expirado pede nova conferência), pendente segue na busca curta, registro atômico que não finge, ZIP ilegível acusado e rodada parcial/falha com o que faltou');
})().catch((e) => { console.error('FALHOU:', e && e.stack || e); process.exit(1); });
