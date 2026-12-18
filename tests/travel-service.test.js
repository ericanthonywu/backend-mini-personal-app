'use strict';

const travelService = require('../src/services/travel.service');
const emailParserService = require('../src/services/email-parser.service');
const transactionService = require('../src/services/transaction.service');
const settingsRepository = require('../src/repositories/settings.repository');
const categoryRepository = require('../src/repositories/category.repository');
const transactionRepository = require('../src/repositories/transaction.repository');
const merchantRuleRepository = require('../src/repositories/merchant-rule.repository');
const aiService = require('../src/services/ai.service');
const notificationService = require('../src/services/notification.service');
const db = require('../src/config/database');

describe('Travel Feature (Category, Travel Mode Bypass & Analytics)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await db.destroy();
  });

  const travelCategory = {
    id: 'cat-travel-uuid',
    name: 'Travel',
    color: '#FF9F43',
    is_default: true,
  };

  describe('travelService.getTravelMode & setTravelMode', () => {
    it('returns disabled by default when setting has enabled: false', async () => {
      jest.spyOn(settingsRepository, 'findByKey').mockResolvedValue({
        key: 'travel_mode',
        value: { enabled: false, tripName: null, activatedAt: null },
      });
      jest.spyOn(categoryRepository, 'findByName').mockResolvedValue(travelCategory);

      const mode = await travelService.getTravelMode();
      expect(mode.enabled).toBe(false);
      expect(mode.categoryId).toBe('cat-travel-uuid');
      expect(mode.categoryName).toBe('Travel');
    });

    it('enables travel mode with an optional trip name and persists it', async () => {
      jest.spyOn(settingsRepository, 'findByKey').mockResolvedValue(null);
      jest.spyOn(categoryRepository, 'findByName').mockResolvedValue(travelCategory);
      const upsertSpy = jest.spyOn(settingsRepository, 'upsert').mockResolvedValue({});

      const mode = await travelService.setTravelMode({
        enabled: true,
        tripName: '  Tokyo Autumn  ',
      });

      expect(mode.enabled).toBe(true);
      expect(mode.tripName).toBe('Tokyo Autumn');
      expect(mode.activatedAt).toBeTruthy();
      expect(upsertSpy).toHaveBeenCalledWith(
        'travel_mode',
        expect.objectContaining({
          enabled: true,
          tripName: 'Tokyo Autumn',
        })
      );
    });

    it('clears tripName and activatedAt when disabled', async () => {
      jest.spyOn(settingsRepository, 'findByKey').mockResolvedValue({
        key: 'travel_mode',
        value: { enabled: true, tripName: 'Bali Trip', activatedAt: '2026-07-01 10:00:00' },
      });
      jest.spyOn(categoryRepository, 'findByName').mockResolvedValue(travelCategory);
      jest.spyOn(settingsRepository, 'upsert').mockResolvedValue({});

      const mode = await travelService.setTravelMode({ enabled: false });
      expect(mode.enabled).toBe(false);
      expect(mode.tripName).toBeNull();
      expect(mode.activatedAt).toBeNull();
    });
  });

  describe('Travel Mode bypass in emailParserService', () => {
    const validHtml = `
      <table>
        <tr><td>Merchant / ATM</td><td>:</td><td><span>7-ELEVEN SHIBUYA</span></td></tr>
        <tr><td>Jenis Transaksi</td><td>:</td><td><span>INTERNATIONAL</span></td></tr>
        <tr><td>Pada Tanggal</td><td>:</td><td><span>12-10-2026 19:30:00 WIB</span></td></tr>
        <tr><td>Sejumlah</td><td>:</td><td><span>Rp125.000,00</span></td></tr>
      </table>
    `;

    it('routes all incoming BCA emails directly to Travel and bypasses merchant rules & AI when Travel Mode is ON', async () => {
      jest.spyOn(travelService, 'getTravelMode').mockResolvedValue({
        enabled: true,
        tripName: 'Japan 2026',
        activatedAt: '2026-10-10 08:00:00',
        categoryId: travelCategory.id,
        categoryName: 'Travel',
        categoryColor: '#FF9F43',
      });

      jest.spyOn(emailParserService, 'fetchBcaEmails').mockResolvedValue([
        {
          messageId: '<travel-tx-1@bca.co.id>',
          subject: 'Credit Card Transaction Notification',
          from: { value: [{ address: 'kartukreditbca@bca.co.id' }] },
          html: validHtml,
        },
      ]);

      const ruleSpy = jest.spyOn(merchantRuleRepository, 'findMatchingRule');
      const aiSpy = jest.spyOn(aiService, 'categorizeTransaction');
      const createSpy = jest
        .spyOn(transactionRepository, 'createIgnoreDuplicate')
        .mockResolvedValue({ id: 'tx-travel-1' });
      jest.spyOn(notificationService, 'notifyNewTransaction').mockResolvedValue(true);

      const res = await emailParserService.pollAndInsert({});

      expect(res.inserted).toBe(1);
      expect(ruleSpy).not.toHaveBeenCalled();
      expect(aiSpy).not.toHaveBeenCalled();
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          merchant: '7-ELEVEN SHIBUYA',
          categoryId: travelCategory.id,
          notes: '[Japan 2026] 7-ELEVEN SHIBUYA - INTERNATIONAL',
        })
      );
    });
  });

  describe('Travel Mode bypass in transactionService.create', () => {
    it('routes manual transaction to Travel and skips AI categorization when Travel Mode is ON', async () => {
      jest.spyOn(travelService, 'getTravelMode').mockResolvedValue({
        enabled: true,
        tripName: 'Bali Trip',
        activatedAt: '2026-08-01 09:00:00',
        categoryId: travelCategory.id,
        categoryName: 'Travel',
        categoryColor: '#FF9F43',
      });

      const aiSpy = jest.spyOn(aiService, 'categorizeTransaction');
      const createSpy = jest.spyOn(transactionRepository, 'create').mockResolvedValue({
        id: 'tx-manual-travel-1',
        amount: 350000,
        merchant: 'BEACH CLUB',
        category_id: travelCategory.id,
      });
      jest.spyOn(transactionRepository, 'findById').mockResolvedValue({
        id: 'tx-manual-travel-1',
        amount: 350000,
        merchant: 'BEACH CLUB',
        category_id: travelCategory.id,
        category_name: 'Travel',
        category_color: '#FF9F43',
      });
      jest.spyOn(notificationService, 'notifyNewTransaction').mockResolvedValue(true);

      const result = await transactionService.create({
        amount: 350000,
        merchant: 'BEACH CLUB',
        transactionDate: new Date('2026-08-02T12:00:00Z'),
      });

      expect(result.category_name).toBe('Travel');
      expect(aiSpy).not.toHaveBeenCalled();
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          categoryId: travelCategory.id,
          notes: '[Bali Trip] BEACH CLUB - Manual',
        })
      );
    });
  });

  describe('travelService.getAnalytics', () => {
    it('computes this-year total, monthly breakdown, peak month, and yearly history', async () => {
      const currentYear = new Date().getFullYear();

      jest.spyOn(travelService, 'getTravelMode').mockResolvedValue({
        enabled: false,
        tripName: null,
        activatedAt: null,
        categoryId: travelCategory.id,
        categoryName: 'Travel',
        categoryColor: '#FF9F43',
      });

      jest.spyOn(transactionRepository, 'findMonthlyTotalsByCategory').mockResolvedValue([
        { month: 3, totalSpent: 3200000, count: 4 },
        { month: 7, totalSpent: 7800000, count: 9 },
      ]);

      jest.spyOn(transactionRepository, 'findYearlyTotalsByCategory').mockResolvedValue([
        { year: currentYear - 1, totalSpent: 15000000, count: 20, activeMonths: 3 },
        { year: currentYear, totalSpent: 11000000, count: 13, activeMonths: 2 },
      ]);

      jest.spyOn(transactionRepository, 'sumAmount').mockResolvedValue(55000000);
      jest.spyOn(transactionRepository, 'findTopMerchantsByCategory').mockResolvedValue([
        { merchant: 'GARUDA INDONESIA', totalSpent: 4500000, count: 2 },
      ]);
      jest.spyOn(transactionRepository, 'findRecentByCategory').mockResolvedValue([]);

      const analytics = await travelService.getAnalytics({ year: currentYear });

      expect(analytics.thisYearTotal).toBe(11000000);
      expect(analytics.thisYearCount).toBe(13);
      expect(analytics.thisYearSharePercent).toBe(20);
      expect(analytics.allTimeTotal).toBe(26000000);
      expect(analytics.activeMonthsCount).toBe(2);
      expect(analytics.averagePerActiveMonth).toBe(5500000);
      expect(analytics.peakMonth).toEqual({
        month: 7,
        monthName: 'July',
        shortName: 'Jul',
        totalSpent: 7800000,
        transactionCount: 9,
      });
      expect(analytics.monthlyBreakdown).toHaveLength(12);
      expect(analytics.monthlyBreakdown[2].monthName).toBe('March');
      expect(analytics.monthlyBreakdown[2].totalSpent).toBe(3200000);
      expect(analytics.yearlyHistory).toHaveLength(2);
      expect(analytics.yearlyHistory[0].year).toBe(currentYear - 1);
      expect(analytics.yearlyHistory[1].year).toBe(currentYear);
    });
  });
});
