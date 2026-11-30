import { AppError } from './errors';

export function parseId(value: string | undefined, name = 'ID'): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `Ungültige ${name}.`);
  }
  return n;
}
