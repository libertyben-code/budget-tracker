import { esc, money, currencySymbol, categoryName, chartColors, icons } from '../dom.js';
import { get, set, setUi, setFilter } from '../store.js';
import { api } from '../api.js';
import { renderStarterOffer } from './category-manager.js';
import { openInbox } from './categorise.js';
import { accountTiles, balanceOf } from './header.js';
import { plural } from './bank-sync.js';
import {
  categoryPalette, monthlyData, monthLabel, monthTitle, dayTitle, monthSpan, partialMonths, spendingByCategoryMonth,
  addMonths, dashboardMonth, monthTransactions, transactionsUpTo, months, stats, counts, accountBalance, accountCurrency, lastBankSync, bankSyncFailed,
} from '../derive.js';
import { monthKey, todayIso } from '/shared/dates.js';

const kept = new Map();
let bankStatusAsked = false;
let whereFromRight = 0;

const RANGE_MONTHS = { '6m': 6, '12m': 12, all: Infinity };
const USUAL_MONTHS = 6;
const MAX_FOCUS = 4;
// Folded categories share the "other" grey, so compared lines tell them apart by dash.
// 6-on-4-off is left to the average line.
const GREY_DASHES = [[], [2, 3], [12, 4], [8, 3, 2, 3]];

const sum = (values) => values.reduce((total, v) => total + v, 0);
const average = (values) => (values.length ? sum(values) / values.length : null);
const round2 = (value) => Math.round(value * 100) / 100;
const cssColor = (name, palette) => (palette.slotIndex.has(name) ? `var(--chart-${palette.slotIndex.get(name) + 1})` : 'var(--chart-other)');
const dot = (color) => `<span class="cat-dot" style="background:${color}"></span>`;

const chevron = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

function renderMonthStepper(state, t, month) {
  const isNow = month === monthKey(todayIso());
  const earliest = months(state).at(-1);
  return `
  <div class="month-stepper">
    <button class="icon-btn" data-action="dash-month-step" data-step="-1" aria-label="${esc(t('dashboard.prevMonth'))}" ${!earliest || month <= earliest ? 'disabled' : ''}>${chevron('m15 18-6-6 6-6')}</button>
    <button class="month-label ${isNow ? '' : 'past'}" data-action="dash-month-now" aria-live="polite" ${isNow ? '' : `title="${esc(t('dashboard.backToThisMonth'))}"`}>${esc(monthTitle(month, state.ui.lang))}</button>
    <button class="icon-btn" data-action="dash-month-step" data-step="1" aria-label="${esc(t('dashboard.nextMonth'))}" ${isNow ? 'disabled' : ''}>${chevron('m9 18 6-6-6-6')}</button>
  </div>`;
}

function renderAccountGrid(state, t) {
  if (state.accounts.length < 2) return '';
  return `<div class="account-grid dashboard-accounts" role="group" aria-label="${esc(t('dashboard.allAccounts'))}">${accountTiles(state, t)}</div>`;
}

const syncTime = (iso, lang) => new Date(iso).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });

