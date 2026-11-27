/**
 * Small working apps, composed from a brief.
 *
 * The page builder makes documents: a landing page, a portfolio, a menu. This
 * module makes tools that do something — a task list, notes, a calculator, a
 * timer, an expense tracker, a habit tracker. Each app is one self-contained
 * HTML file with inline CSS and vanilla JavaScript: no build step, no network,
 * no outside files, and it runs inside the sandboxed preview.
 *
 * The six named tools below have purpose-built controls. A clear request for a
 * collection-shaped tool (inventory, CRM, bookings, reading list and similar)
 * gets the general data app at the bottom, with fields inferred from the brief.
 * Games, invoices, login flows and other unsupported software are still left to
 * an honest clarification instead of a fake working app.
 */

import { businessName, accentFor, escapeHtml } from './templates.js';

const QUESTION_START =
  /^(how|what|why|when|where|who|which|can|should|is|are|do|does|did|will|would|could)\b/i;
const BUILD_INTENT =
  /\b(?:build|make|create|design|develop|code|need|want|give\s+me|put\s+together|set\s+up)\b/i;
const PAGE_NOUN =
  /\b(?:website|web\s*site|webpage|web\s*page|homepage|home\s*page|landing\s+page|portfolio|blog)\b/i;

function tint(hex) {
  const value = hex.replace('#', '');
  const parts = [0, 2, 4].map((start) => parseInt(value.slice(start, start + 2), 16));
  const mixed = parts.map((part) => Math.round(part + (255 - part) * 0.86));
  return `#${mixed.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

const GENERIC_NAME_WORD =
  /^(?:my|our|the|a|an|task|tasks|to-?do|note|notes|calculator|timer|pomodoro|expense|expenses|spending|budget|habit|habits|app|application|tool|tracker|list|simple|small|little|new|ui|ux|chat|chats|messaging|messages?|inbox|interface|screen|mockup|dms?)$/i;

function cleanName(value) {
  const name = String(value || '')
    .replace(/[.,;:!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return null;
  if (name.split(/\s+/).every((word) => GENERIC_NAME_WORD.test(word))) return null;
  return name;
}

/** Shared chrome. Every app uses the same type scale, focus ring and card. */
function shell({ title, label, lede, accent, width, body, script }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      --accent: ${accent};
      --soft: ${tint(accent)};
      --ink: #1c2128;
      --muted: #5c6673;
      --line: rgba(28, 33, 40, .14);
      --card: #ffffff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      line-height: 1.5;
      color: var(--ink);
      background: linear-gradient(160deg, var(--soft), #f7f7f5 42%, #ffffff);
    }
    .shell { max-width: 760px; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
    header { margin-bottom: 1.75rem; }
    .eyebrow {
      margin: 0 0 .5rem;
      text-transform: uppercase;
      letter-spacing: .14em;
      font-size: .7rem;
      font-weight: 700;
      color: var(--muted);
    }
    h1 { margin: 0 0 .5rem; font-size: clamp(1.8rem, 4vw, 2.6rem); line-height: 1.1; }
    .lede { margin: 0; max-width: 56ch; color: var(--muted); }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 1.25rem;
      box-shadow: 0 10px 30px rgba(28, 33, 40, .06);
    }
    .row { display: flex; gap: .6rem; }
    .stack { display: grid; gap: .6rem; }
    .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: .6rem; }
    .field { display: grid; gap: .25rem; color: var(--muted); font-size: .8rem; }
    .field input { color: var(--ink); }
    .row input { flex: 1 1 auto; min-width: 0; }
    button, input, textarea { font: inherit; }
    button { cursor: pointer; }
    input[type="text"], input[type="number"], textarea {
      width: 100%;
      padding: .7rem .8rem;
      color: var(--ink);
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 10px;
    }
    textarea { resize: vertical; }
    .primary {
      padding: .7rem 1.1rem;
      font-weight: 650;
      color: #fff;
      background: var(--accent);
      border: 1px solid var(--accent);
      border-radius: 10px;
    }
    .primary:hover { filter: brightness(.95); }
    .ghost {
      padding: .45rem .7rem;
      color: var(--ink);
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 9px;
    }
    .ghost:hover { border-color: var(--accent); }
    .ghost.is-on { color: #fff; background: var(--accent); border-color: var(--accent); }
    :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
      border: 0;
    }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin: 1rem 0; }
    .count { margin-left: auto; font-size: .8rem; color: var(--muted); }
    .list { margin: 0; padding: 0; list-style: none; display: grid; gap: .5rem; }
    .item {
      display: flex;
      align-items: center;
      gap: .75rem;
      padding: .7rem .8rem;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #fff;
    }
    .item .text { flex: 1 1 auto; overflow-wrap: anywhere; }
    .item.is-done .text { color: var(--muted); text-decoration: line-through; }
    .empty { margin: 1rem 0 0; color: var(--muted); font-size: .9rem; }
    .note { margin: 1.5rem 0 0; color: var(--muted); font-size: .8rem; }
    @media (max-width: 560px) {
      .shell { padding: 1.5rem 1rem 3rem; }
      .row { flex-direction: column; }
      .count { margin-left: 0; width: 100%; }
    }
  </style>
</head>
<body>
<div class="shell"${width ? ` style="max-width:${width}px"` : ''}>
  <header>
    <p class="eyebrow">${label}</p>
    <h1>${escapeHtml(title)}</h1>
    <p class="lede">${lede}</p>
  </header>
${body}
</div>
<script>
${script}
</script>
</body>
</html>`;
}

