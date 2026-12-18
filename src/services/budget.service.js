'use strict';

const moment = require('moment-timezone');
const http = require('http');
const https = require('https');
const transactionRepository = require('../repositories/transaction.repository');
const alertRepository = require('../repositories/alert.repository');
const aiService = require('./ai.service');
const env = require('../config/env');

const TZ = 'Asia/Jakarta'; // WIB (UTC+7)

/**
 * Get the current moment in WIB.
 *
 * @returns {moment.Moment}
 */
function nowWIB() {
  return moment().tz(TZ);
}

/**
 * Build compact period metrics for lightweight widget consumers.
 *
 * @param {number} realSpent
 * @param {number} budget
 * @returns {{ realSpent: number, budget: number, percentUsed: number, isOverBudget: boolean }}
 */
function buildWidgetPeriod(realSpent, budget) {
  const percentUsed = budget > 0 ? Math.min(100, Math.round((realSpent / budget) * 100)) : 0;
  return {
    realSpent,
    budget,
    percentUsed,
    isOverBudget: realSpent > budget,
  };
}

/**
 * Fetch last night's bedtime & wakeTime from local garmin-momcare service.
 * Fails gracefully (returns null) so expense widget summary is never blocked.
 *
 * @returns {Promise<{ bedtime: string|null, wakeTime: string|null }|null>}
 */
