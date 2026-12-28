'use strict';
/* UMA HORA DE RELOGIO EM POUCOS SEGUNDOS — carregado com `node -r` no servidor que um teste sobe (test/sem-agendas-no-teste.test.js): o que o
   server.js agenda pra 5 s ou mais acontece na hora, tantas vezes quanto aconteceria em uma hora; e o node-cron so anota o que lhe pediram.
   Vai pra saida: "AGENDA <o que>". */
const HORA = 3600e3, { setTimeout: umaVez, setInterval: sempre } = global;
global.setTimeout = (fn, ms, ...a) => { if (!(ms >= 5000)) return umaVez(fn, ms, ...a); return umaVez(ms <= HORA ? fn : () => {}, 20, ...a); };
global.setInterval = (fn, ms, ...a) => {
  if (!(ms >= 5000)) return sempre(fn, ms, ...a);
  let faltam = Math.floor(HORA / ms); const t = sempre(() => { if (faltam-- > 0) fn(...a); else clearInterval(t); }, 20); return t;
};
require.cache[require.resolve('node-cron')] = { id: 'node-cron', filename: require.resolve('node-cron'), loaded: true, exports: { schedule: (quando) => { console.log('AGENDA cron ' + quando); return { stop() {} }; } } };
