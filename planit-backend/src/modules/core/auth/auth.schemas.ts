import { z } from 'zod';

const email = z.string().trim().toLowerCase().email('Ungültige E-Mail-Adresse').max(255);
// bcrypt verarbeitet maximal 72 Bytes
const password = z
  .string()
  .min(8, 'Das Passwort braucht mindestens 8 Zeichen')
  .max(72, 'Das Passwort darf höchstens 72 Zeichen lang sein');

export const registerSchema = z.object({
  email,
  password,
  displayName: z.string().trim().min(1, 'Name fehlt').max(100),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Passwort fehlt').max(200),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(200),
});
