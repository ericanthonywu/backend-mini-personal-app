'use strict';

const { v4: uuidv4 } = require('uuid');

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
  await knex.schema.createTable('app_settings', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.string('key', 100).notNullable().unique();
    table.jsonb('value').notNullable().defaultTo('{}');
    // TIMESTAMP WITHOUT TIME ZONE — all times stored as WIB (UTC+7), no conversion
    table.timestamp('updated_at', { useTz: false }).notNullable().defaultTo(knex.fn.now());
  });

  // Seed default Travel category if it does not already exist
  const existingTravel = await knex('categories')
    .whereRaw('LOWER(name) = LOWER(?)', ['Travel'])
    .first();

  if (!existingTravel) {
    await knex('categories').insert({
      id: uuidv4(),
      name: 'Travel',
      color: '#FF9F43',
      is_default: true,
      created_at: new Date(),
    });
  } else if (!existingTravel.is_default) {
    await knex('categories')
      .where({ id: existingTravel.id })
      .update({ is_default: true });
  }

  // Initialize travel_mode setting
  await knex('app_settings')
    .insert({
      id: uuidv4(),
      key: 'travel_mode',
      value: JSON.stringify({
        enabled: false,
        tripName: null,
        activatedAt: null,
      }),
      updated_at: new Date(),
    })
    .onConflict('key')
    .ignore();
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
  await knex.schema.dropTableIfExists('app_settings');
  await knex('categories')
    .whereRaw('LOWER(name) = LOWER(?)', ['Travel'])
    .andWhere({ is_default: true })
    .delete();
};
