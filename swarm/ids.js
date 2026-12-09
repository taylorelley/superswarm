// @ts-check
import crypto from 'node:crypto';

/** A short random id with a readable prefix: `job_3f9a1c0b2d4e`. */
export const newId = (/** @type {string} */ prefix) =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
