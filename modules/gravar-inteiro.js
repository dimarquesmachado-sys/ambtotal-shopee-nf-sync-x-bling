'use strict';
/* 26/12/2026 — O ARQUIVO GRAVADO INTEIRO. Escrever direto por cima esvazia o arquivo antes: uma queda ou um deploy no meio deixava o login da loja pela metade, e o
   da Shopee e o do Bling são de uso único (só autorizando de novo). Grava ao lado, garante no disco e troca; se falhar, o de antes fica como estava e o erro sobe. */
const fs = require('fs');
function gravarInteiro(arquivo, texto) {
  const tmp = arquivo + '.tmp-' + process.pid; let fd = null;
  try { fd = fs.openSync(tmp, 'w', 0o600); fs.writeFileSync(fd, texto); fs.fsyncSync(fd); fs.closeSync(fd); fd = null; fs.renameSync(tmp, arquivo); }
  catch (e) { if (fd != null) { try { fs.closeSync(fd); } catch (x) { /* segue */ } } try { fs.unlinkSync(tmp); } catch (x) { /* não chegou a nascer */ } throw e; }
}
module.exports = { gravarInteiro };
