// Períodos em meses, no fuso do navegador de quem usa.
// Índice 0 = mês da primeira escuta; o último índice = mês atual.
// Início = primeiro segundo do mês escolhido; fim = último segundo do mês escolhido, ou agora se for o mês atual.
(function (root) {
  function monthStart(year, month) { return Math.floor(new Date(year, month, 1, 0, 0, 0).getTime() / 1000); }

  function createMonths(oldestTs, nowTs) {
    const o = new Date(oldestTs * 1000);
    const n = new Date(nowTs * 1000);
    const y0 = o.getFullYear(), m0 = o.getMonth();
    const count = (n.getFullYear() - y0) * 12 + (n.getMonth() - m0) + 1;
    const ym = (i) => ({ year: y0 + Math.floor((m0 + i) / 12), month: (m0 + i) % 12 });
    const last = count - 1;
    const indexOf = (year, month) => (year - y0) * 12 + (month - m0);
    return {
      count,
      last,
      firstYear: y0,
      lastYear: n.getFullYear(),
      ym,
      // índice do mês/ano; fora do histórico vai para o mês válido mais próximo
      indexOf(year, month) { return Math.min(last, Math.max(0, indexOf(year, month))); },
      startTs(i) { const { year, month } = ym(i); return monthStart(year, month); },
      endTs(i) {
        if (i >= last) return nowTs;
        const { year, month } = ym(i);
        return monthStart(year, month + 1) - 1;
      },
      label(i, locale = 'pt-BR') {
        const { year, month } = ym(i);
        return new Date(year, month, 1).toLocaleDateString(locale, { month: 'short', year: 'numeric' });
      },
      // padrão: da primeira escuta até 12 meses atrás (ou o meio, se o histórico for curto)
      defaults() { return { start: 0, end: last >= 13 ? last - 12 : Math.floor(last / 2) }; },
    };
  }

  const api = { createMonths };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenPeriod = api;
})(typeof window !== 'undefined' ? window : globalThis);