// With several accounts the Balance card sums them all: each account's own figure is on its tile.
// Amounts in different currencies are not added up: one total per currency, in account order.
function renderTotal(state, t) {
  const totals = new Map();
  let unknown = 0;
  for (const account of state.accounts) {
    const { amount } = balanceOf(account, state);
    if (amount === null) unknown++;
    else totals.set(account.currency, (totals.get(account.currency) || 0) + amount);
  }
  const figures = [...totals].map(([currency, amount]) =>
    `<span class="${amount < 0 ? 'neg' : ''}">${money(amount, { currency })}</span>`);
  const feeds = (state.ui.bankStatus?.connections || []).flatMap(c => c.accounts).filter(a => a.enabled && a.accountId);
  const sync = feeds.map(a => a.lastSyncAt).filter(Boolean).sort().at(-1);
  const failed = feeds.some(a => a.lastSyncStatus && a.lastSyncStatus !== 'ok');
  let meta = [sync && t('bank.lastSync', { date: syncTime(sync, state.ui.lang) }), unknown && plural(t, 'dashboard.noBalance', unknown)]
    .filter(Boolean).join(' · ');
  if (state.ui.bankBusy && feeds.length) meta = t('bank.syncing');
  else if (failed) meta = t('bank.couldNotUpdate');
  const active = accountBalance(state);
  const activeName = state.accounts.find(a => a.id === state.activeAccountId)?.name || '';
  return `
  <div class="card glance-card glance-balance">
    <div class="glance-balance-row">
      <div class="glance-label">${esc(t('dashboard.totalBalance'))}</div>
      <div class="glance-value">${figures.length ? figures.join('<span class="muted"> · </span>') : '—'}</div>
    </div>
    ${meta ? `<div class="glance-meta ${failed && !state.ui.bankBusy ? 'danger-text' : ''}">${esc(meta)}</div>` : ''}
    ${active.amount === null && active.source !== 'bank' ? `
    <button class="btn small" data-action="open-set-balance">${esc(t('header.setBalanceOf', { name: activeName }))}</button>` : ''}
  </div>`;
}

function renderBalance(state, t) {
  const { amount, asOf, source } = accountBalance(state);
  const lang = state.ui.lang;
  const failed = source === 'bank' && bankSyncFailed(state);
  let value = '<div class="glance-value muted">—</div>';
  let meta = '';
  if (amount !== null) {
    const when = asOf === todayIso() ? t('app.asOfToday') : t('app.asOf', { date: dayTitle(asOf, lang) });
    const sync = source === 'bank' ? lastBankSync(state) : null;
    value = `<div class="glance-value ${amount < 0 ? 'neg' : ''}">${money(amount, { currency: accountCurrency(state) })}</div>`;
    meta = sync
      ? [asOf === todayIso() ? '' : when, t('bank.lastSync', { date: syncTime(sync, lang) })].filter(Boolean).join(' · ')
      : `${t(source === 'bank' ? 'app.fromBank' : 'app.fromOpening')} · ${when}`;
  } else if (source === 'bank') {
    meta = t('app.balancePending');
  } else {
    value += `<button class="btn small" data-action="open-set-balance">${esc(t('header.setBalance'))}</button>`;
  }
  if (source === 'bank' && state.ui.bankBusy) meta = t('bank.syncing');
  else if (failed) meta = t('bank.couldNotUpdate');
  return `
  <div class="card glance-card glance-balance">
    <div class="glance-balance-row">
      <div class="glance-label">${esc(t('app.balance'))}</div>
      ${value}
    </div>
    ${meta ? `<div class="glance-meta ${failed && !state.ui.bankBusy ? 'danger-text' : ''}">${esc(meta)}</div>` : ''}
  </div>`;
}

function renderMonth(state, rows, t, currency) {
  const s = stats(rows, counts(state));
  return `
  <div class="card glance-card">
    <div class="glance-label">${esc(t('app.net'))}</div>
    <div class="glance-value ${s.total >= 0 ? 'pos' : 'neg'}">${money(s.total, { currency, signed: true })}</div>
    <div class="glance-flows">
      <div><span class="glance-label">${esc(t('app.moneyIn'))}</span><span class="pos">${money(s.income, { currency })}</span></div>
      <div><span class="glance-label">${esc(t('app.moneyOut'))}</span><span class="neg">${money(s.spending, { currency })}</span></div>
    </div>
    ${s.movedCount ? `<div class="glance-meta glance-moved">${esc(t('app.movedBetween', { amount: money(s.moved, { currency, signed: true }) }))}</div>` : ''}
  </div>`;
}

function renderToCategorise(state, t) {
  const count = state.transactions.filter(tx => tx.category === 'Uncategorized').length;
  if (!count) return '';
  return `
  <div class="card glance-todo">
    <span class="grow">${esc(count === 1 ? t('dashboard.toCategoriseOne') : t('dashboard.toCategoriseMany', { count }))}</span>
    <button class="btn small primary" data-action="dash-categorise">${esc(t('dashboard.categorise'))}</button>
  </div>`;
}

