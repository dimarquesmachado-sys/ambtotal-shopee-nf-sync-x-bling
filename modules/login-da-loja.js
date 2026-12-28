'use strict';
/* modules/login-da-loja.js — 28/12/2026, auditoria do Codex, ficha A281: "Duas rotinas podem renovar a mesma conta em paralelo e perder continuidade".

   O login da Shopee e o do Bling são de USO ÚNICO: cada renovação gasta o anterior e devolve um par novo. O que podia perder a loja (só
   voltando com o dono autorizando de novo):
     · o ciclo de envio e o índice de rastreio liam juntos o mesmo login vencido, e os dois renovavam: o segundo gastava um login já gasto, ou
       gravava por cima do bom. Agora a renovação é UMA por conta — quem chega no meio espera a mesma; e quem pede porque o login dele foi
       recusado recebe o que já foi renovado depois, sem gastar outro;
     · resposta pela metade (sem o par, sem o prazo) era gravada como veio. Agora só entra o que serve: sem o de acesso, o que está guardado fica;
       sem o de renovação, o acesso novo vale e o de renovação antigo fica; sem prazo, vale meia hora;
     · disco cheio na gravação: o par novo sumia, e o do disco já estava gasto. Agora ele segue valendo na memória, é gravado assim que
       der, e a falha vira alerta (`alertas`, no GET /estado-ciclo);
     · o dono autorizou a loja no meio de uma renovação: vale a autorização, que é mais nova. */
const segredos = require('./saida-sem-segredo');
const _andando = new Map();    // arquivo → promessa
const _soNaMemoria = new Map(); // arquivo → tokens
const _alertas = new Map();    // arquivo + tipo → { loja, qual, tipo, texto, desde }

const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
function alertar(o, tipo, msg) {
  const k = o.arquivo + '|' + tipo, antes = _alertas.get(k);
  _alertas.set(k, { loja: o.loja, qual: o.qual, tipo, texto: msg, desde: antes ? antes.desde : new Date().toISOString() });
  console.error('[login][' + o.loja + '] ' + msg);
}
const resolver = (arquivo, tipo) => { _alertas.delete(arquivo + '|' + tipo); };

/* o que a resposta diz do erro, sem nenhum pedaço do login (JSON.stringify da resposta inteira levaria) */
function motivoDaRecusa(data, status) {
  const d = data && typeof data === 'object' ? data : {}, e = d.error && typeof d.error === 'object' ? d.error : d;
  const partes = [d.error && typeof d.error === 'string' ? d.error : null, texto(e.type), texto(e.message), texto(e.description) || texto(d.error_description)].filter(Boolean);
  return ((status ? 'HTTP ' + status + ' ' : '') + ([...new Set(partes)].join(' — ') || 'resposta sem o login')).slice(0, 220);
}

/* a resposta → o par que serve. `prazo` = o campo dos segundos ('expires_in' no Bling, 'expire_in' na Shopee); `antigo` = o par de antes, ou null
   na primeira autorização (aí o de renovação é obrigatório) */
function conferirResposta(data, { prazo, antigo, status }) {
  const acesso = texto(data && data.access_token), renovacao = texto(data && data.refresh_token), seg = Number(data && data[prazo]);
  if (!acesso) throw new Error(motivoDaRecusa(data, status));
  if (!renovacao && !(antigo && texto(antigo.refresh_token))) throw new Error('a resposta veio sem o login de renovação');
  const faltou = [renovacao ? null : 'o login de renovação (ficou o anterior)', seg > 0 ? null : 'o prazo (vale por meia hora)'].filter(Boolean);
  return { tokens: { access_token: acesso, refresh_token: renovacao || antigo.refresh_token, expires_at: Date.now() + (seg > 0 ? seg : 1800) * 1000 - 60000 }, faltou };
}

/* o login vigente: o do disco, ou o que ainda não coube nele (tenta gravar de novo) */
function daMemoria(o) {
  const t = _soNaMemoria.get(o.arquivo);
  if (!t) return null;
  try { o.gravar(t); } catch (e) { /* segue na memória; o alerta já está de pé */ }
  return t;
}
/* quem gravou no disco (a renovação, ou a autorização do dono) avisa: o da memória não vale mais */
function gravou(arquivo) { _soNaMemoria.delete(arquivo); resolver(arquivo, 'nao_gravou'); resolver(arquivo, 'renovacao'); }

/* `o` = { loja, qual: 'Shopee' | 'Bling', arquivo, ler() → o par vigente, gravar(par), pedir(par) → { tokens, faltou } }.
   `recusado` = o login de acesso que a API acabou de recusar, ou que venceu. → o par que vale agora */
function renovar(o, recusado) {
  const ja = _andando.get(o.arquivo);
  if (ja) return ja;
  /* o dono autorizou no meio? Não conseguir reler o disco não pode jogar fora o par que acabou de chegar (o anterior já está gasto) */
  const autorizado = (antes) => { let t; try { t = o.ler(); } catch (e) { return null; } return t.refresh_token !== antes.refresh_token && t.access_token ? t : null; };
  const vez = (async () => {
    const antes = o.ler();
    if (recusado && antes.access_token && antes.access_token !== recusado && Date.now() < antes.expires_at) return antes;
    let r;
    try { r = await o.pedir(antes); }
    catch (e) {
      const agora = autorizado(antes);
      if (agora) return agora;
      alertar(o, 'renovacao', 'o login do ' + o.qual + ' não renovou: ' + String((e && e.message) || e).slice(0, 240));
      throw e;
    }
    const agora = autorizado(antes);
    if (agora) return agora;
    const novo = Object.assign({}, antes, r.tokens);
    for (const k of ['access_token', 'refresh_token']) segredos.registrar(novo[k], 'login do ' + o.qual);   // (a rede da saída relê o disco a cada minuto; este já vale)
    try { o.gravar(novo); }
    catch (e) {
      _soNaMemoria.set(o.arquivo, novo);
      alertar(o, 'nao_gravou', 'o login novo do ' + o.qual + ' NÃO foi gravado no disco (' + String((e && e.message) || e).slice(0, 120) + ') — funciona até o serviço reiniciar; depois disso, só autorizando a loja de novo');
    }
    resolver(o.arquivo, 'renovacao');
    if (r.faltou && r.faltou.length) alertar(o, 'incompleta', 'a renovação do login do ' + o.qual + ' veio sem ' + r.faltou.join(' e sem ')); else resolver(o.arquivo, 'incompleta');
    console.log('[login][' + o.loja + '] login do ' + o.qual + ' renovado');
    return novo;
  })();
  const fim = vez.finally(() => { if (_andando.get(o.arquivo) === fim) _andando.delete(o.arquivo); });
  _andando.set(o.arquivo, fim);
  return fim;
}
/* o que o dono precisa saber: [{ loja, qual, tipo, texto, desde }] */
function alertas(loja) { return [..._alertas.values()].filter((a) => !loja || a.loja === loja).map((a) => Object.assign({}, a)); }

module.exports = { renovar, conferirResposta, motivoDaRecusa, daMemoria, gravou, alertas };
