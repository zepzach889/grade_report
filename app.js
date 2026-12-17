/* Missing Work Notices — all processing happens in this browser tab.
   Only settings (quarter dates, class names, reminder text, seal image) are saved, in localStorage. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const P = window.MWParser;
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

  /* ---------------- settings (no student data) ---------------- */
  const KEY = 'missing-work-notices-settings-v1';
  const DEFAULTS = {
    quarters: {
      Q1: { start: '', end: '' },
      Q2: { start: '2026-11-09', end: '2027-01-28' },
      Q3: { start: '', end: '' },
      Q4: { start: '', end: '' }
    },
    rangeChoice: 'Q2',
    classNames: {},
    classOff: {},
    footer: 'Missing a handout? Check the extras binder. Textbook: McGraw-Hill app in Clever.',
    firstLast: true,
    summary: false,
    newPage: true,
    seal: ''
  };
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || '{}');
      return Object.assign({}, DEFAULTS, s, { quarters: Object.assign({}, DEFAULTS.quarters, s.quarters || {}) });
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
  }
  let S = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage blocked: settings just won't persist */ } }

  /* ---------------- in-memory data (cleared when tab closes) ---------------- */
  let students = [];        // [{name, grade, course, rows, pages}]
  let pageDebug = [];       // per-page parse results
  let excluded = new Set(); // assignment keys unchecked this session

  /* ---------------- helpers ---------------- */
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  const isoToDate = s => { if (!s) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const shortDate = d => (d.getMonth() + 1) + '/' + d.getDate();
  const longDate = d => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const isTest = r => /test|essay|project/i.test(r.type) || /\b(quiz|test)\b/i.test(r.assignment);
  const assignKey = (grade, r) => grade + '|' + r.assignment.trim().toLowerCase();
  function displayName(n) {
    if (!S.firstLast || !n.includes(',')) return n;
    const [last, ...rest] = n.split(',');
    return (rest.join(',').trim() + ' ' + last.trim()).trim();
  }
  function firstNameSortKey(n) {
    const dn = n.includes(',') ? (n.split(',').slice(1).join(',').trim() + ' ' + n.split(',')[0].trim()) : n;
    return dn.toLowerCase();
  }
  function className(course) { return (S.classNames[course] || '').trim() || course || 'Unknown class'; }

  /* ---------------- step 2: dates ---------------- */
  function buildRange() {
    const sel = $('range-select');
    sel.innerHTML = '';
    ['Q1', 'Q2', 'Q3', 'Q4'].forEach(q => sel.append(el('option', { value: q, text: 'Quarter ' + q.slice(1) })));
    sel.append(el('option', { value: 'custom', text: 'Custom dates' }));
    sel.append(el('option', { value: 'all', text: 'Everything in the report' }));
    sel.value = S.rangeChoice;
    sel.onchange = () => { S.rangeChoice = sel.value; save(); syncRangeInputs(); refresh(); };
    ['range-start', 'range-end'].forEach(id => $(id).onchange = () => {
      if (S.rangeChoice !== 'custom') { S.rangeChoice = 'custom'; sel.value = 'custom'; }
      S.custom = { start: $('range-start').value, end: $('range-end').value }; save(); refresh();
    });
    const qt = $('quarter-table');
    qt.innerHTML = '';
    ['Q1', 'Q2', 'Q3', 'Q4'].forEach(q => {
      const a = el('input', { type: 'date', value: S.quarters[q].start });
      const b = el('input', { type: 'date', value: S.quarters[q].end });
      const upd = () => { S.quarters[q] = { start: a.value, end: b.value }; save(); syncRangeInputs(); refresh(); };
      a.onchange = upd; b.onchange = upd;
      qt.append(el('tr', null, el('td', { text: 'Quarter ' + q.slice(1) }), el('td', null, 'starts ', a), el('td', null, 'last day to turn in ', b)));
    });
    syncRangeInputs();
  }
  function currentRange() {
    if (S.rangeChoice === 'all') return { start: null, end: null, label: '' };
    if (S.rangeChoice === 'custom') { const c = S.custom || {}; return { start: isoToDate(c.start), end: isoToDate(c.end), label: '' }; }
    const q = S.quarters[S.rangeChoice] || {};
    return { start: isoToDate(q.start), end: isoToDate(q.end), label: 'Quarter ' + S.rangeChoice.slice(1) };
  }
  function syncRangeInputs() {
    let s = '', e = '';
    if (S.rangeChoice === 'custom') { s = (S.custom || {}).start || ''; e = (S.custom || {}).end || ''; }
    else if (S.rangeChoice !== 'all') { s = S.quarters[S.rangeChoice].start; e = S.quarters[S.rangeChoice].end; }
    $('range-start').value = s; $('range-end').value = e;
  }
  function inRange(r, rng) {
    const d = P.parseDate(r.date);
    if (!d) return true;
    if (rng.start && d < rng.start) return false;
    if (rng.end && d > rng.end) return false;
    return true;
  }

  /* ---------------- step 1: load PDF ---------------- */
  async function readPdf(file) {
    const buf = await file.arrayBuffer();
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const vp = pg.getViewport({ scale: 1 });
      const tc = await pg.getTextContent();
      const items = tc.items.map(t => ({ str: t.str, x: t.transform[4], y: t.transform[5], w: t.width }));
      pages.push(P.parsePage(items, vp.width));
    }
    doc.destroy();
    return pages;
  }
  async function handleFiles(files) {
    const st = $('load-status');
    st.className = 'status'; st.textContent = 'Reading…';
    students = []; pageDebug = []; excluded = new Set();
    try {
      for (const f of files) {
        if (!/pdf$/i.test(f.name) && f.type !== 'application/pdf') throw new Error(f.name + ' is not a PDF.');
        const pages = await readPdf(f);
        pages.forEach((p, i) => pageDebug.push(Object.assign({ file: f.name, page: i + 1 }, p)));
        students.push(...P.mergePages(pages));
      }
      const okPages = pageDebug.filter(p => p.ok).length;
      if (!students.length || !okPages) {
        st.className = 'status err';
        st.textContent = "That PDF didn't look like Synergy's Missing Assignments Report. Open \"Show what the app read\" below to see what came through.";
      } else {
        const nClasses = new Set(students.map(s => s.course)).size;
        const noName = students.filter(s => !s.name).length;
        st.textContent = `Read ${pageDebug.length} page${pageDebug.length === 1 ? '' : 's'}: ${students.length} students in ${nClasses} class${nClasses === 1 ? '' : 'es'}.` +
          (noName ? ` ${noName} student${noName === 1 ? '' : 's'} had no name found. Check "Show what the app read."` : '');
      }
    } catch (e) {
      st.className = 'status err';
      st.textContent = "Couldn't read that file. " + (e && e.message ? e.message : '');
      console.error(e);
    }
    ['step-classes', 'step-assign', 'step-print', 'step-debug', 'preview-wrap'].forEach(id => $(id).classList.toggle('hidden', !pageDebug.length));
    refresh();
  }
  function setupDrop() {
    const d = $('drop'), f = $('file');
    f.onchange = () => { if (f.files.length) handleFiles([...f.files]); f.value = ''; };
    d.addEventListener('dragover', e => { e.preventDefault(); d.classList.add('over'); });
    d.addEventListener('dragleave', () => d.classList.remove('over'));
    d.addEventListener('drop', e => { e.preventDefault(); d.classList.remove('over'); if (e.dataTransfer.files.length) handleFiles([...e.dataTransfer.files]); });
  }

  /* ---------------- filtered view ---------------- */
  function filtered() {
    const rng = currentRange();
    return students
      .filter(s => !S.classOff[s.course])
      .map(s => {
        const rows = s.rows.filter(r => inRange(r, rng) && !excluded.has(assignKey(s.grade, r)))
          .sort((a, b) => (P.parseDate(a.date) || 0) - (P.parseDate(b.date) || 0));
        return Object.assign({}, s, { shown: rows });
      });
  }

  /* ---------------- step 3: classes ---------------- */
  function renderClasses() {
    const box = $('class-list'); box.innerHTML = '';
    const courses = [...new Set(students.map(s => s.course))];
    courses.sort((a, b) => className(a).localeCompare(className(b), undefined, { numeric: true }));
    courses.forEach(c => {
      const n = students.filter(s => s.course === c).length;
      const grade = (students.find(s => s.course === c) || {}).grade;
      const cb = el('input', { type: 'checkbox' }); cb.checked = !S.classOff[c];
      cb.onchange = () => { S.classOff[c] = !cb.checked; save(); refreshOutputs(); };
      const name = el('input', { type: 'text', placeholder: 'Period 1', value: S.classNames[c] || '' });
      name.oninput = () => { S.classNames[c] = name.value; save(); refreshOutputs(); };
      box.append(el('div', { class: 'class-row' }, cb,
        el('div', { class: 'class-label', text: c || '(no class label found)' }),
        name,
        el('span', { class: 'class-count', text: `Grade ${grade || '?'} · ${n} student${n === 1 ? '' : 's'}` })));
    });
  }

  /* ---------------- step 4: assignments ---------------- */
  function renderAssignments() {
    const box = $('assign-list'); box.innerHTML = '';
    const rng = currentRange();
    const map = new Map();
    students.filter(s => !S.classOff[s.course]).forEach(s => s.rows.filter(r => inRange(r, rng)).forEach(r => {
      const k = assignKey(s.grade, r);
      if (!map.has(k)) map.set(k, { k, grade: s.grade, r, who: new Set() });
      map.get(k).who.add(s);
    }));
    const grades = [...new Set([...map.values()].map(v => v.grade))].sort();
    if (!map.size) { box.append(el('p', { class: 'hint', text: 'No missing work in this date range.' })); return; }
    grades.forEach(g => {
      const list = [...map.values()].filter(v => v.grade === g)
        .sort((a, b) => (P.parseDate(a.r.date) || 0) - (P.parseDate(b.r.date) || 0));
      const grp = el('div', { class: 'assign-group' }, el('h3', { text: `Grade ${g || '?'}` }));
      list.forEach(v => {
        const cb = el('input', { type: 'checkbox' }); cb.checked = !excluded.has(v.k);
        const row = el('div', { class: 'assign-item' + (cb.checked ? '' : ' off') }, cb,
          el('span', { text: v.r.date }),
          el('span', null, v.r.assignment, isTest(v.r) ? ' ' : '', isTest(v.r) ? el('span', { class: 'tag', text: 'TEST' }) : ''),
          el('span', { class: 'assign-count', text: `${v.who.size} student${v.who.size === 1 ? '' : 's'}` }));
        cb.onchange = () => { cb.checked ? excluded.delete(v.k) : excluded.add(v.k); row.classList.toggle('off', !cb.checked); refreshOutputs(); };
        grp.append(row);
      });
      box.append(grp);
    });
    $('assign-all').onclick = () => { excluded.clear(); renderAssignments(); refreshOutputs(); };
    $('assign-none').onclick = () => { map.forEach(v => excluded.add(v.k)); renderAssignments(); refreshOutputs(); };
  }

  /* ---------------- slips ---------------- */
  function slip(s, rng, twoCol) {
    const n = s.shown.length;
    const rowsOf = list => el('table', null,
      el('thead', null, el('tr', null, el('th', { text: '' }), el('th', { text: 'DUE' }), el('th', { text: 'ASSIGNMENT' }))),
      el('tbody', null, list.map(r => {
        const d = P.parseDate(r.date);
        return el('tr', null,
          el('td', { class: 'cb' }, el('span', { class: 'box' })),
          el('td', { class: 'due', text: d ? shortDate(d) : r.date }),
          el('td', null, r.assignment, isTest(r) ? ' ' : '', isTest(r) ? el('span', { class: 'tag', text: 'TEST' }) : ''));
      })));
    let body;
    if (twoCol) {
      const half = Math.ceil(n / 2);
      body = el('div', { class: 'slip-body two' }, rowsOf(s.shown.slice(0, half)), rowsOf(s.shown.slice(half)));
    } else body = el('div', { class: 'slip-body' }, rowsOf(s.shown));
    const meta = [className(s.course), rng.label].filter(Boolean).join(' · ');
    const scope = rng.label ? 'this quarter' : '';
    const deadline = rng.end
      ? el('div', null, 'Full credit if turned in by ', el('b', { text: longDate(rng.end) }), '.')
      : null;
    const node = el('div', { class: 'slip' },
      el('div', { class: 'slip-head' },
        el('div', null,
          el('div', { class: 'slip-kicker', text: 'MISSING WORK NOTICE' }),
          el('div', { class: 'slip-name', text: displayName(s.name) || '(name not found)' }),
          el('div', { class: 'slip-meta', text: meta })),
        el('div', { class: 'slip-marks' },
          S.seal ? el('img', { class: 'slip-seal', src: S.seal, alt: '' }) : null,
          s.grade ? el('div', { class: 'badge', text: s.grade }) : null)),
      el('div', { class: 'chip-row' },
        el('span', { class: 'chip', text: `${n} missing${scope ? ' ' + scope : ''}` }),
        el('span', { class: 'chip-note', text: 'Check off each one as you turn it in.' })),
      body,
      el('div', { class: 'slip-foot' }, deadline, S.footer ? el('div', { text: S.footer }) : null));
    node._student = s; node._rng = rng;
    return node;
  }

  /* Fit each slip: half page at 14pt down to 12pt, then full page (one column, then two), then let it run onto more pages. */
  const MAX_PT = 14, MIN_PT = 12;
  const overflows = n => { const b = n.querySelector('.slip-body'); return n.scrollHeight > n.clientHeight + 1 || (b && b.scrollHeight > b.clientHeight + 1); };
  function tryFit(node, cls) {
    node.classList.remove('full', 'huge');
    if (cls) node.classList.add(cls);
    for (let pt = MAX_PT; pt >= MIN_PT; pt -= 0.5) {
      node.style.setProperty('--fs', pt + 'pt');
      if (!overflows(node)) return true;
    }
    return false;
  }
  function fitSlips(sheet) {
    sheet.querySelectorAll('.slip').forEach(node => {
      if (tryFit(node, null)) return;
      if (tryFit(node, 'full')) return;
      const two = slip(node._student, node._rng, true);
      node.replaceWith(two);
      if (tryFit(two, 'full')) return;
      two.classList.remove('full'); two.classList.add('full', 'huge');
      two.style.setProperty('--fs', MIN_PT + 'pt');
    });
  }
  function summaryPage(cls, list, rng) {
    const withWork = list.filter(s => s.shown.length);
    const clear = list.length - withWork.length;
    return el('div', { class: 'summary' },
      el('h3', { text: `${className(cls)}: missing work summary` }),
      el('p', { text: [rng.label, rng.start && rng.end ? `${shortDate(rng.start)}–${shortDate(rng.end)}` : '', `${withWork.length} with missing work`, clear ? `${clear} caught up` : ''].filter(Boolean).join(' · ') }),
      el('table', null,
        el('thead', null, el('tr', null, el('th', { text: 'STUDENT' }), el('th', { text: '#' }), el('th', { text: 'MISSING' }))),
        el('tbody', null, withWork.map(s => el('tr', null,
          el('td', { text: displayName(s.name) }), el('td', { class: 'n', text: s.shown.length }),
          el('td', { text: s.shown.map(r => r.assignment).join('; ') }))))));
  }
  function buildSheet() {
    const rng = currentRange();
    const data = filtered();
    const byClass = new Map();
    data.forEach(s => { if (!byClass.has(s.course)) byClass.set(s.course, []); byClass.get(s.course).push(s); });
    const classes = [...byClass.keys()].sort((a, b) => className(a).localeCompare(className(b), undefined, { numeric: true }));
    const sheet = el('div', { class: 'sheet' });
    let slips = 0;
    classes.forEach(c => {
      const list = byClass.get(c).sort((a, b) => firstNameSortKey(a.name).localeCompare(firstNameSortKey(b.name)));
      const withWork = list.filter(s => s.shown.length);
      if (!withWork.length && !S.summary) return;
      const block = el('div', { class: 'class-block' + (S.newPage ? ' newpage' : '') });
      if (withWork.length) block.append(el('div', { class: 'slips' }, withWork.map(s => slip(s, rng))));
      if (S.summary) block.append(summaryPage(c, list, rng));
      slips += withWork.length;
      sheet.append(block);
    });
    return { sheet, slips, data };
  }

  /* ---------------- step 5 + preview ---------------- */
  function setupPrintOpts() {
    $('opt-firstlast').checked = S.firstLast;
    $('opt-summary').checked = S.summary;
    $('opt-newpage').checked = S.newPage;
    $('opt-footer').value = S.footer;
    $('opt-firstlast').onchange = e => { S.firstLast = e.target.checked; save(); refreshOutputs(); };
    $('opt-summary').onchange = e => { S.summary = e.target.checked; save(); refreshOutputs(); };
    $('opt-newpage').onchange = e => { S.newPage = e.target.checked; save(); refreshOutputs(); };
    $('opt-footer').oninput = e => { S.footer = e.target.value; save(); refreshOutputs(); };
    $('seal-file').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas'); const sz = 160;
        c.width = sz; c.height = sz;
        const k = Math.min(sz / img.width, sz / img.height);
        c.getContext('2d').drawImage(img, (sz - img.width * k) / 2, (sz - img.height * k) / 2, img.width * k, img.height * k);
        S.seal = c.toDataURL('image/png'); save(); showSeal(); refreshOutputs();
        URL.revokeObjectURL(img.src);
      };
      img.src = URL.createObjectURL(f);
    };
    $('seal-clear').onclick = () => { S.seal = ''; save(); showSeal(); refreshOutputs(); $('seal-file').value = ''; };
    showSeal();
    $('print-btn').onclick = () => {
      const sheet = document.querySelector('#preview-holder .sheet');
      if (!sheet || !sheet.children.length) { $('print-summary').textContent = 'Nothing to print. No missing work in this range.'; return; }
      const root = $('print-root'); root.innerHTML = ''; root.append(sheet.cloneNode(true));
      window.print();
    };
  }
  function showSeal() {
    $('seal-preview').classList.toggle('hidden', !S.seal);
    $('seal-clear').classList.toggle('hidden', !S.seal);
    if (S.seal) $('seal-preview').src = S.seal;
  }

  function renderDebug() {
    const box = $('debug'); box.innerHTML = '';
    box.append(el('table', null,
      el('thead', null, el('tr', null, ['Page', 'Name read', 'Grade', 'Class label', 'Rows', 'Header text'].map(h => el('th', { text: h })))),
      el('tbody', null, pageDebug.map(p => el('tr', null,
        el('td', { text: (pageDebug.some(q => q.file !== p.file) ? p.file + ' ' : '') + p.page }),
        el('td', { text: p.name || '—' }), el('td', { text: p.grade || '—' }), el('td', { text: p.course || '—' }),
        el('td', { text: p.rows.length + (p.rows[0] ? ` (first: ${p.rows[0].date} ${p.rows[0].assignment})` : '') }),
        el('td', { text: p.headerLines.join(' / ') }))))));
  }

  function refreshOutputs() {
    if (!students.length) return;
    const { sheet, slips, data } = buildSheet();
    const holder = $('preview-holder'); holder.innerHTML = ''; holder.append(sheet); fitSlips(sheet);
    const clear = data.filter(s => !s.shown.length).length;
    const items = data.reduce((a, s) => a + s.shown.length, 0);
    $('print-summary').textContent = `${slips} slip${slips === 1 ? '' : 's'} · ${items} missing item${items === 1 ? '' : 's'}` + (clear ? ` · ${clear} student${clear === 1 ? '' : 's'} caught up for these dates` : '');
  }
  function refresh() {
    if (!students.length && !pageDebug.length) return;
    renderClasses(); renderAssignments(); renderDebug(); refreshOutputs();
  }

  /* ---------------- start ---------------- */
  window.addEventListener('afterprint', () => { $('print-root').innerHTML = ''; });
  buildRange(); setupDrop(); setupPrintOpts();
  window.addEventListener('beforeunload', () => { students = []; pageDebug = []; });
})();
