# CLAUDE.md — como trabalhar neste repositório (serviço da Shopee: NF, envio, devoluções e Shopee Full)

Um serviço só, **multi-loja** (`/amb`, `/girassol`, `/good`): as três empresas do dono (Magazine Girassol, GOOD Import e
AMBTotal) usam o mesmo código — todo ajuste vale pras três. O dono é o Diego: não é programador, decide o que o sistema faz,
testa no ar e mergeia os PRs. O contexto e o histórico estão no `README.md` e no cabeçalho de cada arquivo (`server.js`,
`modules/`): leia o arquivo inteiro antes de mexer.

## Antes de escrever: o quadro das conversas (o dono — 23/12/2026)

"De um jeito de fazer q as conversas nao colidam e q vc consiga ler e outras consigam ler o q se esta fazendo aqui."
Várias conversas trabalham ao mesmo tempo nos quatro repositórios do dono (Mover-Pedidos, Devoluções, Expedição e este) e
não se enxergam; o que todas enxergam é o GitHub. O quadro mora no **Mover-Pedidos** (`scripts/quadro.js`, com `gh`) e vale
pros quatro — clone o Mover-Pedidos se a conversa ainda não o tem.

- **Ao começar e antes de cada tarefa:** `node scripts/quadro.js ver` — o que as outras conversas fizeram e estão fazendo.
- **Antes da 1ª linha:** `node scripts/quadro.js pegar --repo shopee --o-que "…" --conversa "…" <arquivos e fichas>`.
  **Colidiu, não avance:** pegue outra coisa, espere o PR do outro entrar, ou diga ao dono.
- **No PR:** `Quadro: #N` no corpo. **Terminou ou desistiu:** `node scripts/quadro.js soltar N`.
- A regra inteira está no `CLAUDE.md` do Mover-Pedidos ("O quadro das conversas"). O que já foi feito da auditoria do Codex de
  dezembro (qual PR tratou cada ficha A001–A354) está lá também: `docs/AUDITORIA-CODEX-2026-12-ESTADO.md`.

## O fluxo (do dono — vale pra todo PR)

- Nunca direto na `main`. Branch → PR com o título **"PR #NNN — …"** → o Codex revisa a cada push → **o dono mergeia**.
- **`node scripts/verifica.js` antes de todo push** (sintaxe, variável não declarada, a bateria de `test/`, boot real).
  `✅ PODE SUBIR` ou não sobe. Este repositório não tem os testes automáticos do GitHub: a bateria local é a que vale.
- Teste roda o **código de produção** (o módulo importado, com a Shopee e o Bling falsos), nunca uma cópia da lógica; proteção
  nova é provada reintroduzindo o erro (a mutação compila e o teste pega).
- `git add` arquivo por arquivo, pelo nome — nunca `git add -A`. Nunca force-push.
- Um assunto por PR. Pedido novo com PR aberto = PR novo.
- "Não sei" não é "não existe": consulta que a Shopee ou o Bling recusou nunca vira lista vazia, zero ou "não encontrado".
- Nenhuma rota, teste ou log devolve chave, senha ou token — nem um pedaço (`modules/saida-sem-segredo.js`,
  `test/segredos-nao-saem.test.js`).
- Com o dono: português do Brasil, em poucas linhas; toda vez que falar em merge, a URL completa do PR, conferida na hora.
