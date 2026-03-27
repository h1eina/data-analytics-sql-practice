// Data Analytics Practice App - Main Application Logic
let db = null;
let SQL_ENGINE = null;
let editor = null;
let currentQuestionIndex = 0;
let timerInterval = null;
let elapsedSeconds = 0;
let savedCode = {};
let currentEnv = 'mysql';

// Initialize the application
async function initApp() {
  try {
    console.log('[DA-Practice] Initializing... QUESTIONS array has', typeof QUESTIONS !== 'undefined' ? QUESTIONS.length : 'UNDEFINED', 'items');
    await initSQL();
    console.log('[DA-Practice] SQL engine ready');
    initEditor();
    console.log('[DA-Practice] Editor ready');
    initTimer();
    initEventListeners();
    console.log('[DA-Practice] Event listeners attached');
    loadQuestion(0);
    console.log('[DA-Practice] First question loaded');
  } catch (err) {
    console.error('[DA-Practice] INIT ERROR:', err);
    document.body.innerHTML = '<div style="color:red;padding:40px;font-family:monospace;"><h2>Initialization Error</h2><pre>' + err.stack + '</pre></div>';
  }
}

// Initialize SQL.js (in-browser SQLite)
async function initSQL() {
  SQL_ENGINE = await initSqlJs({
    locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${file}`
  });
  db = new SQL_ENGINE.Database();
}

// ============ SQL FORMATTER ============
function formatSQL(sql) {
  if (!sql || sql.trim().startsWith('/*')) return sql;
  let s = sql.trim();
  // Preserve string literals
  const strings = [];
  s = s.replace(/'([^'\\]|\\.)*'/g, (m) => { strings.push(m); return `__S${strings.length - 1}__`; });
  // Preserve function calls with parens so we don't break them
  // E.g. SUM(...), COUNT(...), ROUND(...), COALESCE(...), etc.
  const funcs = [];
  function extractFuncs(str) {
    // Repeatedly extract innermost func(...) that has no nested parens
    let changed = true;
    while (changed) {
      changed = false;
      str = str.replace(/([A-Z_][A-Z0-9_]*)\(([^()]*)\)/gi, (m, fn, args) => {
        funcs.push(fn + '(' + args + ')');
        changed = true;
        return `__F${funcs.length - 1}__`;
      });
    }
    return str;
  }
  s = extractFuncs(s);
  // Collapse whitespace
  s = s.replace(/\s+/g, ' ');
  // Newline before major keywords — use placeholder to avoid double-matching
  // Step 1: compound keywords first (replace with placeholder)
  const compounds = [
    'LEFT OUTER JOIN','RIGHT OUTER JOIN','FULL OUTER JOIN',
    'LEFT JOIN','RIGHT JOIN','INNER JOIN','CROSS JOIN','FULL JOIN',
    'UNION ALL','GROUP BY','ORDER BY','INSERT INTO','DELETE FROM'
  ];
  for (let i = 0; i < compounds.length; i++) {
    const re = new RegExp(' (' + compounds[i] + ')\\b', 'gi');
    s = s.replace(re, `\n__KW${i}__`);
  }
  // Step 2: single keywords
  const singles = ['SELECT','FROM','WHERE','HAVING','LIMIT','OFFSET',
    'JOIN','UNION','EXCEPT','INTERSECT','UPDATE','SET','VALUES','WITH'];
  for (const kw of singles) {
    const re = new RegExp(' (' + kw + ')\\b', 'gi');
    s = s.replace(re, '\n$1');
  }
  // Step 3: restore compound keywords
  for (let i = 0; i < compounds.length; i++) {
    s = s.replace(new RegExp(`__KW${i}__`, 'g'), compounds[i]);
  }
  // AND / OR → newline + indent
  s = s.replace(/ (AND|OR) /gi, '\n  $1 ');
  // ON → newline + indent
  s = s.replace(/ (ON) /gi, '\n  $1 ');
  // Commas in SELECT → newline + indent (find each SELECT...FROM block)
  s = s.replace(/(SELECT(?:\s+DISTINCT)?)\s+([\s\S]*?)(\nFROM\b)/gi, (_, sel, cols, frm) => {
    const parts = cols.split(',').map(p => p.trim()).filter(Boolean);
    return sel + '\n  ' + parts.join(',\n  ') + '\n' + frm.trim();
  });
  // CTE: keep AS ( on same line
  s = s.replace(/\n(AS)\s*\(/gi, ' AS (');
  // CTE separator: ), followed by next CTE name → put ) on own line
  s = s.replace(/\)\s*,\s*([a-zA-Z_])/g, '\n),\n$1');
  // Indent lines inside CTE parens
  const lines = s.split('\n');
  let depth = 0;
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const clean = t.replace(/__[SF]\d+__/g, '');
    const opens = (clean.match(/\(/g) || []).length;
    const closes = (clean.match(/\)/g) || []).length;
    if (t.startsWith(')')) depth = Math.max(0, depth - 1);
    const indent = depth > 0 ? '  '.repeat(depth) : '';
    out.push(indent + t);
    depth = Math.max(0, depth + opens - closes);
  }
  s = out.join('\n');
  // Restore functions (innermost first, reverse order)
  let prev = '';
  while (prev !== s) {
    prev = s;
    s = s.replace(/__F(\d+)__/g, (_, i) => funcs[parseInt(i)]);
  }
  // Restore strings
  s = s.replace(/__S(\d+)__/g, (_, i) => strings[parseInt(i)]);
  return s.trim();
}

// Initialize CodeMirror editor
function initEditor() {
  editor = CodeMirror.fromTextArea(document.getElementById('codeEditor'), {
    mode: 'text/x-mysql',
    theme: 'material-darker',
    lineNumbers: true,
    matchBrackets: true,
    autoCloseBrackets: true,
    indentWithTabs: false,
    indentUnit: 2,
    tabSize: 2,
    lineWrapping: false,
    extraKeys: {
      'Ctrl-Space': 'autocomplete',
      'Cmd-Enter': () => runTests(),
      'Ctrl-Enter': () => runTests()
    },
    hintOptions: { tables: {} }
  });
  editor.setSize('100%', '100%');
}

// Timer
function initTimer() {
  timerInterval = setInterval(() => {
    elapsedSeconds++;
    const h = String(Math.floor(elapsedSeconds / 3600)).padStart(2, '0');
    const m = String(Math.floor((elapsedSeconds % 3600) / 60)).padStart(2, '0');
    const s = String(elapsedSeconds % 60).padStart(2, '0');
    document.getElementById('timer').textContent = `${h}:${m}:${s}`;
  }, 1000);
}

// Event Listeners
function initEventListeners() {
  document.getElementById('prevQuestion').addEventListener('click', () => navigateQuestion(-1));
  document.getElementById('nextQuestion').addEventListener('click', () => navigateQuestion(1));
  document.getElementById('runTestsBtn').addEventListener('click', runTests);
  document.getElementById('submitBtn').addEventListener('click', submitSolution);
  document.getElementById('resetBtn').addEventListener('click', resetCode);
  document.getElementById('viewDbBtn').addEventListener('click', showDbModal);
  document.getElementById('collapseLeft').addEventListener('click', toggleLeftPanel);

  // Environment selector
  document.getElementById('envSelect').addEventListener('change', (e) => {
    currentEnv = e.target.value;
    const modeMap = { mysql: 'text/x-mysql', postgresql: 'text/x-pgsql', sqlite: 'text/x-sqlite' };
    editor.setOption('mode', modeMap[currentEnv] || 'text/x-mysql');
    document.getElementById('mainTab').textContent = `main.${currentEnv === 'postgresql' ? 'pgsql' : currentEnv}`;
  });

  // MORE button - scroll to constraints/bottom of question
  document.getElementById('moreBtn').addEventListener('click', () => {
    const panel = document.querySelector('.panel-content');
    panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
  });

  // Rationale button
  document.getElementById('rationaleBtn').addEventListener('click', showRationale);
  document.getElementById('rationaleClose').addEventListener('click', hideRationale);

  // Settings button - show settings modal
  document.getElementById('settingsBtn').addEventListener('click', showSettingsModal);

  // Saved tab - show saved code
  document.getElementById('savedTab').addEventListener('click', toggleSavedTab);
  document.getElementById('mainTab').addEventListener('click', () => {
    document.getElementById('savedTab').classList.remove('active');
    document.getElementById('mainTab').classList.add('active');
    loadQuestion(currentQuestionIndex);
  });

  // Sidebar tabs
  document.querySelectorAll('.sidebar-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      document.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (tab === 'desc') loadQuestion(currentQuestionIndex);
      else if (tab === 'info') showInfoPanel();
      else if (tab === 'settings') showSettingsModal();
    });
  });

  // Panel resizer
  initResizer();
}

function showRationale() {
  console.log('[DA-Practice] showRationale called for Q', currentQuestionIndex + 1);
  const q = QUESTIONS[currentQuestionIndex];
  const panel = document.getElementById('rationalePanel');
  const content = document.getElementById('rationaleContent');
  if (!panel) { console.error('rationalePanel not found!'); return; }
  if (!content) { console.error('rationaleContent not found!'); return; }
  if (q.rationale) {
    content.innerHTML = q.rationale;
  } else {
    content.innerHTML = '<p style="color:var(--text-muted);">No rationale available for this question yet.</p>';
  }
  panel.style.display = 'flex';
  console.log('[DA-Practice] rationalePanel display set to flex, computed:', window.getComputedStyle(panel).display);
}

function hideRationale() {
  document.getElementById('rationalePanel').style.display = 'none';
}

function showInfoPanel() {
  const q = QUESTIONS[currentQuestionIndex];
  document.getElementById('questionContent').innerHTML = `
    <h2 style="color:var(--text-bright);font-size:18px;margin-bottom:16px;">Question Info</h2>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Title:</strong> <span>${q.title}</span></div>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Difficulty:</strong> <span>${q.difficulty}</span></div>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Category:</strong> <span>${q.category}</span></div>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Question:</strong> <span>${currentQuestionIndex + 1} of ${QUESTIONS.length}</span></div>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Environment:</strong> <span>${currentEnv.toUpperCase()}</span></div>
    <div style="margin-bottom:12px;"><strong style="color:var(--accent-blue);">Tables:</strong> <span>${q.schema ? q.schema.length + ' columns' : 'N/A'}</span></div>
    <hr style="border-color:var(--border-color);margin:16px 0;">
    <p style="color:var(--text-muted);font-size:12px;">Tip: All queries run against an in-browser SQLite engine. Syntax differences between MySQL/PostgreSQL/SQLite are cosmetic in this practice environment.</p>
  `;
}

function showSettingsModal() {
  let modal = document.getElementById('settingsModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'settingsModal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }
  modal.innerHTML = `<div class="modal">
    <button class="modal-close" onclick="this.closest('.modal-overlay').classList.remove('active')">&times;</button>
    <div class="modal-title">⚙ Settings</div>
    <div style="margin-bottom:16px;">
      <label style="color:var(--text-secondary);font-size:12px;display:block;margin-bottom:6px;">SQL Environment</label>
      <select id="settingsEnv" style="background:var(--bg-tertiary);border:1px solid var(--border-color);color:var(--text-bright);padding:6px 12px;border-radius:4px;font-size:13px;width:100%;">
        <option value="mysql" ${currentEnv==='mysql'?'selected':''}>MySQL</option>
        <option value="postgresql" ${currentEnv==='postgresql'?'selected':''}>PostgreSQL</option>
        <option value="sqlite" ${currentEnv==='sqlite'?'selected':''}>SQLite</option>
      </select>
    </div>
    <div style="margin-bottom:16px;">
      <label style="color:var(--text-secondary);font-size:12px;display:block;margin-bottom:6px;">Editor Font Size</label>
      <input type="range" min="11" max="20" value="13" id="fontSizeSlider" style="width:100%;">
      <span id="fontSizeLabel" style="color:var(--text-muted);font-size:11px;">13px</span>
    </div>
    <div style="margin-bottom:16px;">
      <label style="color:var(--text-secondary);font-size:12px;display:block;margin-bottom:6px;">Timer</label>
      <button class="btn-secondary" onclick="elapsedSeconds=0;document.getElementById('timer').textContent='00:00:00';">Reset Timer</button>
    </div>
    <div style="text-align:right;">
      <button class="btn-primary" onclick="applySettings();this.closest('.modal-overlay').classList.remove('active');">Apply</button>
    </div>
  </div>`;
  modal.classList.add('active');
  // Wire up font size slider
  setTimeout(() => {
    const slider = document.getElementById('fontSizeSlider');
    if (slider) {
      slider.addEventListener('input', () => {
        document.getElementById('fontSizeLabel').textContent = slider.value + 'px';
      });
    }
  }, 50);
}

function applySettings() {
  const envSel = document.getElementById('settingsEnv');
  if (envSel) {
    currentEnv = envSel.value;
    document.getElementById('envSelect').value = currentEnv;
    const modeMap = { mysql: 'text/x-mysql', postgresql: 'text/x-pgsql', sqlite: 'text/x-sqlite' };
    editor.setOption('mode', modeMap[currentEnv] || 'text/x-mysql');
    document.getElementById('mainTab').textContent = `main.${currentEnv === 'postgresql' ? 'pgsql' : currentEnv}`;
  }
  const slider = document.getElementById('fontSizeSlider');
  if (slider) {
    document.querySelector('.CodeMirror').style.fontSize = slider.value + 'px';
    editor.refresh();
  }
}

function toggleSavedTab() {
  document.getElementById('mainTab').classList.remove('active');
  document.getElementById('savedTab').classList.add('active');
  const q = QUESTIONS[currentQuestionIndex];
  editor.setValue(formatSQL(q.solutionSQL));
}

function navigateQuestion(dir) {
  const newIndex = currentQuestionIndex + dir;
  if (newIndex >= 0 && newIndex < QUESTIONS.length) {
    savedCode[currentQuestionIndex] = editor.getValue();
    loadQuestion(newIndex);
  }
}

function loadQuestion(index) {
  currentQuestionIndex = index;
  const q = QUESTIONS[index];
  document.getElementById('questionCounter').textContent = `${index + 1} / ${QUESTIONS.length}`;
  document.getElementById('mainTab').textContent = `main.mysql`;
  renderQuestionContent(q);
  if (savedCode[index]) {
    editor.setValue(formatSQL(savedCode[index]));
  } else {
    editor.setValue(formatSQL(q.starterCode));
  }
  document.getElementById('testsContent').innerHTML = '<div class="tests-placeholder">Click "RUN TESTS" to execute your query</div>';
  document.getElementById('testScore').textContent = '';
  document.getElementById('testScore').className = 'test-score';
  setupDatabase(q);
  setTimeout(() => editor.refresh(), 10);
}

function setupDatabase(q) {
  if (db) { try { db.close(); } catch(e) {} }
  db = new SQL_ENGINE.Database();
  try {
    const statements = q.setupSQL.split(';').filter(s => s.trim());
    statements.forEach(s => db.run(s + ';'));
  } catch(e) {
    console.error('DB setup error:', e);
  }
}

function renderQuestionContent(q) {
  const diffColors = { Easy: '#98c379', Medium: '#e5c07b', Hard: '#e06c75' };
  let html = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
      <span style="background:${diffColors[q.difficulty]}22;color:${diffColors[q.difficulty]};padding:2px 10px;border-radius:12px;font-size:11px;font-weight:600;">${q.difficulty}</span>
      <span style="color:#7f848e;font-size:11px;">${q.category}</span>
    </div>
    <ul class="question-bullets">
      ${q.schema.map(s => `<li><code>${s.name}</code> (${s.type}) — ${s.desc}</li>`).join('')}
    </ul>
    <div class="task-section">
      <h2 class="task-title">Task</h2>
      <div class="task-description">${q.taskDescription}</div>
    </div>
    <div class="example-section">
      <h2 class="example-title">Example</h2>
      <p class="example-subtitle">Given a <code>${q.exampleInput.tableName}</code> table:</p>
      ${renderTable(q.exampleInput.columns, q.exampleInput.rows)}
      <p class="example-subtitle" style="margin-top:16px;">the output should be:</p>
      ${renderTable(q.exampleOutput.columns, q.exampleOutput.rows)}
    </div>
    <ul class="constraints-list">
      ${q.constraints.map(c => `<li>${c}</li>`).join('')}
    </ul>`;
  document.getElementById('questionContent').innerHTML = html;
}

function renderTable(columns, rows) {
  return `<div class="data-table-wrapper"><table class="data-table">
    <thead><tr>${columns.map(c => `<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r,i) => `<tr>${r.map(v => `<td>${v === null ? 'NULL' : v}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

function resetCode() {
  const q = QUESTIONS[currentQuestionIndex];
  editor.setValue(formatSQL(q.starterCode));
  savedCode[currentQuestionIndex] = q.starterCode;
}

// ============ TEST RUNNER ============
function runTests() {
  const q = QUESTIONS[currentQuestionIndex];
  const userSQL = editor.getValue().trim();
  if (!userSQL || userSQL.startsWith('/*')) {
    showTestError('Please write your SQL query before running tests.');
    return;
  }

  // Re-setup database fresh
  setupDatabase(q);

  let userResults;
  try {
    userResults = db.exec(userSQL);
  } catch(e) {
    showTestError(`SQL Error: ${e.message}`);
    return;
  }

  if (!userResults || userResults.length === 0) {
    showTestError('Your query returned no results. Make sure your SELECT statement is correct.');
    return;
  }

  const result = userResults[userResults.length - 1]; // last statement result
  const userColumns = result.columns.map(c => c.toLowerCase());
  const userRows = result.values;

  let passedCount = 0;
  const totalTests = q.tests.length;
  let testResultsHTML = '';

  q.tests.forEach((test, i) => {
    const expected = test.expectedRows;
    const tolerance = test.tolerance || 0;
    let passed = true;
    let errorMsg = '';

    // Check row count
    if (userRows.length !== expected.length) {
      passed = false;
      errorMsg = `Expected ${expected.length} rows, got ${userRows.length} rows.`;
    } else {
      // Compare each row
      for (let r = 0; r < expected.length; r++) {
        for (let c = 0; c < expected[r].length; c++) {
          const exp = expected[r][c];
          const got = userRows[r] ? userRows[r][c] : undefined;
          if (!valuesMatch(exp, got, tolerance)) {
            passed = false;
            errorMsg = `Row ${r+1}, Col ${c+1}: expected "${exp}" but got "${got}"`;
            break;
          }
        }
        if (!passed) break;
      }
    }

    if (passed) passedCount++;

    testResultsHTML += `
      <div class="test-item ${passed ? 'passed' : 'failed'}">
        <div class="test-item-header">
          <span class="test-name">${test.name}</span>
          <span class="test-status ${passed ? 'pass' : 'fail'}">${passed ? '✓ PASSED' : '✗ FAILED'}</span>
        </div>
        <div class="test-details">${test.description}</div>
        ${!passed ? `<div class="test-error">${errorMsg}</div>` : ''}
        ${passed ? '' : renderExpectedVsActual(test.expectedColumns || test.expectedRows[0]?.map((_,i)=>`col${i+1}`), expected, userColumns, userRows)}
      </div>`;
  });

  // Show your result table
  testResultsHTML += `
    <div style="margin-top:12px;">
      <div style="font-size:11px;font-weight:600;color:#abb2bf;margin-bottom:6px;">YOUR OUTPUT:</div>
      ${renderResultTable(userColumns, userRows)}
    </div>`;

  document.getElementById('testsContent').innerHTML = testResultsHTML;
  const scoreEl = document.getElementById('testScore');
  scoreEl.textContent = `${passedCount}/${totalTests}`;
  scoreEl.className = `test-score ${passedCount === totalTests ? 'pass' : 'fail'}`;
}

function valuesMatch(expected, actual, tolerance) {
  if (expected === null && actual === null) return true;
  if (expected === null || actual === null) return false;
  if (typeof expected === 'number' && typeof actual === 'number') {
    return Math.abs(expected - actual) <= (tolerance || 0.001);
  }
  return String(expected).toLowerCase() === String(actual).toLowerCase();
}

function showTestError(msg) {
  document.getElementById('testsContent').innerHTML = `<div class="test-item failed">
    <div class="test-item-header"><span class="test-name">Error</span><span class="test-status fail">✗ ERROR</span></div>
    <div class="test-error">${msg}</div></div>`;
  document.getElementById('testScore').textContent = '0/1';
  document.getElementById('testScore').className = 'test-score fail';
}

function renderExpectedVsActual(expCols, expRows, actCols, actRows) {
  return `<div style="display:flex;gap:12px;margin-top:8px;"><div style="flex:1;">
    <div style="font-size:10px;color:#7f848e;margin-bottom:4px;">EXPECTED:</div>
    ${renderResultTable(expCols || [], expRows)}
  </div><div style="flex:1;">
    <div style="font-size:10px;color:#7f848e;margin-bottom:4px;">YOUR OUTPUT:</div>
    ${renderResultTable(actCols, actRows)}
  </div></div>`;
}

function renderResultTable(columns, rows) {
  if (!rows || rows.length === 0) return '<div style="color:#5c6370;font-size:11px;">No results</div>';
  return `<div class="result-table-wrapper"><table class="result-table">
    <thead><tr>${(columns || []).map(c => `<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.slice(0, 20).map(r => `<tr>${(r || []).map(v => `<td>${v === null ? 'NULL' : v}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>${rows.length > 20 ? `<div style="color:#5c6370;font-size:10px;padding:4px;">... and ${rows.length - 20} more rows</div>` : ''}</div>`;
}

// ============ SUBMIT ============
function submitSolution() {
  // Run tests first
  runTests();
  const scoreEl = document.getElementById('testScore');
  const scoreText = scoreEl.textContent;
  if (!scoreText) return;

  const [passed, total] = scoreText.split('/').map(Number);
  const pct = Math.round((passed / total) * 100);

  // Create modal
  let modal = document.getElementById('submitModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'submitModal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }

  const scoreClass = pct === 100 ? 'perfect' : pct >= 50 ? 'partial' : 'low';
  const messages = {
    perfect: '🎉 Perfect score! You nailed it!',
    partial: '💪 Good effort! Review the failed tests and try again.',
    low: '📝 Keep practicing! Check the expected output carefully.'
  };

  modal.innerHTML = `<div class="modal">
    <button class="modal-close" onclick="this.closest('.modal-overlay').classList.remove('active')">&times;</button>
    <div class="submit-result">
      <div class="submit-score ${scoreClass}">${pct}%</div>
      <div style="font-size:14px;color:#abb2bf;margin-bottom:4px;">${passed}/${total} tests passed</div>
      <div class="submit-message">${messages[scoreClass]}</div>
      <div class="submit-actions">
        <button class="btn-secondary" onclick="document.getElementById('submitModal').classList.remove('active')">Close</button>
        ${pct < 100 ? `<button class="btn-primary" onclick="document.getElementById('submitModal').classList.remove('active');showSolution()">View Solution</button>` : ''}
        ${pct === 100 && currentQuestionIndex < QUESTIONS.length - 1 ? `<button class="btn-primary" onclick="document.getElementById('submitModal').classList.remove('active');navigateQuestion(1)">Next Question →</button>` : ''}
      </div>
    </div>
  </div>`;
  modal.classList.add('active');
}

function showSolution() {
  const q = QUESTIONS[currentQuestionIndex];
  editor.setValue(formatSQL(q.solutionSQL));
}

// ============ VIEW DB ============
function showDbModal() {
  const q = QUESTIONS[currentQuestionIndex];
  setupDatabase(q);

  let tables;
  try {
    tables = db.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;");
  } catch(e) { return; }

  let modal = document.getElementById('dbModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'dbModal';
    modal.className = 'modal-overlay';
    document.body.appendChild(modal);
  }

  let tablesHTML = '';
  if (tables.length > 0) {
    tables[0].values.forEach(([tableName]) => {
      const data = db.exec(`SELECT * FROM ${tableName};`);
      if (data.length > 0) {
        tablesHTML += `<h3 style="color:#e6e8eb;margin:16px 0 8px;font-size:14px;">${tableName}</h3>`;
        tablesHTML += renderResultTable(data[0].columns, data[0].values);
      }
    });
  }

  modal.innerHTML = `<div class="modal">
    <button class="modal-close" onclick="this.closest('.modal-overlay').classList.remove('active')">&times;</button>
    <div class="modal-title">Database Tables</div>
    ${tablesHTML}
  </div>`;
  modal.classList.add('active');
}

// ============ TOGGLE LEFT PANEL ============
function toggleLeftPanel() {
  const leftPanel = document.getElementById('leftPanel');
  const collapseBtn = document.getElementById('collapseLeft');
  if (leftPanel.classList.contains('collapsed')) {
    leftPanel.classList.remove('collapsed');
    leftPanel.style.width = '';
    leftPanel.style.minWidth = '';
    leftPanel.style.overflow = '';
    collapseBtn.textContent = '«';
  } else {
    leftPanel.classList.add('collapsed');
    leftPanel.style.width = '0px';
    leftPanel.style.minWidth = '0px';
    leftPanel.style.overflow = 'hidden';
    collapseBtn.textContent = '»';
  }
  setTimeout(() => editor.refresh(), 100);
}

// ============ PANEL RESIZER ============
function initResizer() {
  const resizer = document.getElementById('resizer');
  const leftPanel = document.getElementById('leftPanel');
  const rightPanel = document.getElementById('rightPanel');
  if (!resizer || !leftPanel || !rightPanel) return;

  let startX, startWidth;

  resizer.addEventListener('mousedown', (e) => {
    startX = e.clientX;
    startWidth = leftPanel.getBoundingClientRect().width;
    resizer.classList.add('active');
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    e.preventDefault();
  });

  function onMouseMove(e) {
    const dx = e.clientX - startX;
    const newWidth = Math.max(280, Math.min(600, startWidth + dx));
    leftPanel.style.width = newWidth + 'px';
  }

  function onMouseUp() {
    resizer.classList.remove('active');
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', onMouseUp);
    editor.refresh();
  }
}

// ============ INIT ============
document.addEventListener('DOMContentLoaded', initApp);
