// Client ID OAuth do Google que cada pessoa cria e cola na página. Fica só no navegador dela.
(function (root) {
  const SUFFIX = '.apps.googleusercontent.com';
  const FORMAT = /^\d+(-[a-z0-9_]+)?\.apps\.googleusercontent\.com$/;

  // Devolve o Client ID limpo ou lança um erro com uma mensagem para mostrar na tela.
  function parse(text) {
    const id = String(text ?? '').trim().replace(/^["']|["']$/g, '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
    if (!id) throw new Error('Cole o seu Client ID do Google.');
    if (/^GOCSPX-/i.test(id)) throw new Error('Isso é a chave secreta do cliente, não o Client ID. O app não usa a chave secreta: cole o ID que termina em ' + SUFFIX + '.');
    const lower = id.toLowerCase();
    if (!FORMAT.test(lower)) throw new Error('Isso não parece um Client ID do Google. Ele começa com números e termina em ' + SUFFIX + '.');
    return lower;
  }

  // Versão curta para a pessoa reconhecer qual ID está salvo.
  function short(id) {
    const name = id.slice(0, -SUFFIX.length);
    return name.length > 20 ? `${name.slice(0, 12)}…${name.slice(-4)}` : name;
  }

  const api = { parse, short };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenClientId = api;
})(typeof window !== 'undefined' ? window : globalThis);
