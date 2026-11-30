import { Router } from 'express';
import { requireAuth } from '../../common/auth';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { toUserDto } from './auth/auth.service';

export const meRouter = Router();

meRouter.get('/', requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (!user) throw new AppError(401, 'TOKEN_INVALID', 'Benutzer existiert nicht mehr.');
  res.json({ user: toUserDto(user) });
});
