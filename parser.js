/* Reads the text of Synergy's "Student Missing Assignments Report" PDF.
   Works on pdf.js text items. Pure functions so it can be tested outside the browser. */
(function (root) {
  const DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;

  function toLines(items) {
    const pts = items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ str: it.str.trim(), x: it.x, y: it.y, w: it.w || 0 }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const p of pts) {
      const ln = lines.find(l => Math.abs(l.y - p.y) < 3);
      if (ln) ln.items.push(p); else lines.push({ y: p.y, items: [p] });
    }
    lines.forEach(l => {
      l.items.sort((a, b) => a.x - b.x);
      l.text = l.items.map(i => i.str).join(' ');
    });
    return lines.sort((a, b) => b.y - a.y);
  }

  function parsePage(items, pageWidth) {
    const lines = toLines(items);
    const out = { name: '', grade: '', course: '', period: '', rows: [], headerLines: [], ok: false };
    const hIdx = lines.findIndex(l => /\bDate\b/.test(l.text) && /\bAssignment\b/.test(l.text));
    const headerLines = hIdx >= 0 ? lines.slice(0, hIdx) : lines.slice(0, 8);
    out.headerLines = headerLines.map(l => l.text);

    // grading period
    const gp = headerLines.find(l => /Grading Period/i.test(l.text));
    if (gp) out.period = gp.text.replace(/.*Grading Period:?\s*/i, '');

    // grade
    for (const l of headerLines) {
      const m = l.text.match(/Grade:\s*(\d{1,2})/i);
      if (m) { out.grade = String(parseInt(m[1], 10)); break; }
    }

    // course label: text starting with "(" in the header, e.g. "(S1) Anderson, Z 7 Social Studies(1) SEC"
    let courseLine = null;
    for (const l of headerLines) {
      const i = l.items.findIndex(it => /^\(/.test(it.str));
      if (i >= 0) { courseLine = l; out.course = l.items.slice(i).map(it => it.str).join(' ').replace(/\s+/g, ' ').trim(); break; }
    }

    // student name: left-side header text that isn't a known label
    const mid = pageWidth * 0.55;
    for (const l of headerLines) {
      if (/Missing Assignments Report|Grading Period/i.test(l.text)) continue;
      if (l === courseLine) {
        // the course line may also hold left-side text; only take left items that are not labels
      }
      const left = l.items.filter(it => it.x < mid && !/^\(/.test(it.str));
      const txt = left.map(i => i.str).join(' ').trim();
      if (!txt) continue;
      if (/^(ID|Grade|Student|Teacher|Date)\b/i.test(txt)) continue;
      if (DATE_RE.test(txt) || /^[\d\s\-:]+$/.test(txt)) continue;
      if (!/[A-Za-z]/.test(txt)) continue;
      out.name = txt.replace(/\s+/g, ' ');
      break;
    }

    if (hIdx < 0) return out;

    // columns from header positions
    const header = lines[hIdx];
    const find = re => header.items.find(it => re.test(it.str));
    const hDate = find(/^Date$/i), hType = find(/Type/i), hSubj = find(/^Subject$/i),
          hAsg = header.items.find(it => /^Assignment$/i.test(it.str)), hNotes = find(/^Notes$/i);
    const cols = [
      ['date', hDate], ['type', hType], ['subject', hSubj], ['assignment', hAsg], ['notes', hNotes]
    ].filter(c => c[1]).map(c => ({ key: c[0], cx: c[1].x + (c[1].w || 0) / 2 }));
    cols.sort((a, b) => a.cx - b.cx);
    // Cells are left-aligned: a cell starts left of its own column's center but right of the previous column's center.
    const colOf = it => {
      const c = cols.find(c => c.cx > it.x);
      return c ? c.key : cols[cols.length - 1].key;
    };

    let last = null;
    for (const l of lines.slice(hIdx + 1)) {
      const first = l.items[0];
      if (DATE_RE.test(first.str)) {
        const row = { date: first.str, type: '', subject: '', assignment: '', notes: '' };
        for (const it of l.items.slice(1)) {
          const k = colOf(it);
          if (k === 'date') continue;
          row[k] = (row[k] ? row[k] + ' ' : '') + it.str;
        }
        out.rows.push(row);
        last = { row, y: l.y };
      } else if (last && last.y - l.y < 16 && l.items.every(it => colOf(it) === 'assignment' || colOf(it) === 'notes' || colOf(it) === 'type')) {
        for (const it of l.items) {
          const k = colOf(it);
          last.row[k] = (last.row[k] ? last.row[k] + ' ' : '') + it.str;
        }
        last.y = l.y;
      } else {
        last = null;
      }
    }
    out.ok = true;
    return out;
  }

  function mergePages(pages) {
    const students = [];
    let cur = null;
    pages.forEach((p, i) => {
      const sameAsCur = cur && (!p.name || (p.name === cur.name && (p.course || cur.course) === cur.course));
      if (sameAsCur) {
        cur.rows.push(...p.rows);
        cur.pages.push(i + 1);
      } else {
        cur = { name: p.name, grade: p.grade, course: p.course, period: p.period, rows: [...p.rows], pages: [i + 1] };
        students.push(cur);
      }
    });
    return students;
  }

  function parseDate(s) {
    const m = s && s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return m ? new Date(+m[3], +m[1] - 1, +m[2]) : null;
  }

  const api = { toLines, parsePage, mergePages, parseDate, DATE_RE };
  if (typeof module !== 'undefined') module.exports = api; else root.MWParser = api;
})(this);
