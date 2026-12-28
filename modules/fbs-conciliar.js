'use strict';
/* modules/fbs-conciliar.js — 28/12/2026, auditoria do Codex, ficha A250: "Resposta desconhecida do importador libera a baixa do ZIP inteiro".

   A nota do Shopee Full entra no Bling pela tela de importação (a extensão sobe o ZIP), e a extensão decide pelo TEXTO que volta: sem a frase
   "XML não importado", conta como sucesso e pede a baixa do lote. Um "Serviço indisponível, tente novamente" com HTTP 200 não tem a frase: o
   servidor marcava TODAS como importadas, e elas nunca mais apareciam — nota fora do Bling sem ninguém saber.

   A baixa agora é por PROVA, não por texto: antes de marcar, este serviço pergunta ao Bling, nota por nota (GET /nfe?chaveAcesso=, confirmado
   no detalhe — a mesma conferência do raio-x), e marca só as que ESTÃO lá. Vale pra qualquer versão da extensão, e a "já está registrada"
   continua valendo como presença: ela está no Bling.
     · a nota que acabou de entrar pode demorar a aparecer: quem não foi achada é conferida de novo depois de uns segundos;
     · lote grande não segura a tela: depois de `esperaMs` a resposta sai com o que já se sabe e a conferência termina sozinha, um lote por
       loja de cada vez. Enquanto isso o estado da extensão não oferece o lote de novo (`conferindo`);
     · consulta que falha não prova nada: a nota continua pendente, e o motivo vai na resposta. */
const fbsNf = require('./fbs-nf');
const raioX = require('./fbs-raio-x');

const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const _rodando = new Map();   // loja → { arquivo, promessa, parcial }
const curta = (chave) => 'NF ' + Number(String(chave).slice(25, 34)) + '/' + Number(String(chave).slice(22, 25));

/* a nota está no Bling? A de ENTRADA é perguntada também com o tipo (a lista sem ele pode trazer só as de saída).
   → 'sim' | 'nao' | 'nao_sei' + erro */
async function estaNoBling(loja, chave, tipo, o) {
  let r = await raioX.conferirNoBling(loja, chave, o.blingFetchFn, o.BLING_BASE);
  if (tipo === 'entrada' && r.verificada && !r.esta_no_bling) {
    r = await raioX.conferirNoBling(loja, chave, (l, url, op) => o.blingFetchFn(l, /\/nfe\?chaveAcesso=/.test(url) ? url + '&tipo=0' : url, op), o.BLING_BASE);
  }
  if (!r.verificada) return { e: 'nao_sei', erro: r.erro };
  return { e: r.esta_no_bling ? 'sim' : 'nao' };
}

async function conferir(loja, tipo, chaves, o, andamento) {
  let fila = chaves.slice(), aMarcar = [];
  const marcar = () => { if (aMarcar.length) { fbsNf.marcarImportadas(loja.key, tipo, aMarcar); andamento.marcadas += aMarcar.length; aMarcar = []; } };
  for (let volta = 0; volta < 2 && fila.length; volta++) {
    if (volta) await dorme(o.reconferirMs);
    const faltou = []; let seguidas = 0; andamento.nao_estao = []; andamento.faltam = fila.length;
    for (let i = 0; i < fila.length; i++) {
      const r = await estaNoBling(loja, fila[i], tipo, o);
      if (r.e === 'sim') { aMarcar.push(fila[i]); seguidas = 0; if (aMarcar.length >= 10) marcar(); }
      else if (r.e === 'nao') { faltou.push(fila[i]); andamento.nao_estao.push(fila[i]); seguidas = 0; }
      else {
        andamento.sem_resposta.push(fila[i]); andamento.erro = r.erro;
        if (++seguidas >= 3) { andamento.sem_resposta.push(...fila.slice(i + 1)); fila = []; marcar(); return; }   // (o Bling não está respondendo: não insiste)
      }
      andamento.faltam--;
    }
    marcar();
    fila = faltou;
  }
}

