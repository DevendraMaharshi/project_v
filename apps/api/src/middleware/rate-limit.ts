import { rateLimit } from 'express-rate-limit';
import type { Request } from 'express';
import { env } from '../config/env.js';
import { HttpError } from '../lib/errors.js';

/**
 * In-memory limits: correct for the single API instance this project runs.
 * A multi-instance deployment needs a shared store (documented limitation).
 */
const limiter = (windowMs: number, limit: number, key?: (req: Request) => string) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: key,
    skip: () => env.NODE_ENV === 'test',
    handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.')),
  });

export const authLimiter = limiter(15 * 60_000, env.AUTH_RATE_LIMIT_PER_15MIN);
export const apiLimiter = limiter(60_000, env.API_RATE_LIMIT_PER_MIN);
/** Per-user limit for model-backed questions (cost and abuse control). */
export const askLimiter = limiter(60_000, env.ASK_RATE_LIMIT_PER_MIN, (req) => req.user?.id ?? 'anon');
