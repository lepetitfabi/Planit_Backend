import { Router } from 'express';
import { requireAuth } from '../../common/auth';
import { parseId } from '../../common/http';
import { loadMembership, requireAdmin, requireModule } from '../../common/rbac';
import {
  assignSchema,
  confirmQuerySchema,
  createCategorySchema,
  createGridSchema,
  overlapSchema,
  updateBlockSchema,
  updateCategorySchema,
} from './schichtplan.schemas';
import * as plan from './schichtplan.service';
import * as slots from './slots.service';

// Eingehängt unter /events/:eventId/schichtplan
export const schichtplanRouter = Router({ mergeParams: true });
schichtplanRouter.use(requireAuth, loadMembership, requireModule('schichtplan'));

const actor = (req: Express.Request): slots.Actor => ({
  eventId: req.membership!.eventId,
  userId: req.user!.id,
  role: req.membership!.role,
  personId: req.membership!.personId,
});

// ----- Lesen (alle Mitglieder) -----
schichtplanRouter.get('/plan', async (req, res) => {
  res.json(await plan.getPlan(req.membership!.eventId, req.membership!.personId));
});

// ----- Kategorien (Admin) -----
schichtplanRouter.post('/categories', requireAdmin, async (req, res) => {
  const body = createCategorySchema.parse(req.body);
  res.status(201).json(await plan.createCategory(req.membership!.eventId, body.name));
});

schichtplanRouter.patch('/categories/:categoryId', requireAdmin, async (req, res) => {
  const body = updateCategorySchema.parse(req.body);
  res.json(await plan.updateCategory(req.membership!.eventId, parseId(req.params.categoryId, 'Kategorie-ID'), body));
});

schichtplanRouter.delete('/categories/:categoryId', requireAdmin, async (req, res) => {
  const { confirm } = confirmQuerySchema.parse(req.query);
  await plan.deleteCategory(req.membership!.eventId, parseId(req.params.categoryId, 'Kategorie-ID'), confirm);
  res.status(204).end();
});

// ----- Raster (Admin) -----
schichtplanRouter.post('/categories/:categoryId/grids', requireAdmin, async (req, res) => {
  const body = createGridSchema.parse(req.body);
  res
    .status(201)
    .json(await plan.createGrid(req.membership!.eventId, parseId(req.params.categoryId, 'Kategorie-ID'), body));
});

schichtplanRouter.delete('/grids/:gridId', requireAdmin, async (req, res) => {
  const { confirm } = confirmQuerySchema.parse(req.query);
  await plan.deleteGrid(req.membership!.eventId, parseId(req.params.gridId, 'Raster-ID'), confirm);
  res.status(204).end();
});

// ----- Blöcke (Admin) -----
schichtplanRouter.patch('/blocks/:blockId', requireAdmin, async (req, res) => {
  const body = updateBlockSchema.parse(req.body);
  await plan.updateBlock(req.membership!.eventId, parseId(req.params.blockId, 'Block-ID'), body);
  res.status(204).end();
});

schichtplanRouter.delete('/blocks/:blockId', requireAdmin, async (req, res) => {
  const { confirm } = confirmQuerySchema.parse(req.query);
  await plan.deleteBlock(req.membership!.eventId, parseId(req.params.blockId, 'Block-ID'), confirm);
  res.status(204).end();
});

// ----- Eintragen, Anfragen, Status -----
const slotId = (req: { params: Record<string, string | string[] | undefined> }) =>
  parseId(req.params.slotId as string, 'Platz-ID');

schichtplanRouter.post('/slots/:slotId/request', async (req, res) => {
  res.json(await slots.requestSlot(actor(req), slotId(req)));
});

schichtplanRouter.post('/slots/:slotId/withdraw', async (req, res) => {
  res.json(await slots.withdrawSlot(actor(req), slotId(req)));
});

schichtplanRouter.post('/slots/:slotId/accept', async (req, res) => {
  const body = overlapSchema.parse(req.body ?? {});
  res.json(await slots.acceptSlot(actor(req), slotId(req), body.allowOverlap === true));
});

schichtplanRouter.post('/slots/:slotId/decline', async (req, res) => {
  res.json(await slots.declineSlot(actor(req), slotId(req)));
});

schichtplanRouter.post('/slots/:slotId/assign', requireAdmin, async (req, res) => {
  const body = assignSchema.parse(req.body);
  res.json(await slots.assignSlot(actor(req), slotId(req), body));
});

schichtplanRouter.post('/slots/:slotId/unassign', requireAdmin, async (req, res) => {
  res.json(await slots.unassignSlot(actor(req), slotId(req)));
});

schichtplanRouter.post('/slots/:slotId/approve', requireAdmin, async (req, res) => {
  const body = overlapSchema.parse(req.body ?? {});
  res.json(await slots.approveSlot(actor(req), slotId(req), body.allowOverlap === true));
});

schichtplanRouter.post('/slots/:slotId/reject', requireAdmin, async (req, res) => {
  res.json(await slots.rejectSlot(actor(req), slotId(req)));
});
