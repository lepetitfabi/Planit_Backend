import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

/** Für Auth- und Einladungs-Routen (Brute-Force- und Token-Raten-Schutz). */
export const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { code: 'RATE_LIMITED', message: 'Zu viele Versuche. Bitte später erneut probieren.' },
});
