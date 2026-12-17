'use strict';
/* SEM REDE — carregado com `node -r` no servidor que um teste sobe (test/segredos-nao-saem.test.js).
   Só o próprio computador conecta: qualquer chamada pra fora (a Shopee, o Bling, o Supabase) falha na
   hora com ECONNREFUSED, antes de resolver o nome. O teste chama rotas de admin com a chave — nada real pode ser tocado,
   nem da máquina de quem roda, nem do GitHub. E é a falha de rede que faz aparecer a mensagem "request to <URL> failed",
   que é por onde chave em URL vaza. */
const net = require('net');
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|0\.0\.0\.0|::)$/i;
const _connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let o = args[0]; if (Array.isArray(o)) o = o[0];
  let host, port, caminho;
  if (o && typeof o === 'object') { host = o.host || o.hostname; port = o.port; caminho = o.path; }
  else if (typeof o === 'string' && isNaN(Number(o))) { caminho = o; }
  else { port = o; host = typeof args[1] === 'string' ? args[1] : 'localhost'; }
  if (caminho || !host || LOCAL.test(String(host))) return _connect.apply(this, args);
  const erro = Object.assign(new Error('connect ECONNREFUSED ' + host + ':' + port), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: String(host), port });
  process.nextTick(() => { try { this.destroy(erro); } catch (e) {} });
  return this;
};
