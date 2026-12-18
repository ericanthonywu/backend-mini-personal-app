'use strict';

const moment = require('moment-timezone');
const settingsRepository = require('../repositories/settings.repository');
const categoryRepository = require('../repositories/category.repository');
const transactionRepository = require('../repositories/transaction.repository');

const TZ = 'Asia/Jakarta'; // WIB (UTC+7)
const TRAVEL_MODE_KEY = 'travel_mode';
const TRAVEL_CATEGORY_NAME = 'Travel';
const TRAVEL_CATEGORY_COLOR = '#FF9F43';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const MONTH_SHORTS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function nowWIB() {
  return moment().tz(TZ);
}

function parseSettingValue(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (_) {
      return {};
    }
  }
  return raw;
}

/**
 * Travel Service — manages Travel category, Travel Mode toggle, and travel spending analytics.
 */
const travelService = {
  TRAVEL_CATEGORY_NAME,
  TRAVEL_CATEGORY_COLOR,

  /**
   * Ensures the Travel category exists and returns it.
   *
   * @returns {Promise<Object>}
   */
  async getOrCreateTravelCategory() {
    const existing = await categoryRepository.findByName(TRAVEL_CATEGORY_NAME);
    if (existing) return existing;

    return categoryRepository.create({
      name: TRAVEL_CATEGORY_NAME,
      color: TRAVEL_CATEGORY_COLOR,
    });
  },

  /**
   * Returns current Travel Mode status along with Travel category metadata.
   *
   * @returns {Promise<{ enabled: boolean, tripName: string|null, activatedAt: string|null, categoryId: string, categoryName: string, categoryColor: string }>}
   */
  async getTravelMode() {
    const [settingRow, travelCategory] = await Promise.all([
      settingsRepository.findByKey(TRAVEL_MODE_KEY),
      travelService.getOrCreateTravelCategory(),
    ]);

    const val = parseSettingValue(settingRow?.value);

    return {
      enabled: Boolean(val.enabled),
      tripName: val.tripName || null,
      activatedAt: val.activatedAt || null,
      categoryId: travelCategory.id,
      categoryName: travelCategory.name,
      categoryColor: travelCategory.color || TRAVEL_CATEGORY_COLOR,
    };
  },

  /**
   * Enable or disable Travel Mode (with optional trip name label).
   * When enabled, all new expenses are routed directly to the Travel category
   * and bypass AI auto-categorization and merchant rules.
   *
   * @param {{ enabled: boolean, tripName?: string|null }} payload
   * @returns {Promise<{ enabled: boolean, tripName: string|null, activatedAt: string|null, categoryId: string, categoryName: string, categoryColor: string }>}
   */
  async setTravelMode({ enabled, tripName }) {
    const [existingRow, travelCategory] = await Promise.all([
      settingsRepository.findByKey(TRAVEL_MODE_KEY),
      travelService.getOrCreateTravelCategory(),
    ]);

    const prev = parseSettingValue(existingRow?.value);
    const cleanedTripName =
      tripName !== undefined
        ? (typeof tripName === 'string' && tripName.trim().length > 0 ? tripName.trim() : null)
        : (enabled ? prev.tripName || null : null);

    const nextValue = {
      enabled: Boolean(enabled),
      tripName: Boolean(enabled) ? cleanedTripName : null,
      activatedAt: Boolean(enabled)
        ? (prev.enabled && prev.activatedAt ? prev.activatedAt : nowWIB().format('YYYY-MM-DD HH:mm:ss'))
        : null,
    };

    await settingsRepository.upsert(TRAVEL_MODE_KEY, nextValue);

    return {
      enabled: nextValue.enabled,
      tripName: nextValue.tripName,
      activatedAt: nextValue.activatedAt,
      categoryId: travelCategory.id,
      categoryName: travelCategory.name,
      categoryColor: travelCategory.color || TRAVEL_CATEGORY_COLOR,
    };
  },

  /**
   * Returns comprehensive travel expense analytics:
   * - Current year (YTD) travel spending total, transaction count, and % share of total annual spending
   * - Selected year monthly breakdown (all 12 months showing which months had travel spending)
   * - Multi-year travel spending history
   * - Peak travel month, average per active travel month, top merchants, and recent travel transactions
   *
   * @param {{ year?: number|string }} [params]
   * @returns {Promise<Object>}
   */
  async getAnalytics({ year } = {}) {
    const now = nowWIB();
    const currentYear = now.year();
    const parsedYear = parseInt(year, 10);
    const selectedYear =
      parsedYear && parsedYear >= 2000 && parsedYear <= 2100 ? parsedYear : currentYear;

    const travelMode = await travelService.getTravelMode();
    const categoryId = travelMode.categoryId;

    const currentYearStart = moment.tz(`${currentYear}-01-01 00:00:00`, 'YYYY-MM-DD HH:mm:ss', TZ).toDate();
    const currentYearEnd = moment.tz(`${currentYear}-12-31 23:59:59.999`, 'YYYY-MM-DD HH:mm:ss.SSS', TZ).toDate();

    const selectedYearStart = moment.tz(`${selectedYear}-01-01 00:00:00`, 'YYYY-MM-DD HH:mm:ss', TZ).toDate();
    const selectedYearEnd = moment.tz(`${selectedYear}-12-31 23:59:59.999`, 'YYYY-MM-DD HH:mm:ss.SSS', TZ).toDate();

    const [
      monthlyRows,
      yearlyRows,
      currentYearAllSpent,
      topMerchants,
      recentTransactions,
    ] = await Promise.all([
      transactionRepository.findMonthlyTotalsByCategory(categoryId, selectedYear),
      transactionRepository.findYearlyTotalsByCategory(categoryId),
      transactionRepository.sumAmount(currentYearStart, currentYearEnd, true),
      transactionRepository.findTopMerchantsByCategory({
        categoryId,
        dateFrom: selectedYearStart,
        dateTo: selectedYearEnd,
        limit: 5,
      }),
      transactionRepository.findRecentByCategory({
        categoryId,
        dateFrom: selectedYearStart,
        dateTo: selectedYearEnd,
        limit: 6,
      }),
    ]);

    // Build yearly history map, ensuring currentYear and selectedYear always appear
    const yearlyMap = new Map();
    for (const row of yearlyRows) {
      yearlyMap.set(row.year, {
        year: row.year,
        totalSpent: row.totalSpent,
        transactionCount: row.count,
        activeMonths: row.activeMonths,
      });
    }
    if (!yearlyMap.has(currentYear)) {
      yearlyMap.set(currentYear, {
        year: currentYear,
        totalSpent: 0,
        transactionCount: 0,
        activeMonths: 0,
      });
    }
    if (!yearlyMap.has(selectedYear)) {
      yearlyMap.set(selectedYear, {
        year: selectedYear,
        totalSpent: 0,
        transactionCount: 0,
        activeMonths: 0,
      });
    }

    const yearlyHistory = Array.from(yearlyMap.values()).sort((a, b) => a.year - b.year);

    const thisYearEntry = yearlyMap.get(currentYear) || {
      year: currentYear,
      totalSpent: 0,
      transactionCount: 0,
      activeMonths: 0,
    };

    const thisYearTotal = thisYearEntry.totalSpent;
    const thisYearCount = thisYearEntry.transactionCount;
    const thisYearSharePercent =
      currentYearAllSpent > 0
        ? Math.round((thisYearTotal / currentYearAllSpent) * 1000) / 10
        : 0;

    // Build 12-month breakdown for selectedYear
    const monthlyMap = Object.fromEntries(monthlyRows.map((r) => [r.month, r]));
    let selectedYearTotal = 0;
    let selectedYearCount = 0;

    const rawMonths = Array.from({ length: 12 }, (_, idx) => {
      const m = idx + 1;
      const row = monthlyMap[m];
      const spent = row ? row.totalSpent : 0;
      const txCount = row ? row.count : 0;
      selectedYearTotal += spent;
      selectedYearCount += txCount;
      return {
        month: m,
        monthName: MONTH_NAMES[idx],
        shortName: MONTH_SHORTS[idx],
        totalSpent: spent,
        transactionCount: txCount,
      };
    });

    let activeMonthsCount = 0;
    let peakMonth = null;

    const monthlyBreakdown = rawMonths.map((item) => {
      if (item.totalSpent > 0) {
        activeMonthsCount++;
        if (!peakMonth || item.totalSpent > peakMonth.totalSpent) {
          peakMonth = {
            month: item.month,
            monthName: item.monthName,
            shortName: item.shortName,
            totalSpent: item.totalSpent,
            transactionCount: item.transactionCount,
          };
        }
      }
      const percentage =
        selectedYearTotal > 0
          ? Math.round((item.totalSpent / selectedYearTotal) * 1000) / 10
          : 0;

      return {
        ...item,
        percentage,
      };
    });

    const averagePerActiveMonth =
      activeMonthsCount > 0 ? Math.round(selectedYearTotal / activeMonthsCount) : 0;

    const allTimeTotal = yearlyHistory.reduce((sum, y) => sum + y.totalSpent, 0);

    return {
      category: {
        id: travelMode.categoryId,
        name: travelMode.categoryName,
        color: travelMode.categoryColor,
      },
      travelMode: {
        enabled: travelMode.enabled,
        tripName: travelMode.tripName,
        activatedAt: travelMode.activatedAt,
      },
      currentYear,
      thisYearTotal,
      thisYearCount,
      thisYearActiveMonths: thisYearEntry.activeMonths,
      thisYearSharePercent,
      allTimeTotal,
      selectedYear,
      selectedYearTotal,
      selectedYearCount,
      activeMonthsCount,
      averagePerActiveMonth,
      peakMonth,
      monthlyBreakdown,
      yearlyHistory,
      topMerchants,
      recentTransactions,
    };
  },
};

module.exports = travelService;
