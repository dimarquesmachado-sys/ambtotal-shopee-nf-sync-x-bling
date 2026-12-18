'use strict';
/* conferir-chaves.js — A CHAVE QUE ESTE SERVIÇO GUARDA DO MOVER-PEDIDOS AINDA BATE?

   18/12/2026 — o dono, depois de trocar a ADMIN_KEY que vazou e as chaves entre os serviços do Render: "Trm como ver se os
   totens q tem q ser iguais entre os serviços, estao corretos? Sem.mostrar senha sem exportar nem nada. Só fazer um teste e
   dizer se tao ok ou nao" … "E o dos outros 2 serviços?". É o par do /diagnostico/chaves do Mover-Pedidos e do
   /api/admin/conferir-chaves do Devoluções.

   Este serviço guarda UMA chave de outro: a BLING_RITMO_KEY (com a BLING_RITMO_URL), a do porteiro da cota do Bling, que
   mora no Mover-Pedidos (/bling-ritmo). A pergunta é a mais barata que existe lá: GET /bling-ritmo/estado SEM a conta, com
   a chave no header x-ritmo-key — só leitura, não pede vez nem avisa nada, e a ordem das respostas de lá separa os casos:
     503 = o Mover está sem a BLING_RITMO_KEY;  404 = chave errada;  400 (conta faltando) = a chave passou.
   Qualquer outra coisa (deploy, demora, rede, outro serviço no endereço) é "não consegui conferir" — nunca "recusada".

   A escolha é a de quem usa: variável preenchida é preenchida — só com espaço também conta (e sai "tem_espaco").
   A resposta só tem NOMES e texto: nenhum valor de chave. A chave não segue redirecionamento e só vai pra https.

   criar({ servico, env?, fetch?, prazoMs? }) → { conferir() } */

/* só https (ou http na própria máquina, pros testes), sem usuário/senha embutidos: a chave não vai pra endereço torto */
function origemValida(u) {
  try {
    const x = new URL(String(u || '').trim());
    const local = x.hostname === '127.0.0.1' || x.hostname === 'localhost';
    if (x.username || x.password || !x.hostname) return null;
    if (x.protocol !== 'https:' && !(x.protocol === 'http:' && local)) return null;
    return x.origin + x.pathname.replace(/\/+$/, '');
  } catch (e) { return null; }
}
const nomeDoServico = (u) => { try { return new URL(u).hostname.replace(/\.onrender\.com$/, ''); } catch (e) { return '?'; } };

function criar(o) {
  const op = o || {};
  const env = op.env || process.env;
  const buscar = op.fetch || globalThis.fetch;
  const PRAZO = Number(op.prazoMs) > 0 ? Number(op.prazoMs) : 12000;
  const SERVICO = String(op.servico || 'este serviço');

  /* devolve { status, json } ou { falha: 'motivo curto' } — nunca rejeita, e o motivo nunca leva o endereço nem a chave */
  async function pedir(url, opcoes) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), PRAZO);
    try {
      const r = await buscar(url, Object.assign({ redirect: 'manual', signal: ctl.signal }, opcoes || {}));
      let j = null;
      try { j = JSON.parse(await r.text()); } catch (e) { j = null; }
      return { status: Number(r.status) || 0, json: j };
    } catch (e) {
      return { falha: (e && e.name === 'AbortError') ? 'demorou mais de ' + Math.round(PRAZO / 1000) + ' s' : 'sem resposta (rede)' };
    } finally { clearTimeout(t); }
  }

  async function ritmo() {
    const item = { variavel: 'BLING_RITMO_KEY', servico: SERVICO, destino: '?', variavel_la: 'BLING_RITMO_KEY' };
    if (!env.BLING_RITMO_KEY || !env.BLING_RITMO_URL) return Object.assign(item, { estado: 'nao_configurada',
      o_que_fazer: 'Falta BLING_RITMO_KEY e/ou BLING_RITMO_URL neste serviço (' + SERVICO + '): ele não pede a vez ao porteiro da cota do Bling (segue só no ritmo próprio). A chave é o valor da BLING_RITMO_KEY do Mover-Pedidos.' });
    const url = origemValida(env.BLING_RITMO_URL);
    if (!url) return Object.assign(item, { estado: 'nao_configurada', o_que_fazer: 'O endereço em BLING_RITMO_URL não é um https válido: este serviço não fala com o porteiro da cota do Bling.' });
    item.destino = nomeDoServico(url);
    if (String(env.BLING_RITMO_KEY) !== String(env.BLING_RITMO_KEY).trim()) return Object.assign(item, { estado: 'tem_espaco',
      o_que_fazer: 'O valor de BLING_RITMO_KEY tem espaço (ou quebra de linha) no começo ou no fim: ele vai assim mesmo e o destino recusa. Cole de novo em BLING_RITMO_KEY neste serviço (' + SERVICO + '), sem espaço nas pontas.' });
    const r = await pedir(url + '/bling-ritmo/estado', { headers: { 'x-ritmo-key': String(env.BLING_RITMO_KEY) } });
    const doPorteiro = !r.falha && r.json && typeof r.json === 'object';
    if (doPorteiro && r.status === 400 && r.json.ok === false) return Object.assign(item, { estado: 'ok', o_que_fazer: 'Nada: é igual à BLING_RITMO_KEY de lá.' });
    if (doPorteiro && r.status === 404 && r.json.error === 'not found') return Object.assign(item, { estado: 'recusada',
      o_que_fazer: 'Copie o valor da BLING_RITMO_KEY do serviço ' + item.destino + ' (Render → Environment) e cole em BLING_RITMO_KEY neste serviço (' + SERVICO + ').' });
    if (doPorteiro && r.status === 503 && r.json.ok === false) return Object.assign(item, { estado: 'recusada',
      o_que_fazer: 'O serviço ' + item.destino + ' está SEM a BLING_RITMO_KEY (porteiro desligado lá). Crie BLING_RITMO_KEY lá com o mesmo valor que está neste serviço (' + SERVICO + ').' });
    return Object.assign(item, { estado: 'nao_consegui_conferir',
      o_que_fazer: 'O serviço ' + item.destino + ' não respondeu como esperado (' + (r.falha || 'HTTP ' + r.status) + '). Não troque nada por causa disto: abra esta página de novo em um minuto.' });
  }

  async function conferir() {
    const itens = [await ritmo()];
    const doEstado = (...es) => itens.filter((i) => es.includes(i.estado)).map((i) => i.variavel);
    const pendentes = doEstado('recusada', 'tem_espaco');
    const semResposta = doEstado('nao_consegui_conferir').length;
    const semConfig = doEstado('nao_configurada');
    const partes = [];
    if (pendentes.length) partes.push('TROCAR: ' + pendentes.join(', ') + ' — veja "o_que_fazer" de cada uma.');
    if (semResposta) partes.push('Nenhuma chave recusada, mas ' + semResposta + ' não deu pra conferir agora: abra de novo em um minuto.');
    if (semConfig.length) partes.push('Não configurada (não conferida): ' + semConfig.join(', ') + '.');
    return {
      ok: true, agora: new Date().toISOString(),
      tudo_certo: partes.length === 0,
      resumo: partes.length ? partes.join(' ') : 'A chave que este serviço guarda do Mover-Pedidos está batendo.',
      itens,
      daqui_nao_da_pra_ver: ['As chaves que os OUTROS serviços guardam: abra /diagnostico/chaves no Mover-Pedidos e /api/admin/conferir-chaves no Devoluções.'],
    };
  }
  return { conferir };
}

module.exports = { criar, origemValida };