// Spending per category over the months the range shows, ending at the dashboard month.
// Averages leave out months still in progress or only partly in the history.
function analysis(state) {
  const month = dashboardMonth(state);
  const span = monthSpan(state, month, RANGE_MONTHS[state.ui.chartRange] || 6);
  const partial = partialMonths(state);
  const full = span.filter(m => !partial.has(m));
  const grid = spendingByCategoryMonth(state, span);
  const rows = Object.keys(grid).map((name) => {
    const values = span.map(m => grid[name][m] || 0);
    return { name, values, total: sum(values), avg: average(full.map(m => grid[name][m] || 0)) };
  }).sort((a, b) => b.total - a.total);
  const totals = span.map((_, i) => sum(rows.map(r => r.values[i])));
  const totalAvg = full.length ? sum(rows.map(r => r.avg)) : null;
  const focus = state.ui.chartFocus.filter(name => grid[name]);
  return { month, span, partial, rows, totals, totalAvg, focus };
}

function renderAnalysisBar(state, t, { rows, focus }, palette) {
  const rangeBtn = (id, label) => `<button class="${state.ui.chartRange === id ? 'active' : ''}" data-action="chart-range" data-range="${id}">${esc(label)}</button>`;
  const chip = (name, label, on, mark = '') => `<button class="chip-btn ${on ? 'active' : ''}" data-action="chart-focus" data-cat="${esc(name)}" aria-pressed="${on}">${mark}${esc(label)}</button>`;
  return `
  <div class="card chart-wide">
    <div class="row">
      <h2 class="grow" style="margin:0">${esc(t('dashboard.analysis'))}</h2>
      <div class="seg" role="group" aria-label="${esc(t('dashboard.trendRange'))}">
        ${rangeBtn('6m', '6M')}
        ${rangeBtn('12m', '12M')}
        ${rangeBtn('all', t('common.all'))}
      </div>
    </div>
    <div class="focus-chips" role="group" aria-label="${esc(t('dashboard.focusLabel'))}">
      ${chip('', t('common.all'), !focus.length)}
      ${rows.map(r => chip(r.name, categoryName(r.name, t), focus.includes(r.name), dot(cssColor(r.name, palette)))).join('')}
    </div>
    ${focus.length ? '' : `<p class="chart-note muted">${esc(t('dashboard.focusHint', { count: MAX_FOCUS }))}</p>`}
  </div>`;
}

