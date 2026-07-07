/* ============================================================
   AI家計簿 - アプリロジック
   データはブラウザの localStorage に保存されます。
   AI機能は Claude API を利用します（APIキーは端末内に保存）。
============================================================ */

const STORAGE_KEY = "ai-kakeibo-entries";
const SETTINGS_KEY = "ai-kakeibo-settings";
const RECURRING_KEY = "ai-kakeibo-recurring";

const EXPENSE_CATEGORIES = [
  "食費", "日用品", "住居費", "水道光熱費", "通信費",
  "交通費", "医療・健康", "娯楽・趣味", "衣服・美容",
  "教育", "交際費", "特別費", "その他",
];
const INCOME_CATEGORIES = ["給料", "ボーナス", "副収入", "臨時収入", "その他"];

const CATEGORY_COLORS = [
  "#4f6df5", "#7c5cff", "#2f9e6b", "#e5a23c", "#e5484d",
  "#3aa8c1", "#d357a8", "#8bc34a", "#ff8a65", "#5c6bc0",
  "#26a69a", "#ec407a", "#9e9e9e",
];

/* ---------- 状態 ---------- */
let entries = loadEntries();
let recurrings = loadRecurrings(); // 毎月の固定費（サブスク・定期代など）
let settings = loadSettings();
let viewDate = new Date(); // 表示中の月
let chart = null;
const analysisCache = {}; // 月ごとのAI分析結果（キー: "年-月"）

/* ---------- DOM ---------- */
const $ = (id) => document.getElementById(id);

/* ============================================================
   初期化
============================================================ */
function init() {
  bindEvents();
  render();
}

function bindEvents() {
  // タブ切替
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });

  // 月移動
  $("prevMonth").addEventListener("click", () => changeMonth(-1));
  $("nextMonth").addEventListener("click", () => changeMonth(1));

  // 記録モーダル
  $("fab").addEventListener("click", () => openEntryModal());
  $("entryForm").addEventListener("submit", onAddEntry);
  $("addRow").addEventListener("click", () => { addEntryRow(); updateBatchTotal(); });
  $("date").addEventListener("change", renderDayEntries); // 日付変更でその日の一覧を更新

  // 定期・サブスク
  $("recurringForm").addEventListener("submit", onAddRecurring);
  $("recType").addEventListener("change", () => fillRowCategories($("recCat"), $("recType").value));
  fillRowCategories($("recCat"), "expense");

  // AI分析
  $("aiAnalyze").addEventListener("click", onAiAnalyze);

  // 設定モーダル
  $("openSettings").addEventListener("click", openSettings);
  $("saveSettings").addEventListener("click", saveSettingsFromModal);

  // モーダルを閉じる（[data-close] 要素）
  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => {
      const which = el.dataset.close;
      if (which === "entry") $("entryModal").classList.add("hidden");
      if (which === "settings") $("settingsModal").classList.add("hidden");
    });
  });

  // インポート/エクスポート
  $("exportBtn").addEventListener("click", exportData);
  $("importBtn").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", importData);
}

/* ============================================================
   タブ
============================================================ */
function switchTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tab-page").forEach((p) => p.classList.toggle("active", p.id === `page-${name}`));
  // 定期タブは月に依存しないので月ナビを隠す
  document.querySelector(".month-nav-bar").classList.toggle("hidden", name === "recurring");
  // 内訳タブはグラフのリサイズが必要なので再描画
  if (name === "breakdown") renderChart(currentMonthEntries());
}

/* ============================================================
   データ層
============================================================ */
function loadEntries() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch { return []; }
}
function saveEntries() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
}
function loadRecurrings() {
  try { return JSON.parse(localStorage.getItem(RECURRING_KEY)) || []; } catch { return []; }
}
function saveRecurrings() {
  localStorage.setItem(RECURRING_KEY, JSON.stringify(recurrings));
}
function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || { apiKey: "", model: "claude-haiku-4-5-20251001" };
  } catch {
    return { apiKey: "", model: "claude-haiku-4-5-20251001" };
  }
}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/* ============================================================
   記録モーダル（複数一括入力）
============================================================ */
function openEntryModal(dateStr) {
  $("date").value = dateStr || toISODate(new Date());
  $("entryRows").innerHTML = "";
  addEntryRow(); // 空の行を1つ用意
  updateBatchTotal();
  renderDayEntries(); // その日の既存記録を表示
  $("entryModal").classList.remove("hidden");
  $("entryRows").querySelector(".row-desc").focus();
}