const INTENTS = [
  {
    id: 'todo',
    label: 'Task app',
    defaultTitle: 'Task list',
    features: 'add, complete, filter and delete tasks',
    lede: 'A small task list. Add a task, check it off, and delete it when it is done.',
    pattern:
      /\b(?:to-?do(?:\s+(?:list|app|application|tracker))?|task\s+(?:list|app|application|tracker|manager)|checklist|chore\s+list|shopping\s+list)\b/i,
    body: `
  <main class="card">
    <form id="add-form" class="row">
      <label class="sr-only" for="task">New task</label>
      <input id="task" type="text" placeholder="What needs doing?" autocomplete="off" maxlength="120">
      <button class="primary" type="submit">Add task</button>
    </form>
    <div class="toolbar" role="group" aria-label="Filter tasks">
      <button type="button" class="ghost" data-filter="all" aria-pressed="true">All</button>
      <button type="button" class="ghost" data-filter="open" aria-pressed="false">Open</button>
      <button type="button" class="ghost" data-filter="done" aria-pressed="false">Done</button>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    <ul class="list" id="list"></ul>
    <p class="empty" id="empty">Nothing here yet. Add the first task.</p>
  </main>
  <p class="note">The list lives in this preview only; refreshing starts a clean slate.</p>`,
    script: `
(function () {
  var tasks = [];
  var filter = 'all';
  var form = document.getElementById('add-form');
  var input = document.getElementById('task');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');
  var count = document.getElementById('count');
  var filters = document.querySelectorAll('[data-filter]');

  function visible() {
    return tasks.filter(function (task) {
      if (filter === 'open') return !task.done;
      if (filter === 'done') return task.done;
      return true;
    });
  }

  function draw() {
    list.innerHTML = '';
    var shown = visible();
    empty.style.display = shown.length ? 'none' : 'block';
    var open = tasks.filter(function (task) { return !task.done; }).length;
    count.textContent = tasks.length ? open + ' open / ' + tasks.length + ' total' : '';

    shown.forEach(function (task) {
      var li = document.createElement('li');
      li.className = 'item' + (task.done ? ' is-done' : '');

      var box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = task.done;
      box.setAttribute('aria-label', 'Mark ' + task.text + ' done');
      box.addEventListener('change', function () {
        task.done = box.checked;
        draw();
      });

      var text = document.createElement('span');
      text.className = 'text';
      text.textContent = task.text;

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete ' + task.text);
      remove.addEventListener('click', function () {
        tasks = tasks.filter(function (entry) { return entry !== task; });
        draw();
      });

      li.appendChild(box);
      li.appendChild(text);
      li.appendChild(remove);
      list.appendChild(li);
    });

    filters.forEach(function (button) {
      var on = button.getAttribute('data-filter') === filter;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    tasks.push({ text: text, done: false });
    input.value = '';
    input.focus();
    draw();
  });

  filters.forEach(function (button) {
    button.addEventListener('click', function () {
      filter = button.getAttribute('data-filter');
      draw();
    });
  });

  draw();
})();`,
  },
  {
    id: 'notes',
    label: 'Notes app',
    defaultTitle: 'Notes',
    features: 'write, read and delete notes',
    lede: 'A quiet place for short notes. Write one, read it back, delete it when it is spent.',
    pattern:
      /\b(?:notes?|note[- ]?taking|memo(?:s)?)\s+(?:app|application|tool|pad)\b|\bapp\s+(?:for|to\s+take)\s+notes?\b/i,
    body: `
  <main class="card">
    <form id="add-form" class="stack">
      <label class="sr-only" for="note">New note</label>
      <textarea id="note" rows="3" placeholder="Write a note…" maxlength="600"></textarea>
      <div><button class="primary" type="submit">Add note</button></div>
    </form>
    <ul class="list" id="list" style="margin-top:1rem"></ul>
    <p class="empty" id="empty">No notes yet. The first one can be small.</p>
  </main>
  <p class="note">Notes live in this preview only; refreshing starts a clean slate.</p>`,
    script: `
(function () {
  var notes = [];
  var form = document.getElementById('add-form');
  var input = document.getElementById('note');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');

  function draw() {
    list.innerHTML = '';
    empty.style.display = notes.length ? 'none' : 'block';
    notes.forEach(function (note) {
      var li = document.createElement('li');
      li.className = 'item';
      li.style.alignItems = 'flex-start';

      var text = document.createElement('div');
      text.className = 'text';
      var title = document.createElement('strong');
      title.textContent = note.text.split('\\n')[0].slice(0, 60) || 'Untitled note';
      var body = document.createElement('p');
      body.style.margin = '.25rem 0 0';
      body.style.color = '#5c6673';
      body.textContent = note.text;
      text.appendChild(title);
      if (note.text !== title.textContent) text.appendChild(body);

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete note ' + title.textContent);
      remove.addEventListener('click', function () {
        notes = notes.filter(function (entry) { return entry !== note; });
        draw();
      });

      li.appendChild(text);
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    notes.push({ text: text });
    input.value = '';
    input.focus();
    draw();
  });

  draw();
})();`,
  },
  {
    id: 'calculator',
    label: 'Calculator',
    features: 'add, subtract, multiply and divide with a keyboard or the keypad',
    lede: 'A calculator that works with the keypad or the keyboard.',
    width: 520,
    pattern: /\b(?:calculator|tip\s+calculator)\b/i,
    body: `
  <main class="card" style="padding:1rem">
    <output id="display" class="display" aria-live="polite">0</output>
    <div class="keys" role="group" aria-label="Calculator keys">
      <button type="button" class="ghost" data-key="clear">C</button>
      <button type="button" class="ghost" data-key="back">⌫</button>
      <button type="button" class="ghost" data-key="/">÷</button>
      <button type="button" class="ghost" data-key="*">×</button>
      <button type="button" class="ghost" data-key="7">7</button>
      <button type="button" class="ghost" data-key="8">8</button>
      <button type="button" class="ghost" data-key="9">9</button>
      <button type="button" class="ghost" data-key="-">−</button>
      <button type="button" class="ghost" data-key="4">4</button>
      <button type="button" class="ghost" data-key="5">5</button>
      <button type="button" class="ghost" data-key="6">6</button>
      <button type="button" class="ghost" data-key="+">+</button>
      <button type="button" class="ghost" data-key="1">1</button>
      <button type="button" class="ghost" data-key="2">2</button>
      <button type="button" class="ghost" data-key="3">3</button>
      <button type="button" class="ghost" data-key="=">=</button>
      <button type="button" class="ghost" data-key="0" style="grid-column:span 2">0</button>
      <button type="button" class="ghost" data-key=".">.</button>
    </div>
    <p class="note">Keyboard: digits, + − * /, Enter for equals, Escape to clear.</p>
  </main>`,
    script: `
(function () {
  var current = '0';
  var previous = null;
  var operator = null;
  var fresh = true;
  var display = document.getElementById('display');

  function draw() {
    display.textContent = current;
  }

  function compute() {
    if (operator === null || previous === null) return;
    var left = previous;
    var right = parseFloat(current);
    var result = right;
    if (operator === '+') result = left + right;
    if (operator === '-') result = left - right;
    if (operator === '*') result = left * right;
    if (operator === '/') result = right === 0 ? NaN : left / right;
    if (!isFinite(result)) {
      current = 'Error';
      previous = null;
      operator = null;
      fresh = true;
      return;
    }
    current = String(Math.round(result * 1e10) / 1e10);
    previous = null;
    operator = null;
    fresh = true;
  }

  function press(key) {
    if (/^[0-9]$/.test(key)) {
      if (fresh || current === 'Error') {
        current = key;
        fresh = false;
      } else if (current === '0') {
        current = key;
      } else {
        current += key;
      }
    } else if (key === '.') {
      if (fresh || current === 'Error') {
        current = '0.';
        fresh = false;
      } else if (current.indexOf('.') === -1) {
        current += '.';
      }
    } else if (key === 'clear') {
      current = '0';
      previous = null;
      operator = null;
      fresh = true;
    } else if (key === 'back') {
      if (fresh || current === 'Error') {
        current = '0';
        fresh = true;
      } else {
        current = current.length > 1 ? current.slice(0, -1) : '0';
        if (current === '0') fresh = true;
      }
    } else if (key === '=') {
      compute();
    } else {
      if (operator !== null && !fresh) compute();
      if (current !== 'Error') {
        previous = parseFloat(current);
        operator = key;
        fresh = true;
      }
    }
    draw();
  }

  document.querySelectorAll('[data-key]').forEach(function (button) {
    button.addEventListener('click', function () {
      press(button.getAttribute('data-key'));
    });
  });

  document.addEventListener('keydown', function (event) {
    var key = event.key;
    if (/^[0-9.]$/.test(key)) {
      press(key);
      event.preventDefault();
    } else if (key === '+' || key === '-' || key === '*' || key === '/') {
      press(key);
      event.preventDefault();
    } else if (key === 'Enter' || key === '=') {
      press('=');
      event.preventDefault();
    } else if (key === 'Escape') {
      press('clear');
      event.preventDefault();
    } else if (key === 'Backspace') {
      press('back');
      event.preventDefault();
    }
  });

  draw();
})();`,
  },
  {
    id: 'timer',
    label: 'Timer',
    features: 'set minutes, start, pause and reset a countdown',
    lede: 'Set a length, start the countdown, and give the work your attention.',
    width: 520,
    pattern: /\b(?:timer|pomodoro|countdown)\b/i,
    body: `
  <main class="card" style="text-align:center">
    <output id="clock" class="clock" aria-live="polite">05:00</output>
    <div class="row" style="justify-content:center;margin:1rem 0">
      <label class="sr-only" for="minutes">Minutes</label>
      <input id="minutes" type="number" min="1" max="180" value="5" style="max-width:110px">
      <button type="button" class="primary" id="start">Start</button>
      <button type="button" class="ghost" id="reset">Reset</button>
    </div>
    <p class="empty" id="status">Ready when you are.</p>
    <p class="note">The timer runs in this preview only.</p>
  </main>`,
    script: `
(function () {
  var total = 300;
  var left = total;
  var ticking = null;
  var clock = document.getElementById('clock');
  var minutes = document.getElementById('minutes');
  var start = document.getElementById('start');
  var reset = document.getElementById('reset');
  var status = document.getElementById('status');

  function draw() {
    var safe = Math.max(0, left);
    var mm = String(Math.floor(safe / 60)).padStart(2, '0');
    var ss = String(safe % 60).padStart(2, '0');
    clock.textContent = mm + ':' + ss;
    start.textContent = ticking ? 'Pause' : 'Start';
  }

  function stop() {
    if (ticking) clearInterval(ticking);
    ticking = null;
    draw();
  }

  function readMinutes() {
    var value = parseInt(minutes.value, 10);
    if (!isFinite(value) || value < 1) value = 5;
    if (value > 180) value = 180;
    minutes.value = String(value);
    return value;
  }

  start.addEventListener('click', function () {
    if (ticking) {
      stop();
      status.textContent = 'Paused.';
      return;
    }
    if (left <= 0) left = readMinutes() * 60;
    status.textContent = 'Counting down.';
    ticking = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        left = 0;
        stop();
        status.textContent = 'Time is up.';
      }
      draw();
    }, 1000);
    draw();
  });

  reset.addEventListener('click', function () {
    stop();
    total = readMinutes() * 60;
    left = total;
    status.textContent = 'Ready when you are.';
    draw();
  });

  minutes.addEventListener('change', function () {
    if (ticking) return;
    total = readMinutes() * 60;
    left = total;
    status.textContent = 'Ready when you are.';
    draw();
  });

  draw();
})();`,
  },
  {
    id: 'expenses',
    label: 'Expense tracker',
    defaultTitle: 'Expense tracker',
    features: 'add expenses, see the running total and delete entries',
    lede: 'Write down what you spend, see the total, and remove anything you logged by mistake.',
    pattern:
      /\b(?:expense|spending|budget)\s+(?:tracker|app|application|tool|log)\b|\btrack\s+(?:my\s+|our\s+)?(?:expenses|spending|budget)\b/i,
    body: `
  <main class="card">
    <form id="add-form" class="row">
      <label class="sr-only" for="what">What did you buy?</label>
      <input id="what" type="text" placeholder="Coffee" autocomplete="off" maxlength="80">
      <label class="sr-only" for="amount">Amount</label>
      <input id="amount" type="number" min="0" step="0.01" placeholder="0.00" style="max-width:130px">
      <button class="primary" type="submit">Add</button>
    </form>
    <div class="toolbar" style="margin-bottom:.5rem">
      <span class="count" id="total" aria-live="polite">Total 0.00</span>
    </div>
    <ul class="list" id="list"></ul>
    <p class="empty" id="empty">No expenses yet. Add the first one above.</p>
  </main>
  <p class="note">Entries live in this preview only; refreshing starts a clean slate.</p>`,
    script: `
(function () {
  var expenses = [];
  var form = document.getElementById('add-form');
  var what = document.getElementById('what');
  var amount = document.getElementById('amount');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');
  var total = document.getElementById('total');

  function money(value) {
    return Number(value).toFixed(2);
  }

  function draw() {
    list.innerHTML = '';
    empty.style.display = expenses.length ? 'none' : 'block';
    var sum = expenses.reduce(function (running, entry) { return running + entry.amount; }, 0);
    total.textContent = 'Total ' + money(sum);

    expenses.forEach(function (entry) {
      var li = document.createElement('li');
      li.className = 'item';

      var text = document.createElement('span');
      text.className = 'text';
      text.textContent = entry.what;

      var value = document.createElement('strong');
      value.textContent = money(entry.amount);

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete ' + entry.what);
      remove.addEventListener('click', function () {
        expenses = expenses.filter(function (row) { return row !== entry; });
        draw();
      });

      li.appendChild(text);
      li.appendChild(value);
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var label = what.value.trim();
    var value = parseFloat(amount.value);
    if (!label || !isFinite(value) || value < 0) return;
    expenses.push({ what: label, amount: value });
    what.value = '';
    amount.value = '';
    what.focus();
    draw();
  });

  draw();
})();`,
  },
  {
    id: 'habits',
    label: 'Habit tracker',
    features: 'add habits, tick each day of the week and see the count',
    lede: 'Add a habit and tick the days you kept it. A week is enough to see the shape.',
    pattern:
      /\bhabit\s+(?:tracker|app|application|tool|log)\b|\btrack\s+(?:my\s+|our\s+)?habits?\b/i,
    body: `
  <main class="card">
    <form id="add-form" class="row">
      <label class="sr-only" for="habit">New habit</label>
      <input id="habit" type="text" placeholder="Walk after lunch" autocomplete="off" maxlength="80">
      <button class="primary" type="submit">Add habit</button>
    </form>
    <ul class="list" id="list" style="margin-top:1rem"></ul>
    <p class="empty" id="empty">No habits yet. Add one and start with today.</p>
  </main>
  <p class="note">Ticks live in this preview only; refreshing starts a clean week.</p>`,
    script: `
(function () {
  var days = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  var habits = [];
  var form = document.getElementById('add-form');
  var input = document.getElementById('habit');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');

  function draw() {
    list.innerHTML = '';
    empty.style.display = habits.length ? 'none' : 'block';

    habits.forEach(function (habit) {
      var li = document.createElement('li');
      li.className = 'item';
      li.style.flexWrap = 'wrap';

      var title = document.createElement('span');
      title.className = 'text';
      title.textContent = habit.name;

      var week = document.createElement('div');
      week.style.display = 'flex';
      week.style.gap = '.25rem';

      days.forEach(function (day, index) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'ghost' + (habit.days[index] ? ' is-on' : '');
        button.style.padding = '.3rem .5rem';
        button.textContent = day;
        button.setAttribute('aria-pressed', String(habit.days[index]));
        button.setAttribute('aria-label', day + ' for ' + habit.name);
        button.addEventListener('click', function () {
          habit.days[index] = !habit.days[index];
          draw();
        });
        week.appendChild(button);
      });

      var count = document.createElement('span');
      count.className = 'count';
      count.style.marginLeft = '0';
      count.textContent = habit.days.filter(Boolean).length + '/7';

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete ' + habit.name);
      remove.addEventListener('click', function () {
        habits = habits.filter(function (entry) { return entry !== habit; });
        draw();
      });

      li.appendChild(title);
      li.appendChild(week);
      li.appendChild(count);
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var name = input.value.trim();
    if (!name) return;
    habits.push({ name: name, days: [false, false, false, false, false, false, false] });
    input.value = '';
    input.focus();
    draw();
  });

  draw();
})();`,
  },
  {
    id: 'chat',
    label: 'Chat app',
    defaultTitle: 'Messages',
    features: 'send messages, switch between conversations and keep each thread',
    lede: 'A two-pane messenger. Pick a conversation on the left, read it, and send a reply on the right.',
    pattern:
      /\b(?:chat(?:s|ting)?(?:\s+(?:ui|app|application|interface|screen|window|panel|room|box))?|messaging|messenger|direct\s+messages?|dms?)\b|\bmessages?\s+(?:app|application|ui|interface|inbox|screen)\b/i,
    body: `
  <main class="card chat">
    <nav class="conversations" aria-label="Conversations">
      <button type="button" class="thread-pick is-on" data-thread="maya" aria-pressed="true">
        <span class="who">Maya Chen</span>
        <span class="preview" id="preview-maya">On it, ten minutes.</span>
      </button>
      <button type="button" class="thread-pick" data-thread="rafael" aria-pressed="false">
        <span class="who">Rafael Ortiz</span>
        <span class="preview" id="preview-rafael">Thanks, that helps.</span>
      </button>
      <button type="button" class="thread-pick" data-thread="deepa" aria-pressed="false">
        <span class="who">Deepa Rao</span>
        <span class="preview" id="preview-deepa">Friday works for me.</span>
      </button>
    </nav>
    <section class="panel">
      <h2 id="thread-title">Maya Chen</h2>
      <ol class="thread" id="thread" aria-live="polite" aria-label="Messages"></ol>
      <form id="compose-form" class="row">
        <label class="sr-only" for="compose">Message</label>
        <input id="compose" type="text" placeholder="Write a message" autocomplete="off" maxlength="400">
        <button class="primary" type="submit">Send</button>
      </form>
    </section>
  </main>
  <p class="note">Messages live in this preview only; refreshing starts a clean thread.</p>
  <style>
    .chat { display: grid; grid-template-columns: minmax(140px, 200px) 1fr; gap: 1rem; padding: 1rem; }
    .conversations { display: grid; gap: .4rem; align-content: start; }
    .thread-pick {
      display: grid;
      gap: .15rem;
      padding: .6rem .7rem;
      text-align: left;
      color: var(--ink);
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 10px;
    }
    .thread-pick.is-on { background: var(--soft); border-color: var(--accent); }
    .thread-pick .who { font-weight: 650; }
    .thread-pick .preview {
      overflow: hidden;
      font-size: .78rem;
      color: var(--muted);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .panel { display: grid; gap: .75rem; align-content: start; min-width: 0; }
    .panel h2 { margin: 0; font-size: 1rem; }
    .thread {
      display: grid;
      gap: .45rem;
      max-height: 340px;
      margin: 0;
      padding: 0;
      overflow-y: auto;
      list-style: none;
    }
    .bubble {
      max-width: 80%;
      padding: .5rem .7rem;
      font-size: .92rem;
      overflow-wrap: anywhere;
      background: #eef0f3;
      border-radius: 12px;
    }
    .bubble.me { margin-left: auto; color: #fff; background: var(--accent); }
    .bubble .meta { display: block; font-size: .7rem; opacity: .8; }
    @media (max-width: 560px) {
      .chat { grid-template-columns: 1fr; }
      .thread { max-height: none; }
    }
  </style>`,
    script: `
(function () {
  var threads = {
    maya: {
      name: 'Maya Chen',
      messages: [
        { from: 'them', text: 'Can you send the deck before three?', time: '9:12' },
        { from: 'me', text: 'On it, ten minutes.', time: '9:14' }
      ]
    },
    rafael: {
      name: 'Rafael Ortiz',
      messages: [
        { from: 'them', text: 'The invoice went out this morning.', time: '8:40' },
        { from: 'me', text: 'Thanks, that helps.', time: '8:52' }
      ]
    },
    deepa: {
      name: 'Deepa Rao',
      messages: [
        { from: 'them', text: 'Do you have twenty minutes on Friday?', time: 'Yesterday' },
        { from: 'me', text: 'Friday works for me.', time: 'Yesterday' }
      ]
    }
  };
  var active = 'maya';
  var list = document.getElementById('thread');
  var title = document.getElementById('thread-title');
  var form = document.getElementById('compose-form');
  var input = document.getElementById('compose');
  var picks = document.querySelectorAll('[data-thread]');

  function clock() {
    var now = new Date();
    var minutes = now.getMinutes();
    return now.getHours() + ':' + (minutes < 10 ? '0' + minutes : minutes);
  }

  function draw() {
    var thread = threads[active];
    title.textContent = thread.name;
    list.innerHTML = '';
    thread.messages.forEach(function (message) {
      var item = document.createElement('li');
      item.className = 'bubble' + (message.from === 'me' ? ' me' : '');
      item.setAttribute('data-from', message.from);

      var text = document.createElement('span');
      text.textContent = message.text;

      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = (message.from === 'me' ? 'You' : thread.name.split(' ')[0]) + ', ' + message.time;

      item.appendChild(text);
      item.appendChild(meta);
      list.appendChild(item);
    });
    list.scrollTop = list.scrollHeight;
  }

  function preview(id) {
    var messages = threads[id].messages;
    var last = messages[messages.length - 1];
    document.getElementById('preview-' + id).textContent = last
      ? (last.from === 'me' ? 'You: ' : '') + last.text
      : 'No messages yet';
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    threads[active].messages.push({ from: 'me', text: text, time: clock() });
    input.value = '';
    input.focus();
    draw();
    preview(active);
  });

  Array.prototype.forEach.call(picks, function (pick) {
    pick.addEventListener('click', function () {
      active = pick.getAttribute('data-thread');
      Array.prototype.forEach.call(picks, function (other) {
        var on = other === pick;
        other.classList.toggle('is-on', on);
        other.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      draw();
    });
  });

  draw();
})();`,
  },
];