// The dashboard month against the months before it. A category with the same amount every
// month (rent, a loan) can be hidden so the bars that vary get the width.
function renderUsual(state, t, { month, partial, focus }, palette, currency) {
  const usualMonths = monthSpan(state, addMonths(month, -1), USUAL_MONTHS).filter(m => !partial.has(m));
  const grid = spendingByCategoryMonth(state, [...usualMonths, month]);
  const usual = (name) => (usualMonths.length ? average(usualMonths.map(m => grid[name][m] || 0)) : null);
  const current = Object.keys(grid).filter(name => grid[name][month]).sort((a, b) => grid[b][month] - grid[a][month]);
  const fixed = current.filter((name) => {
    const values = usualMonths.map(m => grid[name][m] || 0);
    return values.length >= 3 && Math.min(...values) > 0 && Math.max(...values) - Math.min(...values) <= Math.max(...values) * 0.1;
  });
  const hidden = state.ui.hideFixed ? fixed : [];
  const shown = current.filter(name => !hidden.includes(name));
  const monthTotal = sum(current.map(name => grid[name][month]));
  const scale = Math.max(1, ...shown.map(name => Math.max(grid[name][month], usual(name) || 0)));
  const ongoing = month === monthKey(todayIso());

  const rowHtml = (name) => {
    const value = grid[name][month];
    const avg = usual(name);
    const on = !focus.length || focus.includes(name);
    const diff = avg === null ? null : value - avg;
    // An unfinished month is always under its average; only being over already says something.
    const showDiff = diff !== null && Math.round(diff) !== 0 && !(ongoing && diff < 0);
    const notable = diff !== null && Math.abs(diff) >= Math.max(avg * 0.15, 5);
    const share = Math.round((value / monthTotal) * 100);
    return `
      <button class="usual-row ${on ? '' : 'dim'}" data-action="dash-open-tx" data-cat="${esc(name)}" data-month="${month}" title="${esc(t('dashboard.shareOfMonth', { share }))}">
        <span class="usual-name">${esc(categoryName(name, t))}</span>
        <span class="usual-track">
          <span class="usual-bar" style="width:${(value / scale) * 100}%;background:${on ? cssColor(name, palette) : 'var(--border)'}"></span>
          ${avg ? `<span class="usual-tick" style="left:${(avg / scale) * 100}%"></span>` : ''}
        </span>
        <span class="usual-value">${money(value, { currency, whole: true })}${showDiff ? `<span class="usual-delta ${notable ? (diff > 0 ? 'up' : 'down') : ''}">${money(diff, { currency, signed: true, whole: true })}</span>` : ''}</span>
      </button>`;
  };

  return `
  <div class="card">
    <div class="row">
      <h2 class="grow" style="margin:0">${esc(t('dashboard.spendingByCategory'))}</h2>
      ${fixed.length ? `<button class="btn small ghost" data-action="toggle-fixed" aria-pressed="${state.ui.hideFixed}">${esc(t(state.ui.hideFixed ? 'dashboard.showFixed' : 'dashboard.hideFixed'))}</button>` : ''}
    </div>
    ${usualMonths.length && current.length ? `<p class="chart-note muted"><span><span class="key-tick"></span>${esc(t(usualMonths.length === 1 ? 'dashboard.usualKeyOne' : 'dashboard.usualKey', { count: usualMonths.length }))}${ongoing ? ` · ${esc(t('dashboard.soFar'))}` : ''}</span></p>` : ''}
    <div class="usual-list">${shown.map(rowHtml).join('') || `<p class="muted">${esc(t('dashboard.noSpending'))}</p>`}</div>
    ${hidden.length ? `<p class="chart-note muted">${esc(t('dashboard.fixedHidden', { names: hidden.map(name => categoryName(name, t)).join(', ') }))}</p>` : ''}
  </div>`;
}

function renderTrend(t, { rows, totalAvg, focus }, palette, currency) {
  const avgOf = (name) => rows.find(r => r.name === name).avg;
  let title = t('dashboard.trend');
  let key = '';
  if (focus.length > 1) {
    title = t('dashboard.compare', { count: focus.length });
    key = focus.map(name => `<span>${dot(cssColor(name, palette))}${esc(categoryName(name, t))}${avgOf(name) === null ? '' : ` · ${esc(t('dashboard.avgShort'))} ${money(avgOf(name), { currency, whole: true })}`}</span>`).join('');
  } else {
    if (focus.length) title = categoryName(focus[0], t);
    const avg = focus.length ? avgOf(focus[0]) : totalAvg;
    if (avg !== null) key = `<span><span class="key-dash"></span>${esc(t('dashboard.trendAvg', { amount: money(avg, { currency, whole: true }) }))}</span>`;
  }
  return `
  <div class="card">
    <h2 style="margin:0">${esc(title)}</h2>
    <p class="chart-note trend-key muted">${key}</p>
    <div class="chart-box"><canvas id="chart-trend" role="img" aria-label="${esc(title)}"></canvas></div>
  </div>`;
}

