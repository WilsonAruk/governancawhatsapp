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
