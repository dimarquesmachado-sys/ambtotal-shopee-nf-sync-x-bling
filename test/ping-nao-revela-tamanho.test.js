'use strict';
// 01/12 — VARREDURA DE SEGURANÇA: o /interno/ping é público e devolvia o TAMANHO da INTERNAL_KEY e da ADMIN_KEY pra
// qualquer um (meio caminho pra adivinhar). Agora o tamanho da chave configurada só aparece pra quem mandou a chave
// certa. O diagnóstico continua: quem errou vê o tamanho do que MANDOU e se cada chave está configurada.
// Sobe o server.js DE VERDADE (PULAR_CRON=1, porta livre) e chama a rota.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const IK = 'interna-de-teste-123456789';
const AK = 'admin-de-teste+com+mais';

(async () => {
  const porta = await new Promise((res) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => res(p)); }); });
  const env = Object.assign({}, process.env, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', INTERNAL_KEY: IK, ADMIN_KEY: AK });
  const filho = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
  const ping = async (k) => (await fetch('http://localhost:' + porta + '/interno/ping' + (k == null ? '' : '?k=' + encodeURIComponent(k)))).json();
  try {
    let subiu = false;
    for (let i = 0; i < 40 && !subiu; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try { subiu = (await fetch('http://localhost:' + porta + '/')).ok; } catch (e) { /* subindo */ }
    }
    ok(subiu, 'o server subiu');

    for (const [rotulo, k] of [['sem chave', null], ['chave errada', 'chute-errado'], ['chave vazia', '']]) {
      const r = await ping(k);
      ok(r.ok === true, rotulo + ': a rota continua respondendo');
      ok(!('internal_key_tamanho' in r) && !('admin_key_tamanho' in r), rotulo + ': NÃO mostra o tamanho das chaves configuradas');
      ok(r.bate_internal === false && r.bate_admin === false, rotulo + ': não bate');
      ok(r.internal_key_configurada === true && r.admin_key_configurada === true, rotulo + ': diz que as chaves estão configuradas');
      ok(r.chave_recebida_tamanho === (k || '').length, rotulo + ': mostra o tamanho do que foi mandado');
    }
    const ri = await ping(IK);
    ok(ri.bate_internal === true && ri.bate_admin === false, 'INTERNAL_KEY certa: bate só a interna');
    ok(ri.internal_key_tamanho === IK.length && !('admin_key_tamanho' in ri), 'INTERNAL_KEY certa: mostra só o tamanho dela');
    const ra = await ping(AK);
    ok(ra.bate_admin === true && ra.admin_key_tamanho === AK.length && !('internal_key_tamanho' in ra), 'ADMIN_KEY certa: mostra só o tamanho dela');
    const rmais = await (await fetch('http://localhost:' + porta + '/interno/ping?k=' + AK)).json();   // o + da URL vira espaço
    ok(rmais.bate_admin === true, 'o + que o navegador transforma em espaço continua batendo');
  } finally {
    try { filho.kill('SIGKILL'); } catch (e) { /* já saiu */ }
  }
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTUDO OK');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error('ERRO', e.message); process.exit(1); });