/**
 * Beyond the six named tools, Kiln can build the common shape behind most
 * "app" requests: a collection with a form, a list, a running summary and
 * delete controls. The fields come from the brief when it names them, so an
 * inventory, CRM, booking list or reading list is not forced into a generic
 * task list.
 */
const DATA_KINDS = [
  {
    id: 'inventory',
    label: 'Inventory tracker',
    title: 'Inventory tracker',
    noun: 'items',
    features: 'add items, track quantities and prices, and remove stock',
    match: /\b(?:inventory|stock|warehouse|supplies|assets?)\b/i,
    fields: [
      { label: 'Item', type: 'text', placeholder: 'What is it?' },
      { label: 'Quantity', type: 'number', step: '1', placeholder: '0' },
      { label: 'Unit price', type: 'number', step: '0.01', placeholder: '0.00' },
    ],
  },
  {
    id: 'crm',
    label: 'Customer CRM',
    title: 'Customer CRM',
    noun: 'contacts',
    features: 'add contacts, keep their details and remove stale records',
    match: /\b(?:crm|customers?|clients?|contacts?|leads?)\b/i,
    fields: [
      { label: 'Name', type: 'text', placeholder: 'Contact name' },
      { label: 'Email', type: 'email', placeholder: 'name@example.com' },
      { label: 'Status', type: 'text', placeholder: 'New, active, paused' },
    ],
  },
  {
    id: 'bookings',
    label: 'Booking list',
    title: 'Booking list',
    noun: 'bookings',
    features: 'add bookings, keep dates and times, and remove cancellations',
    match: /\b(?:bookings?|reservations?|appointments?|schedules?)\b/i,
    fields: [
      { label: 'Name', type: 'text', placeholder: 'Who is it for?' },
      { label: 'Date', type: 'date' },
      { label: 'Time', type: 'time' },
      { label: 'Notes', type: 'text', placeholder: 'Anything to remember' },
    ],
  },
  {
    id: 'reading',
    label: 'Reading list',
    title: 'Reading list',
    noun: 'books',
    features: 'add books, track what you are reading and remove finished entries',
    match: /\b(?:reading(?:\s+list)?|books?|library|watchlist)\b/i,
    fields: [
      { label: 'Title', type: 'text', placeholder: 'Book title' },
      { label: 'Author', type: 'text', placeholder: 'Author' },
      { label: 'Status', type: 'text', placeholder: 'To read, reading, read' },
    ],
  },
  {
    id: 'jobs',
    label: 'Job application tracker',
    title: 'Job application tracker',
    noun: 'applications',
    features: 'add applications, track stages and remove old entries',
    match: /\b(?:job\s+applications?|applications?|applicants?|hiring)\b/i,
    fields: [
      { label: 'Company', type: 'text', placeholder: 'Company name' },
      { label: 'Role', type: 'text', placeholder: 'Role title' },
      { label: 'Status', type: 'text', placeholder: 'Applied, interview, offer' },
    ],
  },
  {
    id: 'recipes',
    label: 'Recipe box',
    title: 'Recipe box',
    noun: 'recipes',
    features: 'add recipes, keep ingredients and remove ones you no longer use',
    match: /\b(?:recipes?|cookbook|meal\s+plan)\b/i,
    fields: [
      { label: 'Recipe', type: 'text', placeholder: 'What are you cooking?' },
      { label: 'Ingredients', type: 'text', placeholder: 'Main ingredients' },
      { label: 'Notes', type: 'text', placeholder: 'Time, servings, method' },
    ],
  },
  {
    id: 'workouts',
    label: 'Workout log',
    title: 'Workout log',
    noun: 'sessions',
    features: 'log exercises, sets and reps, and remove old sessions',
    match: /\b(?:workouts?|exercises?|training\s+log|fitness\s+log)\b/i,
    fields: [
      { label: 'Exercise', type: 'text', placeholder: 'Exercise' },
      { label: 'Sets', type: 'number', step: '1', placeholder: '0' },
      { label: 'Reps', type: 'number', step: '1', placeholder: '0' },
    ],
  },
  {
    id: 'projects',
    label: 'Project tracker',
    title: 'Project tracker',
    noun: 'projects',
    features: 'add projects, track owners and status, and remove finished work',
    match: /\b(?:projects?|initiatives?|deliverables?)\b/i,
    fields: [
      { label: 'Project', type: 'text', placeholder: 'Project name' },
      { label: 'Owner', type: 'text', placeholder: 'Who owns it?' },
      { label: 'Status', type: 'text', placeholder: 'Planned, active, done' },
    ],
  },
];

