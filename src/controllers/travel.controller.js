'use strict';

const Joi = require('joi');
const travelService = require('../services/travel.service');
const validate = require('../middlewares/validator');

const updateModeSchema = Joi.object({
  enabled: Joi.boolean().required(),
  tripName: Joi.string().max(80).allow('', null).optional(),
});

const travelController = {
  /**
   * GET /api/travel/mode
   */
  async getMode(req, res, next) {
    try {
      const mode = await travelService.getTravelMode();
      return res.status(200).json(mode);
    } catch (err) {
      next(err);
    }
  },

  /**
   * PATCH /api/travel/mode
   * Body: { enabled: boolean, tripName?: string|null }
   */
  updateMode: [
    validate(updateModeSchema),
    async (req, res, next) => {
      try {
        const mode = await travelService.setTravelMode(req.body);
        return res.status(200).json(mode);
      } catch (err) {
        next(err);
      }
    },
  ],

  /**
   * GET /api/travel/analytics?year=YYYY
   */
  async getAnalytics(req, res, next) {
    try {
      const { year } = req.query;
      const analytics = await travelService.getAnalytics({ year });
      return res.status(200).json(analytics);
    } catch (err) {
      next(err);
    }
  },
};

module.exports = travelController;
