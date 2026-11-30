import { z } from 'zod';

const dateTime = z
  .string()
  .datetime({ offset: true, message: 'Ungültiges Datum (ISO 8601, z. B. 2024-09-14T08:00:00+02:00)' })
  .transform((s) => new Date(s));

const MAX_BLOCKS_PER_GRID = 200;
const MAX_SLOTS_PER_GRID = 2000;

export const createCategorySchema = z.object({ name: z.string().trim().min(1, 'Name fehlt').max(100) });

export const updateCategorySchema = z
  .object({ name: z.string().trim().min(1).max(100).optional(), sortOrder: z.number().int().min(0).max(10000).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

export const createGridSchema = z
  .object({
    startAt: dateTime,
    endAt: dateTime,
    slotMinutes: z.number().int().min(5, 'Mindestens 5 Minuten').max(1440),
    seatsPerBlock: z.number().int().min(1, 'Mindestens 1 Platz').max(100),
    leadSeats: z.number().int().min(0).max(100).default(0),
  })
  .superRefine((v, ctx) => {
    const totalMs = v.endAt.getTime() - v.startAt.getTime();
    const stepMs = v.slotMinutes * 60_000;
    if (totalMs <= 0) {
      ctx.addIssue({ code: 'custom', path: ['endAt'], message: 'Das Ende muss nach dem Beginn liegen' });
      return;
    }
    if (totalMs % stepMs !== 0) {
      ctx.addIssue({ code: 'custom', path: ['slotMinutes'], message: 'Der Zeitraum muss sich ohne Rest in Schichten dieser Dauer teilen lassen' });
      return;
    }
    const blocks = totalMs / stepMs;
    if (blocks > MAX_BLOCKS_PER_GRID) {
      ctx.addIssue({ code: 'custom', path: ['slotMinutes'], message: `Höchstens ${MAX_BLOCKS_PER_GRID} Schichtblöcke pro Raster` });
    }
    if (blocks * v.seatsPerBlock > MAX_SLOTS_PER_GRID) {
      ctx.addIssue({ code: 'custom', path: ['seatsPerBlock'], message: `Höchstens ${MAX_SLOTS_PER_GRID} Plätze pro Raster` });
    }
    if (v.leadSeats > v.seatsPerBlock) {
      ctx.addIssue({ code: 'custom', path: ['leadSeats'], message: 'Es können nicht mehr Leitungsplätze als Plätze existieren' });
    }
  });

export const updateBlockSchema = z
  .object({
    startAt: dateTime.optional(),
    endAt: dateTime.optional(),
    seatCount: z.number().int().min(1).max(100).optional(),
    leadSeats: z.number().int().min(0).max(100).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

export const assignSchema = z.object({
  personId: z.number().int().positive(),
  mode: z.enum(['request', 'confirm']),
  allowOverlap: z.boolean().optional(),
});

export const overlapSchema = z.object({ allowOverlap: z.boolean().optional() });

export const confirmQuerySchema = z.object({
  confirm: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
