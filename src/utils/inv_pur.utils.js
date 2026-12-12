function toSqlDate(val) {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function normalizeBinGroup(raw = '') {
  const cleaned = String(raw).trim();
  if (!cleaned) return '';
  const m = cleaned.match(/(L\d+)[\s\-/]*(S\d+)/i);
  if (m) return `${m[1].toUpperCase()}-${m[2].toUpperCase()}`;
  return cleaned.replace(/[\s\-/]*ALL$/i, '').replace(/-+$/, '');
}

function colLettersToIndex(letters) {
  let col = 0;
  for (const ch of String(letters).toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return col - 1;
}

function looksLikeFormulaOrSummary(text = '') {
  const t = String(text).trim();
  if (!t) return false;
  const u = t.toUpperCase();
  return (
    t.startsWith('=') ||
    u.startsWith('IF(') ||
    u.startsWith('SUM(') ||
    u.includes('!') ||
    u.includes('CLOSING STOCK VALUE') ||
    u.includes('CALENDAR YEAR')
  );
}

function parseExcelInt(raw, fallback = 0) {
  const cleaned = String(raw || '').replace(/[^0-9.-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function parseExcelDouble(raw, fallback = 0.0) {
  const cleaned = String(raw || '').replace(/[^0-9.-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function parseExcelDateSql(raw, fallbackNow = true) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return fallbackNow ? toSqlDate(new Date()) : null;

  const serial = Number(cleaned);
  if (Number.isFinite(serial) && serial >= 25000 && serial <= 80000) {
    const base = new Date(Date.UTC(1899, 11, 30));
    const dt = new Date(base.getTime() + Math.round(serial * 86400000));
    return toSqlDate(dt);
  }

  const m = cleaned.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (m) {
    const p1 = parseInt(m[1], 10);
    const p2 = parseInt(m[2], 10);
    let yr = parseInt(m[3], 10);
    if (yr < 100) yr += 2000;
    let day = p1;
    let month = p2;
    if (p2 > 12) {
      month = p1;
      day = p2;
    } else if (cleaned.includes('/') && m[3].length === 2 && p1 <= 12) {
      month = p1;
      day = p2;
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return toSqlDate(new Date(Date.UTC(yr, month - 1, day)));
    }
  }

  const parsed = toSqlDate(cleaned);
  return parsed || (fallbackNow ? toSqlDate(new Date()) : null);
}

function pickField(rowMap, keys) {
  for (const k of keys) {
    if (rowMap[k] && String(rowMap[k]).trim()) {
      return String(rowMap[k]).trim();
    }
  }
  return '';
}

module.exports = {
  toSqlDate,
  normalizeBinGroup,
  colLettersToIndex,
  looksLikeFormulaOrSummary,
  parseExcelInt,
  parseExcelDouble,
  parseExcelDateSql,
  pickField,
};
