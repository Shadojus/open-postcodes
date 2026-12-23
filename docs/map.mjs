// Zero-dependency canvas world map (equirectangular): pan, zoom, pinch, keyboard, hit test.
const MAX_SCALE = 1600; // px per degree, about 70 m per pixel
const COLORS = { sea: '#05070b', land: '#101a24', border: 'rgba(0,240,255,.22)', grid: 'rgba(0,240,255,.09)', axis: 'rgba(0,240,255,.26)', dot: '#10B981', on: '#00F0FF', pick: '#F5A524', text: '#E6EDF6', dim: '#8A97AB' };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Keep the view inside the world; the scale never leaves an empty margin. */
export function clampView(view, w, h) {
  const k = clamp(view.k, Math.max(w / 360, h / 180), MAX_SCALE);
  const halfX = w / 2 / k, halfY = h / 2 / k;
  return { k, lng: clamp(view.lng, halfX - 180, 180 - halfX), lat: clamp(view.lat, halfY - 90, 90 - halfY) };
}

/** Zoom by `factor` while the geographic point under pixel (x, y) stays in place. */
export function zoomAt(view, w, h, x, y, factor) {
  const k = clamp(view.k * factor, Math.max(w / 360, h / 180), MAX_SCALE);
  const lng = view.lng + (x - w / 2) / view.k, lat = view.lat - (y - h / 2) / view.k;
  return clampView({ k, lng: lng - (x - w / 2) / k, lat: lat + (y - h / 2) / k }, w, h);
}

function landPath({ rings, prec }) {
  const path = new Path2D();
  for (const ring of rings) {
    let x = 0, y = 0;
    for (let i = 0; i < ring.length; i += 2) {
      x += ring[i]; y += ring[i + 1];
      if (i) path.lineTo(x / prec, -y / prec); else path.moveTo(x / prec, -y / prec);
    }
    path.closePath();
  }
  return path;
}

