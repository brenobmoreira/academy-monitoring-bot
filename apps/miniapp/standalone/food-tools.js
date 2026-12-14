/* Optional standalone, account-local label lookup. No image or GTIN leaves the device on lookup. */
(function (root) {
  'use strict';
  function open(ctx) {
    var h = ctx.h, scanner = root.ShapeFoodScanner, closed = false, stop = null, scanGen = 0;
    var input = h('input', {
      type: 'text', inputmode: 'numeric', enterkeyhint: 'search', maxlength: '22', autocomplete: 'off',
      id: 'meal-barcode', class: 'text-input', placeholder: '8, 12, 13 ou 14 dígitos',
      oninput: function () { pause(); clear(); },
      onkeydown: function (evt) { if (evt.key === 'Enter') { evt.preventDefault(); lookup(); } },
    });
    var video = h('video', { class: 'label-camera', playsinline: '', muted: '', 'aria-label': 'Câmera para o código de barras' });
    var status = h('p', { class: 'hint', role: 'status' });
    var result = h('div', { class: 'label-match' });
    var camera = h('button', { type: 'button', id: 'meal-camera', class: 'btn-soft', text: 'Ler com a câmera', onclick: scan });
    var preview = h('div', { class: 'label-preview' }, video, h('div', { class: 'label-band', 'aria-hidden': 'true' }));
    preview.hidden = true;

    function current() { return !closed && ctx.isCurrent(); }
    function clear() {
      result.replaceChildren();
      status.textContent = '';
    }
    function pause() {
      ++scanGen;
      if (stop) stop();
      stop = null;
      preview.hidden = true;
      camera.textContent = 'Ler com a câmera';
    }
    function lookup() {
      if (!current()) return;
      pause();
      clear();
      var code = scanner.normalize(input.value), key = code && scanner.key(code);
      if (!key) {
        status.textContent = 'Código inválido. Confira os números e inclua o último dígito.';
        input.focus();
        return;
      }
      input.value = code;
      var match = ctx.find(key);
      status.textContent = match ? 'Encontrado nos seus alimentos' : 'Este código ainda não está nos seus alimentos.';
      if (!match && navigator.onLine === false) {
        status.textContent += ' Conecte-se para cadastrar o rótulo.';
        return;
      }
      var action = h('button', {
        type: 'button', class: 'btn-primary', id: 'meal-code-confirm',
        text: match ? 'Escolher quantidade' : 'Cadastrar pelo rótulo',
        onclick: function () {
          if (!current()) return;
          if (input.value !== code || match !== ctx.find(key)) { lookup(); return; }
          ctx.confirm(code, match);
        },
      });
      result.replaceChildren(
        h('strong', { text: match || 'Confira os números da embalagem' }),
        h('p', { class: 'hint', text: code }), action);
      action.focus();
    }
    function scan() {
      if (!current()) return;
      if (stop) { pause(); clear(); return; }
      clear();
      var gen = ++scanGen;
      preview.hidden = false;
      camera.textContent = 'Parar câmera';
      status.textContent = 'Centralize o código com as barras na vertical. Afaste um pouco se estiver desfocado.';
      var options = {};
      if (root.ShapeEanReader) {
        options[scanner.supported() ? 'fallbackDetector' : 'createDetector'] = root.ShapeEanReader.create;
      }
      stop = scanner.start(video, function (code) {
        if (gen !== scanGen || !current()) return;
        input.value = code;
        lookup();
      }, function (message) {
        if (gen !== scanGen || !current()) return;
        pause();
        status.textContent = message;
      }, options);
    }
    function hide() {
      if (stop && document.hidden) {
        pause();
        status.textContent = 'Câmera pausada. Toque para ler novamente.';
      }
    }
    function dispose() {
      closed = true;
      pause();
      input.value = '';
      clear();
      document.removeEventListener('visibilitychange', hide);
    }
    var content = h('div', { class: 'label-reader' },
      h('p', { class: 'hint', text: 'Busca só nos seus alimentos. A imagem fica no aparelho e não é salva.' }),
      camera, preview, h('label', { class: 'field-label', for: input.id, text: 'Ou digite o código' }),
      h('div', { class: 'label-input' }, input, h('button', {
        type: 'button', id: 'meal-code-find', class: 'btn-soft', text: 'Buscar', onclick: lookup,
      })), status, result,
      h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: ctx.close }));
    ctx.open('Código de barras', content, camera);
    document.addEventListener('visibilitychange', hide);
    return dispose;
  }
  root.ShapeFoodTools = { open: open };
})(window);
