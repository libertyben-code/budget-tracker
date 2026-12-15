import { monthKey, todayIso, relativeMonthStart } from '/shared/dates.js';

export function filteredTransactions(state) {
  const { filter, sort } = state;
  const nowMonth = monthKey(todayIso());
  const query = filter.description.toLowerCase();
  const amountMatches = amountMatcher(filter.description);

  const filtered = state.transactions.filter(t => {
    if (filter.categories.length > 0 && !filter.categories.includes(t.category)) return false;
    if (query && !t.description.toLowerCase().includes(query) && !amountMatches?.(t.amount)) return false;
    if (filter.categorySearch && !t.category.toLowerCase().includes(filter.categorySearch.toLowerCase())) return false;

    const txMonth = monthKey(t.date);
    if (filter.currentMonth && txMonth !== nowMonth) return false;

    if (filter.dateFilterType === 'year' && filter.year) {
      if (t.date.slice(0, 4) !== filter.year) return false;
    } else if (filter.dateFilterType === 'month' && filter.month) {
      if (filter.month === '__last_month__') {
        if (txMonth !== addMonths(nowMonth, -1)) return false;
      } else if (filter.month === '__last_3_months__') {
        if (txMonth < monthKey(relativeMonthStart(3)) || txMonth > nowMonth) return false;
      } else if (filter.month === '__last_6_months__') {
        if (txMonth < monthKey(relativeMonthStart(6)) || txMonth > nowMonth) return false;
      } else if (txMonth !== filter.month) {
        return false;
      }
    } else if (filter.dateFilterType === 'dateRange' && filter.startDate && filter.endDate) {
      if (t.date < filter.startDate || t.date > filter.endDate) return false;
    }

    return true;
  });

  if (sort.key) {
    const dir = sort.direction === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      let av;
      let bv;
      if (sort.key === 'date') { av = a.date; bv = b.date; }
      else if (sort.key === 'amount') { av = a.amount; bv = b.amount; }
      else { av = a.category.toLowerCase(); bv = b.category.toLowerCase(); }
      return av < bv ? -dir : av > bv ? dir : 0;
    });
  }

  return filtered;
}

// "32" finds 32.00 to 32.99 either sign; "32.5" finds 32.50 to 32.59. "32,50", "€32" and "-£32" read
// the same, and so do amounts copied as shown: a comma before three last digits groups thousands
// ("1,950.00"), any space does too ("1 950,00").
function amountMatcher(text) {
  const q = text.replace(/[\s€£$]/g, '').replace(/^[-+]/, '').replace(/,(?=\d{3}(?!\d))/g, '').replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(q)) return null;
  if (!q.includes('.')) return (amount) => Math.trunc(Math.abs(amount)) === Number(q);
  return (amount) => Math.abs(amount).toFixed(2).startsWith(q);
}