function fetchMomcareSleep() {
  if (!env.MOMCARE_API_URL) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const targetUrl = new URL('/api/dashboard', env.MOMCARE_API_URL);
      const client = targetUrl.protocol === 'https:' ? https : http;
      const req = client.get(targetUrl, { timeout: 1500 }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            const payload = parsed && (parsed.data || parsed);
            const bedtime = payload && typeof payload.bedtime === 'string' ? payload.bedtime : null;
            const wakeTime = payload && typeof payload.wakeTime === 'string' ? payload.wakeTime : null;
            if (!bedtime && !wakeTime) {
              return resolve(null);
            }
            return resolve({ bedtime, wakeTime });
          } catch (_) {
            return resolve(null);
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
}

/**
 * Budget Service — calculates budget consumption.
 *
 * Budget calculation rules:
 *   - "Real" expenses: transactions where is_ignored = false
 *   - "Total" expenses: all transactions regardless of is_ignored
 *   - Budget limits come from env: WEEKLY_BUDGET, MONTHLY_BUDGET
 *
 * All date boundaries are computed in WIB (Asia/Jakarta).
 * The DB column `transaction_date` stores naive WIB timestamps.
 */
const budgetService = {
  /**
   * Returns budget summary for current week, current month, and credit card billing cycle.
   *
   * Week = Monday to Sunday (WIB)
   * Month = 1st to last day of current month (WIB)
   * Credit Card = 4th of cycle month to 3rd of following month (WIB)
   *
   * @returns {Promise<Object>}
   */
  async getSummary() {
    const { weekStart, weekEnd } = budgetService.getCurrentWeekRange();
    const { monthStart, monthEnd } = budgetService.getCurrentMonthRange();
    const { ccStart, ccEnd, cycleLabel } = budgetService.getCreditCardCycleRange();

    const [weekReal, weekTotal, monthReal, monthTotal, ccReal, ccTotal] = await Promise.all([
      transactionRepository.sumAmount(weekStart, weekEnd, true),
      transactionRepository.sumAmount(weekStart, weekEnd, false),
      transactionRepository.sumAmount(monthStart, monthEnd, true),
      transactionRepository.sumAmount(monthStart, monthEnd, false),
      transactionRepository.sumAmount(ccStart, ccEnd, true),
      transactionRepository.sumAmount(ccStart, ccEnd, false),
    ]);

    return {
      week: {
        start: weekStart,
        end: weekEnd,
        budget: env.WEEKLY_BUDGET,
        realSpent: weekReal,
        totalSpent: weekTotal,
        remaining: Math.max(0, env.WEEKLY_BUDGET - weekReal),
        percentUsed: Math.min(100, Math.round((weekReal / env.WEEKLY_BUDGET) * 100)),
        isOverBudget: weekReal > env.WEEKLY_BUDGET,
      },
      month: {
        start: monthStart,
        end: monthEnd,
        budget: env.MONTHLY_BUDGET,
        realSpent: monthReal,
        totalSpent: monthTotal,
        remaining: Math.max(0, env.MONTHLY_BUDGET - monthReal),
        percentUsed: Math.min(100, Math.round((monthReal / env.MONTHLY_BUDGET) * 100)),
        isOverBudget: monthReal > env.MONTHLY_BUDGET,
      },
      creditCard: {
        start: ccStart,
        end: ccEnd,
        budget: env.MONTHLY_BUDGET,
        realSpent: ccReal,
        totalSpent: ccTotal,
        remaining: Math.max(0, env.MONTHLY_BUDGET - ccReal),
        percentUsed: Math.min(100, Math.round((ccReal / env.MONTHLY_BUDGET) * 100)),
        isOverBudget: ccReal > env.MONTHLY_BUDGET,
        cycleLabel,
      },
    };
  },

  /**
   * Wrapper to fetch latest sleep bedtime & wakeTime from garmin-momcare (mockable in tests).
   *
   * @returns {Promise<{ bedtime: string|null, wakeTime: string|null }|null>}
   */
  async getLatestSleep() {
    return fetchMomcareSleep();
  },

  /**
   * Returns a compact single-payload summary (< 1 KB) for smartwatch widgets & watch faces.
   * Combines today's spending, week/month/credit-card budget status, alert count,
   * latest non-ignored transactions, and last night's sleep bedtime/wakeTime.
   *
   * @returns {Promise<Object>}
   */
  async getWidgetSummary() {
    const today = nowWIB();
    const todayStart = today.clone().startOf('day').toDate();
    const todayEnd = today.clone().endOf('day').toDate();
    const { weekStart, weekEnd } = budgetService.getCurrentWeekRange();
    const { monthStart, monthEnd } = budgetService.getCurrentMonthRange();
    const { ccStart, ccEnd } = budgetService.getCreditCardCycleRange();

    const [todayReal, weekReal, monthReal, ccReal, alertCount, recentTransactions, sleep] = await Promise.all([
      transactionRepository.sumAmount(todayStart, todayEnd, true),
      transactionRepository.sumAmount(weekStart, weekEnd, true),
      transactionRepository.sumAmount(monthStart, monthEnd, true),
      transactionRepository.sumAmount(ccStart, ccEnd, true),
      alertRepository.countUnresolved(),
      transactionRepository.findRecentNonIgnored(4),
      budgetService.getLatestSleep(),
    ]);

    return {
      today: { realSpent: todayReal },
      week: buildWidgetPeriod(weekReal, env.WEEKLY_BUDGET),
      month: buildWidgetPeriod(monthReal, env.MONTHLY_BUDGET),
      creditCard: buildWidgetPeriod(ccReal, env.MONTHLY_BUDGET),
      alertCount,
      recentTransactions: recentTransactions.map((tx) => ({
        merchant: String(tx.merchant || 'Unknown').trim().slice(0, 18),
        amount: tx.amount,
        date: tx.date,
      })),
      sleep,
      updatedAt: today.format(),
    };
  },

  /**
   * Returns the Monday–Sunday boundaries of the current WIB week.
   *
   * moment's isoWeek starts on Monday (ISO 8601), so startOf('isoWeek')
   * gives Monday 00:00:00 and endOf('isoWeek') gives Sunday 23:59:59 — all
   * in WIB — which we then convert to plain JS Dates for DB queries.
   *
   * @returns {{ weekStart: Date, weekEnd: Date }}
   */
  getCurrentWeekRange() {
    const weekStart = nowWIB().startOf('isoWeek').toDate();
    const weekEnd   = nowWIB().endOf('isoWeek').toDate();
    return { weekStart, weekEnd };
  },

  /**
   * Returns total real spending (is_ignored = false) for the current WIB week.
   *
   * @returns {Promise<number>}
   */
  async getCurrentWeekSpent() {
    const { weekStart, weekEnd } = budgetService.getCurrentWeekRange();
    return transactionRepository.sumAmount(weekStart, weekEnd, true);
  },

  /**
   * Returns the first–last day boundaries of the current WIB month.
   *
   * @returns {{ monthStart: Date, monthEnd: Date }}
   */
  getCurrentMonthRange() {
    const monthStart = nowWIB().startOf('month').toDate();
    const monthEnd   = nowWIB().endOf('month').toDate();
    return { monthStart, monthEnd };
  },

  /**
   * Returns the boundaries of the credit card billing cycle in WIB (4th to 3rd).
   *
   * If today is >= 4th of month M, the cycle is 4 M to 3 M+1.
   * If today is 1st-3rd of month M, the cycle is 4 M-1 to 3 M.
   *
   * @param {moment.Moment|Date} [date]
   * @returns {{ ccStart: Date, ccEnd: Date, cycleLabel: string }}
   */
  getCreditCardCycleRange(date) {
    const m = date ? moment.tz(date, TZ) : nowWIB();
    let startM, endM;

    if (m.date() >= 4) {
      startM = m.clone().date(4).startOf('day');
      endM   = m.clone().add(1, 'month').date(3).endOf('day');
    } else {
      startM = m.clone().subtract(1, 'month').date(4).startOf('day');
      endM   = m.clone().date(3).endOf('day');
    }

    return {
      ccStart: startM.toDate(),
      ccEnd: endM.toDate(),
      cycleLabel: `${startM.format('D MMM')} – ${endM.format('D MMM YYYY')}`,
    };
  },

  /**
   * Returns daily spending data for the current week, month, and credit card cycle for charts.
   *
   * @returns {Promise<Object>}
   */
  async getChartData() {
    const { weekStart, weekEnd }   = budgetService.getCurrentWeekRange();
    const { monthStart, monthEnd } = budgetService.getCurrentMonthRange();
    const { ccStart, ccEnd, cycleLabel } = budgetService.getCreditCardCycleRange();

    const [weekRows, monthRows, ccRows] = await Promise.all([
      transactionRepository.findDailyTotals(weekStart, weekEnd),
      transactionRepository.findDailyTotals(monthStart, monthEnd),
      transactionRepository.findDailyTotals(ccStart, ccEnd),
    ]);

    // Build a map for quick lookup by 'YYYY-MM-DD' key (WIB date)
    const toMap = (rows) => Object.fromEntries(rows.map((r) => [r.date, r]));
    const weekMap  = toMap(weekRows);
    const monthMap = toMap(monthRows);
    const ccMap    = toMap(ccRows);

    // Iterate day-by-day in WIB and fill gaps with zeros.
    // Only include days up to today — future days are excluded so that the
    // cumulative line stops at the current day instead of extending flat to
    // the end of the period.
    const today = nowWIB().startOf('day');

    const fillDays = (start, end, map) => {
      const days = [];
      const cur  = moment.tz(start, TZ).startOf('day');
      // Cap at today so we don't plot future zero-spending days
      const last = moment.min(moment.tz(end, TZ).startOf('day'), today);

      while (cur.isSameOrBefore(last)) {
        const dateStr = cur.format('YYYY-MM-DD');
        days.push(map[dateStr] || { date: dateStr, realSpent: 0, totalSpent: 0 });
        cur.add(1, 'day');
      }
      return days;
    };

    return {
      weekly: {
        days: fillDays(weekStart, weekEnd, weekMap),
        budget: env.WEEKLY_BUDGET,
      },
      monthly: {
        days: fillDays(monthStart, monthEnd, monthMap),
        budget: env.MONTHLY_BUDGET,
      },
      creditCard: {
        days: fillDays(ccStart, ccEnd, ccMap),
        budget: env.MONTHLY_BUDGET,
        cycleLabel,
      },
    };
  },

  /**
   * Returns per-week or per-month spending totals with budget status.
   *
   * @param {'week'|'month'} mode
   * @param {number} year
   * @param {number} [month]  1-indexed, required when mode === 'week'
   * @returns {Promise<Object>}
   */
  async getSpendingSummary(mode, year, month) {
    if (mode === 'week') {
      const rows = await transactionRepository.findWeeklyTotals(year, month);
      return {
        mode: 'week',
        year,
        month,
        budget: env.WEEKLY_BUDGET,
        entries: rows, // { week, startDate, endDate, realSpent, totalSpent }
      };
    }

    // mode === 'month'
    const rows = await transactionRepository.findMonthlyTotals(year);
    const map  = Object.fromEntries(rows.map((r) => [r.month, r]));

    const months = Array.from({ length: 12 }, (_, i) => {
      const m = i + 1;
      return map[m] || { month: m, realSpent: 0, totalSpent: 0 };
    });

    return {
      mode: 'month',
      year,
      budget: env.MONTHLY_BUDGET,
      entries: months,
    };
  },

  /**
   * Returns today's (WIB) spending summary with top 5 most expensive
   * non-ignored transactions.
   *
   * @returns {Promise<Object>}
   */
  async getDailySummary() {
    const today      = nowWIB();
    const todayStart = today.clone().startOf('day').toDate();
    const todayEnd   = today.clone().endOf('day').toDate();

    const result = await transactionRepository.findDailySummary(todayStart, todayEnd);

    return {
      date: today.format('YYYY-MM-DD'),
      totalSpent: result.totalSpent,
      realSpent:  result.realSpent,
      topTransactions: result.topTransactions,
    };
  },

  /**
   * Returns daily spending totals for a specific week of a given month & year.
   *
   * @param {number} year
   * @param {number} month (1-indexed)
   * @param {number} [weekNum] 1-indexed (optional, defaults to current/first week)
   * @returns {Promise<Object>}
   */
  async getDailyChartData(year, month, weekNum) {
    const weeklyTotals = await transactionRepository.findWeeklyTotals(year, month);
    if (!weeklyTotals || weeklyTotals.length === 0) {
      return {
        year,
        month,
        week: 1,
        startDate: '',
        endDate: '',
        budget: env.WEEKLY_BUDGET,
        availableWeeks: [],
        days: [],
      };
    }

    // Default to target week or closest matching week
    const targetWeek = weeklyTotals.find((w) => w.week === parseInt(weekNum, 10)) || weeklyTotals[0];

    const weekStart = moment.tz(targetWeek.startDate, TZ).startOf('day').toDate();
    const weekEnd   = moment.tz(targetWeek.endDate,   TZ).endOf('day').toDate();

    const dailyRows = await transactionRepository.findDailyTotals(weekStart, weekEnd);
    const dailyMap  = Object.fromEntries(dailyRows.map((r) => [r.date, r]));

    const days = [];
    const cur  = moment.tz(weekStart, TZ).startOf('day');
    const last = moment.tz(weekEnd,   TZ).startOf('day');

    while (cur.isSameOrBefore(last)) {
      const dateStr = cur.format('YYYY-MM-DD');
      days.push(dailyMap[dateStr] || { date: dateStr, realSpent: 0, totalSpent: 0 });
      cur.add(1, 'day');
    }

    return {
      year,
      month,
      week: targetWeek.week,
      startDate: targetWeek.startDate,
      endDate: targetWeek.endDate,
      budget: env.WEEKLY_BUDGET,
      availableWeeks: weeklyTotals.map((w) => ({
        week: w.week,
        startDate: w.startDate,
        endDate: w.endDate,
        realSpent: w.realSpent,
      })),
      days,
    };
  },

  /**
   * Helper to resolve start and end Dates for a specified period name or custom bounds.
   *
   * @param {string} [period='month'] - 'week' | 'month' | 'last_month' | '3_months' | 'year' | 'all'
   * @param {string|Date} [customFrom]
   * @param {string|Date} [customTo]
   * @returns {{ dateFrom: Date|undefined, dateTo: Date|undefined, label: string }}
   */
  resolvePeriodBounds(period = 'month', customFrom, customTo) {
    if (customFrom || customTo) {
      const from = customFrom ? new Date(customFrom) : undefined;
      const to   = customTo   ? new Date(customTo)   : undefined;
      return {
        dateFrom: from,
        dateTo: to,
        label: 'Kustom',
      };
    }

    const now = nowWIB();

    switch (period) {
      case 'week':
        return {
          dateFrom: now.clone().startOf('isoWeek').toDate(),
          dateTo: now.clone().endOf('isoWeek').toDate(),
          label: 'Minggu Ini',
        };
      case 'last_month': {
        const lastM = now.clone().subtract(1, 'month');
        return {
          dateFrom: lastM.clone().startOf('month').toDate(),
          dateTo: lastM.clone().endOf('month').toDate(),
          label: lastM.format('MMMM YYYY'),
        };
      }
      case '3_months':
        return {
          dateFrom: now.clone().subtract(2, 'months').startOf('month').toDate(),
          dateTo: now.clone().endOf('month').toDate(),
          label: '3 Bulan Terakhir',
        };
      case 'year':
        return {
          dateFrom: now.clone().startOf('year').toDate(),
          dateTo: now.clone().endOf('year').toDate(),
          label: now.format('YYYY'),
        };
      case 'all':
        return {
          dateFrom: undefined,
          dateTo: undefined,
          label: 'Semua Waktu',
        };
      case 'credit_card':
      case 'cc': {
        const { ccStart, ccEnd, cycleLabel } = budgetService.getCreditCardCycleRange();
        return {
          dateFrom: ccStart,
          dateTo: ccEnd,
          label: `Tagihan KK (${cycleLabel})`,
        };
      }
      case 'month':
      default:
        return {
          dateFrom: now.clone().startOf('month').toDate(),
          dateTo: now.clone().endOf('month').toDate(),
          label: now.format('MMMM YYYY'),
        };
    }
  },

  /**
   * Get category breakdown of expenses with top merchants.
   *
   * @param {Object} [params]
   * @param {string} [params.period='month']
   * @param {string|Date} [params.dateFrom]
   * @param {string|Date} [params.dateTo]
   * @returns {Promise<Object>}
   */
  async getCategoryBreakdown({ period = 'month', dateFrom, dateTo } = {}) {
    const bounds = budgetService.resolvePeriodBounds(period, dateFrom, dateTo);

    const [breakdown, topMerchants] = await Promise.all([
      transactionRepository.findCategoryBreakdown({
        dateFrom: bounds.dateFrom,
        dateTo: bounds.dateTo,
        excludeIgnored: true,
      }),
      transactionRepository.findTopMerchants({
        dateFrom: bounds.dateFrom,
        dateTo: bounds.dateTo,
        limit: 5,
        excludeIgnored: true,
      }),
    ]);

    return {
      period,
      label: bounds.label,
      dateFrom: bounds.dateFrom ? bounds.dateFrom.toISOString() : null,
      dateTo: bounds.dateTo ? bounds.dateTo.toISOString() : null,
      totalSpent: breakdown.totalSpent,
      totalCount: breakdown.totalCount,
      uncategorizedCount: breakdown.uncategorizedCount,
      uncategorizedSpent: breakdown.uncategorizedSpent,
      categories: breakdown.categories,
      topMerchants,
    };
  },

  /**
   * Generate an AI-powered financial summary of the expenses.
   *
   * @param {Object} [params]
   * @param {string} [params.period='month']
   * @param {string|Date} [params.dateFrom]
   * @param {string|Date} [params.dateTo]
   * @returns {Promise<Object>}
   */
  async getAiExpenseSummary({ period = 'month', dateFrom, dateTo } = {}) {
    const breakdownData = await budgetService.getCategoryBreakdown({ period, dateFrom, dateTo });

    // Fetch budget context if available
    let budgetInfo = null;
    if (period === 'month') {
      const summary = await budgetService.getSummary();
      budgetInfo = summary.month;
    } else if (period === 'week') {
      const summary = await budgetService.getSummary();
      budgetInfo = summary.week;
    }

    // Fetch 5 recent transactions
    const recent = await transactionRepository.findRecent(5);

    const aiSummary = await aiService.generateExpenseSummary({
      period: breakdownData.label || period,
      totalSpent: breakdownData.totalSpent,
      totalCount: breakdownData.totalCount,
      categoryBreakdown: breakdownData.categories,
      topMerchants: breakdownData.topMerchants,
      budget: budgetInfo,
      recentTransactions: recent,
    });

    return {
      period,
      label: breakdownData.label,
      dateFrom: breakdownData.dateFrom,
      dateTo: breakdownData.dateTo,
      totalSpent: breakdownData.totalSpent,
      totalCount: breakdownData.totalCount,
      categories: breakdownData.categories,
      topMerchants: breakdownData.topMerchants,
      ai: aiSummary,
    };
  },

  /**
   * Conversational chat with the AI Financial Advisor.
   *
   * @param {Object} params
   * @param {string} params.message
   * @param {Array<{ role: string, content: string }>} [params.history]
   * @param {string} [params.period='month']
   * @returns {Promise<{ reply: string, suggestions: string[], timestamp: string }>}
   */
  async chatWithAdvisor({ message, history = [], period = 'month' }) {
    const breakdownData = await budgetService.getCategoryBreakdown({ period });
    const summary = await budgetService.getSummary();
    const recent = await transactionRepository.findRecent(15);

    return aiService.chatWithAdvisor({
      userMessage: message,
      history,
      financialContext: {
        period: breakdownData.label || period,
        totalSpent: breakdownData.totalSpent,
        totalCount: breakdownData.totalCount,
        categories: breakdownData.categories,
        topMerchants: breakdownData.topMerchants,
        budgetSummary: summary,
        recentTransactions: recent,
      },
    });
  },

  /**
   * Calendar view data for expenses across daily, monthly, and yearly granularities.
   * - Daily: see daily expenses, transaction count, transactions list, month's daily average
   * - Monthly: see monthly expenses, month total, calendar grid days with totals, active days, highest day
   * - Yearly: see yearly total and average monthly expense (avg monthly), 12-month breakdown
   *
   * @param {Object} [params]
   * @param {'daily'|'monthly'|'yearly'} [params.mode='monthly']
   * @param {string} [params.date] - YYYY-MM-DD
   * @param {number|string} [params.year]
   * @param {number|string} [params.month] - 1..12
   * @returns {Promise<Object>}
   */
  async getCalendarData({ mode = 'monthly', date, year, month } = {}) {
    const MONTH_NAMES = [
      'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
      'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
    ];
    const MONTH_SHORTS = [
      'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
      'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des',
    ];

    const now = nowWIB();

    if (mode === 'daily') {
      const targetM = date ? moment.tz(date, 'YYYY-MM-DD', TZ).startOf('day') : now.clone().startOf('day');
      const dateStr = targetM.format('YYYY-MM-DD');

      const startOfDay = targetM.toDate();
      const endOfDay   = targetM.clone().endOf('day').toDate();

      const startOfMonth = targetM.clone().startOf('month').toDate();
      const endOfMonth   = targetM.clone().endOf('month').toDate();

      const [dailySummary, dailyTxs, monthTotal] = await Promise.all([
        transactionRepository.findDailySummary(startOfDay, endOfDay, 100),
        transactionRepository.findAll({
          dateFrom: startOfDay,
          dateTo: endOfDay,
          isIgnored: false,
          limit: 100,
          sortBy: 'date',
          sortOrder: 'desc',
        }),
        transactionRepository.sumAmount(startOfMonth, endOfMonth, true),
      ]);

      const daysInMonth = targetM.daysInMonth();
      const isCurrentMonth = targetM.year() === now.year() && targetM.month() === now.month();
      const elapsedDaysInMonth = isCurrentMonth ? Math.max(1, now.date()) : daysInMonth;
      const monthDailyAverage = Math.round(monthTotal / elapsedDaysInMonth);

      return {
        mode: 'daily',
        date: dateStr,
        dayOfWeek: targetM.isoWeekday(), // 1=Mon, 7=Sun
        dayName: targetM.format('dddd'),
        formattedDate: `${targetM.date()} ${MONTH_NAMES[targetM.month()]} ${targetM.year()}`,
        totalSpent: dailySummary.totalSpent,
        realSpent: dailySummary.realSpent,
        transactionCount: dailyTxs.total,
        monthDailyAverage,
        monthTotal,
        transactions: dailyTxs.data,
      };
    }

    if (mode === 'yearly') {
      const targetYear = parseInt(year, 10) || now.year();
      const monthlyRows = await transactionRepository.findMonthlyTotals(targetYear);
      const monthlyMap = Object.fromEntries(monthlyRows.map((r) => [r.month, r]));

      const isCurrentYear = targetYear === now.year();
      const elapsedMonths = isCurrentYear ? Math.max(1, now.month() + 1) : 12;

      let totalSpent = 0;
      let totalTransactions = 0;
      let highestMonth = null;
      let lowestMonth = null;

      const months = Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        const row = monthlyMap[m];
        const spent = row ? row.realSpent : 0;
        const txCount = row ? (row.count || 0) : 0;

        totalSpent += spent;
        totalTransactions += txCount;

        return {
          month: m,
          monthName: MONTH_NAMES[i],
          shortName: MONTH_SHORTS[i],
          totalSpent: spent,
          transactionCount: txCount,
        };
      });

      // Calculate average monthly spent ("yearly see avg monthly")
      const averageMonthlySpent = Math.round(totalSpent / elapsedMonths);

      // Find highest & lowest month among elapsed months
      for (let i = 0; i < elapsedMonths; i++) {
        const mItem = months[i];
        if (!highestMonth || mItem.totalSpent > highestMonth.amount) {
          highestMonth = {
            month: mItem.month,
            monthName: mItem.monthName,
            amount: mItem.totalSpent,
          };
        }
        if (!lowestMonth || mItem.totalSpent < lowestMonth.amount) {
          lowestMonth = {
            month: mItem.month,
            monthName: mItem.monthName,
            amount: mItem.totalSpent,
          };
        }
      }

      // Add difference from average for each month
      const monthsWithComparison = months.map((m) => {
        const diffFromAvg = m.totalSpent - averageMonthlySpent;
        const ratio = averageMonthlySpent > 0 ? (m.totalSpent / averageMonthlySpent) : 0;
        return {
          ...m,
          diffFromAvg,
          ratioToAvg: Math.round(ratio * 100) / 100,
        };
      });

      return {
        mode: 'yearly',
        year: targetYear,
        totalSpent,
        transactionCount: totalTransactions,
        elapsedMonths,
        averageMonthlySpent,
        highestMonth: highestMonth && highestMonth.amount > 0 ? highestMonth : null,
        lowestMonth: lowestMonth ? lowestMonth : null,
        months: monthsWithComparison,
      };
    }

    // Default mode: 'monthly'
    const targetYear = parseInt(year, 10) || now.year();
    const targetMonth = parseInt(month, 10) || (now.month() + 1);

    const monthStr = String(targetMonth).padStart(2, '0');
    const firstDayOfMonth = moment.tz(`${targetYear}-${monthStr}-01`, 'YYYY-MM-DD', TZ).startOf('day');
    const lastDayOfMonth  = firstDayOfMonth.clone().endOf('month').endOf('day');
    const daysInMonth     = firstDayOfMonth.daysInMonth();

    const [dailyTotals, monthTxs] = await Promise.all([
      transactionRepository.findDailyTotals(firstDayOfMonth.toDate(), lastDayOfMonth.toDate()),
      transactionRepository.findAll({
        dateFrom: firstDayOfMonth.toDate(),
        dateTo: lastDayOfMonth.toDate(),
        isIgnored: false,
        limit: 500,
        sortBy: 'date',
        sortOrder: 'desc',
      }),
    ]);

    const dailyMap = Object.fromEntries(dailyTotals.map((d) => [d.date, d]));

    // Group transactions by date for quick lookup
    const txsByDate = {};
    for (const tx of monthTxs.data) {
      const dKey = moment.tz(tx.transaction_date, TZ).format('YYYY-MM-DD');
      if (!txsByDate[dKey]) txsByDate[dKey] = [];
      txsByDate[dKey].push(tx);
    }

    let totalSpent = 0;
    let activeDays = 0;
    let highestDay = null;

    const days = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dStr = `${targetYear}-${monthStr}-${String(d).padStart(2, '0')}`;
      const dayMoment = moment.tz(dStr, 'YYYY-MM-DD', TZ);
      const spent = dailyMap[dStr]?.realSpent || 0;
      const dayTxs = txsByDate[dStr] || [];

      totalSpent += spent;
      if (spent > 0) activeDays++;

      if (spent > 0 && (!highestDay || spent > highestDay.amount)) {
        highestDay = {
          date: dStr,
          day: d,
          amount: spent,
        };
      }

      days.push({
        date: dStr,
        day: d,
        dayOfWeek: dayMoment.isoWeekday(), // 1=Mon, 7=Sun
        totalSpent: spent,
        transactionCount: dayTxs.length,
      });
    }

    const isCurrentMonth = targetYear === now.year() && targetMonth === (now.month() + 1);
    const elapsedDays = isCurrentMonth ? Math.max(1, Math.min(now.date(), daysInMonth)) : daysInMonth;
    const averageDailySpent = Math.round(totalSpent / elapsedDays);

    return {
      mode: 'monthly',
      year: targetYear,
      month: targetMonth,
      monthName: MONTH_NAMES[targetMonth - 1],
      formattedMonthYear: `${MONTH_NAMES[targetMonth - 1]} ${targetYear}`,
      totalSpent,
      transactionCount: monthTxs.total,
      activeDays,
      elapsedDays,
      averageDailySpent,
      highestDay,
      days,
      transactions: monthTxs.data,
    };
  },
};

module.exports = budgetService;