/* a baixa de um lote. → { ok, status, tipo, chaves, marcadas, nao_estao: ['NF 12/2'], sem_resposta, conferindo, erro } */
async function conciliarLote(loja, arquivo, opts = {}) {
  const tipo = /-entrada-/.test(arquivo) ? 'entrada' : 'saida';
  const l = fbsNf.lerLote(arquivo);
  if (!l.ok) return { ok: false, status: 409, tipo, expirado: !!l.expirado, ilegivel: !!l.ilegivel, erro: l.erro };
  const bling = opts.blingFetchFn ? null : require('./bling-api');
  const o = { blingFetchFn: opts.blingFetchFn || bling.blingFetch, BLING_BASE: opts.BLING_BASE || (bling && bling.BLING_BASE) || 'https://api.bling.com.br/Api/v3',
    reconferirMs: opts.reconferirMs == null ? 8000 : opts.reconferirMs, esperaMs: opts.esperaMs == null ? 25000 : opts.esperaMs };

  let job = _rodando.get(loja.key);
  if (job && job.arquivo !== arquivo) return { ok: false, status: 409, tipo, erro: 'ainda estou conferindo no Bling o lote anterior — tente de novo em um minuto', conferindo: job.andamento.faltam };
  if (!job) {
    const imp = fbsNf.lerImportadas(loja.key), ja = new Set(imp[tipo]);
    const faltam = l.chaves.filter((c) => !ja.has(c));
    const andamento = { total: faltam.length, faltam: faltam.length, marcadas: 0, nao_estao: [], sem_resposta: [], erro: null, fim: false };
    job = { arquivo, tipo, andamento };
    _rodando.set(loja.key, job);
    job.promessa = conferir(loja, tipo, faltam, o, andamento).catch((e) => { andamento.quebrou = e; })
      .then(() => { andamento.fim = true; if (_rodando.get(loja.key) === job) _rodando.delete(loja.key);
        console.log(`[fbs-conciliar][${loja.key}] ${arquivo}: ${andamento.marcadas} de ${andamento.total} no Bling` + (andamento.nao_estao.length ? `, ${andamento.nao_estao.length} NAO estao (${andamento.nao_estao.slice(0, 5).map(curta).join(', ')})` : '') + (andamento.sem_resposta.length ? `, ${andamento.sem_resposta.length} sem resposta (${andamento.erro})` : '')); });
  }
  await Promise.race([job.promessa, dorme(o.esperaMs)]);
  return resposta(loja, job, l.chaves.length);
}
function resposta(loja, job, noLote) {
  const a = job.andamento;
  if (a.quebrou) throw a.quebrou;   // (o registro que não gravou, ou não se lê: quem chamou diz)
  const imp = fbsNf.lerImportadas(loja.key);
  const base = { tipo: job.tipo, chaves: noLote, marcadas: { adicionadas: a.marcadas, total: imp[job.tipo].length }, nao_estao: a.nao_estao.map(curta), sem_resposta: a.sem_resposta.length };
  if (!a.fim) return Object.assign({ ok: true, conferindo: a.faltam }, base, { nao_estao: undefined });
  if (a.nao_estao.length || a.sem_resposta.length) {
    const partes = [];
    if (a.nao_estao.length) partes.push(a.nao_estao.length + ' de ' + a.total + ' nota(s) NÃO estão no Bling (' + base.nao_estao.slice(0, 6).join(', ') + (a.nao_estao.length > 6 ? '…' : '') + '): a importação não aconteceu');
    if (a.sem_resposta.length) partes.push('não consegui conferir ' + a.sem_resposta.length + ' (' + String(a.erro).slice(0, 120) + ')');
    return Object.assign({ ok: false, status: a.nao_estao.length ? 409 : 502, erro: partes.join('; ') + '. Elas continuam pendentes; importe de novo' }, base);
  }
  return Object.assign({ ok: true }, base);
}
/* o lote desta loja que está sendo conferido agora (a extensão não o oferece de novo enquanto isso) */
function conferindo(lojaKey) { const j = _rodando.get(lojaKey); return j ? { arquivo: j.arquivo, faltam: j.andamento.faltam } : null; }

module.exports = { conciliarLote, conferindo };
