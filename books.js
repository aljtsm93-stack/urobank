/* UroBank — «تلخيص الكتب»: a separate section. Loaded only when it is opened.
   Its own database (urobank-books), its own look inside a shadow root; it never reads or writes the questions and answers. */
(function () {
  'use strict';
  if (window.UBK) return;
  const K = (window.UBK = {});
  const esc = (K.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const uid = (K.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const arN = (n, f) => (n === 1 ? f[0] : n === 2 ? f[1] : n % 100 >= 3 && n % 100 <= 10 ? n + ' ' + f[2] : n + ' ' + (n % 100 > 10 ? f[3] : f[0].replace(/ (واحد|واحدة)$/, '')));
  const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
  K.date = (t) => { const d = new Date(t); return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); };

  /* ================= the section's own database ================= */
  const DB = (K.db = { name: 'urobank-books' });
  const STORES = ['kv', 'books', 'docs', 'chunks', 'imgs'];
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB.name, 1);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => { const d = r.result; d.onclose = () => { dbp = null; }; d.onversionchange = () => { d.close(); dbp = null; }; res(d); };
      r.onerror = () => { dbp = null; rej(r.error); };
      r.onblocked = () => rej(new Error('blocked'));
    });
    return dbp;
  }
  async function tx(stores, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      let t;
      try { t = mode === 'readwrite' ? d.transaction(stores, mode, { durability: 'strict' }) : d.transaction(stores, mode); } catch (e) { dbp = null; rej(e); return; }
      const out = fn(t);
      t.oncomplete = () => res(out && 'result' in out ? out.result : out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('aborted'));
    });
  }
  DB.get = (s, k) => tx([s], 'readonly', (t) => t.objectStore(s).get(k));
  DB.set = (s, k, v) => tx([s], 'readwrite', (t) => t.objectStore(s).put(v, k));
  DB.del = (s, k) => tx([s], 'readwrite', (t) => t.objectStore(s).delete(k));
  DB.all = (s) => tx([s], 'readonly', (t) => t.objectStore(s).getAll());
  DB.keys = (s, pre) => tx([s], 'readonly', (t) => t.objectStore(s).getAllKeys(pre ? IDBKeyRange.bound(pre, pre + '\uffff') : undefined));
  DB.delPre = (s, pre) => tx([s], 'readwrite', (t) => t.objectStore(s).delete(IDBKeyRange.bound(pre, pre + '\uffff')));
  DB.many = (s, list) => tx([s], 'readwrite', (t) => { const o = t.objectStore(s); for (const [k, v] of list) o.put(v, k); });

  /* ================= the book file: kept in pieces, read piece by piece (a 500 MB book never sits whole in memory) ================= */
  const CS = 262144;
  const ck = (id, n) => id + '/' + String(n).padStart(6, '0');
  let lib = null;
  K.pdfjs = function () {
    if (window.pdfjsLib) { lib = window.pdfjsLib; if (!lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; return Promise.resolve(lib); }
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'pdf.min.js';
      s.onload = () => { lib = window.pdfjsLib; if (!lib) { rej(new Error('pdf.js')); return; } lib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; res(lib); };
      s.onerror = () => rej(new Error('pdf.js'));
      document.head.appendChild(s);
    });
  };
  const OPT = { isEvalSupported: false, verbosity: 0, disableAutoFetch: true, disableStream: true, rangeChunkSize: CS };
  // read(n) -> Uint8Array of piece n
  async function openRange(length, read, onChunk) {
    await K.pdfjs();
    const t = new lib.PDFDataRangeTransport(length, null);
    t.requestDataRange = async (b, e) => {
      try {
        const out = new Uint8Array(e - b);
        for (let n = Math.floor(b / CS); n * CS < e; n++) {
          if (onChunk) onChunk(n);
          const c = await read(n), at = n * CS, from = Math.max(b, at), to = Math.min(e, at + c.length);
          out.set(c.subarray(from - at, to - at), from - b);
        }
        t.onDataRange(b, out);
      } catch (er) { console.warn('book piece', er); K.lastReadError = er; t.onDataRange(b, new Uint8Array(e - b)); }
    };
    const task = lib.getDocument(Object.assign({ range: t }, OPT));
    return task.promise;
  }
  K.openFile = (file, onChunk) => openRange(file.size, async (n) => new Uint8Array(await file.slice(n * CS, (n + 1) * CS).arrayBuffer()), onChunk);
  K.openPdf = (book) => openRange(book.file.size, async (n) => {
    const c = await DB.get('chunks', ck(book.id, n));
    if (!c) throw new Error('piece ' + n);
    return new Uint8Array(c);
  });
  // range = null: the whole file; else [from, to]: only the pieces those pages need
  K.storeFile = async function (id, file, doc, used, range, prog) {
    const total = Math.ceil(file.size / CS);
    let need;
    if (range) {
      for (let p = range[0]; p <= range[1]; p++) {
        const pg = await doc.getPage(p);
        await pg.getOperatorList();
        await pg.getTextContent();
        pg.cleanup();
        prog((p - range[0] + 1) / (range[1] - range[0] + 1) * 0.7, 'قراءة الصفحات');
      }
      need = [...used].sort((a, b) => a - b);
    } else need = Array.from({ length: total }, (_, i) => i);
    for (let i = 0; i < need.length; i += 16) {
      const part = [];
      for (const n of need.slice(i, i + 16)) part.push([ck(id, n), await file.slice(n * CS, (n + 1) * CS).arrayBuffer()]);
      await DB.many('chunks', part);
      prog((range ? 0.7 : 0) + (range ? 0.3 : 1) * Math.min(1, (i + 16) / need.length), 'الحفظ على الجهاز');
    }
    return need.length * CS;
  };
  K.addPiece = async (id, file, n) => DB.set('chunks', ck(id, n), await file.slice(n * CS, (n + 1) * CS).arrayBuffer());
  K.dropFile = (id) => DB.delPre('chunks', id + '/');
  /* ================= text of a page: every word with its place, in reading order =================
     Read from the page's drawing operators, so each letter has its exact position (not an estimate). Coordinates are
     points from the top-left of the page as shown (scale 1). */
  const T = (K.text = {});
  const mul = (m, t) => [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3],
    m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]];
  const LIG = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st' };
  const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ' };
  const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };

  T.glyphs = async function (page, lib) {
    const ops = await page.getOperatorList();
    const O = lib.OPS;
    const V = page.getViewport({ scale: 1 }).transform;
    const fm = {};
    const fontMatrix = (name) => {
      if (fm[name] !== undefined) return fm[name];
      let m = 0.001;
      try { if (page.commonObjs.has(name)) { const f = page.commonObjs.get(name); if (f && f.fontMatrix) m = f.fontMatrix[0]; } } catch (e) { m = 0.001; }
      return (fm[name] = m);
    };
    let g = { m: V.slice(), font: '', size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
    let tm = [1, 0, 0, 1, 0, 0], tlm = tm;
    const stack = [];
    const push = () => stack.push(Object.assign({}, g));
    const pop = () => { if (stack.length) g = stack.pop(); };
    const move = (x, y) => { tlm = mul(tlm, [1, 0, 0, 1, x, y]); tm = tlm; };
    const out = [];
    let skip = 0; // inside an annotation (a stamp or a form field is not the book's text)
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], a = ops.argsArray[i];
      switch (fn) {
        case O.beginAnnotation: skip++; push(); break;
        case O.endAnnotation: skip--; pop(); break;
        case O.save: push(); break;
        case O.restore: pop(); break;
        case O.transform: g.m = mul(g.m, a); break;
        case O.paintFormXObjectBegin: push(); if (a && a[0]) g.m = mul(g.m, a[0]); break;
        case O.paintFormXObjectEnd: pop(); break;
        case O.beginText: tm = tlm = [1, 0, 0, 1, 0, 0]; break;
        case O.setFont: g.font = a[0]; g.size = a[1]; break;
        case O.setGState: for (const kv of a[0] || []) if (kv[0] === 'Font' && kv[1]) { g.font = kv[1][0]; g.size = kv[1][1]; } break;
        case O.setCharSpacing: g.tc = a[0]; break;
        case O.setWordSpacing: g.tw = a[0]; break;
        case O.setHScale: g.th = a[0] / 100; break;
        case O.setLeading: g.tl = a[0]; break;
        case O.setTextRise: g.rise = a[0]; break;
        case O.moveText: move(a[0], a[1]); break;
        case O.setLeadingMoveText: g.tl = -a[1]; move(a[0], a[1]); break;
        case O.setTextMatrix: tm = tlm = a.length === 1 ? a[0].slice() : a.slice(0, 6); break;
        case O.nextLine: move(0, -g.tl); break;
        case O.showText: {
          const f = fontMatrix(g.font);
          let x = 0;
          for (const c of a[0]) {
            if (typeof c === 'number') { x -= (c / 1000) * g.size * g.th; continue; }
            if (!c) continue;
            const w = c.width * f * g.size * g.th;
            if (!skip && c.unicode) {
              const M = mul(g.m, tm);
              const px = M[0] * x + M[2] * g.rise + M[4], py = M[1] * x + M[3] * g.rise + M[5];
              const dx = M[0] * w, dy = M[1] * w;
              const size = Math.hypot(M[2], M[3]) * Math.abs(g.size);
              const tcx = M[0] * g.tc * g.th;
              out.push({ u: c.unicode, x0: Math.min(px, px + dx), x1: Math.max(px, px + dx), y: py, s: size, up: Math.abs(dy) <= Math.abs(dx) * 0.02 + 0.01 && M[3] * g.size < 0 && M[0] * g.size > 0, tc: Math.max(0, tcx) });
            }
            x += w + ((c.isSpace ? g.tw : 0) + g.tc) * g.th;
          }
          tm = mul(tm, [1, 0, 0, 1, x, 0]);
          break;
        }
        default:
      }
    }
    return out;
  };

  /* letters -> words */
  T.words = function (gl) {
    const ws = [];
    let w = null, last = null;
    const end = () => { if (w && w.g.length) ws.push(w); w = null; };
    for (const c of gl) {
      if (!c.up || !(c.s > 1)) { end(); last = null; continue; }
      if (!c.u.trim()) { end(); last = c; continue; }
      if (last && last.u === c.u && Math.abs(last.x0 - c.x0) < 0.12 * c.s && Math.abs(last.y - c.y) < 0.12 * c.s) continue; // the same letter drawn twice (false bold)
      if (w) {
        const sz = Math.max(w.sz, c.s), gap = c.x0 - last.x1 - last.tc;
        if (gap > 0.15 * Math.min(sz, 40) || gap < -0.7 * sz || Math.abs(c.y - w.y) > 0.6 * sz) end();
      }
      if (!w) w = { g: [], sz: c.s, y: c.y };
      w.g.push(c);
      if (c.s > w.sz * 1.05) { w.sz = c.s; w.y = c.y; }
      last = c;
    }
    end();
    for (const x of ws) {
      x.x0 = Math.min(...x.g.map((c) => c.x0)); x.x1 = Math.max(...x.g.map((c) => c.x1));
      x.top = x.y - 0.78 * x.sz; x.bot = x.y + 0.24 * x.sz;
    }
    return ws.filter((x) => x.x1 - x.x0 > 0.2);
  };

  /* columns: a vertical white gap that most lines respect; full-width lines (a heading, a wide table) cut the page into bands */
  function regions(ws, depth) {
    const leaf = [ws];
    if (ws.length < 14 || depth > 3) return leaf;
    let X0 = Infinity, X1 = -Infinity, Y0 = Infinity, Y1 = -Infinity;
    for (const w of ws) { X0 = Math.min(X0, w.x0); X1 = Math.max(X1, w.x1); Y0 = Math.min(Y0, w.top); Y1 = Math.max(Y1, w.bot); }
    const W = X1 - X0;
    if (W < 170) return leaf;
    const Q = 2, ny = Math.ceil((Y1 - Y0) / Q) + 2, nx = Math.ceil(W) + 2;
    const rows = new Uint8Array(ny), cov = new Float64Array(nx);
    for (const w of ws) {
      const a = Math.floor((w.top - Y0) / Q), b = Math.max(a + 1, Math.floor((w.bot - Y0) / Q));
      for (let y = a; y < b; y++) rows[y] = 1;
      for (let x = Math.floor(w.x0 - X0); x <= Math.ceil(w.x1 - X0); x++) if (x >= 0 && x < nx) cov[x] += b - a;
    }
    let tot = 0;
    for (const r of rows) tot += r;
    const lo = Math.floor(W * 0.14), hi = Math.ceil(W * 0.86);
    const rtl0 = rtlShare(ws) > 0.5;
    let best = null;
    for (let x = lo; x < hi; x++) {
      if (cov[x] / tot > 0.24) continue;
      let e = x, sum = 0;
      while (e < hi && cov[e] / tot <= 0.24) { sum += cov[e]; e++; }
      const width = e - x;
      if (width >= 6) {
        // the emptiest core of the gap
        let m = Infinity;
        for (let k = x; k < e; k++) m = Math.min(m, cov[k]);
        let a = x, b = e;
        while (a < b && cov[a] > m + tot * 0.13) a++;
        while (b > a && cov[b - 1] > m + tot * 0.13) b--;
        const c = { a: X0 + a, b: X0 + b, low: m / tot, w: b - a };
        // cut close to the edge where the second column starts: that edge is straight, the other one may be ragged
        const cut = Math.max(1.5, Math.min(4, c.w * 0.25));
        const mid = (c.mid = rtl0 ? c.a + cut : c.b - cut);
        const L = ws.filter((w) => w.x1 <= mid), R = ws.filter((w) => w.x0 >= mid);
        const good = (side) => {
          if (side.length < 6) return false;
          const ys = new Set(); const rowsW = new Map();
          for (const w of side) { for (let y = Math.floor((w.top - Y0) / Q); y < (w.bot - Y0) / Q; y++) ys.add(y); const k = Math.round(w.y / 3); const r = rowsW.get(k) || [Infinity, -Infinity]; r[0] = Math.min(r[0], w.x0); r[1] = Math.max(r[1], w.x1); rowsW.set(k, r); }
          const wd = [...rowsW.values()].map((r) => r[1] - r[0]).sort((p, q) => p - q);
          return ys.size / tot >= 0.22 && rowsW.size >= 3 && wd[Math.floor(wd.length * 0.6)] >= Math.max(55, W * 0.13);
        };
        if (c.w >= 5 && good(L) && good(R) && (!best || c.low < best.low - 0.02 || (Math.abs(c.low - best.low) <= 0.02 && c.w > best.w))) best = c;
      }
      x = e;
    }
    if (!best) return leaf;
    const mid = best.mid;
    const span = new Set(ws.filter((w) => w.x0 < mid && w.x1 > mid));
    const same = (a, b) => Math.abs(a.y - b.y) < 0.35 * Math.max(a.sz, b.sz);
    // a full-width line whose word space happens to fall on the gap
    const L = ws.filter((w) => w.x1 <= mid), R = ws.filter((w) => w.x0 >= mid);
    for (const l of L) if (mid - l.x1 < 24) for (const r of R) if (same(l, r) && r.x0 - l.x1 < Math.min(0.6 * best.w, 0.75 * Math.max(l.sz, r.sz)) && r.x0 - l.x1 > -1) { span.add(l); span.add(r); }
    let grew = span.size > 0;
    while (grew) {
      grew = false;
      for (const w of ws) {
        if (span.has(w)) continue;
        for (const s of span) if (same(w, s) && (Math.abs(w.x0 - s.x1) < 0.9 * w.sz || Math.abs(s.x0 - w.x1) < 0.9 * w.sz)) { span.add(w); grew = true; break; }
      }
    }
    if (span.size > ws.length * 0.6) return leaf;
    const sp = [...span].sort((a, b) => a.y - b.y);
    const rest = ws.filter((w) => !span.has(w)).sort((a, b) => a.y - b.y);
    // blocks of full-width lines with nothing of the columns between them
    const blocks = [];
    for (const w of sp) {
      const b = blocks[blocks.length - 1];
      if (b && !rest.some((r) => r.y > b.y1 + 1 && r.y < w.y - 1)) { b.ws.push(w); b.y1 = Math.max(b.y1, w.y); } else blocks.push({ ws: [w], y0: w.y, y1: w.y });
    }
    const out = [];
    const band = (list) => {
      if (!list.length) return;
      const l = list.filter((w) => (w.x0 + w.x1) / 2 < mid), r = list.filter((w) => (w.x0 + w.x1) / 2 >= mid);
      const rtl = rtlShare(list) > 0.5;
      const A = l.length ? regions(l, depth + 1) : [], B = r.length ? regions(r, depth + 1) : [];
      out.push(...(rtl ? B.concat(A) : A.concat(B)));
    };
    let from = -Infinity;
    for (const b of blocks) { band(rest.filter((w) => w.y > from && w.y <= b.y0)); out.push(b.ws); from = b.y0; }
    band(rest.filter((w) => w.y > from));
    return out;
  }
  const AR_RX = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
  function rtlShare(ws) { let a = 0, n = 0; for (const w of ws) for (const c of w.g) { if (AR_RX.test(c.u)) a++; if (/\S/.test(c.u)) n++; } return n ? a / n : 0; }

  /* one column -> its lines, and the letters of each word as text (raised and lowered digits kept as ² and ₂) */
  function linesOf(ws) {
    const L = [];
    for (const w of ws.slice().sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
      let hit = null;
      for (let k = L.length - 1; k >= 0 && k >= L.length - 4; k--) {
        const l = L[k];
        if (Math.abs(l.y - w.y) < 0.42 * Math.max(l.sz, w.sz) && !l.ws.some((o) => Math.min(o.x1, w.x1) - Math.max(o.x0, w.x0) > 0.5 * Math.min(o.x1 - o.x0, w.x1 - w.x0))) { hit = l; break; }
      }
      if (hit) { hit.ws.push(w); if (w.sz > hit.sz * 1.05) { hit.sz = w.sz; hit.y = w.y; } } else L.push({ ws: [w], y: w.y, sz: w.sz });
    }
    for (const l of L) {
      const rtl = rtlShare(l.ws) > 0.5;
      l.ws.sort((a, b) => (rtl ? b.x0 - a.x0 : a.x0 - b.x0));
      // the line's own size and baseline: those of most of its letters
      const m = new Map();
      for (const w of l.ws) for (const c of w.g) { const k = Math.round(c.s * 2) + '|' + Math.round(c.y * 2); m.set(k, (m.get(k) || 0) + 1); }
      const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0].split('|');
      l.sz = +top[0] / 2; l.y = +top[1] / 2;
      l.top = l.y - 0.8 * l.sz; l.bot = l.y + 0.26 * l.sz;
      l.x0 = Math.min(...l.ws.map((w) => w.x0)); l.x1 = Math.max(...l.ws.map((w) => w.x1));
      for (const w of l.ws) {
        const g = AR_RX.test(w.g.map((c) => c.u).join('')) && w.g.length > 1 && w.g[0].x0 < w.g[w.g.length - 1].x0 ? w.g.slice().reverse() : w.g;
        let t = '';
        g.forEach((c, i) => {
          let u = LIG[c.u] || c.u;
          if (c.s < 0.86 * l.sz) {
            const up = l.y - c.y;
            if (up > 0.14 * l.sz) u = u === 'o' && /\d$/.test(t) ? '°' : SUP[u] || u;
            else if (up < -0.06 * l.sz) u = SUB[u] || u;
          }
          t += u;
        });
        w.t = t;
      }
    }
    return L.sort((a, b) => a.y - b.y);
  }

  /* everything the reader needs about a page */
  T.layout = function (gl) {
    const ws = T.words(gl);
    const regs = ws.length ? regions(ws, 0) : [];
    const P = { words: [], lines: [], regs: [] };
    for (const r of regs) {
      const ls = linesOf(r);
      const R = { i: P.regs.length, l0: P.lines.length, x0: Math.min(...r.map((w) => w.x0)), x1: Math.max(...r.map((w) => w.x1)), y0: Math.min(...ls.map((l) => l.top)), y1: Math.max(...ls.map((l) => l.bot)) };
      for (const l of ls) {
        const line = { i: P.lines.length, r: R.i, top: l.top, bot: l.bot, y: l.y, sz: l.sz, x0: l.x0, x1: l.x1, a: P.words.length, b: 0 };
        for (const w of l.ws) P.words.push({ i: P.words.length, l: line.i, r: R.i, x0: w.x0, x1: w.x1, t: w.t });
        line.b = P.words.length - 1;
        P.lines.push(line);
      }
      R.l1 = P.lines.length - 1;
      P.regs.push(R);
    }
    return P;
  };
  T.page = async (page, lib) => T.layout(await T.glyphs(page, lib));

  /* ---------- pointing ---------- */
  T.wordAt = function (P, x, y, slack = 12) {
    let best = null, bd = Infinity;
    for (const l of P.lines) {
      const dy = y < l.top ? l.top - y : y > l.bot ? y - l.bot : 0;
      if (dy > slack) continue;
      for (let i = l.a; i <= l.b; i++) {
        const w = P.words[i];
        const dx = x < w.x0 ? w.x0 - x : x > w.x1 ? x - w.x1 : 0;
        if (dx > slack) continue;
        const d = Math.hypot(dx, dy * 1.6);
        if (d < bd) { bd = d; best = w; }
      }
    }
    return best;
  };
  // where the finger is now, inside the column it started in. cur = the line it was on (a small wobble does not jump lines)
  T.track = function (P, start, cur, x, y, sway) {
    const R = P.regs[start.r];
    let l = P.lines[cur];
    const h = l.bot - l.top, k = Math.max(0.3 * h, Math.min(sway || 0, 0.5 * h));
    if (y < l.top - k || y > l.bot + k) {
      let bd = Infinity;
      for (let i = R.l0; i <= R.l1; i++) { const q = P.lines[i], d = Math.abs((q.top + q.bot) / 2 - y); if (d < bd) { bd = d; l = q; } }
    }
    const s = P.words[start.i].l;
    let w = null;
    if (l.i > s && x < l.x0 - 4) w = P.words[Math.max(0, l.a - 1)]; // left of a lower line: up to the end of the line above
    else if (l.i < s && x > l.x1 + 4) w = P.words[Math.min(P.words.length - 1, l.b + 1)];
    else {
      let bd = Infinity;
      for (let i = l.a; i <= l.b; i++) { const q = P.words[i], d = x < q.x0 ? q.x0 - x : x > q.x1 ? x - q.x1 : 0; if (d < bd) { bd = d; w = q; } }
    }
    return { word: w, line: l.i };
  };
  T.rects = function (P, a, b) {
    const out = [];
    for (let li = P.words[a].l; li <= P.words[b].l; li++) {
      const l = P.lines[li], i = Math.max(a, l.a), j = Math.min(b, l.b);
      if (i > j) continue;
      const xs = P.words.slice(i, j + 1);
      out.push([Math.min(...xs.map((w) => w.x0)), l.top, Math.max(...xs.map((w) => w.x1)), l.bot].map((v) => Math.round(v * 100) / 100));
    }
    return out;
  };

  /* ---------- text of a range: lines joined into one paragraph ---------- */
  const KEEP_L = /^(low|high|non|well|long|short|self|double|single|one|two|three|four|five|six|full|half|part|early|late|end|open|post|pre|cross|follow|check|dose|risk|evidence|muscle|organ|nerve|kidney|time|age|sex|x|t|ta|ct|mr|mri|anti|semi|multi|ex)$/i;
  const KEEP_R = /^(risk|grade|dose|dependent|related|based|term|stage|sided|free|year|month|week|day|hour|old|invasive|specific|negative|positive|resistant|sparing|guided|assisted|induced|up|line|time|level|quality|volume|density|energy|pressure|flow|lasting|acting|threatening|like|type|wide|shaped|sensitive|refractory|associated|seminomatous|small|cell|out|off|on|in|to|the|and|or|of|by|a|an)\b/i;
  T.vocab = new Set();
  T.learn = (P) => { for (const w of P.words) T.vocab.add(w.t.toLowerCase().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '')); };
  T.join = function (a, b) {
    a = a.replace(/\s+$/, ''); b = b.replace(/^\s+/, '');
    if (!a || !b) return a || b;
    if (/\u00AD$/.test(a)) return a.slice(0, -1) + b;
    if (!/[-\u2010]$/.test(a) || /\s[-\u2010]$/.test(a)) return a + ' ' + b;
    const l = (/([\p{L}\d-]+)[-\u2010]$/u.exec(a) || [])[1] || '', r = (/^([\p{L}\d-]+)/u.exec(b) || [])[1] || '';
    if (!/^\p{Ll}/u.test(r) || /[\d-]/.test(l)) return a + b; // T1-T2, non-muscle-invasive, 2-6: the hyphen belongs to the text
    const j = (l + r).toLowerCase(), h = (l + '-' + r).toLowerCase();
    if (T.vocab.has(h)) return a + b;
    if (T.vocab.has(j)) return a.slice(0, -1) + b;
    if (KEEP_L.test(l) || (KEEP_R.test(r) && l.length > 2 && T.vocab.has(l.toLowerCase()))) return a + b;
    return a.slice(0, -1) + b;
  };
  T.range = function (P, a, b) {
    let out = '';
    for (let li = P.words[a].l; li <= P.words[b].l; li++) {
      const l = P.lines[li];
      const s = P.words.slice(Math.max(a, l.a), Math.min(b, l.b) + 1).map((w) => w.t).join(' ');
      out = out ? T.join(out, s) : s;
    }
    return out.replace(/^[•●▪■◦‣○➢►\uF0B7\uF0A7]\s*/, '').trim(); // the book's own bullet: the summary has its own
  };

  /* a broken font: the page looks right but its letters come out as something else */
  T.garbled = function (s) {
    const n = s.replace(/\s/g, '').length;
    if (n < 3) return false;
    const bad = (s.match(/[\uE000-\uF8FF\uFFFD\u0000-\u0008\u000B-\u001F]/g) || []).length;
    if (bad / n > 0.03) return true;
    const w = s.match(/[A-Za-z]{4,}/g) || [];
    const odd = (s.match(/[\u0100-\u024F\u0400-\u052F\u2500-\u257F¤§¨ª«¬¶¿]/g) || []).length;
    if (odd / n > 0.25) return true;
    if (w.length < 4) return false;
    const nov = w.filter((x) => !/[aeiouyAEIOUY]/.test(x) && x !== x.toUpperCase()).length;
    return nov / w.length > 0.45;
  };
  T.CAP = /^(table|figure|fig\.?|box|algorithm|chart|جدول|شكل)\s*[\dIVX]+[\d.\-–]*/i;
  // the caption beside (or inside) a frame: the nearest line that starts with Table / Figure
  T.caption = function (P, x0, y0, x1, y1) {
    let best = null, bd = Infinity;
    for (const l of P.lines) {
      if (Math.min(l.x1, x1) - Math.max(l.x0, x0) < 10) continue;
      const t = P.words.slice(l.a, l.b + 1).map((w) => w.t).join(' ');
      if (!T.CAP.test(t)) continue;
      const c = (l.top + l.bot) / 2;
      const d = c < y0 ? y0 - c : c > y1 ? c - y1 : 0;
      if (d < 70 && d < bd) { bd = d; best = l; }
    }
    if (!best) return '';
    let t = P.words.slice(best.a, best.b + 1).map((w) => w.t).join(' ');
    // a caption that runs over the next lines of the same size
    for (let i = best.i + 1; i <= best.i + 3 && i < P.lines.length; i++) {
      const p = P.lines[i - 1], l = P.lines[i];
      if (l.r !== best.r || Math.abs(l.sz - best.sz) > 0.3 || l.y - p.y > 1.45 * best.sz || /[.:]$/.test(t) || p.x1 - p.x0 < 0.75 * (P.regs[best.r].x1 - P.regs[best.r].x0)) break;
      t = T.join(t, P.words.slice(l.a, l.b + 1).map((w) => w.t).join(' '));
    }
    return t.slice(0, 220);
  };
  // the place of a frame in the reading order (between two words)
  T.seqAt = function (P, x0, y0, x1, y1) {
    const inside = P.words.filter((w) => { const l = P.lines[w.l], cx = (w.x0 + w.x1) / 2, cy = (l.top + l.bot) / 2; return cx > x0 && cx < x1 && cy > y0 && cy < y1; });
    if (inside.length) return Math.min(...inside.map((w) => w.i)) - 0.5;
    const mid = (x0 + x1) / 2;
    let reg = null, bd = Infinity;
    for (const r of P.regs) {
      const d = (mid < r.x0 ? r.x0 - mid : mid > r.x1 ? mid - r.x1 : 0) + (y1 < r.y0 ? r.y0 - y1 : y0 > r.y1 ? y0 - r.y1 : 0);
      if (d < bd) { bd = d; reg = r; }
    }
    if (!reg) return -0.5;
    for (let i = reg.l0; i <= reg.l1; i++) if (P.lines[i].y > y0) return P.lines[i].a - 0.5;
    return P.lines[reg.l1].b + 0.5;
  };
  /* ================= the summary as a PDF =================
     A small writer: real text (searchable, copyable) with embedded fonts, a contents page with links, bookmarks, pictures as they are. */
  const F = (K.fonts = { list: {}, ready: null });
  class Font {
    constructor(buf, meta) {
      this.bytes = buf; this.meta = meta;
      const d = (this.d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength));
      const t = (this.t = {});
      for (let i = 0; i < d.getUint16(4); i++) { const o = 12 + i * 16; t[String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3))] = d.getUint32(o + 8); }
      this.upem = d.getUint16(t.head + 18);
      this.bbox = [36, 38, 40, 42].map((o) => Math.round(d.getInt16(t.head + o) * 1000 / this.upem));
      this.asc = d.getInt16(t.hhea + 4) / this.upem; this.desc = d.getInt16(t.hhea + 6) / this.upem;
      this.nh = d.getUint16(t.hhea + 34);
      this.cm = new Map();
      const n = d.getUint16(t.cmap + 2);
      for (let i = 0; i < n; i++) {
        const s = t.cmap + d.getUint32(t.cmap + 4 + i * 8 + 4), f = d.getUint16(s);
        if (f === 4) {
          const sc = d.getUint16(s + 6) / 2;
          for (let k = 0; k < sc; k++) {
            const e = d.getUint16(s + 14 + k * 2), b = d.getUint16(s + 16 + sc * 2 + k * 2), dl = d.getInt16(s + 16 + sc * 4 + k * 2), ro = s + 16 + sc * 6 + k * 2, r = d.getUint16(ro);
            for (let c = b; c <= e && c < 0xFFFF; c++) { let g = r ? d.getUint16(ro + r + (c - b) * 2) : c; if (g || !r) g = (g + dl) & 0xFFFF; if (g) this.cm.set(c, g); }
          }
        } else if (f === 12) {
          for (let k = 0; k < d.getUint32(s + 12); k++) { const o = s + 16 + k * 12, b = d.getUint32(o), e = d.getUint32(o + 4), g = d.getUint32(o + 8); for (let c = b; c <= e; c++) this.cm.set(c, g + c - b); }
        }
      }
      this.used = new Map();
    }
    gid(c) { return this.cm.get(c) || 0; }
    adv(g) { return this.d.getUint16(this.t.hmtx + Math.min(g, this.nh - 1) * 4) / this.upem; }
  }
  F.load = function () {
    if (F.ready) return F.ready;
    F.ready = (async () => {
      const r = await fetch('books-fonts.bin');
      if (!r.ok) throw new Error('fonts');
      const buf = await r.arrayBuffer();
      const n = new DataView(buf).getUint32(0, true);
      const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
      for (const k in h.fonts) F.list[k] = new Font(new Uint8Array(buf.slice(4 + n + h.fonts[k].off, 4 + n + h.fonts[k].off + h.fonts[k].len)), h.fonts[k]);
      return F.list;
    })();
    F.ready.catch(() => { F.ready = null; });
    return F.ready;
  };

  const isAr = (c) => (c >= 0x600 && c <= 0x6FF) || (c >= 0x750 && c <= 0x77F) || (c >= 0xFB50 && c <= 0xFDFF) || (c >= 0xFE70 && c <= 0xFEFF);
  const isMark = (c) => (c >= 0x64B && c <= 0x65F) || c === 0x670;
  const RJ = new Set([0x622, 0x623, 0x624, 0x625, 0x627, 0x629, 0x62F, 0x630, 0x631, 0x632, 0x648, 0x671, 0x688, 0x691, 0x698, 0x6C0, 0x6C3, 0x6D2, 0x6D5]);
  const NJ = new Set([0x621, 0x674]);
  const letter = (c) => (c >= 0x620 && c <= 0x64A) || (c >= 0x66E && c <= 0x6D3) || c === 0x6D5;
  const dual = (c) => c === 0x640 || (letter(c) && !RJ.has(c) && !NJ.has(c));

  // Arabic letters of one word (logical order) -> glyphs in logical order, with the text each stands for
  function shapeAr(f, cps) {
    const A = f.meta.ar, out = [];
    for (let i = 0; i < cps.length; i++) {
      const c = cps[i];
      if (isMark(c)) {
        const g = f.gid(c), m = A.mk[g], b = [...out].reverse().find((x) => !x.mark);
        const an = m && b && A.bs[b.g] && A.bs[b.g][m[0]];
        out.push({ g, u: String.fromCodePoint(c), mark: true, dx: an ? (an[0] - m[1]) / f.upem : 0, dy: an ? (an[1] - m[2]) / f.upem : 0 });
        continue;
      }
      let p = i - 1, n = i + 1;
      while (p >= 0 && isMark(cps[p])) p--;
      while (n < cps.length && isMark(cps[n])) n++;
      const pj = p >= 0 && dual(cps[p]) && (dual(c) || RJ.has(c));
      if (c === 0x644 && n < cps.length && A.lam[cps[n]]) {
        const gs = A.lam[cps[n]][pj ? 1 : 0].slice().reverse();
        gs.forEach((g, k) => out.push({ g, u: gs.length === 1 ? '\u0644' + String.fromCodePoint(cps[n]) : String.fromCodePoint(k ? cps[n] : c) }));
        for (let k = i + 1; k < n; k++) out.push({ g: f.gid(cps[k]), u: String.fromCodePoint(cps[k]), mark: true, dx: 0, dy: 0 });
        i = n;
        continue;
      }
      const nj = n < cps.length && dual(c) && (dual(cps[n]) || RJ.has(cps[n]));
      const r = A.f[c];
      out.push({ g: r ? r[pj ? (nj ? 2 : 3) : nj ? 1 : 0] : f.gid(c), u: String.fromCodePoint(c) });
    }
    return out;
  }

  /* a word -> pieces, each in one font and one direction */
  function pieces(word, chain, size) {
    const L = F.list, out = [];
    let cur = null;
    const put = (f, rtl, cp) => { if (!cur || cur.f !== f || cur.rtl !== rtl) out.push((cur = { f, rtl, cps: [] })); cur.cps.push(cp); };
    for (const ch of word) {
      let c = ch.codePointAt(0);
      if (c === 0xAD || c === 0x200B || c === 0xFEFF || (c >= 0x200E && c <= 0x200F) || (c >= 0x202A && c <= 0x202E) || (c >= 0xFE00 && c <= 0xFE0F)) continue;
      if (c === 0x2010 || c === 0x2011) c = 0x2D;
      if (isAr(c)) { put(L[chain[1]], true, c); continue; }
      let f = L[chain[0]];
      if (!f.gid(c)) f = [L.tinos, L.plex, L.sym, L.ar].find((x) => x.gid(c));
      if (!f) { f = L.sym; c = 0xFFFD; }
      put(f, false, c);
    }
    for (const p of out) {
      p.gl = p.rtl ? shapeAr(p.f, p.cps) : p.cps.map((c) => ({ g: p.f.gid(c), u: String.fromCodePoint(c) }));
      p.w = p.gl.reduce((s, x) => s + (x.mark ? 0 : p.f.adv(x.g)), 0) * size;
      p.txt = String.fromCodePoint(...p.cps);
    }
    return out;
  }
  const strong = (s) => { for (const ch of s) { const c = ch.codePointAt(0); if (isAr(c) && letter(c)) return 'r'; if (/\p{L}/u.test(ch)) return 'l'; } return ''; };
  K.dirOf = (s) => (strong(s) === 'r' ? 'rtl' : 'ltr');

  /* a paragraph -> lines of placed pieces (x from the left edge of the box) */
  function para(text, chain, size, width) {
    const base = K.dirOf(text) === 'rtl' ? 1 : 0;
    const space = F.list[chain[0]].adv(F.list[chain[0]].gid(32)) * size;
    const words = [];
    for (const ln of String(text).split(/\n/)) {
      for (const t of ln.split(/[ \t\u00A0\u2000-\u200A\u202F]+/)) if (t) words.push({ t, p: pieces(t, chain, size) });
      if (words.length) words[words.length - 1].br = true;
    }
    for (const w of words) w.w = w.p.reduce((s, x) => s + x.w, 0);
    const lines = [];
    let line = [], lw = 0;
    const flush = () => { if (line.length) lines.push(line); line = []; lw = 0; };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      // ≥ ≤ ± × stay with the number after them
      const glue = /^[≥≤±×<>=~≈+−-]$/.test(w.t) && words[i + 1] && !w.br ? space + words[i + 1].w : 0;
      if (line.length && lw + space + w.w + glue > width) flush();
      if (w.w > width && !line.length) { // a word longer than the line
        let part = '';
        for (const ch of w.t) { const q = pieces(part + ch, chain, size); if (q.reduce((s, x) => s + x.w, 0) > width && part) { const pp = pieces(part, chain, size); lines.push([{ t: part, p: pp, w: pp.reduce((s, x) => s + x.w, 0) }]); part = ch; } else part += ch; }
        const pp = pieces(part, chain, size); line = [{ t: part, p: pp, w: pp.reduce((s, x) => s + x.w, 0) }]; lw = line[0].w;
      } else { lw += (line.length ? space : 0) + w.w; line.push(w); }
      if (w.br) flush();
    }
    flush();
    return lines.map((l) => order(l, base, space, width));
  }
  // logical words -> visual places (a compact bidi: whole words and digits keep their own direction)
  function order(words, base, space, width) {
    const un = [];
    // in an Arabic paragraph the brackets and stops at the edges of a Latin word or a number follow the Arabic
    const edges = (p) => {
      const m = !p.rtl && /^([()[\]«».,;:!?"]*)(.*?)([()[\]«».,;:!?"]*)$/s.exec(p.txt);
      if (!m || !m[2] || (!m[1] && !m[3])) return [p];
      const o = [], n = [...m[1]].length, k = n + [...m[2]].length;
      const cut = (x, y, txt) => { if (y > x) { const gl = p.gl.slice(x, y); o.push({ f: p.f, rtl: false, gl, txt, w: p.w * gl.reduce((s, q) => s + p.f.adv(q.g), 0) / p.gl.reduce((s, q) => s + p.f.adv(q.g), 0) }); } };
      cut(0, n, m[1]); cut(n, k, m[2]); cut(k, p.gl.length, m[3]);
      return o;
    };
    words.forEach((w, i) => { if (i) un.push({ sp: true, w: space }); for (const p of w.p) un.push(...(base ? edges(p) : [p])); });
    // direction of each unit
    for (const u of un) u.d = u.sp ? '' : u.rtl ? 'r' : /\p{L}/u.test(u.txt) ? 'l' : /\d/.test(u.txt) ? 'n' : '';
    // «≥ 6» stays as written inside Arabic text (turned around, the sign could be misread)
    un.forEach((u, i) => { if (u.sp || u.d || !/^[≥≤<>±~≈=]$/.test(u.txt)) return; const nx = un[i + 1] && un[i + 1].sp ? un[i + 2] : un[i + 1]; if (nx && nx.d === 'n') u.d = nx.d = 'l'; });
    // a dose is read as one piece: «81 mg» stays number then unit inside Arabic text
    un.forEach((u, i) => { if (u.d !== 'n') return; const nx = un[i + 1] && un[i + 1].sp ? un[i + 2] : un[i + 1]; if (nx && (nx.d === 'l' || /^[%°]/.test(nx.txt || ''))) u.d = 'l'; });
    let prev = base ? 'r' : 'l';
    for (const u of un) if (u.d === 'n') u.ns = prev; else if (u.d) prev = u.d;
    const eff = (u) => (u.d === 'n' ? (u.ns === 'r' ? 'r' : 'l') : u.d);
    for (let i = 0; i < un.length; i++) {
      if (un[i].d) continue;
      let j = i;
      while (j < un.length && !un[j].d) j++;
      const a = i ? eff(un[i - 1]) : base ? 'r' : 'l', b = j < un.length ? eff(un[j]) : base ? 'r' : 'l';
      for (let k = i; k < j; k++) un[k].n = a === b ? a : base ? 'r' : 'l';
      i = j - 1;
    }
    for (const u of un) {
      const d = u.d || u.n;
      u.lv = base ? (d === 'r' ? 1 : 2) : d === 'r' ? 1 : d === 'n' && u.ns === 'r' ? 2 : 0;
    }
    const max = Math.max(0, ...un.map((u) => u.lv));
    for (let lv = max; lv >= 1; lv--) for (let i = 0; i < un.length; i++) {
      if (un[i].lv < lv) continue;
      let j = i;
      while (j < un.length && un[j].lv >= lv) j++;
      const r = un.slice(i, j).reverse();
      for (let k = i; k < j; k++) un[k] = r[k - i];
      i = j;
    }
    const tot = un.reduce((s, u) => s + u.w, 0);
    let x = base ? width - tot : 0;
    const out = [];
    for (const u of un) {
      if (!u.sp && !u.rtl && u.lv % 2) u.gl = u.gl.map((q) => { const m = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' }[q.u]; return m ? { g: u.f.gid(m.codePointAt(0)), u: m } : q; });
      out.push({ x, u });
      x += u.w;
    }
    return { parts: out, w: tot, x0: base ? width - tot : 0, rtl: !!base };
  }

  const hex4 = (n) => n.toString(16).padStart(4, '0').toUpperCase();
  const u16 = (s) => { let h = ''; for (let i = 0; i < s.length; i++) h += hex4(s.charCodeAt(i)); return h; };
  const N = (v) => (Math.round(v * 100) / 100).toString();
  const rgb = (h) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
  K.mix = (h, w, to = 255) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * (1 - w) + to * w).toString(16).padStart(2, '0')).join('');

  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()); } catch (e) { return null; }
  }

  // o: {title, author, date, size (−2 | 0 | 2 | 4), colors, bg, contents, mains:[{t, kids, subs:[{t, kids}]}]} · kid: {k, t, imgs:[{data,w,h,pw}]}
  K.makePdf = async function (o) {
    await F.load();
    for (const k in F.list) F.list[k].used = new Map();
    const PW = 595.28, PH = 841.89, MX = 50, TOP = 52, BOT = 58, CW = PW - 2 * MX;
    const d = o.size || 0, S1 = 18 + d, S2 = 16 + d, S3 = 14 + d;
    const C = o.colors;
    const pages = [], outline = [];
    let pg = null, y = 0;
    const newPage = () => { pg = { ops: [], links: [], imgs: new Set(), fonts: new Set() }; pages.push(pg); y = TOP; return pg; };
    const fid = (f) => Object.keys(F.list).find((k) => F.list[k] === f);
    const rect = (x, t, w, h, c) => pg.ops.push(rgb(c) + ' rg ' + N(x) + ' ' + N(PH - t - h) + ' ' + N(w) + ' ' + N(h) + ' re f');
    const dot = (cx, cy, r, c) => { const k = r * 0.5523, Y = PH - cy; pg.ops.push(rgb(c) + ' rg ' + [cx + r, Y].map(N).join(' ') + ' m ' + [cx + r, Y + k, cx + k, Y + r, cx, Y + r].map(N).join(' ') + ' c ' + [cx - k, Y + r, cx - r, Y + k, cx - r, Y].map(N).join(' ') + ' c ' + [cx - r, Y - k, cx - k, Y - r, cx, Y - r].map(N).join(' ') + ' c ' + [cx + k, Y - r, cx + r, Y - k, cx + r, Y].map(N).join(' ') + ' c f'); };
    // one line of text; neighbours in the same font go out as one string, with their spaces
    function drawLine(l, x, base, size, color) {
      const by = PH - base;
      pg.ops.push(rgb(color) + ' rg');
      let run = null;
      const flush = () => { if (run) pg.ops.push('BT /' + run.id + ' ' + N(size) + ' Tf 1 0 0 1 ' + N(run.x) + ' ' + N(by) + ' Tm <' + run.h + '> Tj ET'); run = null; };
      const use = (f, g) => { f.used.set(g.g, g.u); };
      l.parts.forEach((p) => {
        const u = p.u;
        if (u.sp) {
          const f = run && run.f, sp = f && f.gid(32);
          if (sp) { use(f, { g: sp, u: ' ' }); const w = f.adv(sp) * size; run.h += hex4(sp); if (Math.abs(w - u.w) > 0.02) flush(); }
          return;
        }
        const id = fid(u.f);
        pg.fonts.add(id);
        if (!u.rtl) {
          if (run && run.f !== u.f) flush();
          if (!run) run = { f: u.f, id, x: x + p.x, h: '' };
          for (const g of u.gl) { use(u.f, g); run.h += hex4(g.g); }
          return;
        }
        flush();
        const vis = u.gl.filter((g) => !g.mark).reverse();
        let cx = x + p.x;
        const at = new Map();
        for (const g of vis) { at.set(g, cx); use(u.f, g); cx += u.f.adv(g.g) * size; }
        let s = 'BT /' + id + ' ' + N(size) + ' Tf 1 0 0 1 ' + N(x + p.x) + ' ' + N(by) + ' Tm <' + vis.map((g) => hex4(g.g)).join('') + '> Tj';
        let b = null;
        for (const g of u.gl) { if (!g.mark) { b = g; continue; } if (!b) continue; use(u.f, g); s += ' 1 0 0 1 ' + N(at.get(b) + g.dx * size) + ' ' + N(by + g.dy * size) + ' Tm <' + hex4(g.g) + '> Tj'; }
        pg.ops.push(s + ' ET');
      });
      flush();
    }
    const H1 = ['plexB', 'arSB'], H2 = ['plexSB', 'arSB'], TX = ['tinos', 'ar'], TB = ['tinosB', 'arSB'], UI = ['plex', 'ar'], UI2 = ['plexSB', 'arSB'];
    const box = (t, chain, size, x, w, color, bg, padY) => {
      const ls = para(t, chain, size, w - 26), lh = size * 1.3, h = ls.length * lh + padY * 2;
      return { h, draw: () => { const r = ls.length && ls[0].rtl; rect(x, y, w, h, bg); rect(r ? x + w - 4 : x, y, 4, h, color); ls.forEach((l, i) => drawLine(l, x + 14, y + padY + i * lh + size * 1.0, size, '#111827')); y += h; } };
    };
    async function kid(k, ind) {
      const x = MX + ind, w = CW - ind;
      if (k.k === 'ref' || k.k === 'q') { // where a note comes from (a small label), or the question itself (no dot)
        const sz = k.k === 'ref' ? S3 - 3.5 : S3 - 0.5, ls = para(k.t, k.k === 'ref' ? UI2 : TX, sz, w - 4), lh = sz * 1.32;
        if (k.k === 'ref') { y += S3 * 0.45; if (y + ls.length * lh + S3 * 1.32 * 2 > PH - BOT && y > TOP + 1) newPage(); }
        ls.forEach((l, i) => {
          if (y + lh * (i === 0 && ls.length > 1 ? 2 : 1) > PH - BOT && y > TOP + 1) newPage();
          drawLine(l, x + (l.rtl ? 0 : 2), y + sz, sz, k.k === 'ref' ? '#475569' : '#334155'); y += lh;
        });
        y += S3 * 0.2;
        return;
      }
      if (k.k === 'img') {
        const tl = k.t ? para(k.t, TB, S3, w) : [];
        const lh = S3 * 1.32, th = tl.length * lh + (tl.length ? 5 : 0), room = PH - BOT - TOP;
        let first = true;
        for (const im of k.imgs) {
          let s = Math.min(w / im.pw, 1.5), h = (im.pw * s) * im.h / im.w;
          const lim = room - (first ? th : 0);
          if (h > lim) { const q = lim / h; if (s * q >= 0.85) { s *= q; h = lim; } }
          const iw = im.pw * s;
          const id = 'I' + im.id;
          // taller than a page: it starts under its heading when there is room, and goes on to the next pages
          let left = lim;
          if (h > lim) { const here = PH - BOT - y - (first ? th : 0); if (here > 0.35 * room) left = Math.min(lim, here); else newPage(); }
          const cuts = h > lim ? await rowCuts(im, h, left, room) : [0, h];
          for (let c = 0; c + 1 < cuts.length; c++) {
            const hh = cuts[c + 1] - cuts[c], need = hh + (first ? th : 0);
            if (y + need > PH - BOT + 0.5 && y > TOP + 1) newPage();
            if (first) { tl.forEach((l, i) => drawLine(l, x, y + i * lh + S3, S3, '#111827')); y += th; first = false; }
            const X = tl.length && tl[0].rtl ? x + w - iw : x;
            pg.imgs.add(im);
            pg.ops.push('q ' + (cuts.length > 2 ? N(X) + ' ' + N(PH - y - hh) + ' ' + N(iw) + ' ' + N(hh) + ' re W n ' : '') + N(iw) + ' 0 0 ' + N(h) + ' ' + N(X) + ' ' + N(PH - y - h + cuts[c]) + ' cm /' + id + ' Do Q');
            y += hh;
            if (c + 2 < cuts.length) newPage();
          }
          y += 8;
        }
        y += 4;
        return;
      }
      const ls = para(k.t, TX, S3, w - 18), lh = S3 * 1.32;
      const color = k.k === 'dose' ? C.dose : k.k === 'memo' ? '#64748B' : C.note;
      ls.forEach((l, i) => {
        // never one line of a longer point alone at the foot of a page
        const keep = i === 0 && ls.length > 1 ? 2 : i === ls.length - 2 ? 2 : 1;
        if (y + lh * keep > PH - BOT && y > TOP + 1) newPage();
        if (i === 0) { const cx = l.rtl ? x + w - 5 : x + 5; dot(cx, y + S3 * 0.72, S3 * 0.2, color); }
        drawLine(l, l.rtl ? x : x + 18, y + S3, S3, '#111827');
        y += lh;
      });
      y += S3 * 0.35;
    }
    // what must stay under a heading on the same page
    const firstH = (k) => { if (!k) return 0; if (k.k === 'ref') return S3 * 4.6; if (k.k === 'img') { const im = k.imgs[0], s = Math.min((CW - 10) / im.pw, 1.5); const h = im.pw * s * im.h / im.w; return h > PH - TOP - BOT ? 280 : Math.min(PH - TOP - BOT - 90, h + (k.t ? S3 * 1.4 : 0)); } return S3 * 1.32 * Math.min(2, para(k.t, TX, S3, CW - 28).length); };

    for (const m of o.mains) {
      const b = box(m.t, H1, S1, MX, CW, m.c || C.h1, m.c ? K.mix(m.c, 0.87) : o.bg.h1, 7);
      // a list of short groups (o.flow) goes on down the page; a summary starts each main heading on a new one
      if (!o.flow || !pg || y + 16 + b.h + 9 + (m.kids.length ? firstH(m.kids[0]) : S2 * 2.4 + firstH(m.subs[0] && m.subs[0].kids[0])) > PH - BOT) newPage(); else y += 16;
      outline.push({ t: m.t, p: pg, y, lv: 0, c: m.c });
      b.draw(); y += 9;
      for (const k of m.kids) await kid(k, 4);
      for (const s of m.subs) {
        const q = box(s.t, H2, S2, MX, CW, C.h2, o.bg.h2, 4.5);
        y += 5;
        if (y + q.h + 7 + firstH(s.kids[0]) > PH - BOT && y > TOP + 20) newPage();
        outline.push({ t: s.t, p: pg, y, lv: 1 });
        q.draw(); y += 7;
        for (const k of s.kids) await kid(k, 6);
        y += 3;
      }
    }
    const body = pages.splice(0);

    /* cover + contents */
    newPage();
    y = 64;
    for (const l of para(o.title, H1, 26, CW)) { drawLine(l, MX, y + 24, 26, '#111827'); y += 33; }
    y += 4;
    const sub = [o.author, o.date].filter(Boolean).join('، ');
    for (const l of para(sub, UI, 12, CW)) { drawLine(Object.assign(l, { parts: l.parts.map((p) => ({ x: K.dirOf(o.title) === 'rtl' ? p.x : p.x - l.x0, u: p.u })) }), MX, y + 12, 12, '#64748B'); y += 18; }
    y += 22;
    const tl = para(o.contents || 'Contents', H1, 15, CW)[0];
    drawLine(tl, MX, y + 14, 15, '#111827'); y += 24; rect(MX, y, CW, 0.8, '#CBD5E1'); y += 12;
    const toc = [];
    for (const e of outline) {
      const sz = e.lv ? 12 : 13.5, ls = para(e.t, e.lv ? UI : H1, sz, CW - 50 - (e.lv ? 16 : 0)), lh = sz * 1.36, h = ls.length * lh;
      if (!e.lv && toc.length) y += 7;
      if (y + h + (e.lv ? 0 : 18) > PH - BOT) newPage();
      ls.forEach((l, i) => drawLine(l, MX + (l.rtl ? 34 : e.lv ? 16 : 0), y + i * lh + sz, sz, e.lv ? K.mix(C.h2, 0.25, 0) : K.mix(e.c || C.h1, 0.25, 0)));
      toc.push({ e, p: pg, y, h, sz, rtl: ls[0] && ls[0].rtl });
      y += h + (e.lv ? 2 : 4);
    }
    const nT = pages.length;
    const all = pages.concat(body);
    for (const t of toc) {
      pg = t.p;
      const no = String(all.indexOf(t.e.p) + 1), l = para(no, t.e.lv ? UI : H1, t.sz, 40)[0];
      drawLine(l, t.rtl ? MX : MX + CW - l.w, t.y + t.sz, t.sz, t.e.lv ? K.mix(C.h2, 0.25, 0) : K.mix(t.e.c || C.h1, 0.25, 0));
      pg.links.push({ r: [MX - 4, PH - t.y - t.h - 2, MX + CW + 4, PH - t.y + 1], e: t.e });
    }
    all.forEach((p, i) => { if (!i) return; pg = p; const l = para(String(i + 1), UI, 10, 60)[0]; drawLine(l, PW / 2 - l.w / 2, PH - 26, 10, '#64748B'); });

    /* write the file */
    const enc = new TextEncoder();
    const chunks = [], off = [];
    let pos = 0, nObj = 0;
    const w = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); pos += b.length; };
    const id = () => ++nObj;
    const obj = (n, s, data) => { off[n] = pos; w(n + ' 0 obj\n' + s); if (data) { w('\nstream\n'); w(data); w('\nendstream'); } w('\nendobj\n'); };
    const stream = async (n, dict, raw) => { const z = await deflate(raw); const b = z || raw; obj(n, '<<' + dict + ' /Length ' + b.length + (z ? ' /Filter /FlateDecode' : '') + '>>', b); };
    w('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n');
    const cat = id(), pagesId = id(), info = id();
    const fonts = {};
    for (const k in F.list) if (F.list[k].used.size) fonts[k] = id();
    const imgs = new Map();
    for (const p of all) for (const im of p.imgs) if (!imgs.has(im)) imgs.set(im, id());
    const pid = all.map(() => id());
    for (const [im, n] of imgs) obj(n, '<</Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.data.length + '>>', im.data);
    for (let i = 0; i < all.length; i++) {
      const p = all[i], c = id();
      await stream(c, '', enc.encode(p.ops.join('\n')));
      const an = [];
      for (const l of p.links) { const a = id(); an.push(a + ' 0 R'); obj(a, '<</Type /Annot /Subtype /Link /Rect [' + l.r.map(N).join(' ') + '] /Border [0 0 0] /Dest [' + pid[all.indexOf(l.e.p)] + ' 0 R /XYZ 0 ' + N(PH - l.e.y + 14) + ' null]>>'); }
      obj(pid[i], '<</Type /Page /Parent ' + pagesId + ' 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Contents ' + c + ' 0 R /Resources <</Font <<' + Object.keys(fonts).filter((k) => p.fonts.has(k)).map((k) => '/' + k + ' ' + fonts[k] + ' 0 R').join(' ') + '>>' +
        (p.imgs.size ? ' /XObject <<' + [...p.imgs].map((im) => '/I' + im.id + ' ' + imgs.get(im) + ' 0 R').join(' ') + '>>' : '') + '>>' + (an.length ? ' /Annots [' + an.join(' ') + ']' : '') + '>>');
    }
    obj(pagesId, '<</Type /Pages /Count ' + all.length + ' /Kids [' + pid.map((n) => n + ' 0 R').join(' ') + ']>>');
    const PS = { tinos: 'Tinos', tinosB: 'Tinos-Bold', plex: 'IBMPlexSans', plexSB: 'IBMPlexSans-SemiBold', plexB: 'IBMPlexSans-Bold', ar: 'IBMPlexSansArabic', arSB: 'IBMPlexSansArabic-SemiBold', sym: 'DejaVuSans' };
    for (const k in fonts) {
      const f = F.list[k], ff = id(), fd = id(), cf = id(), tu = id(), nm = 'UROBNK+' + PS[k];
      await stream(ff, '/Length1 ' + f.bytes.length, f.bytes);
      obj(fd, '<</Type /FontDescriptor /FontName /' + nm + ' /Flags 4 /FontBBox [' + f.bbox.join(' ') + '] /ItalicAngle 0 /Ascent ' + Math.round(f.asc * 1000) + ' /Descent ' + Math.round(f.desc * 1000) + ' /CapHeight 700 /StemV 80 /FontFile2 ' + ff + ' 0 R>>');
      const gs = [...f.used.keys()].sort((a, b) => a - b);
      obj(cf, '<</Type /Font /Subtype /CIDFontType2 /BaseFont /' + nm + ' /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /FontDescriptor ' + fd + ' 0 R /CIDToGIDMap /Identity /DW 1000 /W [' + gs.map((g) => g + ' [' + N(f.adv(g) * 1000) + ']').join(' ') + ']>>');
      const bf = [];
      for (let i = 0; i < gs.length; i += 100) { const s = gs.slice(i, i + 100); bf.push(s.length + ' beginbfchar\n' + s.map((g) => '<' + hex4(g) + '> <' + u16(f.used.get(g)) + '>').join('\n') + '\nendbfchar'); }
      await stream(tu, '', enc.encode('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n' + bf.join('\n') + '\nendcmap CMapName currentdict /CMap defineresource pop end end'));
      obj(fonts[k], '<</Type /Font /Subtype /Type0 /BaseFont /' + nm + ' /Encoding /Identity-H /DescendantFonts [' + cf + ' 0 R] /ToUnicode ' + tu + ' 0 R>>');
    }
    // bookmarks
    const root = id(), tops = [];
    for (const e of outline) { e.id = id(); if (!e.lv) { e.kids = []; tops.push(e); } else tops[tops.length - 1].kids.push(e); }
    const item = (e, parent, arr, i) => obj(e.id, '<</Title <FEFF' + u16(e.t) + '> /Parent ' + parent + ' 0 R' + (i ? ' /Prev ' + arr[i - 1].id + ' 0 R' : '') + (i + 1 < arr.length ? ' /Next ' + arr[i + 1].id + ' 0 R' : '') +
      (e.kids && e.kids.length ? ' /First ' + e.kids[0].id + ' 0 R /Last ' + e.kids[e.kids.length - 1].id + ' 0 R /Count -' + e.kids.length : '') + ' /Dest [' + pid[all.indexOf(e.p)] + ' 0 R /XYZ 0 ' + N(PH - e.y + 14) + ' null]>>');
    tops.forEach((e, i) => { item(e, root, tops, i); e.kids.forEach((k, j) => item(k, e.id, e.kids, j)); });
    obj(root, '<</Type /Outlines' + (tops.length ? ' /First ' + tops[0].id + ' 0 R /Last ' + tops[tops.length - 1].id + ' 0 R /Count ' + tops.length : '') + '>>');
    obj(info, '<</Title <FEFF' + u16(o.title) + '>' + (o.author ? ' /Author <FEFF' + u16(o.author) + '>' : '') + ' /Producer (UroBank)>>');
    obj(cat, '<</Type /Catalog /Pages ' + pagesId + ' 0 R /Outlines ' + root + ' 0 R>>');
    const xr = pos;
    let x = 'xref\n0 ' + (nObj + 1) + '\n0000000000 65535 f \n';
    for (let i = 1; i <= nObj; i++) x += String(off[i]).padStart(10, '0') + ' 00000 n \n';
    w(x + 'trailer\n<</Size ' + (nObj + 1) + ' /Root ' + cat + ' 0 R /Info ' + info + ' 0 R>>\nstartxref\n' + xr + '\n%%EOF\n');
    const res = new Uint8Array(pos);
    let q = 0;
    for (const c of chunks) { res.set(c, q); q += c.length; }
    return { bytes: res, pages: all.length, toc: nT };
  };

  // where to cut a picture that is taller than a page: on a white (or evenly coloured) row, not through a line of text
  async function rowCuts(im, h, first, room) {
    const bmp = await createImageBitmap(new Blob([im.data], { type: 'image/jpeg' }));
    const cw = 160, ch = Math.min(4000, im.h), cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(bmp, 0, 0, cw, ch);
    const px = cx.getImageData(0, 0, cw, ch).data;
    const flat = [];
    for (let r = 0; r < ch; r++) { let mn = 255, mx = 0; for (let c = 4; c < cw - 4; c++) { const v = px[(r * cw + c) * 4 + 1]; if (v < mn) mn = v; if (v > mx) mx = v; } flat.push(mx - mn); }
    const cuts = [0];
    let lim = first;
    while (h - cuts[cuts.length - 1] > lim) {
      const from = cuts[cuts.length - 1], far = from + lim, r1 = Math.floor(far / h * ch), r0 = Math.floor((from + lim * 0.7) / h * ch);
      let best = r1, bv = Infinity;
      for (let r = r1; r >= r0; r--) if (flat[r] < bv - 6) { bv = flat[r]; best = r; if (bv < 10) break; }
      cuts.push(best / ch * h);
      lim = room;
    }
    cuts.push(h);
    return cuts;
  }
  /* ================= the summary: its place comes from the book, the user's own moves come on top =================
     doc = {v, rev, items: {id: item}, moves: [{id, to: [anchor, fallback…]}]}
     item = {id, k: h1|h2|note|dose|img|memo, pos: [page, seq], marks: [{p, r: [[x0,y0,x1,y1]…], a, b}], t, e (edited text), imgs, into (a repeated main heading joined to another)} */
  const M = (K.model = {});
  M.blank = () => ({ v: 1, rev: 0, items: {}, moves: [] });
  M.text = (it) => (it.e != null ? it.e : it.t || '');
  M.isHead = (it) => it.k === 'h1' || it.k === 'h2';
  M.cmp = (a, b) => a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1] || a.at - b.at;
  M.key = (s) => String(s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  M.build = function (doc) {
    const all = Object.values(doc.items);
    const R = { mains: [], needs: { kids: [], subs: [] } };
    const mainOf = new Map(), subOf = new Map(); // heading id -> its section
    let cm = null, cs = null;
    for (const it of all.filter((x) => x.k !== 'memo').sort(M.cmp)) {
      if (it.k === 'h1') {
        const t = it.into && mainOf.get(it.into);
        if (t) { cm = t; mainOf.set(it.id, t); t.also.push(it); } else { cm = { h: it, kids: [], subs: [], also: [] }; R.mains.push(cm); mainOf.set(it.id, cm); }
        cs = null;
      } else if (it.k === 'h2') {
        cs = { h: it, kids: [] };
        subOf.set(it.id, cs);
        (cm ? cm.subs : R.needs.subs).push(cs);
      } else (cs || cm || R.needs).kids.push(it);
    }
    // a repeated heading earlier in the book than the one it is joined to
    for (const m of R.mains.slice()) if (m.h.into && doc.items[m.h.into] && mainOf.get(m.h.into) && mainOf.get(m.h.into) !== m) {
      const t = mainOf.get(m.h.into);
      t.kids.unshift(...m.kids); t.subs.unshift(...m.subs); t.also.push(m.h);
      R.mains.splice(R.mains.indexOf(m), 1); mainOf.set(m.h.id, t);
    }
    const lists = () => { const o = [R.needs.kids]; for (const s of R.needs.subs) o.push(s.kids); for (const m of R.mains) { o.push(m.kids); for (const s of m.subs) o.push(s.kids); } return o; };
    const take = (id) => { for (const l of lists()) { const i = l.findIndex((x) => x.id === id); if (i >= 0) return l.splice(i, 1)[0]; } return null; };
    for (const mv of doc.moves) {
      const it = doc.items[mv.id];
      if (!it) continue;
      if (it.k === 'h1') {
        const m = mainOf.get(it.id);
        if (!m || m.h !== it) continue;
        const i = R.mains.indexOf(m);
        const a = mv.to.find((x) => x === '^' || (mainOf.get(x) && mainOf.get(x) !== m));
        if (a === undefined) continue;
        R.mains.splice(i, 1);
        R.mains.splice(a === '^' ? 0 : R.mains.indexOf(mainOf.get(a)) + 1, 0, m);
      } else if (it.k === 'h2') {
        const s = subOf.get(it.id);
        const a = mv.to.find((x) => mainOf.get(x) || (subOf.get(x) && subOf.get(x) !== s));
        if (a === undefined) continue;
        for (const g of [R.needs].concat(R.mains)) { const i = g.subs.indexOf(s); if (i >= 0) g.subs.splice(i, 1); }
        if (mainOf.get(a)) mainOf.get(a).subs.unshift(s);
        else { const g = [R.needs].concat(R.mains).find((x) => x.subs.includes(subOf.get(a))); g.subs.splice(g.subs.indexOf(subOf.get(a)) + 1, 0, s); }
      } else {
        const was = take(it.id);
        void was;
        let done = false;
        for (const x of mv.to) {
          const h = subOf.get(x) || mainOf.get(x);
          if (h) { h.kids.unshift(it); done = true; break; }
          const l = lists().find((q) => q.some((y) => y.id === x));
          if (l) { l.splice(l.findIndex((y) => y.id === x) + 1, 0, it); done = true; break; }
        }
        if (!done) R.needs.kids.push(it);
      }
    }
    // a note of my own whose place is gone is never lost
    const seen = new Set();
    for (const l of lists()) for (const x of l) seen.add(x.id);
    for (const it of all) if (it.k === 'memo' && !seen.has(it.id)) R.needs.kids.push(it);
    R.needs.n = R.needs.kids.length + R.needs.subs.reduce((s, x) => s + 1 + x.kids.length, 0);
    return R;
  };
  // the list as shown: [{it, sec, main}]
  M.flat = function (R) {
    const o = [];
    const kids = (l, sec, main) => l.forEach((it) => o.push({ it, sec, main }));
    kids(R.needs.kids, null, null);
    for (const s of R.needs.subs) { o.push({ it: s.h, sec: s.h.id, main: null, head: true }); kids(s.kids, s.h.id, null); }
    for (const m of R.mains) { o.push({ it: m.h, sec: m.h.id, main: m.h.id, head: true }); kids(m.kids, m.h.id, m.h.id); for (const s of m.subs) { o.push({ it: s.h, sec: s.h.id, main: m.h.id, head: true }); kids(s.kids, s.h.id, m.h.id); } }
    return o;
  };
  // put item id after `anchor` (an item or a heading; '^' = first main heading)
  M.move = function (doc, id, anchor) {
    const f = M.flat(M.build(doc)), i = f.findIndex((x) => x.it.id === anchor);
    const to = [anchor];
    if (i >= 0) { for (let k = i - 1; k >= 0 && to.length < 10; k--) if (f[k].it.id !== id) to.push(f[k].it.id); }
    doc.moves = doc.moves.filter((m) => m.id !== id);
    doc.moves.push({ id, to });
  };
  M.remove = function (doc, id) {
    // what was placed after it goes after the one before it
    const f = M.flat(M.build(doc)), i = f.findIndex((x) => x.it.id === id);
    const prev = i > 0 ? f[i - 1].it.id : null;
    for (const m of doc.moves) if (m.to[0] === id) { m.to.shift(); if (prev && m.to[0] !== prev) m.to.unshift(prev); }
    delete doc.items[id];
    doc.moves = doc.moves.filter((m) => m.id !== id);
    for (const x of Object.values(doc.items)) if (x.into === id) delete x.into;
  };
  M.setKind = function (doc, id, k) {
    const it = doc.items[id], was = M.isHead(it);
    it.k = k;
    if (was !== M.isHead(it) || was) doc.moves = doc.moves.filter((m) => m.id !== id);
    if (k !== 'h1') { delete it.into; for (const x of Object.values(doc.items)) if (x.into === id) delete x.into; }
  };
  M.join = function (doc, a, b) {
    const A = doc.items[a], B = doc.items[b];
    if (A.e != null || B.e != null) A.e = K.text.join(M.text(A), M.text(B));
    A.t = K.text.join(A.t || '', B.t || '');
    A.marks = A.marks.concat(B.marks);
    M.remove(doc, b);
  };
  M.sameMain = (doc, it) => Object.values(doc.items).find((x) => x.id !== it.id && x.k === 'h1' && !x.into && M.key(M.text(x)) && M.key(M.text(x)) === M.key(M.text(it)));
  M.count = (doc) => Object.values(doc.items).filter((x) => x.k !== 'memo').length;
  /* ================= pages on screen: only the visible ones are drawn, sharp at any zoom ================= */
  class Viewer {
    // sizes: [[w, h]…] in points for pages from..from+n-1 of the file
    constructor(box, doc, sizes, from, o) {
      Object.assign(this, { box, doc, sizes, from, o: o || {}, z: 1, live: new Map(), queue: null, dead: false });
      this.in = document.createElement('div');
      this.in.className = 'pages';
      box.replaceChildren(this.in);
      this.pg = sizes.map((s, i) => { const el = document.createElement('div'); el.className = 'pg'; el.dataset.p = from + i; this.in.appendChild(el); return { n: from + i, el, w: s[0], h: s[1], y: 0 }; });
      this.onScroll = () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); };
      box.addEventListener('scroll', this.onScroll, { passive: true });
      this.ro = new ResizeObserver(() => { if (box.clientWidth && Math.abs(box.clientWidth - this.bw) > 1) { const a = this.anchor(); this.layout(); this.toAnchor(a); } });
      this.ro.observe(box);
      this.layout();
    }
    get pad() { return this.box.clientWidth < 600 ? 8 : 20; }
    layout() {
      const W = (this.bw = this.box.clientWidth || 600), P = this.pad;
      const mw = Math.max(...this.pg.map((p) => p.w));
      this.fit = (W - 2 * P) / mw;
      if (this.o.max) this.fit = Math.min(this.fit, this.o.max);
      this.s = this.fit * this.z;
      let y = this.o.head || P;
      const cw = Math.max(W, mw * this.s + 2 * P);
      for (const p of this.pg) { p.y = y; const w = p.w * this.s, h = p.h * this.s; p.x = (cw - w) / 2; p.el.style.cssText = 'left:' + p.x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px'; y += h + 14; }
      this.in.style.width = cw + 'px';
      this.wide = cw > W + 1;
      this.touch();
      this.in.style.height = y + (this.o.foot || P) + 'px';
      this.paint();
    }
    // a sideways swipe on a page that fits is not «back»; with a pen chosen the page does not move at all
    touch() { this.box.style.touchAction = this.lock ? 'none' : this.wide ? 'pan-x pan-y' : 'pan-y'; }
    at(y) { let a = 0, b = this.pg.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (this.pg[m].y <= y) a = m; else b = m - 1; } return a; }
    cur() { return this.pg[this.at(this.box.scrollTop + this.box.clientHeight * 0.4)].n; }
    anchor() { const i = this.at(this.box.scrollTop + 10), p = this.pg[i]; return [i, (this.box.scrollTop - p.y) / this.s]; }
    toAnchor([i, d]) { this.box.scrollTop = this.pg[i].y + d * this.s; this.paint(); }
    go(n) { const p = this.pg[clamp(n - this.from, 0, this.pg.length - 1)]; this.box.scrollTop = p.y - 8; this.paint(); }
    zoomTo(z, cx, cy) {
      const r = this.box.getBoundingClientRect();
      cx = cx == null ? r.width / 2 : cx - r.left; cy = cy == null ? r.height / 2 : cy - r.top;
      const i = this.at(this.box.scrollTop + cy), p = this.pg[i];
      const px = (this.box.scrollLeft + cx - p.x) / this.s, py = (this.box.scrollTop + cy - p.y) / this.s;
      this.z = clamp(z, 0.5, 6);
      this.layout();
      this.box.scrollTop = p.y + py * this.s - cy;
      this.box.scrollLeft = p.x + px * this.s - cx;
      this.paint();
    }
    // page and point under the finger
    hit(cx, cy) {
      const r = this.box.getBoundingClientRect(), y = this.box.scrollTop + cy - r.top, x = this.box.scrollLeft + cx - r.left;
      const p = this.pg[this.at(y)];
      return { p, x: (x - p.x) / this.s, y: (y - p.y) / this.s, in: x >= p.x && x <= p.x + p.w * this.s && y >= p.y && y <= p.y + p.h * this.s };
    }
    paint() {
      if (this.dead || !this.pg.length) return;
      const t = this.box.scrollTop, h = this.box.clientHeight;
      const a = this.at(t), b = this.at(t + h);
      this.a = a; this.b = b;
      for (const [i, v] of this.live) if (i < a - 2 || i > b + 2) { if (v.task) v.task.cancel(); v.cv.width = v.cv.height = 0; v.cv.remove(); if (v.page) try { v.page.cleanup(); } catch (e) { /* still drawing */ } this.live.delete(i); this.pg[i].el.replaceChildren(); }
      const want = [];
      for (let i = a; i <= b; i++) want.push(i);
      if (b + 1 < this.pg.length) want.push(b + 1);
      if (a > 0) want.push(a - 1);
      this.want = want;
      for (const i of want) if (!this.live.has(i)) {
        const v = { s: 0, cv: document.createElement('canvas') };
        this.live.set(i, v);
        this.pg[i].el.appendChild(v.cv);
        if (this.o.onPage) this.o.onPage(this.pg[i]);
      }
      if (this.o.onScroll) this.o.onScroll();
      this.pump();
    }
    async pump() {
      if (this.busy) return;
      this.busy = true;
      try {
        for (;;) {
          if (this.dead) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const i = this.want.find((k) => { const v = this.live.get(k); return v && Math.abs(v.s / (this.s * dpr) - 1) > 0.02 && !v.err; });
          if (i === undefined) return;
          const v = this.live.get(i), p = this.pg[i];
          let s = this.s * dpr;
          const px = p.w * s * p.h * s, lim = 14e6;
          if (px > lim) s *= Math.sqrt(lim / px);
          const mark = this.s * dpr;
          try {
            v.page = v.page || await this.doc.getPage(p.n);
            if (!this.live.has(i)) continue;
            const vp = v.page.getViewport({ scale: s });
            const cv = document.createElement('canvas');
            cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
            const cx = cv.getContext('2d', { alpha: false });
            cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
            v.task = v.page.render({ canvasContext: cx, viewport: vp });
            await v.task.promise;
            v.task = null;
            if (this.live.get(i) !== v) { cv.width = 0; continue; }
            const old = v.cv;
            old.replaceWith(cv);
            old.width = 0;
            v.cv = cv; v.s = mark;
            if (this.o.onDrawn) this.o.onDrawn(p, v.page);
          } catch (e) {
            v.task = null;
            if (e && e.name === 'RenderingCancelledException') continue;
            console.warn('page', p.n, e); v.err = true;
            if (this.live.get(i) === v) p.el.insertAdjacentHTML('beforeend', '<div class="pgerr">تعذّر عرض هذه الصفحة</div>');
          }
        }
      } finally { this.busy = false; }
    }
    // two fingers: move and zoom
    pinchStart(t) { const m = this.mid(t); this.pn = { d: m.d, x: m.x, y: m.y, z: this.z, st: this.box.scrollTop, sl: this.box.scrollLeft, k: 1 }; const r = this.box.getBoundingClientRect(); this.in.style.transformOrigin = (this.pn.sl + m.x - r.left) + 'px ' + (this.pn.st + m.y - r.top) + 'px'; }
    mid(t) { return { d: Math.max(10, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)), x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 }; }
    pinchMove(t) {
      const m = this.mid(t), q = this.pn;
      if (!q) return;
      let k = clamp(q.z * m.d / q.d, 0.5, 6) / q.z;
      if (Math.abs(k - 1) < 0.04) k = 1; // a two-finger scroll does not zoom by accident
      q.k = k; q.lx = m.x; q.ly = m.y;
      this.in.style.transform = 'translate(' + (m.x - q.x) + 'px,' + (m.y - q.y) + 'px) scale(' + k + ')';
    }
    pinchEnd() {
      const q = this.pn;
      this.pn = null;
      this.in.style.transform = '';
      if (!q || q.lx == null) return;
      if (q.k !== 1) { this.zoomTo(q.z * q.k, q.x, q.y); this.box.scrollLeft -= q.lx - q.x; this.box.scrollTop -= q.ly - q.y; }
      else { this.box.scrollTop = q.st - (q.ly - q.y); this.box.scrollLeft = q.sl - (q.lx - q.x); }
      this.paint();
    }
    destroy() { this.dead = true; this.ro.disconnect(); this.box.removeEventListener('scroll', this.onScroll); for (const v of this.live.values()) { if (v.task) v.task.cancel(); v.cv.width = 0; } this.live.clear(); }
  }
  K.Viewer = Viewer;
  /* ================= the section's own look (inside its shadow root) ================= */
  const CSS = `
:host{all:initial;position:fixed;inset:0;z-index:2147482000;display:block;direction:rtl;color:#18213A;-webkit-text-size-adjust:100%;touch-action:manipulation}
*,*::before,*::after{box-sizing:border-box}
.app{position:absolute;inset:0;display:flex;flex-direction:column;background:#E3E8EF;font:400 15px/1.55 BkPlex,BkPlexAr,system-ui,sans-serif;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
button,input,textarea,select{font:inherit;color:inherit}
button{border:0;background:none;padding:0;cursor:pointer;-webkit-appearance:none;appearance:none}
.top{flex:none;display:grid;grid-template-columns:1fr minmax(0,auto) 1fr;align-items:center;gap:10px;background:#18213A;color:#fff;padding:calc(env(safe-area-inset-top,0px) + 8px) 14px 8px;min-height:60px}
.top .s{display:flex;gap:8px;align-items:center;min-width:0}.top .e{display:flex;gap:8px;align-items:center;justify-content:flex-end;min-width:0}
.top h1{margin:0;font-size:17px;font-weight:600;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;unicode-bidi:plaintext}
.tb{height:44px;min-width:44px;padding:0 14px;border-radius:9px;font-size:14.5px;color:#E7ECF5;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px}
.tb.o{border:1.5px solid #4A5678}.tb.w{background:#fff;color:#18213A;font-weight:600}.tb:disabled{opacity:.4}
.tb.back{padding:0 4px}
.b{min-height:44px;padding:8px 18px;border-radius:10px;font-weight:600;font-size:15px;border:1.5px solid #C3CCDA;background:#fff;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer}
.b.p{background:#18213A;color:#fff;border-color:#18213A}.b.v{background:#7A4BD0;color:#fff;border-color:#7A4BD0}.b.d{color:#B4232A;border-color:#EBB8BA}.b.dd{background:#B4232A;color:#fff;border-color:#B4232A}.b.sm{min-height:44px;padding:6px 13px;font-size:14px;font-weight:400}.b:disabled{opacity:.45}
.note{font-size:13.5px;color:#5B6783}.en{direction:ltr;unicode-bidi:isolate}
/* library */
.lib{flex:1;overflow:auto;touch-action:pan-y;-webkit-overflow-scrolling:touch;padding:22px max(18px,calc(50vw - 520px)) 60px}
.lib .hd{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}.lib .hd h2{margin:0;font-size:22px;font-weight:700}
.bk{display:flex;gap:16px;background:#fff;border-radius:14px;padding:14px;margin-bottom:12px;align-items:flex-start}
.bk .cv{flex:none;width:74px;height:104px;border:1px solid #D5DCE7;background:#F4F6FA center top/cover no-repeat;border-radius:3px}
.bk .g{flex:1;min-width:0}.bk h3{margin:0 0 2px;font-size:17px;font-weight:600;unicode-bidi:plaintext;overflow-wrap:anywhere}.bk .row{margin-top:10px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tag{display:inline-block;font-size:12.5px;padding:2px 9px;border-radius:6px;background:#EAEEF5;color:#3D4966}.tag.a{background:#FFF1CC;color:#7A5200}.tag.k{background:#DDF3E5;color:#1B6B3C}
.ban{background:#FFF6DC;border:1px solid #EBD28A;border-radius:12px;padding:12px 16px;margin-bottom:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}.ban>div{flex:1;min-width:200px}
.empty{background:#fff;border-radius:14px;padding:40px 24px;text-align:center}.empty b{font-size:18px;display:block;margin-bottom:6px}
/* reader */
.rd{flex:1;min-height:0;display:grid;grid-template-columns:minmax(300px,37%) minmax(0,1fr)}
.sum{background:#fff;overflow:auto;touch-action:pan-y;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:14px 16px 40px;position:relative}
.bookp{position:relative;min-width:0;overflow:hidden}
.scr{position:absolute;inset:0;overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-x pan-y}
.pages{position:relative;will-change:transform}
.pg{position:absolute;background:#fff;box-shadow:0 1px 6px rgba(24,33,58,.18);direction:ltr}
.pg canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.pg svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.pg svg.mk{mix-blend-mode:multiply}
.pgerr{position:absolute;inset:40% 0 auto;text-align:center;direction:rtl;color:#B4232A}
.pgs{position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:4;display:flex;gap:6px;direction:ltr}.mv{display:none;width:48px;height:44px;border-radius:8px;background:rgba(24,33,58,.82);color:#fff;font-size:16px}.lock .mv{display:block}.pno{white-space:nowrap;background:rgba(24,33,58,.82);color:#fff;border-radius:8px;font-size:13.5px;height:44px;padding:0 14px;direction:ltr}
.zm{position:absolute;top:10px;left:12px;z-index:4;display:none;gap:6px}@media(hover:hover) and (pointer:fine){.zm{display:flex}}.zm button{width:44px;height:44px;border-radius:9px;background:rgba(24,33,58,.82);color:#fff;font-size:20px}
.pens{position:absolute;bottom:0;left:50%;transform:translateX(-50%);z-index:5;display:flex;align-items:flex-end;background:#18213A;border-radius:14px 14px 0 0;padding:0 10px calc(env(safe-area-inset-bottom,0px) + 6px);height:calc(66px + env(safe-area-inset-bottom,0px));max-width:100%}
.pen{position:relative;width:86px;height:60px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;color:#D3DAE8;font-size:12.5px;line-height:1.2;padding-bottom:4px}
.pen .n{position:relative;z-index:1;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pen svg{position:absolute;bottom:26px;left:50%;width:26px;height:66px;margin-left:-13px;transform:translateY(24px);transition:transform .16s ease;clip-path:inset(0 0 24px 0)}
.pen.on{color:#fff;font-weight:700}.pen.on svg{transform:translateY(0);clip-path:none}
.tool{width:62px;height:60px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:3px;color:#D3DAE8;font-size:12.5px;line-height:1.2;padding-bottom:4px;border-radius:10px 10px 0 0}
.tool svg{width:25px;height:25px}.tool.on{color:#fff;font-weight:700;background:#34416A}
.sep{width:1px;height:40px;background:#3B4769;align-self:center;margin:0 4px}
@media(prefers-reduced-motion:reduce){.pen svg{transition:none}}
/* the frame around a table */
.frm{position:absolute;border:3px solid #7A4BD0;background:rgba(122,75,208,.08);direction:ltr}
.frm i{position:absolute;width:44px;height:44px;margin:-22px;display:grid;place-items:center;touch-action:none}.frm i::after{content:'';width:15px;height:15px;border-radius:50%;background:#fff;border:3.5px solid #7A4BD0}
.cropc{position:absolute;z-index:6;left:50%;bottom:calc(112px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:min(440px,calc(100% - 20px));background:#fff;border-radius:12px;box-shadow:0 10px 34px rgba(24,33,58,.32);padding:14px}
.cropc.up{bottom:auto;top:62px}
.cropc label{font-size:13.5px;color:#5B6783;display:block;margin-bottom:5px}
.in{width:100%;border:1.5px solid #C3CCDA;border-radius:9px;padding:9px 12px;background:#fff;-webkit-user-select:text;user-select:text;font-size:16px;unicode-bidi:plaintext;text-align:start}
.in:focus{outline:2px solid #2F6FDE;outline-offset:0;border-color:#2F6FDE}
/* summary */
.sh{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:8px}.sh h2{margin:0;font-size:18px;font-weight:700}
.it{position:relative;display:flex;align-items:flex-start;direction:ltr}
.it .tx{flex:1;min-width:0;text-align:start;unicode-bidi:plaintext;overflow-wrap:anywhere;white-space:pre-wrap;cursor:pointer}
.it .grip{flex:none;width:36px;align-self:stretch;min-height:36px;color:#A6B0C4;display:grid;place-items:center;touch-action:none;cursor:grab}.it .grip svg{width:16px;height:16px}
.it .plus{flex:none;width:44px;min-height:40px;align-self:stretch;color:#5B6783;font-size:22px;line-height:1}
.h1{margin:16px 0 8px;border-inline-start:4px solid var(--h1);background:var(--h1b);font-size:18px;font-weight:700;line-height:1.4}.h1 .tx{padding:8px 12px}
.h2{margin:11px 0 5px;border-inline-start:4px solid var(--h2);background:var(--h2b);font-size:16px;font-weight:600;line-height:1.4}.h2 .tx{padding:6px 12px}
.h1.rtl,.h2.rtl,.k.rtl{direction:rtl}
.k{font:400 17px/1.45 'Times New Roman',BkTinos,Tinos,BkPlexAr,serif;padding-block:3px}
.k::before{content:'';flex:none;width:9px;height:9px;border-radius:50%;background:var(--c);margin:8px 10px 0;}
.k.im{flex-wrap:wrap}.k.im .tx{font-weight:700}
.k.im .ph{flex:0 0 100%;padding:4px 36px 4px 29px}.k.im img{display:block;max-width:100%;border:1px solid #DDE3EC;margin-top:4px;cursor:pointer}
.pend{border:2px dashed #7A4BD0;border-radius:8px;padding:6px;margin:6px 0}
.flash{animation:fl 1.1s ease}@keyframes fl{0%,35%{box-shadow:0 0 0 3px rgba(47,111,222,.45)}100%{box-shadow:0 0 0 3px rgba(47,111,222,0)}}
.need{background:#FFF6DC;border:1px solid #EBD28A;border-radius:10px;padding:10px 12px;margin-bottom:14px}.need h3{margin:0 0 4px;font-size:15px;font-weight:700}
.need .put{font:400 13.5px BkPlex,BkPlexAr,sans-serif;flex:none;color:#7A5200;text-decoration:underline;min-height:44px;padding:0 8px}
.line{position:absolute;left:12px;right:12px;height:4px;border-radius:2px;background:#2F6FDE;z-index:3;pointer-events:none}
.ghost{position:fixed;z-index:30;pointer-events:none;background:#fff;border-radius:8px;box-shadow:0 8px 26px rgba(24,33,58,.35);padding:8px 14px;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:plaintext;font-size:15px}
.drag{opacity:.35}
.hint{color:#5B6783;font-size:14.5px;line-height:1.8;padding:18px 6px}
/* preview */
.pv{flex:1;min-height:0;display:grid;grid-template-columns:minmax(280px,330px) minmax(0,1fr)}
.opt{background:#fff;overflow:auto;padding:16px}.opt h3{margin:18px 0 8px;font-size:15px;font-weight:700}.opt h3:first-child{margin-top:0}
.seg{display:flex;background:#E9EDF4;border-radius:10px;padding:3px}.seg button{flex:1;min-height:44px;border-radius:8px;font-size:14px}.seg button.on{background:#fff;font-weight:700;box-shadow:0 1px 3px rgba(24,33,58,.2)}
.ck{display:flex;gap:10px;align-items:center;min-height:44px;width:100%;text-align:start;font-size:15px}.ck i{flex:none;width:24px;height:24px;border-radius:6px;border:2px solid #A6B0C4;display:grid;place-items:center;color:#fff;font-style:normal;font-size:15px;line-height:1}.ck.on i{background:#18213A;border-color:#18213A}.ck span{unicode-bidi:plaintext;min-width:0;overflow-wrap:anywhere}
/* dialogs */
.ov{position:absolute;inset:0;z-index:20;background:rgba(24,33,58,.5);display:flex;align-items:flex-start;justify-content:center;padding:calc(env(safe-area-inset-top,0px) + 7vh) 12px 20px;overflow:auto}
.dl{background:#fff;border-radius:16px;width:min(520px,100%);padding:20px;box-shadow:0 16px 60px rgba(0,0,0,.35)}
.dl h2{margin:0 0 8px;font-size:19px;font-weight:700;overflow-wrap:anywhere}.dl p{margin:0 0 12px;line-height:1.75}.dl .acts{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:18px}
.dl textarea.in{min-height:130px;resize:vertical;font:400 18px/1.5 'Times New Roman',BkTinos,BkPlexAr,serif}
.dl .lst{max-height:46vh;overflow:auto;border:1px solid #DDE3EC;border-radius:10px}.dl .lst button{display:block;width:100%;text-align:start;padding:11px 14px;min-height:44px;border-bottom:1px solid #EDF0F5;unicode-bidi:plaintext}
.bar{height:10px;border-radius:5px;background:#E3E8EF;overflow:hidden;margin:12px 0 6px}.bar i{display:block;height:100%;background:#2F6FDE;width:0;transition:width .2s}
.pop{position:absolute;z-index:8;background:#fff;border-radius:12px;box-shadow:0 8px 30px rgba(24,33,58,.35);padding:8px;display:flex;flex-direction:column;gap:2px;min-width:210px}
.pop .cs{display:flex;gap:4px;justify-content:center;border-bottom:1px solid #EDF0F5;padding-bottom:6px}.pop .cs button{width:46px;height:46px;display:grid;place-items:center;border-radius:10px}.pop .cs i{width:26px;height:26px;border-radius:50%}.pop .cs .on{background:#E9EDF4}
.pop>button{min-height:44px;text-align:start;padding:0 12px;border-radius:8px}.pop>button.d{color:#B4232A}
.pr{display:grid;grid-template-columns:26px 1fr;gap:6px 12px;align-items:center;padding:10px 0;border-top:1px solid #EDF0F5}.pr i{width:26px;height:26px;border-radius:50%}.pr input[type=range]{grid-column:2;width:100%;accent-color:#18213A;height:32px}
.toast{position:absolute;z-index:40;bottom:calc(130px + env(safe-area-inset-bottom,0px));left:50%;transform:translateX(-50%);background:#18213A;color:#fff;border-radius:10px;padding:11px 18px;font-size:14.5px;max-width:92%;opacity:0;pointer-events:none;transition:opacity .2s;box-shadow:0 6px 24px rgba(0,0,0,.3)}.toast.on{opacity:1}
.toast.act{pointer-events:auto;display:flex;gap:14px;align-items:center}.toast button{color:#9CC2FF;font-weight:700;min-height:32px}
.load{display:grid;place-items:center;position:absolute;inset:0;color:#5B6783}
:focus-visible{outline:2.5px solid #2F6FDE;outline-offset:2px}.top :focus-visible,.pens :focus-visible{outline-color:#9CC2FF}
.only1 .sw{display:inline-flex}.sw{display:none}
.wide{grid-template-columns:1fr!important}.wide .sum{padding-inline:max(16px,calc(50% - 380px))}
.lg{display:inline}.sm1{display:none}
@media(max-width:899px),(orientation:portrait){
  .rd{grid-template-columns:minmax(0,1fr)}.rd.vb .sum,.rd.vm .bookp{display:none}.sw{display:inline-flex}
  .pv{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}.opt{max-height:38vh}
}
@media(max-width:699px){
  .top{gap:4px;padding-inline:8px}.tb{padding:0 9px;font-size:13.5px}.top h1{font-size:15px}.top .s,.top .e{gap:4px}
  .lg{display:none}.sm1{display:inline}.top.r{grid-template-columns:auto minmax(0,1fr) auto}
  .top.rr h1{display:none}.top.rr{grid-template-columns:1fr auto!important}.pen{width:51px;font-size:11px}.pen .n{white-space:normal;max-width:44px;line-height:1.05;height:23px;display:grid;place-items:center;text-align:center}.tool{width:46px;font-size:11px}.sep{margin:0 1px}.pens{padding-inline:3px;width:100%;justify-content:center;border-radius:12px 12px 0 0}
  .bk .cv{width:56px;height:80px}
}`;
  /* ================= state ================= */
  const PENS = [['h1', 'عنوان رئيسي', '#E5484D'], ['h2', 'عنوان فرعي', '#2F6FDE'], ['note', 'معلومة', '#F2BE0C'], ['dose', 'جرعة أو رقم', '#2A9B58'], ['img', 'جدول أو صورة', '#7A4BD0']];
  const BG = { h1: '#FDE7E8', h2: '#E6EFFD' };
  const S = (K.S = { set: { pens: {}, author: '', pencil: false }, books: [], view: '', book: null, doc: null, tool: 'hand', undo: [], redo: [], urls: new Map(), bk: { last: 0, first: 0, changed: 0 } });
  let host = null, root = null, app = null, isOpen = false;
  const $ = (s, r) => (r || root).querySelector(s);
  const penName = (k) => (S.set.pens[k] && S.set.pens[k].n) || PENS.find((p) => p[0] === k)[1];
  const shade = (k) => (S.set.pens[k] && +S.set.pens[k].s) || 0;
  const penColor = (k) => { const c = PENS.find((p) => p[0] === k)[2], s = shade(k); return s ? K.mix(c, Math.abs(s) / 100, s > 0 ? 255 : 0) : c; };
  const penBg = (k) => (shade(k) ? K.mix(penColor(k), 0.87) : BG[k]);
  const LAY = 1; // version of the page text layout (places inside a page)

  const I = {
    hand: '<path d="M7 11V6.5a1.5 1.5 0 0 1 3 0V11V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v6V9a1.5 1.5 0 0 1 3 0v6a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.6-2.2L4 14.5a1.6 1.6 0 0 1 2.4-2.1L7 13"/>',
    erase: '<path d="M8 20h12"/><path d="m4.6 14.2 8.9-9a2 2 0 0 1 2.8 0l3 3a2 2 0 0 1 0 2.8L11.5 19H8.2l-3.6-3.6a.9.9 0 0 1 0-1.2z"/><path d="m9 10 5.8 5.8"/>',
    undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12" transform="translate(0 -3)"/>', redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a6 6 0 0 0 0 12" transform="translate(0 -3)"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
    grip: '<g fill="currentColor" stroke="none"><circle cx="8" cy="5" r="1.7"/><circle cx="16" cy="5" r="1.7"/><circle cx="8" cy="12" r="1.7"/><circle cx="16" cy="12" r="1.7"/><circle cx="8" cy="19" r="1.7"/><circle cx="16" cy="19" r="1.7"/></g>',
  };
  const ic = (n) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" width="22" height="22" aria-hidden="true">' + I[n] + '</svg>';
  const penSvg = (k) => { const c = penColor(k); return '<svg viewBox="0 0 26 66" aria-hidden="true"><path d="M8 11 18 4v8H8z" fill="' + c + '"/><path d="M6 12h14l3 13H3z" fill="#B8C0D0"/><rect x="3" y="25" width="20" height="41" rx="1.5" fill="' + c + '"/><rect x="6.5" y="29" width="3" height="37" fill="#fff" opacity=".38"/></svg>'; };

  /* ================= small tools: toast, dialog, share ================= */
  let tT = null;
  function toast(msg, act, fn, ms) {
    let t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); app.appendChild(t); }
    t.className = 'toast on' + (act ? ' act' : '');
    t.innerHTML = '<span>' + esc(msg) + '</span>' + (act ? '<button>' + esc(act) + '</button>' : '');
    if (act) t.querySelector('button').onclick = () => { t.className = 'toast'; fn(); };
    clearTimeout(tT);
    tT = setTimeout(() => { t.className = 'toast'; }, ms || (act ? 6000 : 3000));
  }
  K.toast = toast;
  // html with buttons data-a; resolves with {a, v: {name: value}} or null
  function dlg(html, o) {
    o = o || {};
    return new Promise((res) => {
      const ov = document.createElement('div');
      ov.className = 'ov';
      ov.innerHTML = '<div class="dl" role="dialog" aria-modal="true">' + html + '</div>';
      const vals = () => { const v = {}; ov.querySelectorAll('[name]').forEach((e) => { v[e.name] = e.value; }); return v; };
      const close = (r) => { if (!ov.isConnected) return; ov.remove(); S.dlg = null; res(r); };
      ov.addEventListener('click', (e) => {
        if (e.target === ov && !o.sticky) { close(null); return; }
        const b = e.target.closest('[data-a]');
        if (!b || b.disabled) return;
        if (o.act && o.act(b.dataset.a, b, ov) === false) return;
        close(b.dataset.a === 'x' ? null : { a: b.dataset.a, d: b.dataset, v: vals() });
      });
      if (o.input) ov.addEventListener('input', (e) => o.input(e.target, ov));
      ov.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !o.sticky) close(null); else if (e.key === 'Enter' && e.target.tagName === 'INPUT') { const p = ov.querySelector('.acts .p, .acts .v'); if (p) p.click(); } });
      app.appendChild(ov);
      S.dlg = { close, el: ov };
      const f = ov.querySelector('[autofocus]');
      if (f) { f.focus(); if (f.setSelectionRange) try { f.setSelectionRange(f.value.length, f.value.length); } catch (e) { /* number box */ } }
      if (o.after) o.after(ov);
    });
  }
  const ask = (title, text, ok, o) => dlg('<h2>' + esc(title) + '</h2><p>' + text + '</p><div class="acts"><button class="b" data-a="x">' + ((o && o.no) || 'إلغاء') + '</button><button class="b ' + (o && o.danger ? 'dd' : 'p') + '" data-a="ok">' + esc(ok) + '</button></div>').then((r) => !!r);
  function busy(title) {
    dlg('<h2>' + esc(title) + '</h2><p class="st">…</p><div class="bar"><i></i></div>', { sticky: true });
    const d = S.dlg;
    return { set: (f, t) => { d.el.querySelector('.bar i').style.width = Math.round(f * 100) + '%'; if (t) d.el.querySelector('.st').textContent = t; }, end: () => d.close(null) };
  }
  const fname = (s) => String(s).replace(/[\\/:*?"<>|#%&{}]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'summary';
  function download(file) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 20000);
  }
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // «حفظ» on an iPad is «حفظ في الملفات» of the share sheet; elsewhere it is a download
  async function share(file, save) {
    try {
      if ((!save || isIOS) && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return 'ok'; }
      download(file);
      return 'ok';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'no';
      if (e && e.name === 'NotAllowedError') return 'again';
      download(file);
      return 'ok';
    }
  }

  /* ================= saving ================= */
  const saveSet = () => K.db.set('kv', 'set', S.set);
  async function changed() { S.bk.changed = Date.now(); if (!S.bk.first) S.bk.first = S.bk.changed; await K.db.set('kv', 'bk', S.bk); }
  let chain = Promise.resolve();
  function saveDoc() {
    const b = S.book, d = clone(S.doc);
    b.n = M.count(S.doc); b.at = Date.now();
    const bb = clone(b);
    chain = chain.then(() => tx(['docs', 'books'], 'readwrite', (t) => { t.objectStore('docs').put(d, b.id); t.objectStore('books').put(bb, b.id); })).then(changed)
      .catch((e) => { console.error(e); toast('تعذّر الحفظ على الجهاز: ' + ((e && e.name) || '')); });
    return chain;
  }
  const saveBook = (b) => { const c = clone(b); return (chain = chain.then(() => K.db.set('books', b.id, c)).catch((e) => console.error(e))); };
  // every change goes through here: one step back, saved at once, both sides redrawn
  function act(fn, o) {
    const before = JSON.stringify(S.doc);
    const r = fn(S.doc);
    if (r === false) { S.doc = JSON.parse(before); return false; }
    S.undo.push(before);
    if (S.undo.length > 80) S.undo.shift();
    S.redo = [];
    S.doc.rev = (S.doc.rev || 0) + 1;
    after(o);
    return r;
  }
  function after(o) { saveDoc(); drawMarks(); drawSum(o && o.show); bars(); }
  function step(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(S.doc));
    const rev = S.doc.rev;
    S.doc = JSON.parse(from.pop());
    S.doc.rev = rev + 1;
    closePop(); after();
  }

  /* ================= frame of the section ================= */
  K.open = async function () {
    if (isOpen) return;
    isOpen = true;
    if (!host) {
      host = document.createElement('div');
      host.id = 'ubk-host';
      root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>' + CSS + '</style><div class="app"></div>';
      app = $('.app');
      // nothing done here reaches UroBank's own listeners
      for (const n of ['click', 'input', 'change', 'keydown', 'keyup', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointerover', 'focusin', 'focusout', 'wheel']) host.addEventListener(n, (e) => e.stopPropagation(), { passive: n !== 'wheel' });
      host.addEventListener('gesturestart', (e) => e.preventDefault());
      app.addEventListener('click', onClick);
      const st = document.createElement('style');
      st.textContent = '.ubk-open #eyef{visibility:hidden!important}.ubk-open,.ubk-open body{overflow:hidden;overscroll-behavior:none}';
      document.head.appendChild(st);
    }
    document.body.appendChild(host);
    document.documentElement.classList.add('ubk-open');
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', onPop);
    history.pushState({ ubk: 1 }, '');
    app.innerHTML = '<div class="load">جارٍ فتح القسم…</div>';
    try {
      const [set, bk] = await Promise.all([K.db.get('kv', 'set'), K.db.get('kv', 'bk')]);
      if (set) S.set = Object.assign({ pens: {}, author: '', pencil: false }, set);
      if (bk) S.bk = bk;
      await library();
    } catch (e) { console.error(e); app.innerHTML = '<div class="load">تعذّر فتح بيانات القسم على هذا الجهاز. <button class="b" data-a="exit">رجوع إلى UroBank</button></div>'; }
    K.fonts.load().then((L) => {
      const add = (fam, k, w) => { const f = new FontFace(fam, L[k].bytes.slice().buffer, { weight: w }); document.fonts.add(f); f.load().catch(() => {}); };
      if (!K.faces) { K.faces = true; add('BkPlex', 'plex', '400'); add('BkPlex', 'plexSB', '600'); add('BkPlex', 'plexB', '700'); add('BkPlexAr', 'ar', '400'); add('BkPlexAr', 'arSB', '600 700'); add('BkTinos', 'tinos', '400'); add('BkTinos', 'tinosB', '700'); }
    }).catch(() => {});
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* older browser */ }
  };
  K.close = async function (popped) {
    if (!isOpen) return;
    leaveBook();
    isOpen = false;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    host.remove();
    document.documentElement.classList.remove('ubk-open');
    if (!popped && history.state && history.state.ubk) history.back();
    await chain;
  };
  function onPop() {
    const again = () => history.pushState({ ubk: 1 }, '');
    if (S.dlg) { S.dlg.close(null); again(); return; }
    if (S.view === 'pdf') { again(); reader(); return; }
    if (S.view === 'read') { again(); leaveBook(); library(); return; }
    K.close(true);
  }
  function onKey(e) {
    const t = e.composedPath()[0], typing = t && /INPUT|TEXTAREA|SELECT/.test(t.tagName || '');
    if (!e.composedPath().includes(host)) e.stopImmediatePropagation(); // UroBank's screen behind must not react
    if (typing || S.dlg) { if (e.key === 'Escape' && S.dlg && !typing) S.dlg.close(null); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && S.view === 'read') { e.preventDefault(); if (e.shiftKey) step(S.redo, S.undo); else step(S.undo, S.redo); }
    if (e.key === 'Escape') { if (S.crop) dropCrop(); closePop(); }
  }
  function onClick(e) {
    const b = e.target.closest('[data-a]');
    if (!b || b.disabled || e.target.closest('.ov')) return;
    const f = ACT[b.dataset.a];
    if (f) f(b.dataset, b);
  }
  const ACT = {
    exit: () => K.close(),
    lib: () => { leaveBook(); library(); },
    set: settings, backup: backupDlg,
    import: () => pick('.pdf,application/pdf', (f) => importPdf(f)),
    open: (d) => openBook(d.id),
    ren: (d) => rename(d.id),
    del: (d) => remove(d.id),
    again: (d) => pick('.pdf,application/pdf', (f) => importPdf(f, S.books.find((b) => b.id === d.id))),
    tool: (d) => setTool(d.v), undo: () => step(S.undo, S.redo), redo: () => step(S.redo, S.undo),
    side: () => { S.side = S.side === 'm' ? 'b' : 'm'; sides(); },
    pdf: () => preview(), back: () => reader(),
    goto: gotoPage, up: () => pageStep(-1), down: () => pageStep(1), zin: () => S.vw.zoomTo(S.vw.z * 1.25), zout: () => S.vw.zoomTo(S.vw.z / 1.25),
    edit: (d) => editItem(d.id), plus: (d) => addMemo(d.id), put: (d) => putUnder(d.id), big: (d) => bigImage(d.id),
    cadd: () => addCrop(), cno: () => dropCrop(), ccont: () => { S.crop.cont = !S.crop.cont; cropCard(); },
    recolor: (d) => { const id = S.pop.id; closePop(); recolor(id, d.v); }, pedit: () => { const id = S.pop.id; closePop(); editItem(id); },
    pjoin: () => { const id = S.pop.id; closePop(); joinNext(id); }, pdel: () => { const id = S.pop.id; closePop(); act((doc) => M.remove(doc, id)); },
    wipe: (d) => wipeBook(d.id || S.book.id),
  };
  function pick(accept, fn) {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    root.appendChild(i);
    i.addEventListener('change', () => { const f = i.files && i.files[0]; i.remove(); if (f) fn(f); });
    i.addEventListener('cancel', () => i.remove());
    K.lastPick = i;
    i.click();
  }
  const top = (r, title, l, cls) => '<header class="top ' + (cls || '') + '"><div class="s">' + r + '</div><h1>' + esc(title) + '</h1><div class="e">' + l + '</div></header>';
  const EXIT = '<button class="tb back" data-a="exit" aria-label="رجوع إلى UroBank">‹ <span class="lg">رجوع إلى UroBank</span><span class="sm1">UroBank</span></button>';

  /* ================= library ================= */
  async function library() {
    S.view = 'lib';
    S.books = (await K.db.all('books')).sort((a, b) => (b.seen || b.at) - (a.seen || a.at));
    const week = 7 * 864e5, due = S.bk.changed > S.bk.last && Date.now() - (S.bk.last || S.bk.first) > week;
    const row = (b) => {
      const has = !!b.file;
      const tags = [b.n ? '<span class="tag">' + arN(b.n, ['تأشيرة واحدة', 'تأشيرتان', 'تأشيرات', 'تأشيرة']) + '</span>' : '', b.scan ? '<span class="tag a">كتاب مصوّر: القص فقط</span>' : '', !has ? '<span class="tag a">الملخص فقط، والكتاب ممسوح</span>' : '', b.savedAt ? '<span class="tag k">حُفظ PDF ' + K.date(b.savedAt) + '</span>' : ''].filter(Boolean).join(' ');
      return '<article class="bk"><div class="cv"' + (b.thumb ? ' style="background-image:url(' + b.thumb + ')"' : '') + '></div><div class="g"><h3>' + esc(b.name) + '</h3>' +
        '<div class="note">' + arN(b.pages, ['صفحة واحدة', 'صفحتان', 'صفحات', 'صفحة']) + (b.range ? ' (' + b.range[0] + '–' + b.range[1] + ' من الكتاب)' : '') + (b.last ? ' · آخر صفحة ' + b.last : '') + (has ? ' · <bdi>' + mb(b.stored) + '</bdi>' : '') + '</div>' +
        (tags ? '<div class="row" style="margin-top:6px;gap:6px">' + tags + '</div>' : '') +
        '<div class="row"><button class="b p sm" data-a="open" data-id="' + b.id + '">' + (has ? 'فتح' : 'فتح الملخص') + '</button>' + (has ? '' : '<button class="b sm" data-a="again" data-id="' + b.id + '">استيراد الكتاب من جديد</button>') +
        '<button class="b sm" data-a="ren" data-id="' + b.id + '">تغيير الاسم</button><button class="b d sm" data-a="del" data-id="' + b.id + '">حذف</button></div></div></article>';
    };
    app.innerHTML = top(EXIT, 'تلخيص الكتب', '<button class="tb o" data-a="backup">نسخة احتياطية</button><button class="tb o" data-a="set" aria-label="إعدادات القسم">' + ic('gear') + '</button>') +
      '<div class="lib"><div class="hd"><h2>كتبي وملخصاتي</h2><button class="b p" data-a="import">استيراد كتاب PDF</button></div>' +
      (due ? '<div class="ban"><div><b>مرّ أسبوع على آخر نسخة احتياطية.</b><br><span class="note">احفظ ملفًا واحدًا فيه كل ملخصاتك وصور الجداول.</span></div><button class="b p" data-a="backup">حفظ نسخة الآن</button></div>' : '') +
      (S.books.length ? S.books.map(row).join('') : '<div class="empty"><b>لا توجد كتب بعد</b>استورد كتابًا أو فصلًا بصيغة PDF، ثم أشّر النص بالألوان. كل لون يذهب إلى مكانه في الملخص.<div style="margin-top:16px"><button class="b p" data-a="import">استيراد كتاب PDF</button></div></div>') +
      '<p class="note" style="margin-top:18px">الكتب والملخصات محفوظة على هذا الجهاز فقط، ولا تُرفع إلى GitHub.</p></div>';
  }
  const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  async function importPdf(file, old) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('اختر ملف PDF'); return; }
    let b = busy('قراءة الملف'), doc;
    const used = new Set();
    try { doc = await K.openFile(file, (n) => used.add(n)); } catch (e) {
      b.end(); console.warn(e);
      toast(e && e.name === 'PasswordException' ? 'هذا الملف محمي بكلمة مرور. أزل الحماية منه أولًا.' : e && e.message === 'pdf.js' ? 'تعذّر تحميل قارئ PDF. اتصل بالإنترنت مرة واحدة ثم أعد المحاولة.' : 'تعذّرت قراءة هذا الملف', null, null, 5000);
      return;
    }
    b.end();
    const N = doc.numPages, fp = (doc.fingerprints && doc.fingerprints[0]) || '';
    let range = null, name = file.name.replace(/\.pdf$/i, '').replace(/_+/g, ' ').trim();
    if (old) {
      range = old.range;
      const same = old.fp ? old.fp === fp : true;
      if (N !== old.total || !same) {
        const ok = await ask('هل هذا هو الكتاب نفسه؟', 'هذا الملف لا يطابق كتاب «' + esc(old.name) + '» (' + N + ' صفحة بدل ' + old.total + '). إذا كان كتابًا مختلفًا فستظهر التأشيرات في غير مكانها.', 'استعماله رغم ذلك');
        if (!ok) { doc.destroy(); return; }
        if (range && range[1] > N) range = null;
      }
    } else {
      const big = file.size > 60e6 || N > 300;
      const r = await dlg('<h2>استيراد كتاب</h2><p class="note">' + arN(N, ['صفحة واحدة', 'صفحتان', 'صفحات', 'صفحة']) + ' · ' + '<bdi>' + mb(file.size) + '</bdi></p>' +
        '<label class="note">اسم الكتاب أو الفصل<input class="in" name="name" value="' + esc(name) + '" style="margin-top:5px"></label>' +
        '<div class="seg" style="margin-top:14px"><button data-a="all"' + (big ? '' : ' class="on"') + '>الكتاب كله</button><button data-a="part"' + (big ? ' class="on"' : '') + '>صفحات محددة</button></div>' +
        '<div class="pt row" style="margin-top:12px;' + (big ? '' : 'display:none') + '"><span>من صفحة</span><input class="in" name="a" type="number" inputmode="numeric" min="1" max="' + N + '" value="1" style="width:96px"><span>إلى</span><input class="in" name="z" type="number" inputmode="numeric" min="1" max="' + N + '" value="' + Math.min(N, 50) + '" style="width:96px"></div>' +
        (big ? '<p class="note" style="margin-top:10px">الملف كبير. استيراد الفصل الذي تقرؤه فقط (مثل 120–165) أسرع ويوفّر مساحة. الأرقام هي ترتيب الصفحات في ملف PDF.</p>' : '') +
        '<div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b p" data-a="go">استيراد</button></div>', {
        act: (a, el, ov) => {
          if (a === 'all' || a === 'part') { ov.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === el)); ov.querySelector('.pt').style.display = a === 'part' ? '' : 'none'; return false; }
          if (a === 'go') {
            const part = ov.querySelector('[data-a=part]').classList.contains('on'), x = Math.round(+$('[name=a]', ov).value), z = Math.round(+$('[name=z]', ov).value);
            if (part && !(x >= 1 && z >= x && z <= N)) { toast('اكتب نطاقًا صحيحًا بين 1 و' + N); return false; }
            range = part && !(x === 1 && z === N) ? [x, z] : null;
          }
          return true;
        },
      });
      if (!r) { doc.destroy(); return; }
      name = r.v.name.trim() || name;
    }
    b = busy(old ? 'إعادة استيراد الكتاب' : 'استيراد «' + name + '»');
    const id = old ? old.id : 'b' + uid();
    try {
      const from = range ? range[0] : 1, to = range ? range[1] : N;
      const stored = await K.storeFile(id, file, doc, used, range, (f, t) => b.set(f * 0.8, t));
      // page sizes, whether there is text, and a small cover
      const sizes = [];
      let chars = 0, looked = 0;
      const every = Math.max(1, Math.floor((to - from + 1) / 12));
      for (let p = from; p <= to; p++) {
        const pg = await doc.getPage(p), v = pg.getViewport({ scale: 1 });
        sizes.push([Math.round(v.width * 100) / 100, Math.round(v.height * 100) / 100]);
        if ((p - from) % every === 0) { looked++; const tc = await pg.getTextContent(); chars += Math.min(400, tc.items.reduce((s, i) => s + (i.str || '').trim().length, 0)); }
        if (p % 25 === 0) b.set(0.8 + 0.12 * (p - from) / (to - from + 1), 'تجهيز الصفحات');
        if (p > from) pg.cleanup();
      }
      const p1 = await doc.getPage(from), v1 = p1.getViewport({ scale: 1 }), v = p1.getViewport({ scale: 220 / v1.width });
      const cv = document.createElement('canvas');
      cv.width = v.width; cv.height = v.height;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
      await p1.render({ canvasContext: cx, viewport: v }).promise;
      const uniq = sizes.every((s) => s[0] === sizes[0][0] && s[1] === sizes[0][1]);
      const book = Object.assign(old || { id, name, n: 0, made: Date.now() }, { at: Date.now(), pages: to - from + 1, total: N, range, fp, sizes: uniq ? [sizes[0]] : sizes, scan: chars / looked < 25, thumb: cv.toDataURL('image/jpeg', 0.7), stored, file: { name: file.name, size: file.size } });
      // read it once from the device: every piece the pages need must be there
      b.set(0.94, 'التأكد من النسخة');
      if (range) {
        for (let round = 0; round < 4; round++) {
          const miss = await missing(book);
          if (!miss.length) break;
          for (const n of miss) { await K.addPiece(id, file, n); book.stored += 262144; }
        }
      }
      if (!old) await K.db.set('docs', id, M.blank());
      await K.db.set('books', id, book);
      if (!old) await changed();
      b.end();
      doc.destroy();
      if (book.scan) await dlg('<h2>هذا الكتاب مصوّر</h2><p>صفحاته صور بدون نص، فلا يعمل عليها التأشير النصي. إطار القص «' + esc(penName('img')) + '» متاح لنقل أي جزء كصورة.</p><div class="acts"><button class="b p" data-a="x">حسنًا</button></div>');
      await openBook(id);
    } catch (e) {
      console.error(e);
      b.end();
      if (!old) { await K.dropFile(id).catch(() => {}); await K.db.del('books', id).catch(() => {}); await K.db.del('docs', id).catch(() => {}); }
      toast(e && e.name === 'QuotaExceededError' ? 'لا توجد مساحة كافية على الجهاز لهذا الملف. جرّب استيراد صفحات محددة.' : 'تعذّر الاستيراد: ' + ((e && e.message) || ''), null, null, 6000);
      library();
    }
  }
  async function missing(book) {
    const miss = new Set(), get = K.db.get;
    K.db.get = async (s, k) => { const v = await get(s, k); if (s === 'chunks' && v === undefined) miss.add(+k.split('/')[1]); return v; };
    let d = null;
    try {
      d = await K.openPdf(book);
      for (let p = book.range[0]; p <= book.range[1]; p++) { const pg = await d.getPage(p); await pg.getOperatorList(); pg.cleanup(); if (miss.size) break; }
    } catch (e) { if (!miss.size) throw e; } finally { K.db.get = get; if (d) d.destroy(); }
    return [...miss];
  }
  async function rename(id) {
    const b = S.books.find((x) => x.id === id);
    const r = await dlg('<h2>تغيير الاسم</h2><input class="in" name="n" autofocus value="' + esc(b.name) + '"><p class="note" style="margin-top:8px">يظهر الاسم أيضًا على غلاف ملف PDF.</p><div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b p" data-a="ok">حفظ</button></div>');
    if (!r || !r.v.n.trim()) return;
    b.name = r.v.n.trim();
    await saveBook(b); await changed(); library();
  }
  async function remove(id) {
    const b = S.books.find((x) => x.id === id);
    const r = await dlg('<h2>حذف «' + esc(b.name) + '»</h2><p>اختر ما تريد حذفه:</p><div style="display:grid;gap:10px">' +
      (b.file ? '<button class="b" data-a="book">مسح الكتاب والإبقاء على الملخص</button>' : '') + '<button class="b d" data-a="all">حذف الكتاب والملخص معًا</button><button class="b" data-a="x">إلغاء</button></div>');
    if (!r) return;
    if (r.a === 'book') { wipeBook(id); return; }
    if (!(await ask('حذف الكتاب والملخص معًا؟', 'يُحذف الكتاب وملخصه (' + arN(b.n || 0, ['تأشيرة واحدة', 'تأشيرتان', 'تأشيرات', 'تأشيرة']) + ') وصور جداوله من هذا الجهاز. لا يمكن التراجع عن ذلك.', 'حذف نهائي', { danger: true }))) return;
    await destroyBook(id);
    await library();
    toast('حُذف الكتاب والملخص');
  }
  async function destroyBook(id) {
    await K.dropFile(id);
    await K.db.delPre('imgs', id + '/');
    await tx(['books', 'docs'], 'readwrite', (t) => { t.objectStore('books').delete(id); t.objectStore('docs').delete(id); });
    await changed();
  }
  // the book goes, the summary stays (2.13)
  async function wipeBook(id) {
    const b = S.book && S.book.id === id ? S.book : S.books.find((x) => x.id === id) || (await K.db.get('books', id));
    const doc = S.book && S.book.id === id ? S.doc : await K.db.get('docs', id);
    const need = M.build(doc).needs.n, fresh = b.savedAt && b.savedRev === doc.rev;
    const ok = await dlg('<h2>مسح الكتاب الأصلي؟</h2><p>يبقى الملخص كاملًا مع صور الجداول، وتستطيع تعديله وإعادة إنشاء PDF. إضافة تأشير جديد تحتاج استيراد الكتاب مرة أخرى.</p>' +
      (need ? '<p class="ban"><span>⚠ في «بحاجة إلى مكان» ' + arN(need, ['عنصر واحد', 'عنصران', 'عناصر', 'عنصرًا']) + ' لم تضعها تحت عنوان، ولا تظهر في ملف PDF.</span></p>' : '') +
      (!fresh ? '<p class="ban"><span>⚠ ' + (b.savedAt ? 'عدّلت الملخص بعد آخر ملف PDF حفظته.' : 'لم تحفظ ملف PDF لهذا الملخص بعد.') + '</span></p>' : '') +
      '<p class="note">يُمسح الكتاب من داخل التطبيق فقط. النسخة الموجودة في «الملفات» تمسحها أنت من هناك.</p><div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b dd" data-a="ok">مسح الكتاب</button></div>');
    if (!ok) return;
    await K.dropFile(id);
    b.file = null; b.stored = 0;
    await saveBook(b); await chain;
    const cur = S.view;
    if (cur === 'lib') { await library(); } else { closeDoc(); if (cur === 'read') reader(); else pdfActs(); }
    toast('مُسح الكتاب، والملخص باقٍ. لا تنسَ النسخة الموجودة في «الملفات».', null, null, 5000);
  }

  /* ================= reader ================= */
  async function openBook(id) {
    const b = await K.db.get('books', id), d = await K.db.get('docs', id);
    if (!b) return;
    leaveBook();
    S.book = b; S.doc = d || M.blank(); S.undo = []; S.redo = []; S.tool = 'hand'; S.side = b.file ? 'b' : 'm'; S.lay = new Map();
    T.vocab = new Set();
    b.seen = Date.now(); saveBook(b);
    await reader();
    cleanImgs(b.id);
  }
  function closeDoc() { if (S.vw) { S.vw.destroy(); S.vw = null; } if (S.pdf) { S.pdf.destroy(); S.pdf = null; } }
  function leaveBook() {
    if (!S.book) return;
    dropCrop(true); closePop(); closeDoc(); closeOut();
    for (const u of S.urls.values()) URL.revokeObjectURL(u);
    S.urls.clear();
    S.book = null; S.doc = null; S.lay = null;
  }
  async function reader() {
    closeOut();
    S.view = 'read';
    const b = S.book, has = !!b.file;
    app.innerHTML = top(EXIT + '<button class="tb o" data-a="lib">المكتبة</button>', b.name,
      (has ? '<button class="tb o sw" data-a="side"></button>' : '') + '<button class="tb o" data-a="undo" aria-label="تراجع">' + ic('undo') + '<span class="lg">تراجع</span></button><button class="tb o" data-a="redo" aria-label="إعادة">' + ic('redo') + '</button><button class="tb w" data-a="pdf"><span class="lg">إنشاء </span>PDF</button>', 'r rr') +
      '<div class="rd v' + S.side + (has ? '' : ' wide') + '"><section class="sum" aria-label="الملخص"></section>' +
      (has ? '<section class="bookp" aria-label="الكتاب"><div class="scr"></div><div class="pgs"><button class="mv" data-a="up" aria-label="إلى الأعلى">▲</button><button class="pno" data-a="goto" aria-label="الانتقال إلى صفحة"></button><button class="mv" data-a="down" aria-label="إلى الأسفل">▼</button></div><div class="zm"><button data-a="zout" aria-label="تصغير">−</button><button data-a="zin" aria-label="تكبير">+</button></div><div class="pens" role="toolbar" aria-label="الأقلام"></div><div class="load">جارٍ فتح الكتاب…</div></section>' : '') + '</div>';
    sides(); bars(); drawSum();
    bindSum();
    if (!has) return;
    try {
      if (!S.pdf) S.pdf = await K.openPdf(b);
    } catch (e) { console.error(e); $('.bookp .load').textContent = e && e.message === 'pdf.js' ? 'تعذّر تحميل قارئ PDF. اتصل بالإنترنت مرة واحدة ثم أعد المحاولة.' : 'تعذّر فتح ملف الكتاب.'; return; }
    if (S.view !== 'read' || S.book !== b) return;
    const box = $('.scr');
    const from = b.range ? b.range[0] : 1;
    const sizes = b.sizes.length === b.pages ? b.sizes : Array.from({ length: b.pages }, () => b.sizes[0]);
    if (S.vw) S.vw.destroy();
    S.vw = new Viewer(box, S.pdf, sizes, from, { foot: 150, head: 62, onPage: (p) => { pageLayer(p); const d = S.pdf; d.getPage(p.n).then((q) => { if (S.pdf === d) learnPage(p.n, q); }).catch(() => {}); }, onScroll: onScrollBook, onDrawn: (p, page) => learnPage(p.n, page) });
    $('.bookp .load').remove();
    if (b.last) S.vw.go(b.last);
    bindBook(box); lockPage();
    onScrollBook();
  }
  function sides() {
    const r = $('.rd');
    if (!r) return;
    r.classList.toggle('vb', S.side === 'b'); r.classList.toggle('vm', S.side === 'm');
    const sw = $('.top .sw');
    if (sw) sw.textContent = S.side === 'b' ? 'الملخص' : 'الكتاب';
    if (S.side === 'b' && S.vw) S.vw.paint();
  }
  function bars() {
    if (S.view !== 'read') return;
    const u = $('[data-a=undo]'), r = $('[data-a=redo]');
    if (u) { u.disabled = !S.undo.length; r.disabled = !S.redo.length; }
    const p = $('.pens');
    if (!p) return;
    const t = (k, n, icon) => '<button class="tool' + (S.tool === k ? ' on' : '') + '" data-a="tool" data-v="' + k + '" aria-pressed="' + (S.tool === k) + '">' + ic(icon) + n + '</button>';
    const h = t('hand', 'تمرير', 'hand') + '<div class="sep"></div>' + PENS.map(([k]) => '<button class="pen' + (S.tool === k ? ' on' : '') + '" data-a="tool" data-v="' + k + '" aria-pressed="' + (S.tool === k) + '" aria-label="قلم ' + esc(penName(k)) + '">' + penSvg(k) + '<span class="n">' + esc(penName(k)) + '</span></button>').join('') + '<div class="sep"></div>' + t('erase', 'ممحاة', 'erase');
    if (p.innerHTML !== h) {
      if (p.children.length === 0) p.innerHTML = h;
      else { [...p.querySelectorAll('[data-v]')].forEach((e) => { e.classList.toggle('on', e.dataset.v === S.tool); e.setAttribute('aria-pressed', e.dataset.v === S.tool); }); }
    }
  }
  function setTool(k) {
    closePop(); dropCrop();
    S.tool = k; // a second tap keeps the pen: only «تمرير» lets the page move again
    if (S.book.scan && ['h1', 'h2', 'note', 'dose'].includes(S.tool)) { S.tool = 'img'; toast('هذا الكتاب مصوّر بدون نص. استعمل إطار القص لنقل الجزء كصورة.', null, null, 4500); }
    lockPage(); bars();
    if (k !== 'hand' && !S.told) { S.told = true; toast('الصفحة ثابتة ما دام القلم مختارًا. للتنقل: ▲ ▼ في الأعلى، أو إصبعان معًا، أو زر «تمرير».', null, null, 5500); }
  }
  function lockPage() {
    const p = $('.bookp');
    if (S.vw) { S.vw.lock = S.tool !== 'hand'; S.vw.touch(); }
    if (p) p.classList.toggle('lock', S.tool !== 'hand');
  }
  function pageStep(d) { const b = S.vw.box; b.scrollTo({ top: b.scrollTop + d * b.clientHeight * 0.7, behavior: 'smooth' }); }
  let lastT = null;
  function onScrollBook() {
    if (!S.vw || S.view !== 'read') return;
    const n = S.vw.cur(), b = S.book, e = $('.pno');
    if (e) e.textContent = n + ' / ' + (b.range ? b.range[1] : b.pages);
    if (b.last !== n) { b.last = n; clearTimeout(lastT); lastT = setTimeout(() => { if (S.book === b) saveBook(b); }, 700); }
    if (S.pop) closePop();
  }
  async function gotoPage() {
    const b = S.book, a = b.range ? b.range[0] : 1, z = b.range ? b.range[1] : b.pages;
    const r = await dlg('<h2>الانتقال إلى صفحة</h2><input class="in" name="n" type="number" inputmode="numeric" min="' + a + '" max="' + z + '" autofocus placeholder="' + a + ' – ' + z + '"><div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b p" data-a="ok">انتقال</button></div>');
    const n = r && Math.round(+r.v.n);
    if (n) S.vw.go(clamp(n, a, z));
  }

  /* ---------- the text of a page, ready before the finger arrives ---------- */
  async function learnPage(n, page) {
    if (!S.lay || S.lay.has(n)) return;
    S.lay.set(n, null);
    try {
      const P = await T.page(page, lib);
      if (!S.lay) return;
      S.lay.set(n, P); T.learn(P);
    } catch (e) { console.warn('text', n, e); if (S.lay) S.lay.delete(n); }
  }

  /* ---------- colored marks over the page ---------- */
  function pageLayer(p) {
    for (const c of ['mk', 'lv']) {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      s.setAttribute('viewBox', '0 0 ' + p.w + ' ' + p.h); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('class', c);
      p.el.appendChild(s);
    }
    marksOf(p);
    if (S.crop && S.crop.p === p.n) drawFrame();
  }
  const rectSvg = (r, c, o) => '<rect x="' + (r[0] - 1) + '" y="' + r[1] + '" width="' + (r[2] - r[0] + 2) + '" height="' + (r[3] - r[1]) + '" rx="1" fill="' + c + '" fill-opacity="' + (o || 0.45) + '"/>';
  function marksOf(p) {
    const s = p.el.querySelector('svg.mk');
    if (!s || !S.doc) return;
    let h = '';
    for (const it of Object.values(S.doc.items)) for (const m of it.marks || []) if (m.p === p.n) {
      if (it.k === 'img') { const r = m.r[0]; h += '<rect x="' + r[0] + '" y="' + r[1] + '" width="' + (r[2] - r[0]) + '" height="' + (r[3] - r[1]) + '" fill="' + penColor('img') + '" fill-opacity=".07" stroke="' + penColor('img') + '" stroke-width="1.6"/>'; } else h += m.r.map((r) => rectSvg(r, penColor(it.k))).join('');
    }
    s.innerHTML = h;
  }
  function drawMarks() { if (S.vw) for (const i of S.vw.live.keys()) marksOf(S.vw.pg[i]); }
  function markAt(n, x, y, slack = 3) {
    let hit = null;
    for (const it of Object.values(S.doc.items)) for (const m of it.marks || []) if (m.p === n) for (const r of m.r) {
      const inR = x >= r[0] - slack && x <= r[2] + slack && y >= r[1] - slack && y <= r[3] + slack;
      if (inR && (it.k !== 'img' || !hit)) hit = it;
    }
    return hit;
  }

  /* ---------- finger, pencil, mouse ---------- */
  function bindBook(box) {
    /* With a pen chosen the page is locked: one finger (or the Pencil) only marks, wherever it starts, and nothing zooms.
       To move: ▲ ▼, two fingers together, or «تمرير». A palm resting beside the Pencil is ignored. */
    let g = null, t0 = null;
    const live = (p, html) => { const s = p.el.querySelector('svg.lv'); if (s) s.innerHTML = html; };
    const pt = (p, cx, cy) => { const r = box.getBoundingClientRect(); return [(box.scrollLeft + cx - r.left - p.x) / S.vw.s, (box.scrollTop + cy - r.top - p.y) / S.vw.s]; };
    const start = (cx, cy) => {
      const h = S.vw.hit(cx, cy), tool = S.tool;
      if (tool === 'hand') return null;
      if (tool === 'erase') { const it = h.in && markAt(h.p.n, h.x, h.y, 6 / S.vw.s); return { k: 'erase', ids: new Set(it ? [it.id] : []) }; }
      if (tool === 'img') return S.crop ? { k: 'pan' } : { k: 'crop', p: h.p, x: clamp(h.x, 0, h.p.w), y: clamp(h.y, 0, h.p.h) };
      const q = { k: 'mark', p: h.p, w: null, tr: [[cx, cy]] };
      seek(q);
      return q;
    };
    // the first word under the finger; it may come a little later (a start in the margin, or a page whose text is still being read)
    const seek = (q) => {
      const P = S.lay && S.lay.get(q.p.n);
      if (!P || !P.words.length) return;
      for (const c of q.tr) { const [x, y] = pt(q.p, c[0], c[1]), w = T.wordAt(P, x, y, Math.max(8, 14 / S.vw.s)); if (w) { q.P = P; q.w = w; q.a = q.b = w.i; q.line = w.l; return; } }
    };
    const move = (g, cx, cy) => {
      if (g.k === 'erase') { const h = S.vw.hit(cx, cy), it = h.in && markAt(h.p.n, h.x, h.y, 2); if (it) g.ids.add(it.id); return; }
      const [x, y] = pt(g.p, cx, cy);
      if (g.k === 'crop') { g.r = [clamp(Math.min(g.x, x), 0, g.p.w), clamp(Math.min(g.y, y), 0, g.p.h), clamp(Math.max(g.x, x), 0, g.p.w), clamp(Math.max(g.y, y), 0, g.p.h)]; const c = penColor('img'); live(g.p, '<rect x="' + g.r[0] + '" y="' + g.r[1] + '" width="' + (g.r[2] - g.r[0]) + '" height="' + (g.r[3] - g.r[1]) + '" fill="' + c + '" fill-opacity=".08" stroke="' + c + '" stroke-width="' + 3 / S.vw.s + '"/>'); return; }
      if (!g.w) { if (g.tr.length < 400) g.tr.push([cx, cy]); seek(g); if (!g.w) return; }
      const t = T.track(g.P, g.w, g.line, x, y, 8 / S.vw.s);
      g.line = t.line;
      g.a = Math.min(g.w.i, t.word.i); g.b = Math.max(g.w.i, t.word.i);
      live(g.p, T.rects(g.P, g.a, g.b).map((q) => rectSvg(q, penColor(S.tool), 0.5)).join(''));
    };
    const end = async (g) => {
      if (g.p) live(g.p, '');
      if (g.k === 'erase') { const ids = [...g.ids].filter((i) => S.doc.items[i]); if (ids.length) act((d) => ids.forEach((i) => M.remove(d, i))); return; }
      if (g.k === 'crop') { if (g.r && g.r[2] - g.r[0] > 12 && g.r[3] - g.r[1] > 12) newCrop(g.p.n, g.r); return; }
      const tool = S.tool, b = S.book;
      if (!g.w && !(S.lay.get(g.p.n))) { // the finger was faster than the page: finish it when the text is ready
        for (let i = 0; i < 60 && S.book === b && !S.lay.get(g.p.n); i++) { if (i === 3) toast('جارٍ تجهيز نص الصفحة…'); await new Promise((r) => setTimeout(r, 100)); }
        if (S.book !== b || S.view !== 'read') return;
        seek(g);
        if (g.w) for (const c of g.tr) { const [x, y] = pt(g.p, c[0], c[1]), t = T.track(g.P, g.w, g.line, x, y, 8 / S.vw.s); g.line = t.line; g.a = Math.min(g.w.i, t.word.i); g.b = Math.max(g.w.i, t.word.i); }
      }
      if (g.w) addMark(g.p.n, g.P, g.a, g.b, tool);
    };
    const tap = (cx, cy) => { const h = S.vw.hit(cx, cy), it = h.in && markAt(h.p.n, h.x, h.y, 4 / S.vw.s); if (it) popMark(it, cx, cy); else closePop(); };

    /* ---- «تمرير»: the page scrolls as usual, two fingers zoom ---- */
    const handStart = (e) => {
      if (e.touches.length === 2) { t0 = null; e.preventDefault(); S.vw.pinchStart(e.touches); return; }
      if (e.touches.length === 1) t0 = { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now(), moved: false };
    };
    const handMove = (e) => {
      if (e.touches.length >= 2) { if (e.cancelable) e.preventDefault(); S.vw.pinchMove(e.touches); return; }
      const t = e.touches[0];
      if (t0 && Math.hypot(t.clientX - t0.x, t.clientY - t0.y) > 7) t0.moved = true;
    };
    const handEnd = (e) => {
      if (S.vw.pn && e.touches.length < 2) { S.vw.pinchEnd(); t0 = null; return; }
      if (e.touches.length) return;
      if (t0 && !t0.moved && e.type === 'touchend' && Date.now() - t0.at < 600) { e.preventDefault(); tap(t0.x, t0.y); }
      t0 = null;
    };

    /* ---- a pen is chosen ---- */
    let cur = null; // the one touch that counts: {id, sty, x0, y0, at, moved}
    let two = null, penAt = 0, glide = 0;
    const stopGlide = () => { cancelAnimationFrame(glide); glide = 0; };
    const slide = (v) => { stopGlide(); const f = () => { if (Math.abs(v) < 0.4 || !S.vw) return; box.scrollTop -= v; v *= 0.95; glide = requestAnimationFrame(f); }; glide = requestAnimationFrame(f); };
    const drop = () => { if (g && g.p) live(g.p, ''); g = null; cur = null; };
    const byId = (l, id) => { for (const t of l) if (t.identifier === id) return t; return null; };
    const penStart = (e) => {
      e.preventDefault(); // nothing of this touch scrolls or zooms the page
      stopGlide();
      for (const t of e.changedTouches) {
        const sty = t.touchType === 'stylus';
        if (sty) penAt = Date.now();
        if (cur) {
          if (sty && !cur.sty) { drop(); two = null; } // the palm came first, then the Pencil: the Pencil wins
          else if (!cur.sty && !cur.moved && !two && Date.now() - cur.at < 220) { two = { a: cur.id, b: t.identifier, y: (byId(e.touches, cur.id).clientY + t.clientY) / 2, on: false, v: 0 }; drop(); continue; }
          else continue;
        }
        if (two && !sty) continue;
        if (!sty && Date.now() - penAt < 3000) continue; // a palm just before or after the Pencil
        two = null;
        cur = { id: t.identifier, sty, x0: t.clientX, y0: t.clientY, y: t.clientY, at: Date.now(), moved: false, v: 0 };
        g = S.set.pencil && !sty ? { k: 'pan' } : start(t.clientX, t.clientY);
      }
    };
    const penMove = (e) => {
      if (e.cancelable) e.preventDefault();
      if (two) {
        const a = byId(e.touches, two.a), b = byId(e.touches, two.b);
        if (!a || !b) return;
        const y = (a.clientY + b.clientY) / 2;
        if (!two.on) { if (Math.abs(y - two.y) < 14) return; two.on = true; two.y = y; return; }
        two.v = y - two.y; box.scrollTop -= two.v; two.y = y;
        return;
      }
      const t = cur && byId(e.touches, cur.id);
      if (!t) return;
      if (cur.sty) penAt = Date.now();
      if (!cur.moved && Math.hypot(t.clientX - cur.x0, t.clientY - cur.y0) > (cur.sty ? 4 : 7)) cur.moved = true;
      if (!cur.moved || !g) return;
      if (g.k === 'pan') { cur.v = t.clientY - cur.y; box.scrollTop -= cur.v; cur.y = t.clientY; return; }
      move(g, t.clientX, t.clientY);
    };
    const penEnd = (e) => {
      if (e.cancelable) e.preventDefault();
      if (two) { if (byId(e.changedTouches, two.a) || byId(e.changedTouches, two.b)) { if (two.on) slide(two.v); two = null; } return; }
      const t = cur && byId(e.changedTouches, cur.id);
      if (!t) return;
      if (cur.sty) penAt = Date.now();
      const c = cur, q = g;
      cur = null; g = null;
      if (!q) return;
      if (e.type === 'touchcancel') { if (q.p) live(q.p, ''); return; }
      if (q.k === 'pan') { if (c.moved) slide(c.v); else tap(c.x0, c.y0); return; }
      if (!c.moved && q.k !== 'erase') { if (q.p) live(q.p, ''); tap(c.x0, c.y0); return; }
      end(q);
    };
    const on = (n, hand, pen) => box.addEventListener(n, (e) => {
      if (e.target.closest && e.target.closest('.frm i')) return;
      S.touchAt = Date.now();
      (S.tool === 'hand' ? hand : pen)(e);
    }, { passive: false });
    on('touchstart', handStart, penStart); on('touchmove', handMove, penMove); on('touchend', handEnd, penEnd); on('touchcancel', handEnd, penEnd);
    // mouse / trackpad
    box.addEventListener('mousedown', (e) => {
      if (e.button || Date.now() - (S.touchAt || 0) < 700 || e.target.closest('.frm')) return;
      t0 = { x: e.clientX, y: e.clientY, moved: false };
      g = start(e.clientX, e.clientY);
      if (g && g.k === 'pan') g = null;
      if (g) e.preventDefault();
      const mv = (q) => { if (Math.hypot(q.clientX - t0.x, q.clientY - t0.y) > 4) t0.moved = true; if (g && t0.moved) move(g, q.clientX, q.clientY); };
      const up = (q) => { window.removeEventListener('mousemove', mv, true); window.removeEventListener('mouseup', up, true); if (t0.moved ? g : false) end(g); else if (g && g.k === 'erase') end(g); else if (!t0.moved) { if (g && g.p) live(g.p, ''); tap(q.clientX, q.clientY); } g = null; };
      window.addEventListener('mousemove', mv, true); window.addEventListener('mouseup', up, true);
    });
    box.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); S.vw.zoomTo(S.vw.z * Math.exp(-e.deltaY / 200), e.clientX, e.clientY); }, { passive: false });
  }

  /* ---------- a new mark ---------- */
  const lineEnd = (P, i) => P.lines[P.words[i].l].b === i;
  const newItem = (o) => Object.assign({ id: 'i' + uid(), at: Date.now(), marks: [], t: '' }, o);
  async function addMark(n, P, a, b, k) {
    const text = T.range(P, a, b);
    if (!text) return;
    if (T.garbled(text)) {
      const r = await dlg('<h2>النص هنا غير سليم داخل الملف</h2><p>الخط في هذا الموضع مخزّن بترميز تالف، فيخرج النص هكذا:</p><p class="en" style="background:#F4F6FA;padding:10px;border-radius:8px;overflow-wrap:anywhere">' + esc(text.slice(0, 160)) + '</p><p>الأفضل نقله كصورة حتى لا يدخل الملخص نص خاطئ.</p><div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b" data-a="as">نقل النص كما هو</button><button class="b v" data-a="crop">قصّه كصورة</button></div>');
      if (!r) return;
      if (r.a === 'crop') { const q = T.rects(P, a, b); S.tool = 'img'; bars(); newCrop(n, [Math.min(...q.map((x) => x[0])) - 4, q[0][1] - 4, Math.max(...q.map((x) => x[2])) + 4, q[q.length - 1][3] + 4]); return; }
    }
    let id = null;
    act((d) => {
      const on = Object.values(d.items).filter((x) => x.k !== 'img' && x.k !== 'memo' && x.marks.length).map((x) => ({ x, m: x.marks.find((m) => m.p === n && m.v === LAY && m.a <= b + 1 && m.b >= a - 1) })).filter((q) => q.m && P.words[q.m.a] && P.words[q.m.a].r === P.words[a].r);
      const over = on.filter((q) => q.m.a <= b && q.m.b >= a);
      const same = over.filter((q) => q.x.k === k);
      const exact = over.find((q) => q.x.k !== k && q.m.a >= a && q.m.b <= b && q.x.marks.length === 1);
      // over an old mark of another color that it covers: the color changes
      if (exact && !same.length && over.length === 1) { M.setKind(d, exact.x.id, k); id = exact.x.id; ext(exact, a, b); return; }
      let q = same[0];
      if (!q) {
        // the next line of the same sentence, marked line by line
        const wrap = (i) => { const l = P.lines[P.words[i].l], r = P.regs[l.r], nx = P.lines[l.i + 1]; if (!nx || nx.r !== l.r || nx.y - l.y > 1.9 * l.sz) return false; return k === 'h1' || k === 'h2' ? Math.abs(nx.sz - l.sz) < 0.4 : l.x1 > r.x1 - 0.14 * (r.x1 - r.x0) && !/^[•●▪■–-]$|^\d+[.)]$/.test(P.words[nx.a].t); };
        const open = (t) => !/[.!?;:؟]["”’)\]]*$/.test(t);
        q = on.find((c) => c.x.k === k && ((c.m.b === a - 1 && lineEnd(P, c.m.b) && wrap(c.m.b) && open(T.range(P, c.m.a, c.m.b))) || (c.m.a === b + 1 && lineEnd(P, b) && wrap(b) && open(text))));
      }
      if (q) { id = q.x.id; ext(q, a, b); for (const o of same) if (o !== q && o.x.marks.length === 1) { ext(q, o.m.a, o.m.b); M.remove(d, o.x.id); } return; }
      const it = newItem({ k, pos: [n, a], marks: [{ p: n, a, b, v: LAY, r: T.rects(P, a, b) }], t: text });
      d.items[it.id] = it; id = it.id;
    }, { show: () => id });
    function ext(q, x, y) {
      const m = q.m, it = q.x, i = it.marks.indexOf(m);
      m.a = Math.min(m.a, x); m.b = Math.max(m.b, y); m.r = T.rects(P, m.a, m.b);
      if (i === 0) it.pos = [n, m.a];
      if (it.marks.length === 1) it.t = T.range(P, m.a, m.b);
      else it.t = it.marks.map((z) => (z === m ? T.range(P, m.a, m.b) : z.t || '')).reduce(T.join, '') || it.t;
      if (it.e != null) toast('اتسع التأشير. نص هذا العنصر معدّل يدويًا فبقي كما كتبته.');
    }
    if (k === 'h1') askSame(id);
  }
  async function askSame(id) {
    const it = S.doc.items[id];
    if (!it || it.k !== 'h1' || it.into || it.solo) return;
    const o = M.sameMain(S.doc, it);
    if (!o) return;
    const r = await dlg('<h2>العنوان موجود مسبقًا</h2><p>في الملخص عنوان رئيسي بالنص نفسه: <b><bdi>' + esc(M.text(o)) + '</bdi></b>. هل تجمعهما تحت عنوان واحد؟</p><div class="acts"><button class="b" data-a="no">إبقاؤهما منفصلين</button><button class="b p" data-a="yes">دمجهما</button></div>');
    if (!S.doc || !S.doc.items[id]) return;
    if (r && r.a === 'yes') act((d) => { const [a, b] = [d.items[o.id], d.items[id]].sort(M.cmp); b.into = a.id; });
    else if (r) act((d) => { d.items[id].solo = true; });
  }
  function recolor(id, k) { if (S.doc.items[id].k === k) return; act((d) => { M.setKind(d, id, k); delete d.items[id].solo; }, { show: () => id }); if (k === 'h1') askSame(id); }
  function joinNext(id) {
    const it = S.doc.items[id];
    const nx = Object.values(S.doc.items).filter((x) => x.k !== 'memo' && x.k !== 'img' && M.cmp(x, it) > 0).sort(M.cmp)[0];
    if (!nx || M.isHead(nx) !== M.isHead(it) || (M.isHead(it) && nx.k !== it.k)) { toast('لا يوجد بعده تأشير من النوع نفسه لدمجه'); return; }
    act((d) => M.join(d, id, nx.id), { show: () => id });
    toast('دُمج مع: ' + M.text(nx).slice(0, 40) + (M.text(nx).length > 40 ? '…' : ''));
  }

  /* ---------- tap on a mark ---------- */
  function closePop() { if (S.pop) { S.pop.el.remove(); S.pop = null; } }
  function popMark(it, cx, cy) {
    closePop();
    const el = document.createElement('div');
    el.className = 'pop';
    el.innerHTML = it.k === 'img'
      ? '<button data-a="pedit">تعديل العنوان</button><button class="d" data-a="pdel">حذف من الملخص</button>'
      : '<div class="cs">' + PENS.slice(0, 4).map(([k]) => '<button data-a="recolor" data-v="' + k + '" class="' + (k === it.k ? 'on' : '') + '" aria-label="' + esc(penName(k)) + '"><i style="background:' + penColor(k) + '"></i></button>').join('') + '</div><button data-a="pedit">تعديل النص</button><button data-a="pjoin">دمج مع التالي</button><button class="d" data-a="pdel">حذف</button>';
    const bp = $('.bookp'), r = bp.getBoundingClientRect();
    bp.appendChild(el);
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = clamp(cx - r.left - w / 2, 8, r.width - w - 8) + 'px';
    el.style.top = (cy - r.top + h + 24 < r.height - 80 ? cy - r.top + 18 : Math.max(8, cy - r.top - h - 18)) + 'px';
    S.pop = { el, id: it.id };
  }

  /* ================= a frame around a table or a picture ================= */
  function dropCrop(quiet) {
    if (!S.crop) return;
    const c = S.crop;
    S.crop = null;
    if (c.url) URL.revokeObjectURL(c.url);
    if (c.el) c.el.remove();
    const k = root && $('.cropc');
    if (k) k.remove();
    if (!quiet) drawSum();
  }
  function newCrop(p, r) {
    dropCrop(true);
    const P = S.lay.get(p), pg = S.vw.pg[p - S.vw.from];
    r = [clamp(r[0], 0, pg.w), clamp(r[1], 0, pg.h), clamp(r[2], 0, pg.w), clamp(r[3], 0, pg.h)];
    S.crop = { p, r, title: P ? T.caption(P, ...r) : '', cont: false };
    // the picture just before it in the book: a table that goes on over the page
    const pos = [p, P ? T.seqAt(P, ...r) : r[1]];
    const prev = Object.values(S.doc.items).filter((x) => x.k === 'img' && M.cmp(x, { pos, at: Infinity }) < 0).sort(M.cmp).pop();
    if (prev && p - Math.max(...prev.marks.map((m) => m.p)) <= 1) { S.crop.prev = prev.id; const tl = S.crop.title; S.crop.cont = p !== prev.marks[prev.marks.length - 1].p && /continued|تكملة|\(cont/i.test(tl); }
    drawFrame(); cropCard(); cropShot();
  }
  function drawFrame() {
    const c = S.crop, pg = S.vw.pg[c.p - S.vw.from];
    if (!c.el) {
      c.el = document.createElement('div');
      c.el.className = 'frm';
      c.el.innerHTML = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => '<i data-x="' + x + '" data-y="' + y + '" style="left:' + x * 100 + '%;top:' + y * 100 + '%"></i>').join('');
      c.el.addEventListener('pointerdown', (e) => {
        const h = e.target.closest('i');
        if (!h) return;
        e.preventDefault(); e.stopPropagation();
        h.setPointerCapture(e.pointerId);
        const mv = (q) => {
          const t = S.vw.box.getBoundingClientRect(), pp = S.vw.pg[c.p - S.vw.from];
          const x = clamp((S.vw.box.scrollLeft + q.clientX - t.left - pp.x) / S.vw.s, 0, pp.w), y = clamp((S.vw.box.scrollTop + q.clientY - t.top - pp.y) / S.vw.s, 0, pp.h);
          if (h.dataset.x === '0') c.r[0] = Math.min(x, c.r[2] - 12); else c.r[2] = Math.max(x, c.r[0] + 12);
          if (h.dataset.y === '0') c.r[1] = Math.min(y, c.r[3] - 12); else c.r[3] = Math.max(y, c.r[1] + 12);
          drawFrame();
        };
        const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); cropShot(); };
        h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      });
      c.el.addEventListener('touchstart', (e) => { if (e.target.closest('i')) { e.preventDefault(); e.stopPropagation(); } }, { passive: false });
    }
    if (c.el.parentNode !== pg.el) pg.el.appendChild(c.el);
    const st = c.el.style;
    st.left = c.r[0] / pg.w * 100 + '%'; st.top = c.r[1] / pg.h * 100 + '%'; st.width = (c.r[2] - c.r[0]) / pg.w * 100 + '%'; st.height = (c.r[3] - c.r[1]) / pg.h * 100 + '%';
  }
  function cropCard() {
    const c = S.crop;
    let el = $('.cropc');
    if (!el) {
      el = document.createElement('div'); el.className = 'cropc';
      $('.bookp').appendChild(el);
      el.addEventListener('input', (e) => { c.title = e.target.value; });
      // away from the frame
      const pg = S.vw.pg[c.p - S.vw.from], mid = pg.y + (c.r[1] + c.r[3]) / 2 * S.vw.s - S.vw.box.scrollTop;
      el.classList.toggle('up', mid > S.vw.box.clientHeight * 0.55);
    }
    const prev = c.prev && S.doc.items[c.prev];
    el.innerHTML = (c.cont ? '<p style="margin:0 0 10px">يُضاف تحت الجدول السابق: <b><bdi>' + esc(M.text(prev) || 'بدون عنوان') + '</bdi></b></p>' : '<label for="ct">عنوان الجدول</label><input id="ct" class="in" value="' + esc(c.title) + '" placeholder="اختياري">') +
      (prev ? '<button class="ck' + (c.cont ? ' on' : '') + '" data-a="ccont" role="checkbox" aria-checked="' + !!c.cont + '"><i>' + (c.cont ? '✓' : '') + '</i><span>تكملة للجدول السابق</span></button>' : '') +
      '<div class="row" style="margin-top:12px"><button class="b v" data-a="cadd">أضف إلى الملخص</button><button class="b" data-a="cno">إلغاء</button></div>';
  }
  // the area drawn again from the book at print quality (300 dpi), not a picture of the screen
  async function shoot(p, r) {
    const page = await S.pdf.getPage(p), w = r[2] - r[0], h = r[3] - r[1];
    const s = Math.min(300 / 72, 3800 / w, 5200 / h, Math.sqrt(14e6 / (w * h)));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * s)); cv.height = Math.max(1, Math.round(h * s));
    const cx = cv.getContext('2d', { alpha: false });
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: cx, viewport: page.getViewport({ scale: s, offsetX: -r[0] * s, offsetY: -r[1] * s }) }).promise;
    const blob = await new Promise((z) => cv.toBlob(z, 'image/jpeg', 0.93));
    const out = { data: await blob.arrayBuffer(), w: cv.width, h: cv.height, pw: Math.round(w * 100) / 100 };
    cv.width = cv.height = 0;
    return out;
  }
  function cropShot() {
    const c = S.crop, run = (c.run = (c.run || 0) + 1);
    c.shot = shoot(c.p, c.r.slice()).then((im) => {
      if (S.crop !== c || c.run !== run) return im;
      if (c.url) URL.revokeObjectURL(c.url);
      c.url = URL.createObjectURL(new Blob([im.data], { type: 'image/jpeg' }));
      drawSum(() => 'pend');
      return im;
    });
    c.shot.catch((e) => { console.warn(e); toast('تعذّر قص هذه المنطقة'); });
  }
  async function addCrop() {
    const c = S.crop;
    if (!c || c.busy) return;
    c.busy = true;
    let im;
    try { im = await c.shot; } catch (e) { c.busy = false; return; }
    const iid = S.book.id + '/' + uid();
    try { await K.db.set('imgs', iid, im); } catch (e) { c.busy = false; toast('تعذّر حفظ الصورة: لا توجد مساحة كافية'); return; }
    if (S.crop !== c) return;
    const P = S.lay.get(c.p), ref = { id: iid, w: im.w, h: im.h, pw: im.pw }, mark = { p: c.p, r: [c.r.map((v) => Math.round(v * 100) / 100)] };
    const title = c.title.trim(), cont = c.cont && c.prev;
    dropCrop(true);
    let id = cont;
    act((d) => {
      if (cont) { d.items[cont].imgs.push(ref); d.items[cont].marks.push(mark); return; }
      const it = newItem({ k: 'img', pos: [c.p, P && P.words.length ? T.seqAt(P, ...c.r) : c.r[1] - 1e5], marks: [mark], t: title, imgs: [ref] });
      d.items[it.id] = it; id = it.id;
    }, { show: () => id });
  }
  // pictures no summary uses any more (undone or deleted): removed when the book is opened next
  async function cleanImgs(bid) {
    const keys = await K.db.keys('imgs', bid + '/'), used = new Set();
    if (!S.book || S.book.id !== bid || S.undo.length) return;
    for (const it of Object.values(S.doc.items)) for (const im of it.imgs || []) used.add(im.id);
    for (const k of keys) if (!used.has(k)) await K.db.del('imgs', k);
  }
  async function imgUrl(id) {
    if (S.urls.has(id)) return S.urls.get(id);
    const im = await K.db.get('imgs', id);
    if (!im) return '';
    const u = URL.createObjectURL(new Blob([im.data], { type: 'image/jpeg' }));
    S.urls.set(id, u);
    return u;
  }

  /* ================= the summary beside the book ================= */
  // inside Arabic text a dose stays «81 mg», not «mg 81»
  const show = (t) => { const h = esc(t); return K.dirOf(t) === 'rtl' ? h.replace(/(?:&lt;|&gt;|[≥≤±~≈])\s*\d[\d.,–-]*(?:\s*[A-Za-zµ%°][A-Za-zµ%°/²³]*)?|\d[\d.,–-]*\s*[A-Za-zµ%°][A-Za-zµ%°/²³]*/g, '<bdi dir="ltr">$&</bdi>') : h; };
  function itemHtml(x) {
    const it = x.it, t = M.text(it), rtl = K.dirOf(t) === 'rtl' ? ' rtl' : '', grip = '<div class="grip" data-g="' + it.id + '" aria-hidden="true">' + ic('grip') + '</div>';
    if (M.isHead(it)) return '<div class="it ' + it.k + rtl + '" data-i="' + it.id + '"><div class="tx" data-a="edit" data-id="' + it.id + '">' + show(t || '—') + '</div><button class="plus" data-a="plus" data-id="' + it.id + '" aria-label="إضافة ملاحظة شخصية هنا">+</button>' + grip + '</div>';
    const c = it.k === 'memo' ? '#64748B' : penColor(it.k);
    if (it.k === 'img') return '<div class="it k im' + rtl + '" style="--c:' + c + '" data-i="' + it.id + '"><div class="tx" data-a="edit" data-id="' + it.id + '">' + show(t || 'صورة بدون عنوان') + '</div>' + grip + '<div class="ph">' + it.imgs.map((m) => '<img data-im="' + esc(m.id) + '" width="' + m.w + '" height="' + m.h + '" style="height:auto;aspect-ratio:' + m.w + '/' + m.h + '" alt="' + esc(t) + '" data-a="big" data-id="' + it.id + '">').join('') + '</div></div>';
    return '<div class="it k' + rtl + '" style="--c:' + c + '" data-i="' + it.id + '"><div class="tx" data-a="edit" data-id="' + it.id + '">' + show(t) + '</div>' + grip + '</div>';
  }
  function drawSum(showFn) {
    const el = root && $('.sum');
    if (!el || !S.doc) return;
    const R = M.build(S.doc), f = M.flat(R), st = el.scrollTop, nN = R.needs.n;
    const needs = f.slice(0, nN), rest = f.slice(nN);
    const cnt = M.count(S.doc);
    let pend = '', at = -1;
    if (S.crop && S.crop.url) {
      const c = S.crop, P = S.lay.get(c.p), pos = [c.p, P && P.words.length ? T.seqAt(P, ...c.r) : c.r[1] - 1e5];
      pend = '<div class="pend" data-i="pend"><div class="it k im" style="--c:' + penColor('img') + '"><div class="tx">' + esc(c.cont ? '' : c.title || '') + '</div><div class="ph"><img src="' + c.url + '" alt=""></div></div></div>';
      // where it will land: the same rule as for a real one
      const tmp = clone(S.doc);
      tmp.items.pend = { id: 'pend', k: 'img', pos, marks: [], imgs: [], t: '', at: Date.now() };
      const g = M.flat(M.build(tmp)), i = g.findIndex((x) => x.it.id === 'pend');
      at = c.cont ? rest.findIndex((x) => x.it.id === c.prev) + 1 : i > 0 ? rest.findIndex((x) => x.it.id === g[i - 1].it.id) + 1 : 0;
    }
    el.style.cssText = '--h1:' + penColor('h1') + ';--h2:' + penColor('h2') + ';--h1b:' + penBg('h1') + ';--h2b:' + penBg('h2');
    const h = rest.map(itemHtml);
    if (pend) h.splice(at, 0, pend);
    el.innerHTML = '<div class="sh"><h2>الملخص</h2><span class="note">' + (cnt ? arN(cnt, ['تأشيرة واحدة', 'تأشيرتان', 'تأشيرات', 'تأشيرة']) : '') + '</span></div>' +
      (!S.book.file ? '<div class="ban"><div>الكتاب الأصلي ممسوح. تستطيع تعديل النص والترتيب وإنشاء PDF. لإضافة تأشير جديد استورد الكتاب مرة أخرى.</div><button class="b sm" data-a="again" data-id="' + S.book.id + '">استيراد الكتاب</button></div>' : '') +
      (nN ? '<div class="need"><h3>بحاجة إلى مكان (' + nN + ')</h3><div class="note" style="margin-bottom:4px">أُشّرت قبل أي عنوان رئيسي. أشّر عنوانها في الكتاب، أو ضعها بنفسك.</div>' + needs.map((x) => itemHtml(x).replace('<div class="grip"', (x.sec && !x.head ? '' : '<button class="put" data-a="put" data-id="' + x.it.id + '">ضعها تحت…</button>') + '<div class="grip"')).join('') + '</div>' : '') +
      (h.join('') || (nN ? '' : '<div class="hint">اختر قلمًا من الأسفل ومرّره فوق السطور في الكتاب.<br>الأحمر يفتح موضوعًا جديدًا، والأزرق عنوانًا داخله، والأصفر والأخضر نقاطًا تحتهما.</div>'));
    el.scrollTop = st;
    el.querySelectorAll('img[data-im]').forEach((im) => { const u = S.urls.get(im.dataset.im); if (u) im.src = u; else imgUrl(im.dataset.im).then((v) => { if (v) im.src = v; else im.alt = 'الصورة غير موجودة'; }); });
    const id = typeof showFn === 'function' ? showFn() : null;
    const t = id && el.querySelector('[data-i="' + id + '"]');
    if (t) {
      const a = t.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (a.top < b.top + 10 || a.bottom > b.bottom - 10) el.scrollTop += a.top - b.top - Math.max(20, (b.height - a.height) / 2);
      if (id !== 'pend') t.classList.add('flash');
    }
  }
  async function editItem(id) {
    const it = S.doc.items[id];
    if (!it) return;
    const img = it.k === 'img', ed = it.e != null && it.t && it.e !== it.t;
    const r = await dlg('<h2>' + (img ? 'عنوان الجدول أو الصورة' : it.k === 'memo' ? 'ملاحظة شخصية' : 'تعديل النص') + '</h2><textarea class="in" name="t" autofocus rows="' + (img || M.isHead(it) ? 2 : 5) + '"' + (img || M.isHead(it) ? ' style="min-height:76px"' : '') + '>' + esc(M.text(it)) + '</textarea>' +
      (ed ? '<button class="b sm" data-a="orig" style="margin-top:8px">إرجاع نص الكتاب</button>' : '') +
      '<div class="acts"><button class="b d" data-a="del" style="margin-inline-end:auto">حذف</button><button class="b" data-a="x">إلغاء</button><button class="b p" data-a="ok">حفظ</button></div>');
    if (!r || !S.doc.items[id]) return;
    if (r.a === 'del') { act((d) => M.remove(d, id)); toast('حُذف من الملخص', 'تراجع', () => step(S.undo, S.redo)); return; }
    if (r.a === 'orig') { act((d) => { d.items[id].e = null; }, { show: () => id }); return; }
    const v = r.v.t.replace(/\s+$/, '');
    if (v === M.text(it)) return;
    if (!v.trim() && !img) { act((d) => M.remove(d, id)); return; }
    act((d) => { const x = d.items[id]; if (x.k === 'memo') x.t = v; else x.e = v === x.t ? null : v; }, { show: () => id });
    if (it.k === 'h1') askSame(id);
  }
  async function addMemo(hid) {
    const r = await dlg('<h2>ملاحظة شخصية</h2><textarea class="in" name="t" autofocus placeholder="اكتب بالعربية أو الإنجليزية"></textarea><div class="acts"><button class="b" data-a="x">إلغاء</button><button class="b p" data-a="ok">إضافة</button></div>');
    const v = r && r.v.t.trim();
    if (!v) return;
    const it = newItem({ k: 'memo', pos: [0, 0], t: v });
    act((d) => { const a = lastIn(d, hid); d.items[it.id] = it; M.move(d, it.id, a); }, { show: () => it.id });
  }
  // the last point directly under a heading (or the heading)
  function lastIn(d, hid) { const l = M.flat(M.build(d)).filter((x) => x.sec === hid); return l[l.length - 1].it.id; }
  async function putUnder(id) {
    const R = M.build(S.doc), it = S.doc.items[id];
    const hs = [];
    for (const m of R.mains) { hs.push([m.h.id, M.text(m.h), 0]); if (it.k !== 'h2') for (const s of m.subs) hs.push([s.h.id, M.text(s.h), 1]); }
    if (!hs.length) { toast('لا يوجد عنوان بعد. أشّر عنوانًا رئيسيًا في الكتاب أولًا.', null, null, 4000); return; }
    const r = await dlg('<h2>ضعها تحت أي عنوان؟</h2><div class="lst">' + hs.map((h) => '<button data-a="h" data-h="' + h[0] + '" style="' + (h[2] ? 'padding-inline-start:34px' : 'font-weight:700') + '">' + esc(h[1]) + '</button>').join('') + '</div><div class="acts"><button class="b" data-a="x">إلغاء</button></div>');
    if (!r) return;
    act((d) => { let a = r.d.h; if (it.k === 'h2') { const m = M.build(d).mains.find((x) => x.h.id === a); if (m.subs.length) a = m.subs[m.subs.length - 1].h.id; } else a = lastIn(d, a); M.move(d, id, a); }, { show: () => id });
  }
  async function bigImage(id) {
    const it = S.doc.items[id], us = await Promise.all(it.imgs.map((m) => imgUrl(m.id)));
    dlg('<div class="row" style="justify-content:space-between;margin-bottom:10px"><b style="flex:1;min-width:0"><bdi>' + esc(M.text(it)) + '</bdi></b><button class="b sm" data-a="x">إغلاق</button></div><div style="overflow:auto;max-height:76vh;touch-action:pan-x pan-y pinch-zoom">' + us.map((u) => '<img src="' + u + '" alt="" style="display:block;width:100%;min-width:560px">').join('') + '</div>', { after: (ov) => { ov.querySelector('.dl').style.width = 'min(1000px,100%)'; } });
  }

  /* ---------- drag to another place ---------- */
  function bindSum() {
    const el = $('.sum');
    el.addEventListener('touchstart', (e) => { if (e.target.closest('.grip')) e.preventDefault(); }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('.grip');
      if (!g || e.button) return;
      e.preventDefault();
      const id = g.dataset.g, it = S.doc.items[id], R = M.build(S.doc), f = M.flat(R);
      const rowOf = (i) => el.querySelector('.it[data-i="' + i + '"]');
      const top0 = () => el.getBoundingClientRect().top - el.scrollTop;
      // places it may go to: [anchor, y]
      const spots = [];
      const bottom = (i) => { const r = rowOf(i); return r ? r.getBoundingClientRect().bottom - top0() : 0; };
      const own = it.k === 'h1' ? f.filter((x) => x.main === id).map((x) => x.it.id) : it.k === 'h2' ? f.filter((x) => x.sec === id).map((x) => x.it.id) : [id];
      if (it.k === 'h1') {
        const m0 = R.mains[0]; spots.push(['^', rowOf(m0.h.id).getBoundingClientRect().top - top0() - 6]);
        for (const m of R.mains) if (m.h.id !== id) spots.push([m.h.id, bottom(f.filter((x) => x.main === m.h.id).pop().it.id) + 4]);
      } else if (it.k === 'h2') {
        for (const m of R.mains) { const k = m.kids.length ? m.kids[m.kids.length - 1].id : m.h.id; spots.push([m.h.id, bottom(k) + 3]); for (const s of m.subs) if (s.h.id !== id) spots.push([s.h.id, bottom(s.kids.length ? s.kids[s.kids.length - 1].id : s.h.id) + 3]); }
      } else for (const x of f) if (x.main && x.it.id !== id) spots.push([x.it.id, bottom(x.it.id) + 1]);
      if (!spots.length) { toast('لا يوجد عنوان رئيسي تضعه تحته بعد'); return; }
      const gh = document.createElement('div'), ln = document.createElement('div');
      gh.className = 'ghost'; gh.textContent = M.text(it) || 'جدول'; ln.className = 'line';
      let hit = null, y = e.clientY, tmr = 0, on = false;
      const x0 = e.clientX, y0 = e.clientY;
      const place = () => { const v = y - top0(); hit = spots.reduce((a, b) => (Math.abs(b[1] - v) < Math.abs(a[1] - v) ? b : a)); ln.style.top = hit[1] - 2 + 'px'; };
      const mv = (q) => {
        if (!on && Math.hypot(q.clientX - x0, q.clientY - y0) < 5) return;
        if (!on) { on = true; app.appendChild(gh); el.appendChild(ln); own.forEach((i) => { const r = rowOf(i); if (r) r.classList.add('drag'); }); tmr = setInterval(() => { const r = el.getBoundingClientRect(), d = y < r.top + 60 ? -12 : y > r.bottom - 60 ? 12 : 0; if (d) { el.scrollTop += d; place(); } }, 16); }
        y = q.clientY; gh.style.left = q.clientX - 40 + 'px'; gh.style.top = y + 14 + 'px'; place();
      };
      const up = (q) => {
        g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
        clearInterval(tmr); gh.remove(); ln.remove();
        el.querySelectorAll('.drag').forEach((r) => r.classList.remove('drag'));
        if (on && hit && q.type === 'pointerup') act((d) => M.move(d, id, hit[0]), { show: () => id });
      };
      g.setPointerCapture(e.pointerId);
      g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
    });
  }

  /* ================= PDF: options, preview, save ================= */
  function closeOut() { if (S.out) { if (S.out.vw) S.out.vw.destroy(); if (S.out.doc) S.out.doc.destroy(); S.out = null; } }
  function preview() {
    dropCrop(true); closePop();
    const R = M.build(S.doc);
    if (!R.mains.length) { toast(R.needs.n ? 'أشّر عنوانًا رئيسيًا واحدًا على الأقل، حتى يكون للنقاط مكان في الملف.' : 'الملخص فارغ. أشّر نصًا في الكتاب أولًا.', null, null, 4500); return; }
    if (S.vw) { S.vw.destroy(); S.vw = null; }
    S.view = 'pdf';
    S.out = { title: S.book.title || S.book.name, size: S.book.psize || 0, pick: null, run: 0 };
    app.innerHTML = top('<button class="tb back" data-a="back">‹ <span class="lg">رجوع إلى الملخص</span><span class="sm1">رجوع</span></button>', 'معاينة الملخص', '<button class="tb o pshare" disabled>مشاركة</button><button class="tb w psave" disabled><span class="lg">حفظ في الملفات</span><span class="sm1">حفظ</span></button>', 'r') +
      '<div class="pv"><aside class="opt"></aside><section class="bookp"><div class="scr"></div><div class="load">جارٍ إنشاء الملف…</div></section></div>';
    $('.pshare').onclick = () => sendPdf(false);
    $('.psave').onclick = () => sendPdf(true);
    const op = $('.opt');
    op.addEventListener('input', (e) => { if (e.target.name === 'title') { S.out.title = e.target.value; clearTimeout(S.out.t); S.out.t = setTimeout(makeOut, 600); } });
    op.addEventListener('click', (e) => {
      const b = e.target.closest('[data-o]');
      if (!b) return;
      const o = S.out;
      if (b.dataset.o === 'size') { o.size = +b.dataset.v; S.book.psize = o.size; saveBook(S.book); }
      if (b.dataset.o === 'all') o.pick = o.pick ? null : new Set(M.build(S.doc).mains.map((m) => m.h.id));
      if (b.dataset.o === 'm') { if (o.pick.has(b.dataset.v)) o.pick.delete(b.dataset.v); else o.pick.add(b.dataset.v); }
      optHtml(); makeOut();
    });
    optHtml(); makeOut();
  }
  function optHtml() {
    const o = S.out, R = M.build(S.doc), el = $('.opt'), keep = el.scrollTop;
    const ck = (on, t, a) => '<button class="ck' + (on ? ' on' : '') + '" role="checkbox" aria-checked="' + on + '" ' + a + '><i>' + (on ? '✓' : '') + '</i><span>' + t + '</span></button>';
    el.innerHTML = '<h3>عنوان الملخص</h3><input class="in" name="title" value="' + esc(o.title) + '">' +
      '<h3>حجم الخط</h3><div class="seg">' + [[-2, 'صغير'], [0, 'عادي'], [2, 'كبير'], [4, 'أكبر']].map(([v, l]) => '<button data-o="size" data-v="' + v + '" class="' + (o.size === v ? 'on' : '') + '">' + l + '</button>').join('') + '</div><div class="note" style="margin-top:5px">الرئيسي ' + (18 + o.size) + ' · الفرعي ' + (16 + o.size) + ' · الشرح ' + (14 + o.size) + '</div>' +
      '<h3>المواضيع</h3>' + ck(!o.pick, 'الملخص كله', 'data-o="all"') + (o.pick ? R.mains.map((m) => ck(o.pick.has(m.h.id), esc(M.text(m.h)), 'data-o="m" data-v="' + m.h.id + '"')).join('') : '') +
      (R.needs.n ? '<div class="ban" style="margin-top:14px"><span>⚠ في «بحاجة إلى مكان» ' + arN(R.needs.n, ['عنصر واحد', 'عنصران', 'عناصر', 'عنصرًا']) + ' لا يدخل الملف حتى يوضع تحت عنوان.</span></div>' : '') + '<div class="pa"></div>';
    el.scrollTop = keep;
    pdfActs();
  }
  function pdfActs() {
    const el = root && $('.pa');
    if (!el) return;
    const b = S.book, fresh = b.savedAt && b.savedRev === S.doc.rev;
    el.innerHTML = b.savedAt ? '<h3>بعد الاكتمال</h3><div class="note">' + (fresh ? '✓ آخر نسخة من الملخص محفوظة PDF.' : 'عدّلت الملخص بعد آخر PDF حفظته في ' + K.date(b.savedAt) + '.') + '</div>' + (b.file ? '<button class="b d" style="margin-top:10px" data-a="wipe">مسح الكتاب الأصلي</button>' : '<div class="note" style="margin-top:6px">الكتاب الأصلي ممسوح من التطبيق.</div>') : '';
  }
  // what goes into the file
  K.pdfInput = async function (o) {
    const R = M.build(S.doc), mains = [];
    const kid = async (it) => {
      if (it.k !== 'img') return { k: it.k, t: M.text(it) };
      const imgs = [];
      for (const m of it.imgs) { const d = await K.db.get('imgs', m.id); if (d) imgs.push({ id: m.id.replace(/\W/g, ''), data: new Uint8Array(d.data), w: d.w, h: d.h, pw: d.pw }); }
      return imgs.length ? { k: 'img', t: M.text(it), imgs } : { k: 'note', t: M.text(it) || '—' };
    };
    for (const m of R.mains) {
      if (o.pick && !o.pick.has(m.h.id)) continue;
      const q = { t: M.text(m.h), kids: [], subs: [] };
      for (const k of m.kids) q.kids.push(await kid(k));
      for (const s of m.subs) { const z = { t: M.text(s.h), kids: [] }; for (const k of s.kids) z.kids.push(await kid(k)); q.subs.push(z); }
      mains.push(q);
    }
    const a = (S.set.author || '').trim();
    return { title: (o.title || S.book.name).trim() || S.book.name, author: a ? (K.dirOf(a) === 'rtl' ? 'ملخص ' + a.replace(/^ملخص\s+/, '') : a) : '', date: K.date(Date.now()), size: o.size, colors: { h1: penColor('h1'), h2: penColor('h2'), note: penColor('note'), dose: penColor('dose') }, bg: { h1: penBg('h1'), h2: penBg('h2') }, mains };
  };
  async function makeOut() {
    const o = S.out, run = ++o.run, sh = $('.pshare'), sv = $('.psave');
    sh.disabled = sv.disabled = true;
    try {
      const inp = await K.pdfInput(o);
      if (!inp.mains.length) { if (o.vw) o.vw.destroy(); o.vw = null; $('.scr').replaceChildren(); let l = $('.pv .load'); if (!l) { l = document.createElement('div'); l.className = 'load'; $('.pv .bookp').appendChild(l); } l.textContent = 'اختر موضوعًا واحدًا على الأقل'; return; }
      const r = await K.makePdf(inp);
      if (S.out !== o || run !== o.run) return;
      o.bytes = r.bytes; o.name = fname(inp.title) + '.pdf'; o.rev = S.doc.rev; o.pages = r.pages;
      o.file = new File([r.bytes], o.name, { type: 'application/pdf' });
      sh.disabled = sv.disabled = false;
      await K.pdfjs();
      const d = await lib.getDocument({ data: r.bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
      if (S.out !== o || run !== o.run) { d.destroy(); return; }
      const box = $('.pv .scr'), y = box.scrollTop;
      if (o.vw) o.vw.destroy();
      if (o.doc) o.doc.destroy();
      o.doc = d;
      o.vw = new Viewer(box, d, Array.from({ length: d.numPages }, () => [595.28, 841.89]), 1, { max: 1.5 });
      box.scrollTop = y;
      const l = $('.pv .load');
      if (l) l.remove();
    } catch (e) {
      console.error(e);
      if (S.out !== o) return;
      const l = $('.pv .load'), m = e && e.message === 'fonts' ? 'تعذّر تحميل خطوط الملف. اتصل بالإنترنت مرة واحدة ثم أعد المحاولة.' : 'تعذّر إنشاء الملف: ' + ((e && e.message) || '');
      if (l) l.textContent = m; else toast(m, null, null, 5000);
    }
  }
  async function sendPdf(save) {
    const o = S.out;
    if (!o || !o.file) return;
    const r = await share(o.file, save);
    if (r === 'again') { toast('اضغط مرة أخرى'); return; }
    if (r !== 'ok' || !S.book) return;
    S.book.savedAt = Date.now(); S.book.savedRev = o.rev;
    await saveBook(S.book);
    pdfActs();
    toast('حُفظ ملف PDF');
  }

  /* ================= settings ================= */
  async function settings() {
    const v = (k) => (k > 0 ? 'أفتح' : k < 0 ? 'أغمق' : 'الأصلي');
    await dlg('<h2>إعدادات القسم</h2><p class="note">خاصة بتلخيص الكتب، ولا تغيّر شيئًا في UroBank.</p>' +
      '<label class="note">الاسم على غلاف ملف PDF<input class="in" name="author" value="' + esc(S.set.author) + '" placeholder="اختياري" style="margin-top:5px"></label>' +
      '<button class="ck' + (S.set.pencil ? ' on' : '') + '" data-a="pencil" role="checkbox" aria-checked="' + S.set.pencil + '" style="margin-top:10px"><i>' + (S.set.pencil ? '✓' : '') + '</i><span>التأشير بـ Apple Pencil فقط، والإصبع يمرّر الصفحات</span></button>' +
      '<h2 style="margin-top:14px;font-size:16px">الأقلام: الاسم ودرجة اللون</h2>' + PENS.map(([k, n]) => '<div class="pr"><i data-c="' + k + '" style="background:' + penColor(k) + '"></i><input class="in" data-n="' + k + '" value="' + esc(penName(k)) + '" placeholder="' + n + '" aria-label="اسم القلم"><input type="range" dir="ltr" min="-45" max="45" step="5" value="' + shade(k) + '" data-s="' + k + '" aria-label="درجة لون ' + esc(penName(k)) + '"></div>').join('') +
      '<div class="acts"><button class="b" data-a="reset" style="margin-inline-end:auto">إرجاع الألوان والأسماء</button><button class="b p" data-a="ok">تم</button></div>', {
      input: (e, ov) => {
        const p = (k) => (S.set.pens[k] = S.set.pens[k] || {});
        if (e.dataset.n) p(e.dataset.n).n = e.value.trim().slice(0, 24);
        if (e.dataset.s) { p(e.dataset.s).s = +e.value; ov.querySelector('[data-c=' + e.dataset.s + ']').style.background = penColor(e.dataset.s); e.setAttribute('aria-valuetext', v(+e.value)); }
        if (e.name === 'author') S.set.author = e.value;
        clearTimeout(S.setT); S.setT = setTimeout(saveSet, 250);
      },
      act: (a, el, ov) => {
        if (a === 'pencil') { S.set.pencil = !S.set.pencil; el.classList.toggle('on', S.set.pencil); el.setAttribute('aria-checked', S.set.pencil); el.querySelector('i').textContent = S.set.pencil ? '✓' : ''; saveSet(); return false; }
        if (a === 'reset') { S.set.pens = {}; saveSet(); PENS.forEach(([k, n, c]) => { ov.querySelector('[data-c=' + k + ']').style.background = c; ov.querySelector('[data-n=' + k + ']').value = n; ov.querySelector('[data-s=' + k + ']').value = 0; }); return false; }
        return true;
      },
    });
    clearTimeout(S.setT);
    await saveSet();
  }

  /* ================= backup of the section: one file, without the books themselves ================= */
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
  const unb64 = (s) => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u.buffer; };
  K.backup = async function () {
    await chain;
    const books = await K.db.all('books'), parts = ['{"format":"urobank-books-backup","v":1,"at":' + Date.now() + ',"set":' + JSON.stringify(S.set) + ',"books":['];
    for (let i = 0; i < books.length; i++) {
      const b = clone(books[i]), doc = (await K.db.get('docs', b.id)) || M.blank(), used = new Set();
      for (const it of Object.values(doc.items)) for (const m of it.imgs || []) used.add(m.id);
      parts.push((i ? ',' : '') + '{"book":' + JSON.stringify(b) + ',"doc":' + JSON.stringify(doc) + ',"imgs":[');
      let j = 0;
      for (const id of used) { const m = await K.db.get('imgs', id); if (m) parts.push((j++ ? ',' : '') + JSON.stringify({ id, w: m.w, h: m.h, pw: m.pw, d: b64(m.data) })); }
      parts.push(']}');
    }
    parts.push(']}');
    const d = new Date(), day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return new File(parts, 'UroBank-books-backup-' + day + '.json', { type: 'application/json' });
  };
  K.restore = async function (text, keep) {
    const o = JSON.parse(text);
    if (!o || o.format !== 'urobank-books-backup' || !Array.isArray(o.books)) throw new Error('format');
    let n = 0;
    for (const x of o.books) {
      const old = await K.db.get('books', x.book.id);
      if (old && keep) continue;
      for (const m of x.imgs) await K.db.set('imgs', m.id, { data: unb64(m.d), w: m.w, h: m.h, pw: m.pw });
      const b = x.book;
      // the book file is not in the copy: kept if it is still on this device
      b.file = old && old.file ? old.file : null; b.stored = old && old.file ? old.stored : 0;
      await tx(['books', 'docs'], 'readwrite', (t) => { t.objectStore('books').put(b, b.id); t.objectStore('docs').put(x.doc, b.id); });
      n++;
    }
    if (o.set && !keep) { S.set = Object.assign({ pens: {}, author: '', pencil: false }, o.set); await saveSet(); }
    await changed();
    return n;
  };
  async function backupDlg() {
    const n = (await K.db.keys('books')).length;
    let file = null;
    const p = dlg('<h2>النسخة الاحتياطية للقسم</h2><p>ملف واحد فيه كل الملخصات: النصوص والترتيب وصور الجداول ومواضع التأشيرات. لا يحوي ملفات الكتب نفسها، والاستعادة لا تحتاج إليها.</p><p class="note">آخر نسخة: ' + (S.bk.last ? K.date(S.bk.last) : 'لم تُحفظ بعد') + '. نسخة UroBank لا تشمل الملخصات، وهذه لا تشمل إجاباتك.</p>' +
      '<div style="display:grid;gap:10px"><button class="b p" data-a="save" disabled>' + (n ? 'جارٍ تجهيز الملف…' : 'لا توجد ملخصات بعد') + '</button><button class="b" data-a="load">استعادة من ملف</button><button class="b" data-a="x">إغلاق</button></div>');
    const el = S.dlg.el.querySelector('[data-a=save]');
    // ready before the tap: the share sheet must open inside it
    if (n) K.backup().then((f) => { file = f; el.disabled = false; el.textContent = 'حفظ النسخة (' + mb(f.size) + ')'; }).catch((e) => { console.error(e); el.textContent = 'تعذّر تجهيز الملف'; });
    const r = await p;
    if (!r) return;
    if (r.a === 'load') { pick('.json,application/json', restoreFile); return; }
    const s = await share(file, true);
    if (s === 'again') { toast('اضغط «نسخة احتياطية» مرة أخرى'); return; }
    if (s !== 'ok') return;
    S.bk.last = Date.now(); await K.db.set('kv', 'bk', S.bk);
    toast('حُفظت النسخة الاحتياطية');
    if (S.view === 'lib') library();
  }
  async function restoreFile(f) {
    let text, o;
    try { text = await f.text(); o = JSON.parse(text); } catch (e) { toast('تعذّرت قراءة الملف'); return; }
    if (!o || o.format !== 'urobank-books-backup') { toast(o && o.format === 'urobank-backup' ? 'هذه نسخة UroBank. استعدها من إعدادات UroBank.' : 'هذا الملف ليس نسخة احتياطية لقسم تلخيص الكتب', null, null, 5000); return; }
    const have = new Set(await K.db.keys('books')), dup = o.books.filter((x) => have.has(x.book.id)).length;
    o = null;
    let keep = false;
    if (dup) {
      const r = await dlg('<h2>ملخصات موجودة على الجهاز</h2><p>' + arN(dup, ['ملخص واحد', 'ملخصان', 'ملخصات', 'ملخصًا']) + ' من هذه النسخة موجودة هنا أيضًا. أيهما تريد؟</p><div style="display:grid;gap:10px"><button class="b" data-a="keep">إبقاء الموجودة على الجهاز، وإضافة الناقص فقط</button><button class="b d" data-a="rep">استبدالها بما في النسخة</button><button class="b" data-a="x">إلغاء</button></div>');
      if (!r) return;
      keep = r.a === 'keep';
    }
    const b = busy('استعادة الملخصات');
    try { b.set(0.5, 'جارٍ الحفظ على الجهاز…'); const n = await K.restore(text, keep); b.end(); await library(); toast(n ? 'استُعيدت ' + arN(n, ['نسخة ملخص واحد', 'نسختا ملخصين', 'ملخصات', 'ملخصًا']) : 'لا جديد في هذه النسخة'); } catch (e) { console.error(e); b.end(); toast('تعذّرت الاستعادة', null, null, 5000); }
  }
  K.share = share;
  Object.assign(K, { act, step, addMark, reader, preview, library, openBook, importPdf, destroyBook, flushed: () => chain });
})();