// One row per category, every month the range shows: a cell is shaded by how far it sits
// above or below that category's own average, so a heavy month stands out whatever its size.
function renderWhere(state, t, { month, span, partial, rows, totals, totalAvg, focus }, palette, currency) {
  if (!rows.length) return '';
  const lang = state.ui.lang;
  const number = new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { maximumFractionDigits: 0, useGrouping: false });
  const tint = (value, avg) => {
    const ratio = avg ? value / avg - 1 : 0;
    if (Math.abs(ratio) < 0.15) return '';
    return `--tint:color-mix(in srgb, var(${ratio > 0 ? '--danger' : '--chart-1'}) ${Math.round(10 + Math.min(Math.abs(ratio), 1) * 35)}%, transparent)`;
  };
  const avgText = (avg) => (avg === null ? '–' : number.format(avg));
  // A phone has no room for the Avg column, so the average moves under the name there.
  const avgLine = (avg) => `<small class="where-name-avg">${esc(t('dashboard.avgShort'))} ${avgText(avg)}</small>`;
  const head = span.map((m, i) => {
    const [name, year] = monthLabel(m, lang).split('-');
    return `<th scope="col" class="${m === month ? 'current' : ''}" ${partial.has(m) ? `title="${esc(t('dashboard.partialMonth'))}"` : ''}>${esc(name)}${i === 0 || m.endsWith('-01') ? `<small>${year}</small>` : ''}</th>`;
  }).join('');
  const body = rows.map((r) => {
    const on = !focus.length || focus.includes(r.name);
    const label = categoryName(r.name, t);
    const cells = r.values.map((value, i) => {
      if (!value) return '<td><span class="where-cell">–</span></td>';
      const m = span[i];
      return `<td><button class="where-cell" data-action="dash-open-tx" data-cat="${esc(r.name)}" data-month="${m}" style="${on && !partial.has(m) ? tint(value, r.avg) : ''}" title="${esc(`${label} · ${monthTitle(m, lang)} · ${money(value, { currency })}`)}">${number.format(value)}</button></td>`;
    }).join('');
    return `<tr class="${on ? '' : 'dim'}"><th scope="row" class="where-name">${dot(cssColor(r.name, palette))}${esc(label)}${avgLine(r.avg)}</th>${cells}<td class="where-avg">${avgText(r.avg)}</td></tr>`;
  }).join('');
  const swatch = (color) => `<span class="cat-dot" style="background:color-mix(in srgb, var(${color}) 40%, transparent)"></span>`;
  return `
  <div class="card chart-wide">
    <h2 style="margin:0">${esc(t('dashboard.whereItWent'))}</h2>
    <p class="chart-note where-key muted"><span>${swatch('--danger')}${esc(t('dashboard.aboveAverage'))}</span><span>${swatch('--chart-1')}${esc(t('dashboard.belowAverage'))}</span></p>
    <div class="where-scroll">
      <table class="where-table">
        <thead><tr><th scope="col" class="where-name">${esc(currencySymbol(currency))}</th>${head}<th scope="col" class="where-avg">${esc(t('dashboard.avgShort'))}</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th scope="row" class="where-name">${esc(t('dashboard.totalRow'))}${avgLine(totalAvg)}</th>${totals.map(v => `<td><span class="where-cell">${number.format(v)}</span></td>`).join('')}<td class="where-avg">${avgText(totalAvg)}</td></tr></tfoot>
      </table>
    </div>
  </div>`;
}

// render() replaces the whole DOM; an unchanged chart moves its old box into the new
// placeholder. The box, not just the canvas: Chart.js's ResizeObserver watches the canvas's parent.
function keepOrBuild(id, key, build) {
  const canvas = document.getElementById(id);
  const prev = kept.get(id);
  if (prev?.key === key) {
    canvas.parentElement.replaceWith(prev.box);
    return;
  }
  prev?.chart.destroy();
  kept.set(id, { key, box: canvas.parentElement, chart: build(canvas) });
}

function renderWelcome(state, t) {
  const account = state.accounts.find(a => a.id === state.activeAccountId);
  const title = state.accounts.length > 1 && account ? t('dashboard.emptyTitle', { account: account.name }) : t('dashboard.welcomeTitle');
  return `
  <div class="card welcome-card">
    <h2>${esc(title)}</h2>
    <p class="muted">${esc(t('dashboard.welcomeText'))}</p>
    <div class="welcome-actions">
      <button class="btn primary" data-action="open-bank-sync">${icons.bank} ${esc(t('bank.linkBank'))}</button>
      <button class="btn" data-action="welcome-import-csv">${icons.import} ${esc(t('header.importCsv'))}</button>
      <input type="file" id="welcome-csv-file" accept=".csv" data-action-change="import-csv" hidden>
      <button class="btn" data-action="welcome-add-tx">＋ ${esc(t('dashboard.welcomeAdd'))}</button>
    </div>
    ${renderStarterOffer(state, t)}
  </div>`;
}