export function createMap(canvas, { rows, land, onPoint, onRow, onStep, onEnter, tip }) {
  const ctx = canvas.getContext('2d'), tipEl = canvas.parentElement.querySelector('.maptip');
  const outlines = land ? landPath(land) : null;
  const points = rows.filter((r) => r.point);
  let w = 1, h = 1, dpr = 1, view = { lng: 0, lat: 0, k: 0 }, selected = null, pin = null, frame = 0;

  const X = (lng) => (lng - view.lng) * view.k + w / 2;
  const Y = (lat) => (view.lat - lat) * view.k + h / 2;
  const draw = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const setView = (v) => { view = clampView(v, w, h); tipEl.hidden = true; draw(); };
  const visible = (r) => { const x = X(r.lng), y = Y(r.lat); return x > -8 && y > -8 && x < w + 8 && y < h + 8; };

  function dot(r, radius, color) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(X(r.lng), Y(r.lat), radius, 0, 7); ctx.fill();
  }

  function labels(shown) {
    const taken = [];
    ctx.font = '12px ui-monospace,Menlo,Consolas,monospace'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.strokeStyle = COLORS.sea;
    for (const r of shown) {
      const text = r.code || r.place, x = X(r.lng) + 8, y = Y(r.lat), len = ctx.measureText(text).width;
      if (x + len > w || taken.some((t) => x < t.x + t.len + 6 && t.x < x + len + 6 && Math.abs(y - t.y) < 15)) continue;
      taken.push({ x, y, len });
      ctx.strokeText(text, x, y);
      ctx.fillStyle = r === selected ? COLORS.on : COLORS.text; ctx.fillText(text, x, y);
    }
  }

  function paint() {
    frame = 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.sea; ctx.fillRect(0, 0, w, h);
    if (outlines) {
      ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * (w / 2 - view.lng * view.k), dpr * (h / 2 + view.lat * view.k));
      ctx.fillStyle = COLORS.land; ctx.fill(outlines);
      ctx.lineWidth = 0.8 / view.k; ctx.strokeStyle = COLORS.border; ctx.stroke(outlines);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const step = [30, 10, 5, 2, 1, 0.5, 0.2, 0.1].find((s) => w / view.k / s >= 4) || 0.1;
    ctx.font = '10px ui-monospace,Menlo,Consolas,monospace'; ctx.textBaseline = 'alphabetic'; ctx.lineWidth = 0.7;
    const line = (value, x0, y0, x1, y1, tx, ty) => {
      ctx.strokeStyle = value ? COLORS.grid : COLORS.axis;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      if (x0 === 0 && ty > h - 18) return; // the longitude labels own the bottom edge
      ctx.fillStyle = COLORS.dim; ctx.fillText(`${+value.toFixed(1)}°`, tx, ty);
    };
    const start = (from) => Math.ceil(from / step - 1e-9);
    for (let n = start(view.lng - w / 2 / view.k); n * step < view.lng + w / 2 / view.k; n++) line(n * step, X(n * step), 0, X(n * step), h, X(n * step) + 3, h - 5);
    for (let n = start(view.lat - h / 2 / view.k); n * step < view.lat + h / 2 / view.k; n++) line(n * step, 0, Y(n * step), w, Y(n * step), 4, Y(n * step) - 3);

    const shown = points.filter(visible), size = clamp(0.2 + Math.log2(view.k) * 0.5, 0.6, 4);
    ctx.fillStyle = COLORS.dot; ctx.globalAlpha = 0.8;
    if (size < 2) for (const r of shown) ctx.fillRect(X(r.lng) - size, Y(r.lat) - size, size * 2, size * 2);
    else for (const r of shown) dot(r, size, COLORS.dot);
    ctx.globalAlpha = 1;
    if (pin) {
      dot(pin, 3, COLORS.pick);
      ctx.strokeStyle = COLORS.pick; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(X(pin.lng), Y(pin.lat), 9, 0, 7); ctx.stroke();
    }
    if (selected) dot(selected, 5, COLORS.on);
    const named = shown.length <= 120 ? shown.filter((r) => r !== selected) : [];
    labels(selected && visible(selected) ? [selected, ...named] : named);
  }

  function hit(x, y, reach) {
    let best = null, dist = reach;
    for (const r of points) {
      const d = Math.hypot(X(r.lng) - x, Y(r.lat) - y);
      if (d < dist) { dist = d; best = r; }
    }
    return best;
  }

  function zoom(how) {
    if (how === 'world') setView({ lng: 0, lat: 0, k: 0 });
    else {
      const target = selected || pin, onTarget = target && visible(target);
      view = zoomAt(view, w, h, onTarget ? X(target.lng) : w / 2, onTarget ? Y(target.lat) : h / 2, how === 'in' ? 2 : 0.5);
      draw();
    }
  }

  /* pointers: one drags or clicks, two pinch */
  const down = new Map();
  let moved = false, clickTimer = 0;
  const at = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const centre = () => {
    const p = [...down.values()], b = p[1] || p[0];
    return { x: (p[0].x + b.x) / 2, y: (p[0].y + b.y) / 2, gap: Math.hypot(p[0].x - b.x, p[0].y - b.y) };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || down.size > 1) return;
    if (!down.size) moved = false;
    down.set(e.pointerId, { ...at(e), x0: at(e).x, y0: at(e).y });
    if (down.size === 2) moved = true;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = at(e), held = down.get(e.pointerId);
    if (!held) {
      const r = e.pointerType === 'mouse' ? hit(p.x, p.y, 9) : null;
      tipEl.hidden = !r;
      if (r) {
        tipEl.textContent = tip(r);
        tipEl.style.transform = `translate(${clamp(p.x + 12, 0, Math.max(0, w - tipEl.offsetWidth - 4))}px,${p.y > 40 ? p.y - 34 : p.y + 16}px)`;
      }
      return;
    }
    if (!moved && Math.hypot(p.x - held.x0, p.y - held.y0) < 5) return;
    moved = true;
    canvas.classList.add('drag');
    const before = centre();
    Object.assign(held, p);
    const after = centre();
    setView({ k: view.k, lng: view.lng - (after.x - before.x) / view.k, lat: view.lat + (after.y - before.y) / view.k });
    if (before.gap > 8 && after.gap > 8) view = zoomAt(view, w, h, after.x, after.y, after.gap / before.gap);
  });
  const release = (e) => {
    if (!down.delete(e.pointerId) || down.size) return;
    canvas.classList.remove('drag');
    if (moved || e.type === 'pointercancel') return;
    const p = at(e), r = hit(p.x, p.y, e.pointerType === 'touch' ? 16 : 9);
    const lng = clamp(view.lng + (p.x - w / 2) / view.k, -180, 180), lat = clamp(view.lat - (p.y - h / 2) / view.k, -90, 90);
    clearTimeout(clickTimer); // a double click zooms instead of looking up twice
    clickTimer = setTimeout(() => (r ? onRow(r.i) : onPoint(lat, lng)), 250);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => { tipEl.hidden = true; });
  canvas.addEventListener('dblclick', (e) => {
    clearTimeout(clickTimer);
    const p = at(e);
    view = zoomAt(view, w, h, p.x, p.y, 2); draw();
  });
  canvas.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return; // plain wheel keeps scrolling the page
    e.preventDefault();
    const p = at(e);
    view = zoomAt(view, w, h, p.x, p.y, Math.exp(-clamp(e.deltaY, -120, 120) * 0.005)); draw();
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = (e.shiftKey ? 90 : 30) / view.k;
    const move = { ArrowLeft: [0, -step], ArrowRight: [0, step], ArrowUp: [step, 0], ArrowDown: [-step, 0] }[e.key];
    const how = { '+': 'in', '=': 'in', '-': 'out', 0: 'world' }[e.key];
    if (move) onStep(...move); else if (how) zoom(how); else if (e.key === 'Enter') onEnter(); else return;
    e.preventDefault();
  });

  const resize = () => {
    w = canvas.clientWidth || 1; h = canvas.clientHeight || 1; dpr = Math.min(3, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    view = clampView(view, w, h);
    cancelAnimationFrame(frame); paint();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    zoom,
    select(i) { selected = points.find((r) => r.i === i) || null; draw(); },
    /** Centre a row, at least at regional zoom. */
    show(i) { const r = points.find((row) => row.i === i); if (r) setView({ lng: r.lng, lat: r.lat, k: Math.max(view.k, 60) }); },
    pick(p) {
      pin = p; selected = null;
      const x = X(p.lng), y = Y(p.lat);
      if (x < 0 || y < 0 || x > w || y > h) setView({ ...view, ...p }); else draw();
    },
    view: () => ({ ...view }),
  };
}
