// Barra única com duas alças (início e fim), em passos inteiros de 0 a max.
// Feita com Pointer Events: funciona com dedo, mouse e caneta, no Chrome e no Firefox.
//  - toque na trilha move a alça mais próxima e já começa o arraste;
//  - com as duas alças no mesmo ponto, a direção do primeiro movimento escolhe qual anda;
//  - as alças não se cruzam; podem ficar no mesmo mês;
//  - arraste na horizontal move a alça; na vertical a página rola (touch-action: pan-y);
//  - teclado: setas (1), PageUp/PageDown (12), Home/End.
(function (root) {
  function createRangeSlider(container, { max = 0, start = 0, end = 0, onInput, labels = ['Início', 'Fim'] } = {}) {
    let min = 0;
    let values = [start, end];
    let disabled = false;

    container.classList.add('rs');
    container.innerHTML = '';
    const track = document.createElement('div');
    track.className = 'rs-track';
    const fill = document.createElement('div');
    fill.className = 'rs-fill';
    track.append(fill);
    const handles = labels.map((label, i) => {
      const h = document.createElement('div');
      h.className = 'rs-handle';
      h.tabIndex = 0;
      h.setAttribute('role', 'slider');
      h.setAttribute('aria-label', label);
      h.dataset.index = String(i);
      track.append(h);
      return h;
    });
    container.append(track);

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const pct = (v) => (max > min ? ((v - min) / (max - min)) * 100 : 0);

    function render() {
      const [a, b] = values;
      handles[0].style.left = pct(a) + '%';
      handles[1].style.left = pct(b) + '%';
      fill.style.left = pct(a) + '%';
      fill.style.width = (pct(b) - pct(a)) + '%';
      handles.forEach((h, i) => {
        h.setAttribute('aria-valuemin', String(min));
        h.setAttribute('aria-valuemax', String(max));
        h.setAttribute('aria-valuenow', String(values[i]));
        h.setAttribute('aria-disabled', String(disabled));
      });
      // alça do início por cima quando encostada no fim do lado direito, para não ficar presa
      handles[0].style.zIndex = a === b && a === max ? 3 : 2;
    }

    function set(i, v, emit = true) {
      v = clamp(Math.round(v), min, max);
      v = i === 0 ? Math.min(v, values[1]) : Math.max(v, values[0]);
      if (v === values[i]) return;
      values[i] = v;
      render();
      if (emit) onInput?.(values.slice(), i);
    }

    function valueAt(clientX) {
      const r = track.getBoundingClientRect();
      const ratio = r.width ? clamp((clientX - r.left) / r.width, 0, 1) : 0;
      return min + ratio * (max - min);
    }

    let drag = null; // { pointerId, index | null, startX }
    track.addEventListener('pointerdown', (e) => {
      if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const v = valueAt(e.clientX);
      let index;
      if (e.target.classList.contains('rs-handle')) index = Number(e.target.dataset.index);
      else index = Math.abs(v - values[0]) <= Math.abs(v - values[1]) ? 0 : 1;
      // alças juntas: decide pelo lado do toque ou, se for em cima delas, pelo primeiro movimento
      if (values[0] === values[1]) {
        const rounded = Math.round(v);
        index = rounded < values[0] ? 0 : rounded > values[0] ? 1 : null;
      }
      drag = { pointerId: e.pointerId, index, startX: e.clientX };
      track.setPointerCapture?.(e.pointerId);
      if (index !== null) { set(index, v); handles[index].focus({ preventScroll: true }); }
      e.preventDefault();
    });
    track.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (drag.index === null) {
        if (Math.abs(e.clientX - drag.startX) < 3) return;
        drag.index = e.clientX < drag.startX ? 0 : 1;
        handles[drag.index].focus({ preventScroll: true });
      }
      set(drag.index, valueAt(e.clientX));
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      track.releasePointerCapture?.(e.pointerId);
      drag = null;
    };
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);

    handles.forEach((h, i) => h.addEventListener('keydown', (e) => {
      if (disabled) return;
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -12, PageUp: 12 }[e.key];
      if (step) set(i, values[i] + step);
      else if (e.key === 'Home') set(i, i === 0 ? min : values[0]);
      else if (e.key === 'End') set(i, i === 1 ? max : values[1]);
      else return;
      e.preventDefault();
    }));

    render();
    return {
      get values() { return values.slice(); },
      setMax(m) { max = Math.max(0, m); values = [clamp(values[0], 0, max), clamp(values[1], 0, max)]; render(); },
      setValues(a, b) { values = [clamp(Math.min(a, b), 0, max), clamp(Math.max(a, b), 0, max)]; render(); },
      setDisabled(d) { disabled = !!d; container.classList.toggle('rs-disabled', disabled); render(); },
    };
  }

  root.createRangeSlider = createRangeSlider;
})(window);
