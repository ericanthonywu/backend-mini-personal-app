'use strict';

const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');

/**
 * Settings Repository — all DB access for app_settings table.
 * Returns plain objects. No business logic.
 */
const settingsRepository = {
  /**
   * @param {string} key
   * @returns {Promise<Object|undefined>}
   */
  async findByKey(key) {
    return db('app_settings').where({ key }).first();
  },

  /**
   * Insert or update a setting value by key.
   *
   * @param {string} key
   * @param {Object} value
   * @returns {Promise<Object>}
   */
  async upsert(key, value) {
    const now = new Date();
    const serialized = JSON.stringify(value);

    const [row] = await db('app_settings')
      .insert({
        id: uuidv4(),
        key,
        value: serialized,
        updated_at: now,
      })
      .onConflict('key')
      .merge({
        value: serialized,
        updated_at: now,
      })
      .returning('*');

    return row;
  },
};

module.exports = settingsRepository;
