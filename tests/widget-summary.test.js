'use strict';

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const env = require('../src/config/env');
const routes = require('../src/routes/index');
const errorHandler = require('../src/middlewares/error-handler');
const budgetService = require('../src/services/budget.service');
const transactionRepository = require('../src/repositories/transaction.repository');
const alertRepository = require('../src/repositories/alert.repository');
const db = require('../src/config/database');

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorHandler);
  return app;
}

describe('Garmin Widget Summary (GET /api/widget/summary)', () => {
  const app = buildTestApp();
  let originalWidgetToken;
  let originalWeeklyBudget;
  let originalMonthlyBudget;

  beforeEach(() => {
    originalWidgetToken = env.GARMIN_WIDGET_TOKEN;
    originalWeeklyBudget = env.WEEKLY_BUDGET;
    originalMonthlyBudget = env.MONTHLY_BUDGET;
  });

  afterEach(() => {
    env.GARMIN_WIDGET_TOKEN = originalWidgetToken;
    env.WEEKLY_BUDGET = originalWeeklyBudget;
    env.MONTHLY_BUDGET = originalMonthlyBudget;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('budgetService.getWidgetSummary', () => {
    it('returns compact WIB summary with today, week, month, creditCard, alertCount, and recentTransactions (< 1 KB)', async () => {
      env.WEEKLY_BUDGET = 2000000;
      env.MONTHLY_BUDGET = 8000000;

      const sumSpy = jest
        .spyOn(transactionRepository, 'sumAmount')
        .mockResolvedValueOnce(125000)   // today
        .mockResolvedValueOnce(850000)   // week
        .mockResolvedValueOnce(4200000)  // month
        .mockResolvedValueOnce(2540000); // creditCard
      const alertSpy = jest.spyOn(alertRepository, 'countUnresolved').mockResolvedValue(2);
      const recentSpy = jest.spyOn(transactionRepository, 'findRecentNonIgnored').mockResolvedValue([
        { merchant: 'SHOPEEFOOD VERY LONG MERCHANT NAME', amount: 42000, date: '18/12' },
        { merchant: 'STARBUCKS', amount: 65000, date: '17/12' },
      ]);
      const sleepSpy = jest.spyOn(budgetService, 'getLatestSleep').mockResolvedValue({
        bedtime: '01:15',
        wakeTime: '09:50',
      });

      const summary = await budgetService.getWidgetSummary();

      expect(sumSpy).toHaveBeenCalledTimes(4);
      for (const call of sumSpy.mock.calls) {
        expect(call[2]).toBe(true); // excludeIgnored = true
      }
      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(recentSpy).toHaveBeenCalledWith(4);
      expect(sleepSpy).toHaveBeenCalledTimes(1);

      expect(summary).toEqual({
        today: { realSpent: 125000 },
        week: { realSpent: 850000, budget: 2000000, percentUsed: 43, isOverBudget: false },
        month: { realSpent: 4200000, budget: 8000000, percentUsed: 53, isOverBudget: false },
        creditCard: { realSpent: 2540000, budget: 8000000, percentUsed: 32, isOverBudget: false },
        alertCount: 2,
        recentTransactions: [
          { merchant: 'SHOPEEFOOD VERY LO', amount: 42000, date: '18/12' },
          { merchant: 'STARBUCKS', amount: 65000, date: '17/12' },
        ],
        sleep: { bedtime: '01:15', wakeTime: '09:50' },
        updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/),
      });

      const payloadSize = Buffer.byteLength(JSON.stringify(summary), 'utf8');
      expect(payloadSize).toBeLessThan(1024);
    });

    it('caps percentUsed at 100 and flags isOverBudget when spending exceeds budget', async () => {
      env.WEEKLY_BUDGET = 1000000;
      env.MONTHLY_BUDGET = 5000000;

      jest
        .spyOn(transactionRepository, 'sumAmount')
        .mockResolvedValueOnce(300000)
        .mockResolvedValueOnce(1400000)
        .mockResolvedValueOnce(6200000)
        .mockResolvedValueOnce(5000000);
      jest.spyOn(alertRepository, 'countUnresolved').mockResolvedValue(0);
      jest.spyOn(transactionRepository, 'findRecentNonIgnored').mockResolvedValue([]);
      jest.spyOn(budgetService, 'getLatestSleep').mockResolvedValue(null);

      const summary = await budgetService.getWidgetSummary();

      expect(summary.week).toEqual({
        realSpent: 1400000,
        budget: 1000000,
        percentUsed: 100,
        isOverBudget: true,
      });
      expect(summary.month).toEqual({
        realSpent: 6200000,
        budget: 5000000,
        percentUsed: 100,
        isOverBudget: true,
      });
      expect(summary.creditCard).toEqual({
        realSpent: 5000000,
        budget: 5000000,
        percentUsed: 100,
        isOverBudget: false,
      });
    });
  });

  describe('Auth and route scoping', () => {
    it('rejects requests without an Authorization header', async () => {
      const res = await request(app).get('/api/widget/summary');
      expect(res.status).toBe(401);
    });

    it('rejects requests with an invalid token when GARMIN_WIDGET_TOKEN is unset', async () => {
      env.GARMIN_WIDGET_TOKEN = '';
      const res = await request(app)
        .get('/api/widget/summary')
        .set('Authorization', 'Bearer not-a-valid-token');
      expect(res.status).toBe(401);
    });

    it('allows GET /api/widget/summary with a valid GARMIN_WIDGET_TOKEN', async () => {
      env.GARMIN_WIDGET_TOKEN = 'garmin-secret-token-123';
      const mockPayload = {
        today: { realSpent: 125000 },
        week: { realSpent: 850000, budget: 2000000, percentUsed: 43, isOverBudget: false },
        month: { realSpent: 4200000, budget: 8000000, percentUsed: 53, isOverBudget: false },
        creditCard: { realSpent: 2540000, budget: 8000000, percentUsed: 32, isOverBudget: false },
        alertCount: 0,
        updatedAt: '2026-12-17T17:14:00+07:00',
      };
      jest.spyOn(budgetService, 'getWidgetSummary').mockResolvedValue(mockPayload);

      const res = await request(app)
        .get('/api/widget/summary')
        .set('Authorization', 'Bearer garmin-secret-token-123');

      expect(res.status).toBe(200);
      expect(res.body).toEqual(mockPayload);
    });

    it('rejects GARMIN_WIDGET_TOKEN on all other protected routes (strict read-only scope)', async () => {
      env.GARMIN_WIDGET_TOKEN = 'garmin-secret-token-123';

      const budgetRes = await request(app)
        .get('/api/budget')
        .set('Authorization', 'Bearer garmin-secret-token-123');
      expect(budgetRes.status).toBe(401);

      const txRes = await request(app)
        .get('/api/transactions')
        .set('Authorization', 'Bearer garmin-secret-token-123');
      expect(txRes.status).toBe(401);
    });

    it('still allows GET /api/widget/summary with a valid standard JWT', async () => {
      env.GARMIN_WIDGET_TOKEN = 'garmin-secret-token-123';
      const token = jwt.sign({ sub: 'owner' }, env.JWT_SECRET, { expiresIn: '1h' });
      const mockPayload = {
        today: { realSpent: 0 },
        week: { realSpent: 0, budget: 1000000, percentUsed: 0, isOverBudget: false },
        month: { realSpent: 0, budget: 5000000, percentUsed: 0, isOverBudget: false },
        creditCard: { realSpent: 0, budget: 5000000, percentUsed: 0, isOverBudget: false },
        alertCount: 0,
        updatedAt: '2026-12-17T17:14:00+07:00',
      };
      jest.spyOn(budgetService, 'getWidgetSummary').mockResolvedValue(mockPayload);

      const res = await request(app)
        .get('/api/widget/summary')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(mockPayload);
    });
  });
});