// モーダル内：選択中の日付の記録一覧（削除可）
function renderDayEntries() {
  const date = $("date").value;
  const list = $("dayEntryList");
  const hint = $("dayTotalHint");
  list.innerHTML = "";

  // 手入力の記録（追加順） + その日の固定費（読み取り専用）
  const dayEntries = entries.filter((e) => e.date === date).concat(recurringForDate(date));

  if (dayEntries.length === 0) {
    list.innerHTML = `<div class="day-entry-empty">この日の記録はまだありません</div>`;
    hint.textContent = "";
    return;
  }

  const exp = sum(dayEntries.filter((e) => e.type === "expense"));
  const inc = sum(dayEntries.filter((e) => e.type === "income"));
  const parts = [];
  if (exp) parts.push(`支出 ${yen(exp)}`);
  if (inc) parts.push(`収入 ${yen(inc)}`);
  hint.textContent = parts.join(" ／ ");

  for (const en of dayEntries) {
    const item = document.createElement("div");
    item.className = "day-entry-item";
    if (en.recurring) {
      // 固定費はここでは削除できない（定期タブで管理）
      item.innerHTML = `
        <span class="day-entry-desc">${escapeHtml(en.description)}</span>
        <span class="recurring-badge">🔁 定期</span>
        <span class="day-entry-amount ${en.type}">${en.type === "expense" ? "-" : "+"}${yen(en.amount)}</span>
      `;
    } else {
      item.innerHTML = `
        <span class="day-entry-desc">${escapeHtml(en.description)}</span>
        <span class="day-entry-cat">${escapeHtml(en.category)}</span>
        <span class="day-entry-amount ${en.type}">${en.type === "expense" ? "-" : "+"}${yen(en.amount)}</span>
        <button class="day-entry-del" title="削除">✕</button>
      `;
      item.querySelector(".day-entry-del").addEventListener("click", () => {
        deleteEntry(en.id);   // 本体データから削除（各画面も更新される）
        renderDayEntries();   // モーダル内の一覧も更新
      });
    }
    list.appendChild(item);
  }
}

// 1行分の入力UIを生成して追加
function addEntryRow() {
  const tpl = $("rowTemplate").content.firstElementChild.cloneNode(true);
  const typeSel = tpl.querySelector(".row-type");
  const desc = tpl.querySelector(".row-desc");
  const amount = tpl.querySelector(".row-amount");
  const catSel = tpl.querySelector(".row-cat");

  fillRowCategories(catSel, "expense");

  // タイプ変更でカテゴリ選択肢を切替
  typeSel.addEventListener("change", () => fillRowCategories(catSel, typeSel.value));

  // 最終行に入力し始めたら自動で次の空行を追加（表計算のような感覚）
  desc.addEventListener("input", () => {
    const rows = [...$("entryRows").children];
    const isLast = rows[rows.length - 1] === tpl;
    if (isLast && desc.value.trim() !== "") { addEntryRow(); }
    updateBatchTotal();
  });
  amount.addEventListener("input", updateBatchTotal);

  // 削除
  tpl.querySelector(".row-remove").addEventListener("click", () => {
    const rows = $("entryRows").children;
    if (rows.length <= 1) { desc.value = ""; amount.value = ""; }
    else { tpl.remove(); }
    updateBatchTotal();
  });

  // AI分類（この行のメモ・タイプから）
  tpl.querySelector(".row-ai").addEventListener("click", (ev) =>
    onAiClassifyRow(ev.currentTarget, desc, catSel, typeSel.value));

  $("entryRows").appendChild(tpl);
  return tpl;
}

function fillRowCategories(select, type) {
  const list = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const prev = select.value;
  select.innerHTML = list.map((c) => `<option value="${c}">${c}</option>`).join("");
  if (list.includes(prev)) select.value = prev;
}

