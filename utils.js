// utils.js — shared helpers
const fs   = require('fs');
const path = require('path');

const PROGRESS_FILE = path.join(__dirname, 'progress.json');

function loadProgress() {
  if (fs.existsSync(PROGRESS_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    } catch (e) {
      console.warn('[Progress] Could not parse progress.json — starting fresh');
    }
  }
  return {
    date:        new Date().toISOString().slice(0, 10),
    rowsToday:   0,
    completed:   [],   // HS codes fully done
    inProgress:  {},   // { hsCode: nextPageNumber } for partial runs
  };
}

function saveProgress(progress) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

// Append rows to a CSV file.
// writesHeader=true on the first write for a given HS code.
function appendRawRows(filePath, rows, columns, writeHeader) {
  if (rows.length === 0) return;
  const lines = [];
  if (writeHeader) {
    lines.push(columns.map(c => `"${c}"`).join(','));
  }
  for (const row of rows) {
    const cells = columns.map(col => {
      const val = String(row[col] ?? '-').replace(/"/g, '""');
      return `"${val}"`;
    });
    lines.push(cells.join(','));
  }
  fs.appendFileSync(filePath, lines.join('\n') + '\n');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function jitter(baseMs, spreadMs) {
  return baseMs + (Math.random() * 2 - 1) * spreadMs;
}

// ─── Category-aware progress (for Turkey multi-category scraper) ─────────────

function categoryProgressFile(categoryKey) {
  return path.join(__dirname, `progress_turkey_${categoryKey}.json`);
}

function loadCategoryProgress(categoryKey) {
  const file = categoryProgressFile(categoryKey);
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  }
  return {
    date: new Date().toISOString().slice(0, 10),
    rowsToday: 0,
    completedChapters: [],
    inProgressChapter: null,
    inProgressBatch: 0,
    inProgressPage: 0,
    totalRows: 0,
  };
}

function saveCategoryProgress(categoryKey, progress) {
  fs.writeFileSync(categoryProgressFile(categoryKey), JSON.stringify(progress, null, 2));
}

function loadGlobalDailyRows() {
  const today = new Date().toISOString().slice(0, 10);
  let total = 0;
  const files = fs.readdirSync(__dirname).filter(f => f.startsWith('progress_turkey_') && f.endsWith('.json'));
  for (const f of files) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
      if (p.date === today) total += (p.rowsToday || 0);
    } catch {}
  }
  return total;
}

module.exports = {
  loadProgress, saveProgress, appendRawRows, sleep, jitter,
  loadCategoryProgress, saveCategoryProgress, loadGlobalDailyRows,
};
