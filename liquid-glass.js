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

  /* ---------- Backdrop: grid + PCB traces ---------- */
  if (!reduceTransparency && !document.querySelector('.lg-backdrop')) {
    var backdrop = document.createElement('div');
    backdrop.className = 'lg-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.innerHTML = '<span class="lg-grid"></span><span class="lg-traces"></span>';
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

  /* ---------- Springs ----------
     Damped spring, semi-implicit Euler, as in the original stepSpring.
     omega = stiffness (rad/s), zeta = damping ratio (< 1 overshoots). */
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var SPRING_PRESS = { omega: 16, zeta: 0.6 };   // value from the original
  var SPRING_THUMB = { omega: 14, zeta: 0.55 };
  var SPRING_MELT = { omega: 11, zeta: 0.45 };

  function Spring(x, cfg) {
    this.x = x; this.v = 0; this.t = x;
    this.w = cfg.omega; this.z = cfg.zeta;
  }
  Spring.prototype.step = function (dt) {
    var a = -this.w * this.w * (this.x - this.t) - 2 * this.z * this.w * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
    if (Math.abs(this.x - this.t) < 1e-4 && Math.abs(this.v) < 1e-3) {
      this.x = this.t; this.v = 0;
      return false;
    }
    return true;
  };

  // One frame loop for every spring; it stops when all of them settle
  var movers = new Set();
  var running = false;
  var lastTime = 0;
  function frame(now) {
    var dt = Math.min((now - lastTime) / 1000, 1 / 30);
    lastTime = now;
    movers.forEach(function (m) {
      var moving = false;
      m.springs.forEach(function (s) {
        // two half steps keep stiff springs stable on slow frames
        if (s.step(dt / 2) | s.step(dt / 2)) moving = true;
      });
      m.render();
      if (!moving) movers.delete(m);
    });
    if (movers.size) requestAnimationFrame(frame);
    else running = false;
  }
  function kick(m) {
    if (reduceMotion) {
      m.springs.forEach(function (s) { s.x = s.t; s.v = 0; });
      m.render();
      return;
    }
    movers.add(m);
    if (!running) {
      running = true;
      lastTime = performance.now();
      requestAnimationFrame(frame);
    }
  }

  /* ---------- Spring press: squash wide when pressed, overshoot on release ---------- */
  var pressers = new WeakMap();
  function pressFor(el, depth, hoverGrow) {
    var s = new Spring(1, SPRING_PRESS);
    var m = {
      springs: [s],
      scale: function () {
        var x = s.x;
        return { sx: x * (1 + (1 - x) * 0.6), sy: x };
      },
      render: function () {
        var k = m.scale();
        el.style.transform = (k.sx === 1 && k.sy === 1) ? '' : 'scale(' + k.sx.toFixed(4) + ',' + k.sy.toFixed(4) + ')';
        if (m.onRender) m.onRender();
      }
    };
    var over = false;
    function aim(t) { s.t = t; kick(m); }
    el.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { over = true; if (hoverGrow) aim(hoverGrow); } });
    el.addEventListener('pointerleave', function () { over = false; aim(1); });
    el.addEventListener('pointerdown', function () { aim(depth); });
    ['pointerup', 'pointercancel'].forEach(function (t) {
      el.addEventListener(t, function () { aim(over && hoverGrow ? hoverGrow : 1); });
    });
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') aim(depth); });
    el.addEventListener('keyup', function () { aim(1); });
    pressers.set(el, m);
    return m;
  }

  document.querySelectorAll('.btn, .action-btn, .mobile-toggle').forEach(function (el) {
    pressFor(el, 0.92, 1.04);
  });
  document.querySelectorAll('.glass-panel').forEach(function (el) {
    pressFor(el, 0.985, 0);
  });

  /* ---------- Liquid thumbs: TR/EN selector and theme switch ---------- */
  var root = document.documentElement;

  function thumbFor(thumb, travel, isOn) {
    var s = new Spring(isOn() ? 1 : 0, SPRING_THUMB);
    var m = {
      springs: [s],
      render: function () {
        // stretch along the motion, thin across it: a drop being dragged
        var st = Math.min(Math.abs(s.v) * 0.045, 0.28);
        thumb.style.transform = 'translateX(' + (s.x * travel()).toFixed(2) + 'px) scale(' +
          (1 + st).toFixed(3) + ',' + (1 - st * 0.55).toFixed(3) + ')';
      },
      sync: function () {
        var t = isOn() ? 1 : 0;
        if (t !== s.t) { s.t = t; kick(m); }
      }
    };
    m.render();
    return m;
  }

  var thumbs = [];
  var seg = document.querySelector('#lang-toggle-btn .lg-seg');
  if (seg) {
    var segThumb = seg.querySelector('.lg-thumb');
    thumbs.push(thumbFor(segThumb, function () { return (seg.clientWidth - 6) / 2; },
      function () { return root.lang === 'en'; }));
  }
  var themeBtn = document.getElementById('theme-toggle-btn');
  if (themeBtn) {
    var themeThumb = themeBtn.querySelector('.lg-thumb');
    if (themeThumb) {
      thumbs.push(thumbFor(themeThumb, function () { return themeBtn.clientWidth - 6 - themeThumb.offsetWidth; },
        function () { return root.getAttribute('data-theme') !== 'light'; }));
    }
    themeBtn.setAttribute('role', 'switch');
  }
  function syncState() {
    thumbs.forEach(function (t) { t.sync(); });
    if (themeBtn) themeBtn.setAttribute('aria-checked', String(root.getAttribute('data-theme') !== 'light'));
  }
  new MutationObserver(syncState).observe(root, { attributes: true, attributeFilter: ['lang', 'data-theme'] });
  syncState();
  window.addEventListener('resize', function () { thumbs.forEach(function (t) { t.render(); }); });

  /* ---------- Melt: header controls fuse into one drop on hover ---------- */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var gooHost = document.createElementNS(SVG_NS, 'svg');
  gooHost.setAttribute('aria-hidden', 'true');
  gooHost.setAttribute('width', '0');
  gooHost.setAttribute('height', '0');
  gooHost.style.position = 'absolute';
  gooHost.innerHTML =
    '<filter id="lg-goo" x="-20%" y="-50%" width="140%" height="200%" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceGraphic" stdDeviation="5" result="b"/>' +
      '<feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="g"/>' +
      '<feOffset in="g" dy="1.5" result="o"/>' +
      '<feComposite in="g" in2="o" operator="out" result="rim"/>' +
      '<feFlood flood-color="#ffffff" flood-opacity="0.45"/>' +
      '<feComposite in2="rim" operator="in" result="rimLight"/>' +
      '<feMerge><feMergeNode in="g"/><feMergeNode in="rimLight"/></feMerge>' +
    '</filter>';
  document.body.appendChild(gooHost);

  var melt = document.querySelector('.lg-melt');
  var goo = melt && melt.querySelector('.lg-melt-goo');
  if (melt && goo) {
    var pads = 12;                       // .lg-melt-goo inset
    var shapes = goo.querySelectorAll('i');
    var btns = melt.querySelectorAll('.action-btn');
    var ms = new Spring(0, SPRING_MELT);
    var meltMover = { springs: [ms], render: layout };

    function box(btn) {
      var p = pressers.get(btn);
      var k = p ? p.scale() : { sx: 1, sy: 1 };
      var w = btn.offsetWidth, h = btn.offsetHeight;
      return { x: btn.offsetLeft + w * (1 - k.sx) / 2, y: btn.offsetTop + h * (1 - k.sy) / 2, w: w * k.sx, h: h * k.sy };
    }
    function place(el, b) {
      el.style.width = Math.max(b.w, 0).toFixed(2) + 'px';
      el.style.height = Math.max(b.h, 0).toFixed(2) + 'px';
      el.style.transform = 'translate(' + (b.x + pads).toFixed(2) + 'px,' + (b.y + pads).toFixed(2) + 'px)';
    }
    function layout() {
      if (btns.length < 2) return;
      var a = box(btns[0]), b = box(btns[1]);
      var m = Math.max(ms.x, 0);
      var gap = b.x - (a.x + a.w);
      // both bodies lean toward each other, a neck fills the gap
      var lean = gap * 0.35 * Math.min(m, 1.2);
      place(shapes[0], { x: a.x, y: a.y, w: a.w + lean, h: a.h });
      place(shapes[1], { x: b.x - lean, y: b.y, w: b.w + lean, h: b.h });
      var neckH = Math.min(a.h, b.h) * 0.75 * Math.min(m, 1.15);
      var cy = (a.y + a.h / 2 + b.y + b.h / 2) / 2;
      place(shapes[2], { x: a.x + a.w - 14, y: cy - neckH / 2, w: gap + 28, h: neckH });
    }

    btns.forEach(function (btn) {
      var p = pressers.get(btn);
      if (p) p.onRender = function () { kick(meltMover); };
    });
    melt.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { ms.t = 1; kick(meltMover); } });
    melt.addEventListener('pointerleave', function () { ms.t = 0; kick(meltMover); });
    melt.addEventListener('focusin', function () { ms.t = 1; kick(meltMover); });
    melt.addEventListener('focusout', function () { ms.t = 0; kick(meltMover); });
    window.addEventListener('resize', layout);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(layout);
    layout();
    root.classList.add('lg-goo-ready');
  }

  /* ---------- Wave: a ring spreads from the click point on glass cards ---------- */
  if (!reduceMotion) {
    document.addEventListener('pointerdown', function (e) {
      var card = e.target.closest && e.target.closest('.glass-panel');
      if (!card) return;
      var host = card.querySelector(':scope > .lg-wave-host');
      if (!host) {
        host = document.createElement('span');
        host.className = 'lg-wave-host';
        host.setAttribute('aria-hidden', 'true');
        card.appendChild(host);
      }
      var r = card.getBoundingClientRect();
      var x = e.clientX - r.left, y = e.clientY - r.top;
      var far = Math.max(Math.hypot(x, y), Math.hypot(r.width - x, y), Math.hypot(x, r.height - y), Math.hypot(r.width - x, r.height - y));
      var wave = document.createElement('span');
      wave.className = 'lg-wave';
      wave.style.left = x + 'px';
      wave.style.top = y + 'px';
      wave.style.setProperty('--lg-wave-size', (far * 2 / 20 * 1.1).toFixed(1));
      wave.addEventListener('animationend', function () { wave.remove(); });
      host.appendChild(wave);
    }, { passive: true });
  }

  /* ---------- Popups: open like a drop that lands, close softly ----------
     script.js toggles the classes; we watch them and spring the transform. */
  var SPRING_POP = { omega: 15, zeta: 0.52 };

  function popFor(panel, isOpen, opts) {
    var s = new Spring(isOpen() ? 1 : 0, SPRING_POP);
    var base = opts.base || '';
    var m = {
      springs: [s],
      render: function () {
        var x = s.x;
        // stretch along the drop direction while it moves fast
        var st = Math.max(-0.12, Math.min(s.v * 0.012, 0.12));
        var sc = opts.from + (1 - opts.from) * x;
        var sx = sc * (1 - st * 0.5), sy = sc * (1 + st);
        if (x === 1 && s.v === 0) { panel.style.transform = base || ''; return; }
        panel.style.transform = base + ' translateY(' + ((1 - x) * opts.drop).toFixed(2) + 'px) scale(' +
          sx.toFixed(4) + ',' + sy.toFixed(4) + ')';
      }
    };
    var was = isOpen();
    return function () {
      var now = isOpen();
      if (now === was) return;
      was = now;
      if (now) { s.x = 0; s.v = 0; s.t = 1; }
      else { s.t = 0.4; }                // shrink a little while CSS fades it out
      kick(m);
    };
  }

  function watch(target, el, isOpen, opts) {
    if (!target || !el) return;
    var onChange = popFor(el, isOpen, opts);
    new MutationObserver(onChange).observe(target, { attributes: true, attributeFilter: ['class'] });
  }

  var ddWrap = document.querySelector('.dropdown-wrapper');
  watch(ddWrap, ddWrap && ddWrap.querySelector('.dropdown-menu'),
    function () { return ddWrap.classList.contains('open'); }, { from: 0.86, drop: -10 });

  var mainNav = document.getElementById('main-nav');
  watch(mainNav, mainNav, function () {
    return mainNav.classList.contains('open') && window.matchMedia('(max-width: 768px)').matches;
  }, { from: 0.94, drop: -16 });

  var lbModal = document.getElementById('lightbox-modal');
  var lbDialog = lbModal && lbModal.querySelector('.lightbox-dialog');
  watch(lbModal, lbDialog, function () { return lbModal.classList.contains('active'); }, { from: 0.82, drop: 24 });

  // A new slide gives the image a small jelly settle
  var lbImg = document.getElementById('lightbox-img');
  if (lbImg) {
    var js = new Spring(1, SPRING_PRESS);
    var jm = {
      springs: [js],
      render: function () {
        lbImg.style.transform = js.x === 1 && js.v === 0 ? '' :
          'scale(' + (js.x * (1 + (1 - js.x) * 0.5)).toFixed(4) + ',' + js.x.toFixed(4) + ')';
      }
    };
    new MutationObserver(function () { js.x = 0.94; js.v = 0; js.t = 1; kick(jm); })
      .observe(lbImg, { attributes: true, attributeFilter: ['src'] });
  }

  /* ---------- Photo lens: a glass drop that magnifies boards ----------
     Port of the GlassLens idea: the lens chases the pointer on a spring and
     stretches along its speed; the view inside is the same image, enlarged. */
  var LENS_IMGS = '.hero-pcb-img, .project-img, .lightbox-img';
  var ZOOM = 2.2;
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  if (finePointer) {
    var lens = document.createElement('div');
    lens.className = 'lg-lens';
    lens.setAttribute('aria-hidden', 'true');
    document.body.appendChild(lens);
    root.classList.add('lg-lens-ready');

    var LENS_R = 75;
    var lx = new Spring(0, { omega: 22, zeta: 0.75 });
    var ly = new Spring(0, { omega: 22, zeta: 0.75 });
    var la = new Spring(0, { omega: 14, zeta: 0.6 });   // appear / disappear
    var current = null;

    // Where the picture is actually drawn inside the <img> box (object-fit aware)
    function drawnRect(img) {
      var r = img.getBoundingClientRect();
      var nw = img.naturalWidth || r.width, nh = img.naturalHeight || r.height;
      var fit = getComputedStyle(img).objectFit;
      var k;
      if (fit === 'contain') k = Math.min(r.width / nw, r.height / nh);
      else if (fit === 'cover') k = Math.max(r.width / nw, r.height / nh);
      else return { x: r.left, y: r.top, w: r.width, h: r.height, box: r };
      var w = nw * k, h = nh * k;
      return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w: w, h: h, box: r };
    }

    var lensMover = {
      springs: [lx, ly, la],
      render: function () {
        var a = Math.max(0, Math.min(la.x, 1.2));
        lens.style.opacity = Math.min(a, 1).toFixed(3);
        if (a <= 0.001) { lens.style.transform = 'scale(0)'; return; }
        var vx = lx.v, vy = ly.v;
        var speed = Math.sqrt(vx * vx + vy * vy);
        var st = Math.min(speed * 0.00025, 0.22);
        var ang = Math.atan2(vy, vx) * 180 / Math.PI;
        lens.style.transform = 'translate(' + lx.x.toFixed(1) + 'px,' + ly.x.toFixed(1) + 'px) ' +
          'rotate(' + ang.toFixed(1) + 'deg) scale(' + (a * (1 + st)).toFixed(3) + ',' + (a * (1 - st * 0.6)).toFixed(3) + ') ' +
          'rotate(' + (-ang).toFixed(1) + 'deg)';
        if (current) {
          var d = drawnRect(current);
          lens.style.backgroundSize = (d.w * ZOOM).toFixed(1) + 'px ' + (d.h * ZOOM).toFixed(1) + 'px';
          lens.style.backgroundPosition =
            (-((lx.x - d.x) * ZOOM - LENS_R)).toFixed(1) + 'px ' + (-((ly.x - d.y) * ZOOM - LENS_R)).toFixed(1) + 'px';
        }
      }
    };

    function overPicture(img, e) {
      var d = drawnRect(img);
      return e.clientX >= d.x && e.clientX <= d.x + d.w && e.clientY >= d.y && e.clientY <= d.y + d.h;
    }

    document.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      var img = e.target.closest && e.target.closest(LENS_IMGS);
      if (!img) {
        // pointer may be on an overlay above the image (badges, hints)
        var box = e.target.closest && e.target.closest('.image-wrapper, .project-img-box, .lightbox-img-wrapper');
        img = box && box.querySelector(LENS_IMGS);
      }
      if (img && img.complete && img.naturalWidth && overPicture(img, e)) {
        if (current !== img) {
          current = img;
          lens.style.backgroundImage = 'url("' + (img.currentSrc || img.src) + '")';
          if (la.x < 0.05) { lx.x = e.clientX; ly.x = e.clientY; lx.v = ly.v = 0; }
        }
        lx.t = e.clientX; ly.t = e.clientY; la.t = 1;
      } else {
        la.t = 0;
        if (la.x < 0.05) current = null;
      }
      kick(lensMover);
    }, { passive: true });

    function hideLens() { la.t = 0; kick(lensMover); }
    document.addEventListener('pointerleave', hideLens);
    window.addEventListener('scroll', hideLens, { passive: true });
    if (lbModal) new MutationObserver(hideLens).observe(lbModal, { attributes: true, attributeFilter: ['class'] });
  }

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

  document.querySelectorAll(LENS_TARGETS).forEach(function (t) {
    if (!t.closest('.lg-melt')) ro.observe(t);   // melt buttons are drawn by the goo layer
  });
})();
