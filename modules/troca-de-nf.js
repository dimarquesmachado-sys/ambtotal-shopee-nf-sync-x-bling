'use strict';
/* modules/troca-de-nf.js — A TROCA DE NF EM LOTE (/:loja/resync-nfs), que nasceu em 12/08/2026: no período em que o casamento do pedido pegava o
   primeiro da lista do Bling, a Shopee recebeu a nota de OUTRO cliente; reprocessar o pedido manda a certa. Não mexe em envio nenhum (os pedidos
   já foram postados), e recusa da Shopee não é sucesso: é o caso que precisa de mão humana.

   28/12/2026 (auditoria do Codex, ficha A279: "Reinício perde a fila de correção de notas já postadas"): o lote vivia só na memória, um pro serviço
   inteiro. Um deploy na 3ª nota de cinco perdia as outras duas; quem repetia o lote via a que já tinha sido trocada como "recusada, trocar no
   painel"; e uma loja via o andamento da outra. Agora:
     · um lote por loja, em disco (<DATA_DIR>/<loja>/troca-de-nf.json), gravado a cada passo, inteiro. Sem conseguir gravar, não começa;
     · antes de subir uma nota fica anotado QUAL. Caiu entre a Shopee aceitar e isto anotar: na volta, pergunta à Shopee que nota está lá. É a certa:
       trocada. É outra: sobe. Ela não diz: fica "a conferir", e não sobe de novo no escuro;
     · o serviço voltou: o lote de menos de um dia continua sozinho, só com os que faltam (`retomar`); o mais velho espera o ?continuar=1;
     · "já tem nota" com a nota certa lá é "já estava certa", não recusa. */
const fs = require('fs'), path = require('path');
const { DATA_DIR } = require('./lojas');
const { gravarInteiro } = require('./gravar-inteiro');
const conf = require('./shopee-nf-conferencia'), trava = require('./trava-por-loja');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX = 100, UM_DIA = 864e5, QUEM = 'troca de NF em lote';
const _rodando = new Map();   // loja → o lote que este processo está rodando