// 入力済みの行だけを集める
function collectRows() {
  const result = [];
  for (const row of $("entryRows").children) {
    const description = row.querySelector(".row-desc").value.trim();
    const amount = Math.round(Number(row.querySelector(".row-amount").value));
    if (!description && !(amount > 0)) continue; // 空行はスキップ
    result.push({
      row,
      valid: description !== "" && amount > 0,
      type: row.querySelector(".row-type").value,
      description,
      amount,
      category: row.querySelector(".row-cat").value,
    });
  }
  return result;
}

function updateBatchTotal() {
  const rows = collectRows().filter((r) => r.valid);
  const totalEl = $("batchTotal");
  if (rows.length === 0) {
    totalEl.innerHTML = "";
    return;
  }
  const exp = rows.filter((r) => r.type === "expense").reduce((a, r) => a + r.amount, 0);
  const inc = rows.filter((r) => r.type === "income").reduce((a, r) => a + r.amount, 0);
  const parts = [];
  if (exp) parts.push(`支出 <strong>${yen(exp)}</strong>`);
  if (inc) parts.push(`収入 <strong>${yen(inc)}</strong>`);
  totalEl.innerHTML = `<span>${rows.length}件を追加</span><span>${parts.join(" ／ ")}</span>`;
}

function onAddEntry(e) {
  e.preventDefault();
  const collected = collectRows();
  const invalid = collected.filter((r) => !r.valid);
  const valid = collected.filter((r) => r.valid);

  if (valid.length === 0) {
    showToast("内容と金額を入力してください", "error");
    return;
  }
  if (invalid.length > 0) {
    showToast("内容と金額の両方が未入力の行があります", "error");
    invalid[0].row.querySelector(".row-desc").focus();
    return;
  }

  const date = $("date").value;
  if (!date) { showToast("日付を選択してください", "error"); return; }

  for (const r of valid) {
    entries.push({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      type: r.type,
      date,
      description: r.description,
      amount: r.amount,
      category: r.category,
    });
  }
  saveEntries();
  delete analysisCache[monthKeyOf(date)]; // データが変わったので分析はやり直し
  viewDate = new Date(date);

  // モーダルは開いたまま。入力欄をリセットし、その日の一覧に反映
  $("entryRows").innerHTML = "";
  addEntryRow();
  updateBatchTotal();
  renderDayEntries();
  render();
  showToast(`${valid.length}件を追加しました`, "success");
}

function deleteEntry(id) {
  const target = entries.find((en) => en.id === id);
  entries = entries.filter((en) => en.id !== id);
  if (target) delete analysisCache[monthKeyOf(target.date)]; // 分析はやり直し
  saveEntries();
  render();
}

/* ============================================================
   表示
============================================================ */
function changeMonth(delta) {
  viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() + delta, 1);
  render();
}

function currentMonthEntries() {
  const y = viewDate.getFullYear();
  const m = viewDate.getMonth();
  const stored = entries.filter((en) => {
    const d = new Date(en.date);
    return d.getFullYear() === y && d.getMonth() === m;
  });
  // 毎月の固定費を擬似的な記録として合流させる
  return stored.concat(recurringEntriesForMonth(y, m));
}