const DATA_APP_INTENT =
  /\b(?:dashboard|tracker|log|manager|planner|collection|catalog|directory|records?)\b/i;
const DATA_UNSUPPORTED =
  /\b(?:game|invoice|onboarding|login|signup|sign\s+up|checkout|payment|pdf|api|database|script|function|library|plugin|extension|cli)\b/i;
const GENERIC_DATA_NAME =
  /^(?:inventory|crm|bookings?|reading|jobs?|applications?|recipes?|workouts?|projects?|customers?|clients?|contacts?|tracker|dashboard|app)$/i;

function titleWord(value) {
  return String(value)
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function fieldType(label) {
  const lower = String(label).toLowerCase();
  if (/\bemail\b/.test(lower)) return 'email';
  if (/\b(date|due|deadline)\b/.test(lower)) return 'date';
  if (/\btime\b/.test(lower)) return 'time';
  if (/\b(?:quantity|qty|count|sets|reps|stock|units)\b/.test(lower)) return 'number';
  if (/\b(?:price|cost|amount|total|budget|fee)\b/.test(lower)) return 'number';
  return 'text';
}

function field(label) {
  const type = fieldType(label);
  const money = /\b(?:price|cost|amount|total|budget|fee)\b/i.test(label);
  return {
    label: titleWord(label),
    type,
    ...(type === 'number' ? { step: money ? '0.01' : '1' } : {}),
  };
}

function requestedFields(text) {
  const clause = String(text).match(/\b(?:with|fields?|columns?)\s+([^.;]+)/i);
  if (!clause) return [];
  const fields = clause[1]
    .split(/,|\band\b/i)
    .map((part) =>
      part
        .replace(/\b(?:fields?|columns?|called|named)\b/gi, ' ')
        .replace(/^(?:a|an|the|some)\s+/i, '')
        .replace(/[^a-zA-Z0-9 _-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(
      (part) =>
        part.length >= 2 &&
        part.length <= 24 &&
        part.split(/\s+/).length <= 3 &&
        !/^(?:add|delete|edit|remove|filter|search|sort|view|track|manage|complete|forms?|sections?|pages?)$/i.test(
          part,
        ),
    )
    .slice(0, 4);
  return fields.map(field);
}

function dataKind(text) {
  return (
    DATA_KINDS.find((kind) => kind.match.test(text)) ||
    (DATA_APP_INTENT.test(text)
      ? {
          id: 'collection',
          label: 'Collection',
          title: 'Collection',
          noun: 'entries',
          features: 'add entries, review the list and remove what is no longer needed',
          fields: [
            { label: 'Name', type: 'text', placeholder: 'What is it?' },
            { label: 'Status', type: 'text', placeholder: 'New, active, done' },
            { label: 'Notes', type: 'text', placeholder: 'Anything to remember' },
          ],
        }
      : null)
  );
}

function dataName(text, kind) {
  const named = cleanName(businessName(text));
  if (!named || GENERIC_DATA_NAME.test(named)) return { name: kind.title, named: false };
  return { name: named, named: true };
}

function lowerFirst(value) {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

function dataPlan(kind, title, fields) {
  const target = `${lowerFirst(kind.label)}${title !== kind.title ? ` called ${title}` : ''}`;
  return {
    summary: `A working ${target} that can ${kind.features}.`,
    steps: [
      'Read the brief and identified a data app, not a static page.',
      `Plan the ${target}: ${kind.features}.`,
      `Use these fields: ${fields.map((entry) => entry.label).join(', ')}.`,
      'Write the markup, styles and behavior into one self-contained file.',
      'Check the empty state, the add form and the delete controls.',
    ],
    name: title,
    templateId: kind.id,
  };
}

function dataApp(text, kind) {
  const explicit = requestedFields(text);
  const fields = explicit.length ? explicit : kind.fields;
  const { name: title, named } = dataName(text, kind);
  const accent = accentFor(text, 'landing');
  const safeFields = fields.slice(0, 4).map((entry) => ({
    label: String(entry.label).replace(/[<>]/g, '').slice(0, 40),
    type: entry.type,
    ...(entry.step ? { step: entry.step } : {}),
    ...(entry.placeholder ? { placeholder: String(entry.placeholder).slice(0, 80) } : {}),
  }));
  const fieldJson = JSON.stringify(safeFields).replace(/</g, '\\u003c');
  const inputs = safeFields
    .map(
      (entry, index) => `
        <label class="field">
          <span>${escapeHtml(entry.label)}</span>
          <input id="entry-${index}" type="${entry.type}"${entry.step ? ` step="${entry.step}"` : ''}${entry.placeholder ? ` placeholder="${escapeHtml(entry.placeholder)}"` : ''} autocomplete="off">
        </label>`,
    )
    .join('');
  const body = `
  <main class="card">
    <form id="entry-form" class="stack">
      <div class="fields">${inputs}
      </div>
      <div><button class="primary" type="submit">Add ${escapeHtml(kind.noun.slice(0, -1))}</button></div>
    </form>
    <div class="toolbar">
      <span class="count" id="summary" aria-live="polite"></span>
    </div>
    <ul class="list" id="list"></ul>
    <p class="empty" id="empty">No ${escapeHtml(kind.noun)} yet. Add the first one above.</p>
  </main>
  <p class="note">Entries live in this preview only; refreshing starts a clean slate.</p>`;
  const script = `
(function () {
  var fields = ${fieldJson};
  var entries = [];
  var form = document.getElementById('entry-form');
  var list = document.getElementById('list');
  var empty = document.getElementById('empty');
  var summary = document.getElementById('summary');

  function valueFor(entry, field) {
    var value = entry.values[field.label] || '';
    if (field.type === 'number') {
      var number = Number(value);
      if (!isFinite(number)) return value;
      return field.step === '0.01' ? number.toFixed(2) : String(number);
    }
    return value;
  }

  function draw() {
    list.innerHTML = '';
    empty.style.display = entries.length ? 'none' : 'block';
    var numeric = fields.filter(function (field) { return field.type === 'number'; });
    var line = entries.length + ' ' + (entries.length === 1 ? 'entry' : 'entries');
    numeric.forEach(function (field) {
      var total = entries.reduce(function (sum, entry) {
        return sum + (Number(entry.values[field.label]) || 0);
      }, 0);
      line += ' · ' + field.label + ' ' + (field.step === '0.01' ? total.toFixed(2) : String(total));
    });
    summary.textContent = entries.length ? line : '';

    entries.forEach(function (entry) {
      var li = document.createElement('li');
      li.className = 'item';
      li.style.alignItems = 'flex-start';

      var text = document.createElement('div');
      text.className = 'text';
      fields.forEach(function (field) {
        var row = document.createElement('div');
        var label = document.createElement('span');
        label.style.color = '#5c6673';
        label.textContent = field.label + ': ';
        var value = document.createElement('span');
        value.textContent = valueFor(entry, field);
        row.appendChild(label);
        row.appendChild(value);
        text.appendChild(row);
      });

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete entry');
      remove.addEventListener('click', function () {
        entries = entries.filter(function (row) { return row !== entry; });
        draw();
      });

      li.appendChild(text);
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var values = {};
    for (var index = 0; index < fields.length; index += 1) {
      var input = document.getElementById('entry-' + index);
      var value = input.value.trim();
      if (!value) { input.focus(); return; }
      values[fields[index].label] = value;
    }
    entries.push({ values: values });
    form.reset();
    draw();
  });

  draw();
})();`;

  return {
    appId: kind.id,
    name: kind.label,
    business: title,
    named,
    plan: dataPlan(kind, title, safeFields),
    html: shell({
      title,
      label: kind.label,
      lede: kind.features.charAt(0).toUpperCase() + kind.features.slice(1) + '.',
      accent,
      body,
      script,
    }),
  };
}

function planFor(intent, name) {
  const target = `${intent.label.toLowerCase()}${name ? ` called ${name}` : ''}`;
  return {
    summary: `A working ${target} that can ${intent.features}.`,
    steps: [
      'Read the brief and identified a small app, not a static page.',
      `Plan the ${target}: ${intent.features}.`,
      'Write the markup, styles and behavior into one self-contained file.',
      'Check the empty state and every control against the plan.',
      'Hand over the running app in the preview.',
    ],
    name,
    templateId: intent.id,
  };
}

export function createApps() {
  function match(input) {
    const text = String(input || '').trim();
    if (!text || QUESTION_START.test(text)) return null;
    if (!BUILD_INTENT.test(text)) return null;
    // A website brief that happens to mention an app belongs to the page path.
    if (PAGE_NOUN.test(text)) return null;

    const intent = INTENTS.find((entry) => entry.pattern.test(text));
    if (intent) {
      const name = cleanName(businessName(text));
      const title = name || intent.defaultTitle || intent.label;
      const accent = accentFor(text, intent.id);

      return {
        appId: intent.id,
        name: intent.label,
        business: title,
        named: Boolean(name),
        plan: planFor(intent, name),
        html: shell({
          title,
          label: intent.label,
          lede: intent.lede,
          accent,
          width: intent.width,
          body: intent.body,
          script: intent.script,
        }),
      };
    }

    // The named tools above remain the best answer for their jobs. Everything
    // else that asks for a collection-shaped tool gets the general data app,
    // provided it names a real use rather than a game, invoice or login flow.
    if (DATA_UNSUPPORTED.test(text)) return null;
    const kind = dataKind(text);
    return kind ? dataApp(text, kind) : null;
  }

  return { match, size: INTENTS.length + DATA_KINDS.length + 1 };
}