export function render(state, t) {
  if (!state.transactions.length) {
    return `
  <section class="view">
    ${state.accounts.length > 1 ? renderTotal(state, t) : accountBalance(state).amount !== null ? renderBalance(state, t) : ''}
    ${renderAccountGrid(state, t)}
    ${renderWelcome(state, t)}
  </section>`;
  }
  const month = dashboardMonth(state);
  const currency = accountCurrency(state);
  const palette = categoryPalette(state);
  const view = analysis(state);

  return `
  <section class="view">
    ${state.accounts.length > 1 ? renderTotal(state, t) : renderBalance(state, t)}
    ${renderAccountGrid(state, t)}
    ${renderMonthStepper(state, t, month)}
    ${renderMonth(state, monthTransactions(state, month), t, currency)}
    ${renderToCategorise(state, t)}
    <div class="charts">
      ${renderAnalysisBar(state, t, view, palette)}
      ${renderUsual(state, t, view, palette, currency)}
      ${renderTrend(t, view, palette, currency)}
      ${renderWhere(state, t, view, palette, currency)}
      <div class="card chart-wide">
        <h2 style="margin:0 0 8px">${esc(t('dashboard.monthlyOverview'))}</h2>
        <div class="chart-box"><canvas id="chart-flow"></canvas></div>
      </div>
    </div>
  </section>`;
}

export function afterRender(state, t) {
  // The Balance card's last sync time comes from the bank status, otherwise loaded only by the bank panel.
  if (state.ui.tab === 'dashboard' && !bankStatusAsked && !state.ui.bankStatus && state.accounts.some(a => a.balanceSource === 'bank')) {
    bankStatusAsked = true;
    api.bankStatus().then(bankStatus => setUi({ bankStatus }), () => {});
  }
  // The newest months are on the right: a phone opens the table there, and a re-render keeps
  // the place the person scrolled to.
  const where = document.querySelector('.where-scroll');
  if (where) {
    where.scrollLeft = where.scrollWidth - where.clientWidth - whereFromRight;
    where.addEventListener('scroll', () => { whereFromRight = where.scrollWidth - where.clientWidth - where.scrollLeft; }, { passive: true });
  }
  if (state.ui.tab !== 'dashboard' || typeof Chart === 'undefined' || !state.transactions.length) {
    for (const { chart } of kept.values()) chart.destroy();
    kept.clear();
    return;
  }

  const colors = chartColors();
  const palette = categoryPalette(state);
  const colorFor = (name) => (palette.slotIndex.has(name) ? colors.palette[palette.slotIndex.get(name)] : colors.other);
  const currency = accountCurrency(state);
  const axisTick = (value) => money(value, { currency, compact: true });
  const monthCount = RANGE_MONTHS[state.ui.chartRange] || 6;
  const month = dashboardMonth(state);
  Chart.defaults.color = colors.text;
  Chart.defaults.borderColor = colors.grid;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? { animation: false } : {};
  const shared = [colors, Chart.defaults.font.family, state.ui.lang, currency, motion];
  const scales = () => ({
    x: { grid: { display: false } },
    y: { beginAtZero: true, ticks: { callback: axisTick } },
  });
  const tooltipLabel = (ctx) => `${ctx.dataset.label}: ${money(ctx.parsed.y, { currency })}`;

  const view = analysis(state);
  const labels = view.span.map(m => monthLabel(m, state.ui.lang));
  let trendType = 'bar';
  let datasets;
  if (view.focus.length > 1) {
    trendType = 'line';
    let greys = 0;
    datasets = view.focus.map((name) => {
      const color = colorFor(name);
      return {
        label: categoryName(name, t),
        data: view.rows.find(r => r.name === name).values.map(round2),
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2,
        borderDash: palette.slotIndex.has(name) ? [] : GREY_DASHES[greys++],
        pointRadius: 3,
        pointBorderColor: colors.surface,
        pointBorderWidth: 2,
        tension: 0.25,
      };
    });
  } else {
    const name = view.focus[0];
    const row = view.rows.find(r => r.name === name);
    const avg = row ? row.avg : view.totalAvg;
    datasets = [{
      type: 'bar',
      label: name ? categoryName(name, t) : t('dashboard.spending'),
      data: (row ? row.values : view.totals).map(round2),
      backgroundColor: name ? colorFor(name) : colors.palette[0],
      borderRadius: 4,
      borderSkipped: 'start',
      maxBarThickness: 24,
      order: 2,
    }];
    if (avg !== null) {
      datasets.push({
        type: 'line',
        label: t('dashboard.average'),
        data: labels.map(() => round2(avg)),
        borderColor: colors.text,
        borderDash: [6, 4],
        borderWidth: 1.5,
        pointRadius: 0,
        pointHoverRadius: 0,
        order: 1,
      });
    }
  }
  keepOrBuild('chart-trend', JSON.stringify([shared, trendType, labels, datasets]), canvas => new Chart(canvas, {
    type: trendType,
    data: { labels, datasets },
    options: {
      ...motion,
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: tooltipLabel } } },
      scales: scales(),
    },
  }));

  const flow = monthlyData(transactionsUpTo(state, month), counts(state));
  const from = Math.max(flow.monthKeys.length - monthCount, 0);
  const flowData = {
    labels: flow.monthKeys.slice(from).map(m => monthLabel(m, state.ui.lang)),
    datasets: [
      { label: t('dashboard.income'), data: flow.income.slice(from), backgroundColor: colors.palette[1] },
      { label: t('dashboard.spending'), data: flow.spending.slice(from), backgroundColor: colors.palette[0] },
    ].map(d => ({ ...d, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 22 })),
  };
  keepOrBuild('chart-flow', JSON.stringify([shared, flowData]), canvas => new Chart(canvas, {
    type: 'bar',
    data: flowData,
    options: {
      ...motion,
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8, boxHeight: 8 } },
        tooltip: { callbacks: { label: tooltipLabel } },
      },
      scales: scales(),
    },
  }));
}

