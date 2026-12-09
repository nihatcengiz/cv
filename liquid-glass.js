/* ==========================================================================
   Liquid Glass layer (experimental branch: liquid-glass-ui)
   Vanilla adaptation of ideas from bilalgursen/liquid-glass (MIT):
   - rounded-box signed distance + bevel height field -> edge refraction
   - per-channel offset for a light colour split at the rim
   - pointer light that follows the cursor
   The original draws with a WebGL2 shader; here the bevel is baked into a
   displacement map that an SVG filter applies through backdrop-filter.
   That path works in Chromium only; other browsers keep the CSS frost.
   ========================================================================== */
(function () {
  'use strict';

  var LIGHT_TARGETS = '.glass-panel, .lg-surface, .action-btn, .btn-outline, .mobile-toggle';
  var LENS_TARGETS = '.action-btn, .btn-outline, .pcb-preview-card, .about-card';

  var reduceTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)').matches;

  /* ---------- Backdrop blobs ---------- */
  if (!reduceTransparency && !document.querySelector('.lg-backdrop')) {
    var backdrop = document.createElement('div');
    backdrop.className = 'lg-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.innerHTML = '<span class="lg-blob"></span><span class="lg-blob"></span><span class="lg-blob"></span>';
    document.body.insertBefore(backdrop, document.body.firstChild);
  }

  /* ---------- Pointer light ---------- */
  var pending = null;
  var queued = false;
  var lastEl = null;
  document.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    pending = e;
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      var ev = pending;
      var el = ev.target && ev.target.closest ? ev.target.closest(LIGHT_TARGETS) : null;
      if (lastEl && lastEl !== el) {
        lastEl.style.removeProperty('--lg-mx');
        lastEl.style.removeProperty('--lg-my');
      }
      lastEl = el;
      if (!el) return;
      var r = el.getBoundingClientRect();
      el.style.setProperty('--lg-mx', ((ev.clientX - r.left) / r.width * 100).toFixed(1) + '%');
      el.style.setProperty('--lg-my', ((ev.clientY - r.top) / r.height * 100).toFixed(1) + '%');
    });
  }, { passive: true });

  /* ---------- Refraction lenses (Chromium) ---------- */
  var brands = navigator.userAgentData && navigator.userAgentData.brands;
  var isChromium = !!(brands && brands.some(function (b) { return /Chromium/.test(b.brand); }));
  if (!isChromium || reduceTransparency) return;

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var defsHost = document.createElementNS(SVG_NS, 'svg');
  defsHost.setAttribute('aria-hidden', 'true');
  defsHost.setAttribute('width', '0');
  defsHost.setAttribute('height', '0');
  defsHost.style.position = 'absolute';
  defsHost.style.pointerEvents = 'none';
  var defs = document.createElementNS(SVG_NS, 'defs');
  defsHost.appendChild(defs);
  document.body.appendChild(defsHost);

  // Signed distance to a rounded box centred at the origin (inside < 0)
  function sdRoundBox(px, py, hx, hy, r) {
    var qx = Math.abs(px) - hx + r;
    var qy = Math.abs(py) - hy + r;
    var ox = Math.max(qx, 0), oy = Math.max(qy, 0);
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
  }

  // Bake the bevel into an RG displacement map (128 = no shift)
  function buildMap(w, h, radius) {
    var scale = Math.min(1, 160 / Math.max(w, h));   // keep the bitmap small
    var cw = Math.max(8, Math.round(w * scale));
    var ch = Math.max(8, Math.round(h * scale));
    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    var img = ctx.createImageData(cw, ch);
    var data = img.data;

    var hx = w / 2, hy = h / 2;
    var r = Math.min(radius, hx, hy);
    var bevel = Math.max(6, Math.min(28, Math.min(w, h) * 0.35));
    var eps = 1;

    for (var j = 0; j < ch; j++) {
      for (var i = 0; i < cw; i++) {
        var px = (i + 0.5) / cw * w - hx;
        var py = (j + 0.5) / ch * h - hy;
        var d = sdRoundBox(px, py, hx, hy, r);
        var dx = 0, dy = 0;
        if (d < 0) {
          var t = Math.min(Math.max(-d / bevel, 0), 1);
          t = Math.pow(t, 1 / 1.4);
          var height = Math.sqrt(1 - (1 - t) * (1 - t));
          var edge = 1 - height;                         // 1 at the rim, 0 on the flat top
          var gx = sdRoundBox(px + eps, py, hx, hy, r) - sdRoundBox(px - eps, py, hx, hy, r);
          var gy = sdRoundBox(px, py + eps, hx, hy, r) - sdRoundBox(px, py - eps, hx, hy, r);
          var len = Math.sqrt(gx * gx + gy * gy) || 1;
          // Sample inward from the rim: the edge magnifies like a lens
          dx = -(gx / len) * edge;
          dy = -(gy / len) * edge;
        }
        var k = (j * cw + i) * 4;
        data[k] = Math.round(128 + dx * 127);
        data[k + 1] = Math.round(128 + dy * 127);
        data[k + 2] = 128;
        data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL();
  }

  function el(tag, attrs) {
    var n = document.createElementNS(SVG_NS, tag);
    for (var a in attrs) n.setAttribute(a, attrs[a]);
    return n;
  }

  function channel(i) {
    var m = ['0 0 0 0 0', '0 0 0 0 0', '0 0 0 0 0', '0 0 0 1 0'];
    m[i] = ['1 0 0 0 0', '0 1 0 0 0', '0 0 1 0 0'][i];
    return m.join(' ');
  }

  var uid = 0;
  function buildFilter(target) {
    var rect = target.getBoundingClientRect();
    var w = Math.round(rect.width), h = Math.round(rect.height);
    if (w < 8 || h < 8) return;
    var key = w + 'x' + h;
    if (target.__lgKey === key) return;
    target.__lgKey = key;

    var radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
    var id = target.__lgId || ('lg-lens-' + (++uid));
    target.__lgId = id;
    var old = document.getElementById(id);
    if (old) old.remove();

    var strength = Math.min(40, Math.max(12, Math.min(w, h) * 0.5));
    var f = el('filter', {
      id: id, x: 0, y: 0, width: w, height: h,
      filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse',
      'color-interpolation-filters': 'sRGB'
    });
    f.appendChild(el('feImage', {
      href: buildMap(w, h, radius), x: 0, y: 0, width: w, height: h,
      preserveAspectRatio: 'none', result: 'map'
    }));
    // Red, green and blue bend by slightly different amounts
    [1, 1.06, 1.12].forEach(function (mul, i) {
      f.appendChild(el('feDisplacementMap', {
        in: 'SourceGraphic', in2: 'map', scale: (strength * mul).toFixed(1),
        xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' + i
      }));
      f.appendChild(el('feColorMatrix', { in: 'd' + i, type: 'matrix', values: channel(i), result: 'c' + i }));
    });
    f.appendChild(el('feBlend', { in: 'c0', in2: 'c1', mode: 'screen', result: 'rg' }));
    f.appendChild(el('feBlend', { in: 'rg', in2: 'c2', mode: 'screen' }));
    defs.appendChild(f);

    target.style.setProperty('--lg-filter', 'url(#' + id + ')');
    target.classList.add('lg-refract');
  }

  var queue = new Set();
  var scheduled = false;
  function flush() {
    scheduled = false;
    queue.forEach(buildFilter);
    queue.clear();
  }
  var ro = new ResizeObserver(function (entries) {
    entries.forEach(function (e) { queue.add(e.target); });
    if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
  });

  document.querySelectorAll(LENS_TARGETS).forEach(function (t) { ro.observe(t); });
})();
