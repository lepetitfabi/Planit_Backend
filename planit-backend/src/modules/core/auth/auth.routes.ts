import { Router } from 'express';
import { sensitiveLimiter } from '../../../common/rate-limit';
import { loginSchema, refreshSchema, registerSchema } from './auth.schemas';
import * as authService from './auth.service';

export const authRouter = Router();
authRouter.use(sensitiveLimiter);

authRouter.post('/register', async (req, res) => {
  const body = registerSchema.parse(req.body);
  res.status(201).json(await authService.register(body));
});

authRouter.post('/login', async (req, res) => {
  const body = loginSchema.parse(req.body);
  res.json(await authService.login(body));
});

authRouter.post('/refresh', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  res.json(await authService.refresh(refreshToken));
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  await authService.logout(refreshToken);
  res.status(204).end();
});
