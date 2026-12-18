'use strict';

const budgetService = require('../services/budget.service');

const budgetController = {
  /**
   * GET /api/budget
   * Returns current week and month budget summary including real vs total expenses.
   */
  async getSummary(req, res, next) {
    try {
      const summary = await budgetService.getSummary();
      return res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/widget/summary
   * Returns compact budget & today spending summary for smartwatch/wearable widgets.
   */
  async getWidgetSummary(req, res, next) {
    try {
      const summary = await budgetService.getWidgetSummary();
      return res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/budget/chart
   * Returns daily spending data for current week and month for charts.
   */
  async getChart(req, res, next) {
    try {
      const data = await budgetService.getChartData();
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/budget/spending-summary?mode=week&year=2026&month=7
   * GET /api/budget/spending-summary?mode=month&year=2026
   * Returns per-week or per-month spending totals for bar charts.
   */
  async getSpendingSummary(req, res, next) {
    try {
      const { mode, year, month } = req.query;

      if (!['week', 'month'].includes(mode)) {
        return res.status(400).json({ error: 'mode must be "week" or "month"' });
      }

      const yearNum = parseInt(year, 10);
      if (!yearNum || yearNum < 2000 || yearNum > 2100) {
        return res.status(400).json({ error: 'year must be a valid 4-digit year' });
      }

      let monthNum;
      if (mode === 'week') {
        monthNum = parseInt(month, 10);
        if (!monthNum || monthNum < 1 || monthNum > 12) {
          return res.status(400).json({ error: 'month is required (1–12) for week mode' });
        }
      }

      const data = await budgetService.getSpendingSummary(mode, yearNum, monthNum);
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },
  /**
   * GET /api/budget/daily-summary
   * Returns today's (WIB) spending total and top 5 most expensive transactions.
   */
  async getDailySummary(req, res, next) {
    try {
      const data = await budgetService.getDailySummary();
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },
  /**
   * GET /api/budget/daily-chart
   * Query params: year, month, week
   */
  async getDailyChart(req, res, next) {
    try {
      const now = new Date();
      const year = parseInt(req.query.year || now.getFullYear(), 10);
      const month = parseInt(req.query.month || (now.getMonth() + 1), 10);
      const week = req.query.week ? parseInt(req.query.week, 10) : undefined;

      const data = await budgetService.getDailyChartData(year, month, week);
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/budget/category-breakdown
   * Query params: period ('week' | 'month' | 'last_month' | '3_months' | 'year' | 'all'), dateFrom, dateTo
   */
  async getCategoryBreakdown(req, res, next) {
    try {
      const { period, dateFrom, dateTo } = req.query;
      const data = await budgetService.getCategoryBreakdown({ period, dateFrom, dateTo });
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/budget/ai-summary
   * Query params: period ('week' | 'month' | 'last_month' | '3_months' | 'year' | 'all'), dateFrom, dateTo
   */
  async getAiSummary(req, res, next) {
    try {
      const { period, dateFrom, dateTo } = req.query;
      const data = await budgetService.getAiExpenseSummary({ period, dateFrom, dateTo });
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/budget/ai-advisor/chat
   * Body: { message: string, history?: Array<{ role: 'user'|'assistant', content: string }>, period?: string }
   */
  async chatWithAiAdvisor(req, res, next) {
    try {
      const { message, history = [], period = 'month' } = req.body;
      if (!message || typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ error: 'Pesan pertanyaan wajib diisi (message is required)' });
      }

      const data = await budgetService.chatWithAdvisor({
        message: message.trim(),
        history,
        period,
      });

      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/budget/calendar
   * Query params:
   *   mode: 'daily' | 'monthly' | 'yearly' (default 'monthly')
   *   date: YYYY-MM-DD (for daily mode)
   *   year: YYYY (for monthly & yearly modes)
   *   month: 1..12 (for monthly mode)
   */
  async getCalendar(req, res, next) {
    try {
      const { mode = 'monthly', date, year, month } = req.query;
      const data = await budgetService.getCalendarData({ mode, date, year, month });
      return res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  },
};

module.exports = budgetController;