// 指定した年月の固定費を「その月の記録」として展開する
function recurringEntriesForMonth(y, m) {
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  return recurrings.map((r) => {
    const day = Math.min(r.day, daysInMonth); // 31日など無い日はその月の末日に寄せる
    return {
      id: `rec-${r.id}-${y}-${m}`,
      recurring: true,
      recurringId: r.id,
      type: r.type,
      date: `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      description: r.description,
      amount: r.amount,
      category: r.category,
    };
  });
}
function recurringForDate(dateStr) {
  const d = new Date(dateStr);
  return recurringEntriesForMonth(d.getFullYear(), d.getMonth()).filter((e) => e.date === dateStr);
}

function render() {
  $("currentMonthLabel").textContent = `${viewDate.getFullYear()}年${viewDate.getMonth() + 1}月`;
  const monthEntries = currentMonthEntries();

  const totalExpense = sum(monthEntries.filter((e) => e.type === "expense"));
  const totalIncome = sum(monthEntries.filter((e) => e.type === "income"));
  const balance = totalIncome - totalExpense;

  $("totalExpense").textContent = yen(totalExpense);
  $("totalIncome").textContent = yen(totalIncome);
  const balEl = $("balance");
  balEl.textContent = yen(balance);
  balEl.style.color = balance >= 0 ? "var(--income)" : "var(--expense)";

  // カレンダー上部の月合計
  $("calTotalExpense").textContent = yen(totalExpense);
  $("calTotalIncome").textContent = yen(totalIncome);

  renderRecurringList();
  renderHome(monthEntries, totalExpense);
  renderCalendar(monthEntries);
  renderChart(monthEntries);
  renderBreakdownList(monthEntries, totalExpense);
  renderHistory(monthEntries);
  renderAnalysis();
}

// 表示中の月の分析結果を出す（無ければ隠す）
function renderAnalysis() {
  const resultEl = $("aiResult");
  const cached = analysisCache[monthKey()];
  if (cached) {
    resultEl.classList.remove("hidden", "loading");
    resultEl.innerHTML = cached;
  } else {
    resultEl.classList.add("hidden");
    resultEl.innerHTML = "";
  }
}

function monthKey(d = viewDate) { return `${d.getFullYear()}-${d.getMonth()}`; }
function monthKeyOf(dateStr) { const d = new Date(dateStr); return `${d.getFullYear()}-${d.getMonth()}`; }

/* ---------- ホーム ---------- */
function renderHome(monthEntries, totalExpense) {
  const expenses = monthEntries.filter((e) => e.type === "expense");
  const byCat = groupByCategory(expenses);
  const sorted = Object.entries(byCat).sort((a, b) => b[1] - a[1]);

  $("homeEmpty").classList.toggle("hidden", monthEntries.length > 0);

  const topList = $("homeTopCategories");
  topList.innerHTML = "";
  const max = sorted.length ? sorted[0][1] : 0;
  sorted.slice(0, 5).forEach(([cat, amt], i) => {
    const pct = totalExpense ? Math.round((amt / totalExpense) * 100) : 0;
    const width = max ? (amt / max) * 100 : 0;
    const color = CATEGORY_COLORS[i % CATEGORY_COLORS.length];
    const row = document.createElement("div");
    row.className = "top-cat-row";
    row.innerHTML = `
      <div class="top-cat-head">
        <span class="top-cat-name">${escapeHtml(cat)}</span>
        <span class="top-cat-amount">${yen(amt)}（${pct}%）</span>
      </div>
      <div class="top-cat-bar"><div class="top-cat-fill" style="width:${width}%;background:${color}"></div></div>
    `;
    topList.appendChild(row);
  });

  // 最近の記録（全期間から新しい順に5件）
  const recent = [...entries]
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
    .slice(0, 5);
  const recentEl = $("homeRecent");
  recentEl.innerHTML = "";
  if (recent.length === 0) {
    recentEl.innerHTML = `<p class="empty-hint">記録がありません</p>`;
  } else {
    recent.forEach((en) => {
      const row = document.createElement("div");
      row.className = "recent-row";
      row.innerHTML = `
        <div class="recent-left">
          <span class="recent-desc">${escapeHtml(en.description)}</span>
          <span class="recent-meta">${formatDateFull(en.date)}・${escapeHtml(en.category)}</span>
        </div>
        <span class="recent-amount ${en.type}">${en.type === "expense" ? "-" : "+"}${yen(en.amount)}</span>
      `;
      recentEl.appendChild(row);
    });
  }
}

/* ---------- カレンダー ---------- */
function renderCalendar(monthEntries) {
  const grid = $("calendarGrid");
  grid.innerHTML = "";

  const y = viewDate.getFullYear();
  const m = viewDate.getMonth();
  const firstDay = new Date(y, m, 1).getDay(); // 0=日
  const daysInMonth = new Date(y, m + 1, 0).getDate();

  // 日別集計
  const byDay = {};
  for (const en of monthEntries) {
    const d = new Date(en.date).getDate();
    if (!byDay[d]) byDay[d] = { expense: 0, income: 0 };
    byDay[d][en.type] += en.amount;
  }

  const todayStr = toISODate(new Date());

  // 先頭の空セル
  for (let i = 0; i < firstDay; i++) {
    const cell = document.createElement("div");
    cell.className = "cal-cell empty";
    grid.appendChild(cell);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const cell = document.createElement("div");
    cell.className = "cal-cell" + (dateStr === todayStr ? " today" : "");
    const info = byDay[day];
    cell.innerHTML = `
      <span class="cal-day">${day}</span>
      <div class="cal-amounts">
        ${info && info.expense ? `<span class="cal-exp">-${shortYen(info.expense)}</span>` : ""}
        ${info && info.income ? `<span class="cal-inc">+${shortYen(info.income)}</span>` : ""}
      </div>
    `;
    cell.addEventListener("click", () => openEntryModal(dateStr));
    grid.appendChild(cell);
  }
}

/* ---------- 内訳（グラフ + リスト） ---------- */
function renderChart(monthEntries) {
  const expenses = monthEntries.filter((e) => e.type === "expense");
  const byCat = groupByCategory(expenses);
  const labels = Object.keys(byCat);
  const data = Object.values(byCat);

  $("chartEmpty").classList.toggle("hidden", labels.length > 0);
  const canvas = $("categoryChart");
  canvas.style.display = labels.length > 0 ? "block" : "none";

  if (chart) chart.destroy();
  if (labels.length === 0) return;

  chart = new Chart(canvas, {
    type: "doughnut",
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: labels.map((_, i) => CATEGORY_COLORS[i % CATEGORY_COLORS.length]),
        borderWidth: 2,
        borderColor: "#fff",
      }],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: "right", labels: { font: { size: 12 }, padding: 12 } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const total = data.reduce((a, b) => a + b, 0);
              const pct = ((ctx.parsed / total) * 100).toFixed(1);
              return ` ${ctx.label}: ${yen(ctx.parsed)} (${pct}%)`;
            },
          },
        },
      },
    },
  });
}

function renderBreakdownList(monthEntries, totalExpense) {
  const expenses = monthEntries.filter((e) => e.type === "expense");
  const byCat = groupByCategory(expenses);
  const sorted = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const list = $("breakdownList");
  list.innerHTML = "";
  sorted.forEach(([cat, amt], i) => {
    const pct = totalExpense ? ((amt / totalExpense) * 100).toFixed(1) : 0;
    const color = CATEGORY_COLORS[i % CATEGORY_COLORS.length];
    const row = document.createElement("div");
    row.className = "breakdown-row";
    row.innerHTML = `
      <span class="bd-dot" style="background:${color}"></span>
      <span class="bd-name">${escapeHtml(cat)}<span class="bd-pct">${pct}%</span></span>
      <span class="bd-amount">${yen(amt)}</span>
    `;
    list.appendChild(row);
  });
}

/* ---------- 履歴（1日ごとに集約） ---------- */
function renderHistory(monthEntries) {
  const body = $("historyBody");
  body.innerHTML = "";

  // 日付ごとに支出・収入を集計
  const byDate = {};
  for (const en of monthEntries) {
    if (!byDate[en.date]) byDate[en.date] = { expense: 0, income: 0 };
    byDate[en.date][en.type] += en.amount;
  }
  const dates = Object.keys(byDate).sort((a, b) => b.localeCompare(a)); // 新しい順
  $("historyEmpty").classList.toggle("hidden", dates.length > 0);

  for (const date of dates) {
    const { expense, income } = byDate[date];
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><span class="history-date">${formatDate(date)}</span><span class="history-weekday">(${weekdayJa(date)})</span></td>
      <td class="right ${expense ? "amount-cell expense" : "muted-amount"}">${expense ? yen(expense) : "—"}</td>
      <td class="right ${income ? "amount-cell income" : "muted-amount"}">${income ? yen(income) : "—"}</td>
    `;
    tr.addEventListener("click", () => openEntryModal(date)); // タップでその日の管理画面へ
    body.appendChild(tr);
  }
}

/* ============================================================
   定期・サブスク
============================================================ */
function renderRecurringList() {
  const list = $("recurringList");
  list.innerHTML = "";
  $("recurringEmpty").classList.toggle("hidden", recurrings.length > 0);

  const exp = recurrings.filter((r) => r.type === "expense").reduce((a, r) => a + r.amount, 0);
  const inc = recurrings.filter((r) => r.type === "income").reduce((a, r) => a + r.amount, 0);
  const parts = [];
  if (exp) parts.push(`支出 <strong>${yen(exp)}</strong> /月`);
  if (inc) parts.push(`収入 <strong>${yen(inc)}</strong> /月`);
  $("recTotal").innerHTML = parts.join("　");

  const sorted = [...recurrings].sort((a, b) => a.day - b.day);
  for (const r of sorted) {
    const item = document.createElement("div");
    item.className = "recurring-item";
    item.innerHTML = `
      <div class="rec-day-badge"><span class="rec-day-num">${r.day}</span><span class="rec-day-unit">日</span></div>
      <div class="rec-item-main">
        <span class="rec-item-name">${escapeHtml(r.description)}</span>
        <span class="rec-item-cat">${escapeHtml(r.category)}</span>
      </div>
      <span class="rec-item-amount ${r.type}">${r.type === "expense" ? "-" : "+"}${yen(r.amount)}</span>
      <button class="rec-item-del" title="削除">✕</button>
    `;
    item.querySelector(".rec-item-del").addEventListener("click", () => deleteRecurring(r.id));
    list.appendChild(item);
  }
}

function onAddRecurring(e) {
  e.preventDefault();
  const type = $("recType").value;
  const description = $("recDesc").value.trim();
  const amount = Math.round(Number($("recAmount").value));
  const category = $("recCat").value;
  let day = Math.round(Number($("recDay").value));

  if (!description || !(amount > 0)) {
    showToast("名称と金額を入力してください", "error");
    return;
  }
  if (!(day >= 1 && day <= 31)) day = 1;

  recurrings.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    type, description, amount, category, day,
  });
  saveRecurrings();
  invalidateAllAnalysis(); // 全月の集計が変わるので分析はやり直し

  $("recDesc").value = "";
  $("recAmount").value = "";
  render();
  showToast("登録しました", "success");
}