const arquivoDe = (lojaKey) => path.join(DATA_DIR, String(lojaKey), 'troca-de-nf.json');
/* o lote guardado; null = nunca houve. Ilegível sobe erro: "não sei" não é "não tem" */
function ler(lojaKey) {
  let t; try { t = fs.readFileSync(arquivoDe(lojaKey), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error('não li o andamento do lote: ' + e.message); }
  let j = null; try { j = JSON.parse(t); } catch (e) { /* cai abaixo */ }
  if (!j || typeof j !== 'object' || !Array.isArray(j.sns) || !Array.isArray(j.resultados)) throw new Error('o arquivo do andamento do lote está ilegível');
  return j;
}
function gravar(lote) { fs.mkdirSync(path.dirname(arquivoDe(lote.loja)), { recursive: true }); gravarInteiro(arquivoDe(lote.loja), JSON.stringify(lote)); }

const CONTA = { nf_trocada: 'trocadas', nf_ja_certa: 'ja_certas', recusada_shopee: 'recusadas', nf_a_conferir: 'a_conferir' };
/* o que se mostra em ?status=1 */
function estado(lojaKey) {
  const l = _rodando.get(lojaKey) || ler(lojaKey);
  const r = { rodando: _rodando.has(lojaKey), loja: lojaKey, inicio: l ? l.inicio : null, fim: l ? l.fim || null : null, total: l ? l.sns.length : 0, feitos: l ? l.resultados.length : 0, trocadas: 0, ja_certas: 0, recusadas: 0, a_conferir: 0, falhas: 0, resultados: l ? l.resultados : [] };
  for (const x of r.resultados) r[CONTA[x.status] || 'falhas']++;
  if (l && l.erro_fatal) r.erro_fatal = l.erro_fatal;
  if (l && !r.rodando && !l.fim) { r.interrompido = true; r.faltam = faltam(l); r.dica = 'parou no meio: depois de um reinício continua sozinho em instantes; ou agora, com &continuar=1 no lugar de &status=1'; }
  return r;
}
const faltam = (l) => { const f = new Set(l.resultados.map((x) => x.order_sn)); return l.sns.filter((sn) => !f.has(sn)); };

/* a nota de UM pedido. `antesDeSubir(nf)` anota qual vai; `duvida` = a que estava subindo quando o serviço caiu */
async function trocarUma(loja, orderSn, { shopee, bling, log }, { antesDeSubir = () => {}, duvida = null } = {}) {
  /* 28/12 (Codex A256): no Full a nota é da Shopee — nada nosso sobe, nem por aqui */
  const quem = await shopee.ehPedidoFull(loja, orderSn);
  if (quem.full || quem.desconhecido) return { order_sn: orderSn, status: quem.full ? 'full_shopee_ignorado' : 'logistica_a_conferir', detalhe: quem.full ? 'Shopee Full: a NF-e e da Shopee' : 'nao deu pra saber se o envio e nosso ou da Shopee (' + quem.motivo + ') — nada foi enviado' };
  // pedidos ANTIGOS (o caso deste conserto) não aparecem nas 10 primeiras da lista que o Bling devolve — aqui vale varrer várias páginas até o casamento exato
  const pedido = await bling.buscarPedidoPorNumeroLoja(loja, orderSn, { maxPaginas: 12 });
  if (!pedido) return { order_sn: orderSn, status: 'pedido_nao_encontrado_no_bling', detalhe: 'nao achei esse order_sn nas ultimas ~1200 vendas do Bling' };
  const nfeId = await bling.buscarNfPorPedido(loja, pedido.id);
  if (!nfeId) return { order_sn: orderSn, status: 'pedido_sem_nf_no_bling', pedido_bling_id: pedido.id };
  const nf = await bling.baixarXmlAutorizado(loja, nfeId);
  const oQueEstaLa = async () => { try { return conf.compararNota(await shopee.notaDoPedido(loja, orderSn), nf); } catch (e) { return 'sem_nota'; } };
  const certa = (status, detalhe) => ({ order_sn: orderSn, status, nf_correta: nf.numero, chave: nf.chave, detalhe });
  const deuCerto = async () => {
    conf.anotarNotaEnviada(loja.key, orderSn, nf.chave);   // (28/12, A257)
    await log.logSync({ order_sn: orderSn, loja: loja.key, pedido_bling_id: pedido.id, nfe_id: nfeId, chave_acesso: nf.chave, status: 'sucesso', etapa: 'resync_nf' });
  };
  if (duvida && duvida.order_sn === orderSn && duvida.chave === nf.chave) {
    const la = await oQueEstaLa();
    if (la === 'confere') { await deuCerto(); return certa('nf_trocada', 'o serviço reiniciou no meio; conferi na Shopee: a nota certa ja esta la'); }
    if (la === 'sem_nota') return { order_sn: orderSn, status: 'nf_a_conferir', nf_correta: nf.numero, detalhe: 'o serviço reiniciou enquanto a nota subia, e a Shopee nao diz qual esta la — conferir no Seller Center se e a NF ' + nf.numero };
  }
  antesDeSubir(nf);
  try { await shopee.uploadInvoice(loja, orderSn, nf.xmlConteudo, nf.chave, nf.numero); }
  catch (e) {
    const msg = String(e.message || '').slice(0, 180);
    if (conf.lerRecusaDaNota(e) === 'ja_tem') {
      if (await oQueEstaLa() === 'confere') return certa('nf_ja_certa', 'a nota certa ja estava na Shopee');
      return { order_sn: orderSn, status: 'recusada_shopee', nf_correta: nf.numero, detalhe: 'Shopee nao aceitou substituir — trocar no painel', erro: msg };
    }
    /* a resposta se perdeu: pode ter entrado */
    if (await oQueEstaLa() === 'confere') { await deuCerto(); return certa('nf_trocada', 'a resposta da Shopee se perdeu; conferi: a nota certa esta la'); }
    return { order_sn: orderSn, status: 'erro_upload', nf_correta: nf.numero, detalhe: msg };
  }
  await deuCerto();
  return certa('nf_trocada');
}

async function andar(loja, lote, pecas, soltar) {
  try {
    for (const sn of faltam(lote)) {
      const duvida = lote.subindo || null; let linha;
      try { linha = await trocarUma(loja, sn, pecas, { duvida, antesDeSubir: (nf) => { lote.subindo = { order_sn: sn, chave: nf.chave, em: new Date().toISOString() }; try { gravar(lote); } catch (e) { lote.subindo = duvida; throw Object.assign(new Error('nao consegui guardar o andamento (' + e.message + '): a nota do ' + sn + ' nao subiu, e o lote parou nela'), { semAndamento: true }); } } }); }
      /* o disco recusou a anotação: não é resultado do pedido (nada subiu). O lote para e ele continua faltando (Codex, no PR #65) */
      catch (e) { if (e && e.semAndamento) throw e; linha = { order_sn: sn, status: 'erro', detalhe: String(e.message || e).slice(0, 200) }; }
      lote.resultados.push(linha); lote.subindo = null;
      gravar(lote);   // (sem gravar, para aqui: o que esta no disco e o passo anterior)
      await espera(1500);
    }
    lote.fim = new Date().toISOString(); gravar(lote);
    const r = estado(lote.loja);
    console.log(`[resync-nfs][${lote.loja}] fim — ${r.trocadas} trocada(s), ${r.ja_certas} ja certa(s), ${r.recusadas} recusada(s), ${r.a_conferir} a conferir, ${r.falhas} falha(s) de ${r.total}`);
  } catch (e) {
    lote.erro_fatal = String(e.message || e).slice(0, 200); console.error(`[resync-nfs][${lote.loja}] parou: ${lote.erro_fatal}`);
    try { gravar(lote); } catch (x) { /* o disco nao grava: o que esta la e o passo anterior */ }
  } finally { _rodando.delete(lote.loja); soltar(); }
}
const _fim = new Map();       // loja → a promessa do lote (quem quiser esperar acabar)
function ligar(loja, lote, pecas, soltar) { delete lote.erro_fatal; _rodando.set(lote.loja, lote); _fim.set(lote.loja, andar(loja, lote, pecas, soltar)); }
const acabar = (lojaKey) => _fim.get(lojaKey) || Promise.resolve();

/* → { ok: true, total } | { ok: false, http, erro } */
function comecar(loja, lista, pecas) {
  // Codex PR#4: order_sn repetido faria o 2o upload voltar como 'already', e o relatório acusaria o MESMO pedido como trocado E recusado
  const sns = [...new Set(lista.map((s) => String(s).trim()).filter(Boolean))];
  if (!sns.length) return { ok: false, http: 400, erro: 'use ?sns=ORDER_SN1,ORDER_SN2,...' };
  if (sns.length > MAX) return { ok: false, http: 400, erro: `maximo ${MAX} por vez (recebi ${sns.length})` };
  let antes = null; try { antes = ler(loja.key); } catch (e) { return { ok: false, http: 500, erro: e.message }; }
  if (antes && !antes.fim && faltam(antes).length) return { ok: false, http: 409, erro: 'o lote anterior desta loja parou no meio e ainda tem ' + faltam(antes).length + ' pedido(s): termine com ?continuar=1, ou desista dele com ?descartar=1', faltam: faltam(antes) };
  const soltar = trava.pegar(loja.key, QUEM);   // segura o cron DESTA loja enquanto o lote roda (28/12, A275)
  if (!soltar) return { ok: false, http: 409, erro: trava.recado(loja.key) };
  const lote = { loja: loja.key, inicio: new Date().toISOString(), fim: null, sns, resultados: [], subindo: null };
  try { gravar(lote); } catch (e) { soltar(); return { ok: false, http: 500, erro: 'não consegui guardar o lote (' + e.message + '): nada foi enviado' }; }
  ligar(loja, lote, pecas, soltar);
  return { ok: true, total: sns.length };
}
function continuar(loja, pecas) {
  if (_rodando.has(loja.key)) return { ok: true, ja_rodando: true };
  let lote; try { lote = ler(loja.key); } catch (e) { return { ok: false, http: 500, erro: e.message }; }
  if (!lote || lote.fim) return { ok: false, http: 404, erro: 'não há lote parado no meio nesta loja' };
  const soltar = trava.pegar(loja.key, QUEM);
  if (!soltar) return { ok: false, http: 409, erro: trava.recado(loja.key) };
  const n = faltam(lote).length; ligar(loja, lote, pecas, soltar);
  return { ok: true, continuando: true, faltam: n, total: lote.sns.length };
}
function descartar(lojaKey) {
  if (_rodando.has(lojaKey)) return { ok: false, http: 409, erro: 'o lote está rodando' };
  let lote; try { lote = ler(lojaKey); } catch (e) { lote = { loja: lojaKey, inicio: null, sns: [], resultados: [] }; }
  if (!lote) return { ok: false, http: 404, erro: 'não há lote nesta loja' };
  const f = lote.fim ? [] : faltam(lote); lote.fim = lote.fim || new Date().toISOString(); lote.descartados = f.length ? f : undefined; lote.subindo = null;
  try { gravar(lote); } catch (e) { return { ok: false, http: 500, erro: e.message }; }
  return { ok: true, descartados: f };
}
/* o serviço subiu: os lotes de menos de um dia que pararam no meio continuam. A loja ocupada (o ciclo) é tentada de novo a cada minuto */
async function retomar(lojas, pecas, { tentativas = 30, pausaMs = 60000 } = {}) {
  await Promise.all(lojas.map(async (loja) => {
    for (let i = 0; i < tentativas; i++) {
      let lote; try { lote = ler(loja.key); } catch (e) { console.error(`[resync-nfs][${loja.key}] ${e.message}`); return; }
      if (!lote || lote.fim || _rodando.has(loja.key) || !(Date.now() - Date.parse(lote.inicio) < UM_DIA)) return;
      const r = continuar(loja, pecas);
      if (r.ok) { console.log(`[resync-nfs][${loja.key}] o serviço reiniciou no meio do lote: continuo com os ${r.faltam} que faltam`); return; }
      if (r.http !== 409) return;
      await espera(pausaMs);
    }
  }));
}
module.exports = { comecar, continuar, descartar, retomar, estado, ler, trocarUma, acabar };
