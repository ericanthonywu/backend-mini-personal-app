'use strict';

const budgetService = require('../src/services/budget.service');
const transactionRepository = require('../src/repositories/transaction.repository');
const db = require('../src/config/database');

describe('Calendar Expense Service', () => {
  afterAll(async () => {
    await db.destroy();
  });

  describe('getCalendarData - daily mode ("daily see daily")', () => {
    it('returns daily totals and transactions for the specified date', async () => {
      const mockDailySummary = {
        totalSpent: 185000,
        realSpent: 185000,
        topTransactions: [],
      };
      const mockDailyTxs = {
        data: [
          { id: 'tx-1', merchant: 'KOPI TOKO DJAWA', amount: 35000, transaction_date: new Date('2026-10-18T10:00:00Z') },
          { id: 'tx-2', merchant: 'SUPERINDO', amount: 150000, transaction_date: new Date('2026-10-18T15:30:00Z') },
        ],
        total: 2,
        totalAmount: 185000,
      };

      jest.spyOn(transactionRepository, 'findDailySummary').mockResolvedValue(mockDailySummary);
      jest.spyOn(transactionRepository, 'findAll').mockResolvedValue(mockDailyTxs);
      jest.spyOn(transactionRepository, 'sumAmount').mockResolvedValue(3100000);

      const result = await budgetService.getCalendarData({
        mode: 'daily',
        date: '2026-10-18',
      });

      expect(result.mode).toBe('daily');
      expect(result.date).toBe('2026-10-18');
      expect(result.totalSpent).toBe(185000);
      expect(result.realSpent).toBe(185000);
      expect(result.transactionCount).toBe(2);
      expect(result.transactions.length).toBe(2);
      expect(result.monthDailyAverage).toBeGreaterThan(0);
      expect(result.formattedDate).toContain('2026');

      transactionRepository.findDailySummary.mockRestore();
      transactionRepository.findAll.mockRestore();
      transactionRepository.sumAmount.mockRestore();
    });
  });

  describe('getCalendarData - monthly mode ("monthly see monthly")', () => {
    it('returns month calendar days with spending badges and summary stats', async () => {
      const mockDailyTotals = [
        { date: '2026-10-01', realSpent: 120000, totalSpent: 120000 },
        { date: '2026-10-05', realSpent: 850000, totalSpent: 850000 },
        { date: '2026-10-18', realSpent: 185000, totalSpent: 185000 },
      ];
      const mockMonthTxs = {
        data: [
          { id: 'tx-1', transaction_date: new Date('2026-10-01T08:00:00Z'), amount: 120000 },
          { id: 'tx-2', transaction_date: new Date('2026-10-05T12:00:00Z'), amount: 850000 },
          { id: 'tx-3', transaction_date: new Date('2026-10-18T14:00:00Z'), amount: 185000 },
        ],
        total: 3,
        totalAmount: 1155000,
      };

      jest.spyOn(transactionRepository, 'findDailyTotals').mockResolvedValue(mockDailyTotals);
      jest.spyOn(transactionRepository, 'findAll').mockResolvedValue(mockMonthTxs);

      const result = await budgetService.getCalendarData({
        mode: 'monthly',
        year: 2026,
        month: 10,
      });

      expect(result.mode).toBe('monthly');
      expect(result.year).toBe(2026);
      expect(result.month).toBe(10);
      expect(result.monthName).toBe('Oktober');
      expect(result.totalSpent).toBe(1155000);
      expect(result.transactionCount).toBe(3);
      expect(result.activeDays).toBe(3);
      expect(result.days.length).toBe(31); // October has 31 days
      expect(result.highestDay).toEqual({
        date: '2026-10-05',
        day: 5,
        amount: 850000,
      });

      transactionRepository.findDailyTotals.mockRestore();
      transactionRepository.findAll.mockRestore();
    });
  });

  describe('getCalendarData - yearly mode ("yearly see avg monthly")', () => {
    it('returns 12 months spending and computes average monthly expense', async () => {
      const mockMonthlyTotals = [
        { month: 1, realSpent: 4000000, count: 20 },
        { month: 2, realSpent: 3500000, count: 18 },
        { month: 3, realSpent: 4500000, count: 25 },
        { month: 4, realSpent: 5000000, count: 22 },
      ];

      jest.spyOn(transactionRepository, 'findMonthlyTotals').mockResolvedValue(mockMonthlyTotals);

      const result = await budgetService.getCalendarData({
        mode: 'yearly',
        year: 2025, // past year -> elapsedMonths is 12
      });

      expect(result.mode).toBe('yearly');
      expect(result.year).toBe(2025);
      expect(result.totalSpent).toBe(17000000);
      expect(result.months.length).toBe(12);
      expect(result.elapsedMonths).toBe(12);
      // avg monthly = 17,000,000 / 12 = 1416667
      expect(result.averageMonthlySpent).toBe(Math.round(17000000 / 12));
      expect(result.highestMonth.month).toBe(4);
      expect(result.highestMonth.amount).toBe(5000000);

      transactionRepository.findMonthlyTotals.mockRestore();
    });
  });
});