// Every render rebuilds the chips from a string, which would scroll the tapped chip out of view.
function keepingChipScroll(update) {
  const left = document.querySelector('.focus-chips')?.scrollLeft || 0;
  update();
  const chips = document.querySelector('.focus-chips');
  if (chips) chips.scrollLeft = left;
}

export const actions = {
  'chart-range': (el) => setUi({ chartRange: el.dataset.range }),
  'chart-focus': (el) => {
    const name = el.dataset.cat;
    const focus = get().ui.chartFocus;
    const next = !name ? [] : focus.includes(name) ? focus.filter(c => c !== name) : [...focus, name].slice(-MAX_FOCUS);
    keepingChipScroll(() => setUi({ chartFocus: next }));
  },
  'toggle-fixed': () => setUi({ hideFixed: !get().ui.hideFixed }),
  'dash-open-tx': (el) => {
    setFilter({
      categories: [el.dataset.cat], description: '', categorySearch: '',
      currentMonth: false, dateFilterType: 'month', month: el.dataset.month, year: '', startDate: '', endDate: '',
    });
    location.hash = '#/transactions';
  },
  'dash-month-step': (el) => {
    const next = addMonths(dashboardMonth(get()), Number(el.dataset.step));
    setUi({ dashMonth: next >= monthKey(todayIso()) ? '' : next });
  },
  'dash-month-now': () => setUi({ dashMonth: '' }),
  'dash-categorise': openInbox,
  'welcome-import-csv': () => document.getElementById('welcome-csv-file').click(),
  'welcome-add-tx': () => {
    set({ creatingTx: true });
    location.hash = '#/transactions';
  },
  'open-set-balance': () => {
    setUi({ panel: 'accounts', settingsOpen: false, balanceFormOpen: true });
    document.getElementById('opening-balance').focus();
  },
};