function deleteRecurring(id) {
  recurrings = recurrings.filter((r) => r.id !== id);
  saveRecurrings();
  invalidateAllAnalysis();
  render();
}

function invalidateAllAnalysis() {
  Object.keys(analysisCache).forEach((k) => delete analysisCache[k]);
}

/* ============================================================
   AI機能（Claude API）
============================================================ */
async function callClaude({ system, user, maxTokens = 1024 }) {
  if (!settings.apiKey) {
    openSettings();
    throw new Error("先に設定からClaude APIキーを登録してください。");
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: settings.model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });

  if (!res.ok) {
    let detail = "";
    try { const err = await res.json(); detail = err?.error?.message || ""; } catch {}
    if (res.status === 401) throw new Error("APIキーが無効です。設定を確認してください。");
    throw new Error(`AIエラー (${res.status}) ${detail}`);
  }
  const json = await res.json();
  return json.content?.map((b) => b.text || "").join("").trim() || "";
}

async function onAiClassifyRow(btn, descInput, catSelect, type) {
  const desc = descInput.value.trim();
  if (!desc) { showToast("先に内容（メモ）を入力してください", "error"); return; }
  const categories = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = "…";
  try {
    const text = await callClaude({
      system:
        `あなたは家計簿の分類アシスタントです。ユーザーの入力（買い物や支払いのメモ）を、` +
        `次のカテゴリのいずれか1つに分類してください: ${categories.join(", ")}。` +
        `カテゴリ名のみを、余計な説明なしで正確に1つだけ返してください。`,
      user: desc,
      maxTokens: 20,
    });
    const match = categories.find((c) => text.includes(c));
    if (match) {
      catSelect.value = match;
      showToast(`「${match}」に分類しました`, "success");
    } else {
      showToast("うまく分類できませんでした", "error");
    }
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

async function onAiAnalyze() {
  const monthEntries = currentMonthEntries();
  const expenses = monthEntries.filter((e) => e.type === "expense");
  if (expenses.length === 0) { showToast("分析する支出がありません", "error"); return; }

  const btn = $("aiAnalyze");
  const resultEl = $("aiResult");
  const analyzedKey = monthKey(); // 分析対象の月を固定（分析中に月を切り替えても混ざらないように）
  btn.disabled = true;
  resultEl.classList.remove("hidden");
  resultEl.classList.add("loading");
  resultEl.textContent = "🤖 AIが分析しています...";

  const byCat = groupByCategory(expenses);
  const totalExpense = sum(expenses);
  const totalIncome = sum(monthEntries.filter((e) => e.type === "income"));

  const summary =
    `対象月: ${viewDate.getFullYear()}年${viewDate.getMonth() + 1}月\n` +
    `総支出: ${totalExpense}円\n総収入: ${totalIncome}円\nカテゴリ別支出:\n` +
    Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => `- ${c}: ${v}円`).join("\n");

  try {
    const text = await callClaude({
      system:
        `あなたは親しみやすい家計アドバイザーです。渡された1ヶ月の家計データを分析し、日本語で以下を簡潔に返してください。\n` +
        `1. 支出の傾向（特に割合の大きいカテゴリ）\n2. 気になる点や改善できそうな点\n` +
        `3. 具体的で実行しやすい節約アドバイスを2〜3個\n` +
        `箇条書きを使い、全体で250〜400字程度。金額は円で表記。断定しすぎず前向きなトーンで。`,
      user: summary,
      maxTokens: 800,
    });
    const html = `<h4>🤖 AIからのアドバイス</h4>${escapeHtml(text).replace(/\n/g, "<br>")}`;
    analysisCache[analyzedKey] = html; // 月ごとに保存
    // 分析中に別の月へ切り替えていなければ表示を更新
    if (monthKey() === analyzedKey) {
      resultEl.classList.remove("loading");
      resultEl.innerHTML = html;
    } else {
      renderAnalysis();
    }
  } catch (err) {
    // エラーはキャッシュしない。分析した月を表示中のときだけエラー表示
    if (monthKey() === analyzedKey) {
      resultEl.classList.remove("loading");
      resultEl.innerHTML = `<h4>エラー</h4>${escapeHtml(err.message)}`;
    } else {
      renderAnalysis();
    }
  } finally {
    btn.disabled = false;
  }
}

/* ============================================================
   設定モーダル
============================================================ */
function openSettings() {
  $("apiKeyInput").value = settings.apiKey;
  $("modelInput").value = settings.model;
  $("settingsModal").classList.remove("hidden");
}
function saveSettingsFromModal() {
  settings.apiKey = $("apiKeyInput").value.trim();
  settings.model = $("modelInput").value;
  saveSettings();
  $("settingsModal").classList.add("hidden");
  showToast("設定を保存しました", "success");
}

/* ============================================================
   インポート / エクスポート
============================================================ */
function exportData() {
  const blob = new Blob([JSON.stringify(entries, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `kakeibo-${toISODate(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
function importData(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const imported = JSON.parse(reader.result);
      if (!Array.isArray(imported)) throw new Error("形式が正しくありません");
      const existingIds = new Set(entries.map((en) => en.id));
      const added = imported.filter((en) => en.id && !existingIds.has(en.id));
      entries = entries.concat(added);
      Object.keys(analysisCache).forEach((k) => delete analysisCache[k]); // 全月やり直し
      saveEntries();
      render();
      showToast(`${added.length}件を取り込みました`, "success");
    } catch (err) {
      showToast("インポートに失敗しました: " + err.message, "error");
    }
  };
  reader.readAsText(file);
  e.target.value = "";
}

/* ============================================================
   ユーティリティ
============================================================ */
function groupByCategory(arr) {
  const byCat = {};
  for (const e of arr) byCat[e.category] = (byCat[e.category] || 0) + e.amount;
  return byCat;
}
function sum(arr) { return arr.reduce((acc, e) => acc + e.amount, 0); }
function yen(n) { return "¥" + Math.round(n).toLocaleString("ja-JP"); }
function shortYen(n) {
  if (n >= 10000) return (n / 10000).toFixed(n % 10000 === 0 ? 0 : 1) + "万";
  return n.toLocaleString("ja-JP");
}
function toISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function formatDate(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function weekdayJa(iso) {
  return ["日", "月", "火", "水", "木", "金", "土"][new Date(iso).getDay()];
}
function formatDateFull(iso) {
  const d = new Date(iso);
  const w = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${w})`;
}
function escapeHtml(str) {
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
let toastTimer;
function showToast(msg, type = "") {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
}

/* ---------- 起動 ---------- */
init();