export function addMonths(m, delta) {
  const [year, month] = m.split('-').map(Number);
  const d = new Date(year, month - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function dashboardMonth(state) {
  return state.ui.dashMonth || monthKey(todayIso());
}

export function monthTransactions(state, month) {
  return state.transactions.filter(t => monthKey(t.date) === month);
}

export function transactionsUpTo(state, month) {
  return state.transactions.filter(t => monthKey(t.date) <= month);
}

// A manual balance is summed here too (the server does the same) so an added or edited row
// shows at once; accounts only reload with the account data.
export function accountBalance(state) {
  const account = state.accounts.find(a => a.id === state.activeAccountId);
  if (account?.balanceSource !== 'manual') {
    return { amount: account?.balance ?? null, asOf: account?.balanceAsOf ?? null, source: account?.balanceSource ?? null };
  }
  let total = account.openingBalance;
  let asOf = account.openingBalanceDate;
  for (const t of state.transactions) {
    if (t.date < account.openingBalanceDate) continue;
    total += t.amount;
    if (t.date > asOf) asOf = t.date;
  }
  return { amount: Math.round(total * 100) / 100, asOf, source: 'manual' };
}

// A bootstrap cached by the service worker before accounts had a currency has none.
export function accountCurrency(state) {
  return state.accounts.find(a => a.id === state.activeAccountId)?.currency || 'EUR';
}

export function lastBankSync(state) {
  return (state.ui.bankStatus?.connections || [])
    .flatMap(c => c.accounts)
    .filter(a => a.enabled && a.accountId === state.activeAccountId && a.lastSyncAt)
    .map(a => a.lastSyncAt)
    .sort()
    .at(-1) || null;
}

export function bankSyncFailed(state) {
  return (state.ui.bankStatus?.connections || [])
    .flatMap(c => c.accounts)
    .some(a => a.enabled && a.accountId === state.activeAccountId && a.lastSyncStatus && a.lastSyncStatus !== 'ok');
}

export function categories(state) {
  return [...new Set([
    ...state.transactions.map(t => t.category),
    ...state.categories.map(c => c.name),
  ])].sort();
}

export function months(state) {
  return [...new Set(state.transactions.map(t => monthKey(t.date)))].filter(Boolean).sort().reverse();
}

export function years(state) {
  return [...new Set(state.transactions.map(t => t.date.slice(0, 4)))].filter(Boolean).sort().reverse();
}

// Money moved between the household's own accounts moves the balance but is neither income nor
// spending: a category flagged "left out", and any category that feeds a savings account.
export function counts(state) {
  const leftOut = new Set([
    ...state.categories.filter(c => c.leftOut).map(c => c.name),
    ...state.savingsAccounts.map(s => s.category).filter(Boolean),
  ]);
  return t => !leftOut.has(t.category);
}

export function stats(rows, counted) {
  let total = 0;
  let spending = 0;
  let income = 0;
  let moved = 0;
  let movedCount = 0;
  for (const t of rows) {
    if (!counted(t)) {
      moved += t.amount;
      movedCount++;
      continue;
    }
    total += t.amount;
    if (t.amount < 0) spending += Math.abs(t.amount);
    else income += t.amount;
  }
  return { total, spending, income, moved, movedCount };
}

// Slots are assigned from the full dataset so filtering never repaints a
// surviving category. Past 8 spending categories, the smallest fold into the "other" grey.
export function categoryPalette(state) {
  const counted = counts(state);
  const totals = {};
  for (const t of state.transactions) {
    if (t.amount >= 0 || !counted(t)) continue;
    totals[t.category] = (totals[t.category] || 0) + Math.abs(t.amount);
  }
  const ranked = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
  const kept = (ranked.length <= 8 ? ranked : ranked.slice(0, 7)).sort();
  return {
    slotIndex: new Map(kept.map((c, i) => [c, i])),
    fold: new Set(ranked.slice(kept.length)),
  };
}

// The last `count` months up to `month`, starting no earlier than the first month with data.
// A month with no transaction still counts, as nothing spent.
export function monthSpan(state, month, count) {
  const earliest = months(state).at(-1);
  const span = [];
  for (let m = month; earliest && m >= earliest && span.length < count; m = addMonths(m, -1)) span.unshift(m);
  return span;
}

// Months that would drag an average down: the one in progress, and a first month whose
// history starts after its first week (a bank hands over 90 days, not whole months).
export function partialMonths(state) {
  const first = state.transactions.reduce((min, t) => (t.date && t.date < min ? t.date : min), '9999-99-99');
  const partial = new Set([monthKey(todayIso())]);
  if (Number(first.slice(8, 10)) > 7) partial.add(monthKey(first));
  return partial;
}

// { category: { month: amount spent } } over the given months.
export function spendingByCategoryMonth(state, monthKeys) {
  const wanted = new Set(monthKeys);
  const counted = counts(state);
  const grid = {};
  for (const t of state.transactions) {
    const m = monthKey(t.date);
    if (t.amount >= 0 || !wanted.has(m) || !counted(t)) continue;
    grid[t.category] ??= {};
    grid[t.category][m] = (grid[t.category][m] || 0) + Math.abs(t.amount);
  }
  return grid;
}

export function monthlyData(filtered, counted) {
  const monthly = {};
  for (const t of filtered) {
    const m = monthKey(t.date);
    if (!m || !counted(t)) continue;
    monthly[m] = monthly[m] || { spending: 0, income: 0 };
    if (t.amount < 0) monthly[m].spending += Math.abs(t.amount);
    else monthly[m].income += t.amount;
  }
  const keys = Object.keys(monthly).sort();
  return {
    monthKeys: keys,
    spending: keys.map(k => Number(monthly[k].spending.toFixed(2))),
    income: keys.map(k => Number(monthly[k].income.toFixed(2))),
  };
}

export function jointData(state) {
  const wanted = state.joint.wanted || 0;
  const salary1 = state.joint.salary1 || 0;
  const salary2 = state.joint.salary2 || 0;
  const totalSalaries = salary1 + salary2;
  return {
    person1: totalSalaries > 0 ? (wanted * salary1) / totalSalaries : 0,
    person2: totalSalaries > 0 ? (wanted * salary2) / totalSalaries : 0,
    ready: wanted > 0 && totalSalaries > 0,
  };
}

export function monthLabel(m, lang) {
  const [year, month] = m.split('-');
  const date = new Date(Number(year), Number(month) - 1, 1);
  const name = new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { month: 'short' }).format(date);
  return `${name.charAt(0).toUpperCase()}${name.slice(1).replace('.', '')}-${year.slice(-2)}`;
}

export function dayTitle(iso, lang) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(year, month - 1, day));
}

export function monthTitle(m, lang) {
  const [year, month] = m.split('-');
  const name = new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { month: 'long', year: 'numeric' })
    .format(new Date(Number(year), Number(month) - 1, 1));
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
