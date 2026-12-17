name: Governança de disparos
on:
  issues:
    types: [opened, edited, reopened]
  issue_comment:
    types: [created]
permissions:
  issues: write
concurrency:
  group: pedido-${{ github.event.issue.number }}
jobs:
  avaliar:
    if: ${{ !github.event.issue.pull_request && contains(github.event.issue.body, 'disparo-whatsapp') }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    env:
      TZ: America/Sao_Paulo
      GITHUB_TOKEN: ${{ github.token }}
    steps:
      - run: |
          d="$RUNNER_TEMP/gov"; mkdir -p "$d/.github/scripts"
          cat > "$d/config.js" <<'FIM'
          // EDITE AQUI. Use ponto nos decimais: 0.3217
          const CONFIG = {
            // Repositório onde os pedidos serão abertos, no formato 'usuario/repositorio'.
            // Se a página estiver no GitHub Pages deste mesmo repositório, pode deixar vazio.
            repo: 'wilsonaruk/governancawhatsapp-pedidos',

            titulo: 'Governança | Autorização de disparos WhatsApp',
            logoEsquerda: { arquivo: 'assets/logo-esquerda.jpg', nome: 'MapXs' },
            logoDireita: null, // para usar um segundo logo: { arquivo: 'assets/logo-direita.png', nome: 'Empresa' }

            // "Outros" sempre aparece no fim da lista e pede para especificar.
            areas: ['Acessórios', 'Peças', 'Pós-venda'],

            // Usuários do GitHub, sem @. Cadastre pelo menos dois em cada papel.
            aprovadores: {
              marketing: [],
              financeiro: [],
            },
            // Quem pode abrir pedidos. Vazio = qualquer pessoa com acesso ao repositório privado.
            solicitantes: [],
            // Quem, além do solicitante e dos aprovadores, pode registrar o envio.
            operacao: [],
            // true só para testar sozinho.
            aprovarProprioPedido: false,

            limites: {
              automatico: 1000,      // até este custo máximo (R$), libera sem aprovação. 0 desliga.
              umaAprovacao: 10000,   // até este valor, só marketing. Acima, marketing e financeiro.
              orcamentoMes: null,    // ex.: 20000. Se passar, exige as duas aprovações.
            },
            // Horas úteis, de segunda a sexta, das 9h às 18h.
            prazos: { umaAprovacao: 2, duasAprovacoes: 8 },

            // Tarifa da Meta por mensagem entregue, Brasil, desde 01/10/2026. Igual com ou sem imagem.
            tarifas: { marketing: 0.3217, utilidade: 0.035, autenticacao: 0.035 },
            // O que a sua plataforma de envio cobra por mensagem ALÉM da Meta.
            taxaPlataforma: { semImagem: 0, comImagem: 0.20 },
            impostos: 0,             // % sobre o total
            entregaEsperada: 90,     // %
          };
          if (typeof module !== 'undefined') module.exports = CONFIG;
          FIM
          cat > "$d/calculo.js" <<'FIM'
          // Regras de custo e alçada, usadas pela página e pela automação.
          const CALC = {
            TIPOS: { marketing: 'Marketing', utilidade: 'Utilidade', autenticacao: 'Autenticação' },
            FORMATOS: { semImagem: 'Sem imagem', comImagem: 'Com imagem' },
            PAPEIS: { marketing: 'Gestor de marketing', financeiro: 'Financeiro' },
            custo(c, p) {
              const unitario = (c.tarifas[p.tipo] + c.taxaPlataforma[p.formato]) * (1 + c.impostos / 100);
              const maximo = p.contatos * unitario;
              return { unitario, maximo, esperado: maximo * c.entregaEsperada / 100 };
            },
            // Papéis que precisam aprovar. Lista vazia = liberação automática.
            alcada(c, maximo, usadoNoMes = 0) {
              const l = c.limites;
              if (l.orcamentoMes && usadoNoMes + maximo > l.orcamentoMes) return { papeis: ['marketing', 'financeiro'], motivo: 'Passa do orçamento do mês' };
              if (maximo <= l.automatico) return { papeis: [], motivo: '' };
              if (maximo <= l.umaAprovacao) return { papeis: ['marketing'], motivo: '' };
              return { papeis: ['marketing', 'financeiro'], motivo: '' };
            },
            prazo(c, papeis, inicio = new Date()) {
              if (!papeis.length) return null;
              const d = new Date(inicio);
              let min = 60 * (papeis.length > 1 ? c.prazos.duasAprovacoes : c.prazos.umaAprovacao);
              for (let i = 0; i < 60000 && min > 0; i++) {
                if (d.getDay() % 6 && d.getHours() >= 9 && d.getHours() < 18) min--;
                d.setMinutes(d.getMinutes() + 1);
              }
              return d;
            },
            brl: n => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
            num: n => n.toLocaleString('pt-BR'),
            data: d => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          };
          if (typeof module !== 'undefined') module.exports = CALC;
          FIM
          cat > "$d/.github/scripts/governanca.js" <<'FIM'
          // Avalia um pedido de disparo aberto como issue. Sem dependências externas.
          // A situação é sempre recalculada a partir dos comentários, então rodar de novo não causa erro.
          const fs = require('fs'), path = require('path'), crypto = require('crypto');
          const raiz = path.join(__dirname, '..', '..');
          const C = require(path.join(raiz, 'config.js')), K = require(path.join(raiz, 'calculo.js'));
          const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
          const API = process.env.GITHUB_API_URL || 'https://api.github.com', REPO = process.env.GITHUB_REPOSITORY;
          const BOT = 'github-actions[bot]', MARCA = /<!-- revisao (\{.*?\}) -->/;
          const CORES = { aguardando: 'fbca04', autorizado: '0e8a16', ajuste: 'd93f0b', recusado: 'b60205', enviado: '1d76db', cancelado: '6a737d', invalido: 'e99695' };
          const FINAIS = ['enviado', 'recusado', 'cancelado'];

          async function gh(metodo, rota, corpo) {
            const r = await fetch(API + '/repos/' + REPO + rota, { method: metodo, body: corpo && JSON.stringify(corpo), headers: { authorization: 'Bearer ' + process.env.GITHUB_TOKEN, accept: 'application/vnd.github+json', 'content-type': 'application/json' } });
            if (!r.ok) throw Object.assign(new Error(`${metodo} ${rota}: ${r.status} ${await r.text()}`), { status: r.status });
            return r.status === 204 ? null : r.json();
          }
          async function todos(rota) {
            const tudo = [];
            for (let p = 1; ; p++) { const l = await gh('GET', `${rota}${rota.includes('?') ? '&' : '?'}per_page=100&page=${p}`); tudo.push(...l); if (l.length < 100) return tudo; }
          }
          const igual = (a, b) => a.toLowerCase() === b.toLowerCase(), tem = (l, u) => l.some(x => igual(x, u));
          const seguro = s => String(s).replace(/[\r\n]+/g, ' ').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/[\\|`*_\[\]]/g, '\\$&').replace(/@/g, '@\u200b');

          function ler(corpo) {
            const m = /```json\s*\n([\s\S]*?)\n```/.exec((corpo || '').replace(/\r/g, ''));
            if (!m) return { erro: 'Não encontrei o bloco de dados do pedido.' };
            let d; try { d = JSON.parse(m[1]); } catch { return { erro: 'O bloco de dados não é um JSON válido. Confira vírgulas e aspas.' }; }
            if (!d || typeof d !== 'object') return { erro: 'O bloco de dados está vazio.' };
            const p = { contatos: d.contatos, tipo: d.tipo, formato: d.formato, envio: d.envio };
            for (const k of ['campanha', 'area', 'publico', 'template', 'mensagem']) {
              if (typeof d[k] !== 'string' || !d[k].trim()) return { erro: `Preencha o campo "${k}".` };
              p[k] = d[k].trim().slice(0, 1500);
            }
            p.resultado = typeof d.resultado === 'string' ? d.resultado.trim().slice(0, 300) : '';
            if (!Number.isInteger(p.contatos) || p.contatos < 1) return { erro: '"contatos" precisa ser um número inteiro maior que zero.' };
            if (!Object.hasOwn(K.TIPOS, p.tipo)) return { erro: '"tipo" precisa ser marketing, utilidade ou autenticacao.' };
            if (!Object.hasOwn(K.FORMATOS, p.formato)) return { erro: '"formato" precisa ser semImagem ou comImagem.' };
            if (typeof p.envio !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(p.envio) || isNaN(new Date(p.envio))) return { erro: '"envio" precisa estar no formato 2027-01-31T10:00.' };
            if (!C.areas.includes(p.area) && !/^Outros: \S/.test(p.area)) return { erro: `"area" precisa ser ${C.areas.join(', ')} ou "Outros: nome da área".` };
            if (d.conferencia !== true) return { erro: 'A conferência (LGPD, lista, template e links) precisa estar confirmada.' };
            return { p, hash: crypto.createHash('sha256').update(JSON.stringify(Object.entries(p).sort())).digest('hex').slice(0, 16) };
          }

          // Aplica em ordem os comandos feitos depois da última revisão.
          function situacao(rev, comentarios, autor) {
            const s = { status: rev.papeis.length ? 'aguardando' : 'autorizado', ok: {}, respostas: {} };
            const aprovador = u => Object.values(C.aprovadores).some(l => tem(l, u));
            for (const c of comentarios) {
              if (c.id <= rev.id || c.user.login === BOT || c.updated_at !== c.created_at) continue; // comentário editado não vale
              const m = /^\/(aprovar|ajuste|recusar|enviado|cancelar)\b[ \t]*([^\r\n]*)/i.exec(c.body.trim()); if (!m) continue;
              const cmd = m[1].toLowerCase(), arg = m[2].trim(), u = c.user.login, diz = t => { s.respostas[c.id] = t; };
              const meus = rev.papeis.filter(p => tem(C.aprovadores[p], u));
              const proprio = igual(u, autor) && !C.aprovarProprioPedido;
              if (FINAIS.includes(s.status)) { diz('Este pedido já está encerrado. Abra outro.'); continue; }
              if (cmd === 'aprovar') {
                if (s.status !== 'aguardando') { diz('Este pedido não está aguardando aprovação.'); continue; }
                if (!meus.length) { diz('Você não está entre os aprovadores deste pedido.'); continue; }
                if (proprio) { diz('Quem fez o pedido não pode aprovar. Outra pessoa precisa decidir.'); continue; }
                if (!C.aprovarProprioPedido && Object.values(s.ok).some(x => igual(x, u))) { diz('Você já aprovou. A segunda aprovação precisa ser de outra pessoa.'); continue; }
                const livres = meus.filter(p => !s.ok[p]);
                if (!livres.length) { diz('Esse papel já aprovou.'); continue; }
                for (const p of C.aprovarProprioPedido ? livres : livres.slice(0, 1)) s.ok[p] = u;
                const falta = rev.papeis.filter(p => !s.ok[p]);
                if (falta.length) diz(`Aprovação de @${u} registrada. Falta: ${falta.map(p => K.PAPEIS[p]).join(' e ')}.`); else s.status = 'autorizado';
              } else if (cmd === 'ajuste' || cmd === 'recusar') {
                if (!aprovador(u)) { diz('Só aprovadores podem fazer isso.'); continue; }
                if (proprio) { diz('Para desistir do próprio pedido, use `/cancelar`.'); continue; }
                if (!arg) { diz(`Escreva o motivo: \`/${cmd} motivo\`.`); continue; }
                s.status = cmd === 'ajuste' ? 'ajuste' : 'recusado'; s.motivo = arg; s.quem = u;
              } else if (cmd === 'cancelar') {
                if (!igual(u, autor) && !aprovador(u)) { diz('Só o solicitante ou um aprovador pode cancelar.'); continue; }
                s.status = 'cancelado'; s.quem = u;
              } else {
                if (!igual(u, autor) && !aprovador(u) && !tem(C.operacao, u)) { diz('Você não está autorizado a registrar o envio.'); continue; }
                if (s.status !== 'autorizado') { diz('Este pedido **não está autorizado**. O disparo não deve ser feito.'); continue; }
                const n = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:\s+(?:R\$\s*)?([\d.,]+))?$/.exec(arg), custo = n && n[2] ? Number(n[2].includes(',') ? n[2].replace(/\./g, '').replace(',', '.') : n[2]) : null;
                if (!n || Number.isNaN(custo)) { diz('Use `/enviado entregues custo`, por exemplo `/enviado 9120 2933,90`. O custo é opcional.'); continue; }
                s.status = 'enviado'; s.entregues = Number(n[1].replace(/\./g, '')); s.custo = custo ?? s.entregues * rev.unitario;
              }
            }
            return s;
          }

          async function usadoNoMes(mes, menos) {
            let t = 0;
            for (const i of await todos('/issues?labels=disparo&state=all')) {
              if (i.number === menos || i.pull_request || !i.labels.some(l => ['aguardando', 'autorizado', 'enviado'].includes(l.name))) continue;
              const { p } = ler(i.body); if (p && p.envio.startsWith(mes)) t += K.custo(C, p).maximo;
            }
            return t;
          }

          async function main() {
            const n = ev.issue.number, issue = await gh('GET', '/issues/' + n), autor = issue.user.login;
            if (!/disparo-whatsapp/.test(issue.body || '')) return;
            const comentarios = await todos(`/issues/${n}/comments`), antes = issue.labels.map(l => l.name);
            const atual = antes.find(l => CORES[l]), comentar = body => gh('POST', `/issues/${n}/comments`, { body });
            const rotular = async novo => {
              for (const [name, color] of [['disparo', 'b8f5d0'], [novo, CORES[novo]]]) await gh('POST', '/labels', { name, color }).catch(e => { if (e.status !== 422) throw e; });
              await gh('PUT', `/issues/${n}/labels`, { labels: [...new Set([...antes.filter(l => !CORES[l]), 'disparo', novo])] });
            };
            const barrar = async t => { await rotular('invalido'); await comentar('### Pedido não avaliado\n' + t + '\n\n**Não faça o disparo.**'); };

            let rev = null;
            for (const c of comentarios) { const m = c.user.login === BOT && MARCA.exec(c.body); if (m) rev = { ...JSON.parse(m[1]), id: c.id }; }
            let s = rev && situacao(rev, comentarios, autor);
            const encerrado = s && FINAIS.includes(s.status);

            if (!encerrado) {
              if (ev.repository.private === false && !C.solicitantes.length) return barrar('O repositório é público. Torne-o privado ou preencha `solicitantes` em `governanca.yml`.');
              if (C.solicitantes.length && !tem(C.solicitantes, autor)) return barrar(`@${autor} não está na lista de solicitantes de \`governanca.yml\`.`);
              const { p, hash, erro } = ler(issue.body);
              if (erro) return ev.comment ? undefined : barrar(erro + ' Edite a issue para corrigir.');
              if (!rev || rev.hash !== hash) {
                const k = K.custo(C, p), usado = C.limites.orcamentoMes ? await usadoNoMes(p.envio.slice(0, 7), n) : 0;
                const { papeis, motivo } = K.alcada(C, k.maximo, usado), prazo = K.prazo(C, papeis);
                const vazio = papeis.filter(x => !C.aprovadores[x].length);
                const dados = { hash, papeis, unitario: k.unitario, maximo: k.maximo };
                const linhas = [['Custo aproximado', `**${K.brl(k.esperado)}** (${C.entregaEsperada}% entregues)`], ['Custo máximo', `**${K.brl(k.maximo)}**`], ['Contatos', K.num(p.contatos)], ['Tipo e formato', `${K.TIPOS[p.tipo]}, ${K.FORMATOS[p.formato].toLowerCase()}`], ['Campanha', seguro(p.campanha)], ['Área', seguro(p.area)], ['Público', seguro(p.publico)], ['Template', seguro(p.template)], ['Envio', K.data(p.envio)], ...(p.resultado ? [['Resultado esperado', seguro(p.resultado)]] : []), ...(C.limites.orcamentoMes ? [['Orçamento do mês', `${K.brl(usado)} comprometidos de ${K.brl(C.limites.orcamentoMes)}`]] : [])];
                const pedir = papeis.map(x => `- **${K.PAPEIS[x]}:** ${C.aprovadores[x].map(u => '@' + u).join(' ou ') || 'ninguém cadastrado em `governanca.yml`'}`).join('\n');
                const novo = await comentar(`### ${rev ? 'Pedido alterado: aprovações anteriores não valem mais' : 'Pedido recebido'}\n\n| | |\n|---|---|\n${linhas.map(l => `| ${l[0]} | ${l[1]} |`).join('\n')}\n\n**Mensagem**\n\n> ${p.mensagem.split(/\r?\n/).map(seguro).join('\n> ')}\n\n` +
                  (papeis.length ? `### Precisa de aprovação${motivo ? ': ' + motivo.toLowerCase() : ''}\n${pedir}\n\nDecidir até **${K.data(prazo)}**. Responda com \`/aprovar\`, \`/ajuste motivo\` ou \`/recusar motivo\`.${vazio.length ? '\n\n**Atenção:** sem aprovador cadastrado, o pedido fica parado.' : ''}` : '### Autorizado automaticamente\nDentro do limite de liberação automática. Depois do envio, comente `/enviado entregues custo`.') + `\n\n<!-- revisao ${JSON.stringify(dados)} -->`);
                rev = { ...dados, id: novo.id }; s = situacao(rev, [], autor);
                await rotular(s.status);
                const resp = [...new Set(papeis.flatMap(x => C.aprovadores[x]))].slice(0, 10);
                if (resp.length) await gh('POST', `/issues/${n}/assignees`, { assignees: resp }).catch(() => {});
                return;
              }
            } else if (!ev.comment && ev.action === 'edited') await comentar('Este pedido já está encerrado e a alteração não foi considerada. Abra outro.');

            if (ev.comment && s.respostas[ev.comment.id]) await comentar(s.respostas[ev.comment.id]);
            if (atual !== s.status) {
              await rotular(s.status);
              const quem = rev.papeis.map(p => s.ok[p] && `${K.PAPEIS[p]}: @${s.ok[p]}`).filter(Boolean).join('; ');
              const dif = s.status === 'enviado' ? rev.maximo - s.custo : 0;
              const txt = {
                autorizado: `### Autorizado\n${quem}\n\nLimite deste disparo: **${K.brl(rev.maximo)}**. Depois do envio, comente \`/enviado entregues custo\`.`,
                ajuste: `### Ajuste pedido\n@${autor}, ${s.quem} pediu: ${seguro(s.motivo || '')}\n\nEdite a issue e altere os dados do bloco. O pedido volta sozinho para aprovação.`,
                recusado: `### Recusado\n${s.quem}: ${seguro(s.motivo || '')}\n\n**Não faça o disparo.**`,
                cancelado: `### Cancelado por ${s.quem}\n**Não faça o disparo.**`,
                enviado: s.status === 'enviado' ? `### Envio registrado\n${K.num(s.entregues)} entregues, custo de **${K.brl(s.custo)}** (${K.brl(Math.abs(dif))} ${dif >= 0 ? 'abaixo' : 'acima'} do máximo autorizado).` : '',
              }[s.status];
              if (txt) await comentar(txt);
            }
            if (FINAIS.includes(s.status) && issue.state === 'open') await gh('PATCH', '/issues/' + n, { state: 'closed', state_reason: s.status === 'enviado' ? 'completed' : 'not_planned' });
          }
          main().catch(e => { console.error(e); process.exit(1); });
          FIM
          node "$d/.github/scripts/governanca.js"
