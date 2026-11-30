import type { Prisma, Role } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { adminPersonIds, notify } from '../core/notifications/notify';
import { registerPersonMergeHook } from '../core/merge-hooks';

type Tx = Prisma.TransactionClient;

export interface Actor {
  eventId: number;
  userId: number;
  role: Role;
  personId: number | null;
}

const ctxInclude = { person: true, block: { include: { grid: { include: { category: true } } } } } satisfies Prisma.ShiftSlotInclude;
type SlotCtx = Prisma.ShiftSlotGetPayload<{ include: typeof ctxInclude }>;

// ---------- Hilfen ----------

async function loadSlot(tx: Tx, eventId: number, slotId: number): Promise<SlotCtx> {
  const slot = await tx.shiftSlot.findFirst({
    where: { id: slotId, block: { grid: { category: { eventId } } } },
    include: ctxInclude,
  });
  if (!slot) throw new AppError(404, 'SLOT_NOT_FOUND', 'Schichtplatz nicht gefunden.');
  return slot;
}

/** Sperrt die Person-Zeile, damit zwei gleichzeitige Eintragungen derselben Person die Überschneidungsprüfung nicht umgehen. */
async function lockPerson(tx: Tx, personId: number): Promise<void> {
  await tx.$queryRaw`SELECT id FROM persons WHERE id = ${personId} FOR UPDATE`;
}

async function requirePerson(tx: Tx, eventId: number, personId: number) {
  const person = await tx.person.findFirst({ where: { id: personId, eventId } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  return person;
}

/** Doppelbelegung vermeiden: Gibt es eine überlappende, nicht freie Schicht derselben Person? */
async function assertNoOverlap(tx: Tx, personId: number, slot: SlotCtx, allowOverlap: boolean): Promise<void> {
  const conflicts = await tx.shiftSlot.findMany({
    where: {
      personId,
      id: { not: slot.id },
      status: { not: 'free' },
      block: { startAt: { lt: slot.block.endAt }, endAt: { gt: slot.block.startAt } },
    },
    include: { block: { include: { grid: { include: { category: true } } } } },
  });
  if (conflicts.length > 0 && !allowOverlap) {
    throw new AppError(409, 'SHIFT_OVERLAP', 'Diese Person ist zur gleichen Zeit schon in einer anderen Schicht eingetragen.', {
      conflicts: conflicts.map((c) => ({
        slotId: c.id,
        category: c.block.grid.category.name,
        startAt: c.block.startAt,
        endAt: c.block.endAt,
        status: c.status,
      })),
    });
  }
}

/** Zustandswechsel mit optimistischem Locking (Version). */
async function setState(
  tx: Tx,
  slot: SlotCtx,
  data: { status: 'free' | 'requested_by_helper' | 'requested_by_admin' | 'confirmed'; personId: number | null; requestedById: number | null },
): Promise<{ slotId: number; status: typeof data.status }> {
  const result = await tx.shiftSlot.updateMany({
    where: { id: slot.id, version: slot.version },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count !== 1) {
    throw new AppError(409, 'SLOT_CHANGED', 'Der Platz wurde gerade von jemand anderem geändert. Bitte lade den Plan neu.');
  }
  return { slotId: slot.id, status: data.status };
}

function payload(slot: SlotCtx, person?: { id: number; displayName: string } | null): Prisma.InputJsonObject {
  return {
    slotId: slot.id,
    category: slot.block.grid.category.name,
    startAt: slot.block.startAt.toISOString(),
    endAt: slot.block.endAt.toISOString(),
    isLead: slot.isLead,
    ...(person ? { personId: person.id, personName: person.displayName } : {}),
  };
}

/** Annehmen/Ablehnen darf die Person selbst, oder ein Admin stellvertretend für Personen ohne Account. */
function assertCanActFor(actor: Actor, slot: SlotCtx): { onBehalf: boolean } {
  const own = slot.personId !== null && slot.personId === actor.personId;
  const onBehalf = actor.role === 'admin' && slot.person !== null && slot.person.userId === null;
  if (!own && !onBehalf) {
    throw new AppError(403, 'FORBIDDEN', 'Du darfst für diese Person nichts entscheiden.');
  }
  return { onBehalf: !own && onBehalf };
}

function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw new AppError(403, 'FORBIDDEN', 'Dafür sind Event-Admin-Rechte nötig.');
}

function expectStatus(slot: SlotCtx, ...allowed: SlotCtx['status'][]): void {
  if (!allowed.includes(slot.status)) {
    throw new AppError(409, 'INVALID_STATE', 'Das ist im aktuellen Status dieses Platzes nicht möglich. Bitte lade den Plan neu.');
  }
}

const run = <T>(fn: (tx: Tx) => Promise<T>) => prisma.$transaction(fn, { maxWait: 10_000, timeout: 15_000 });

// ---------- Aktionen von Helfern ----------

/** Helfer trägt sich in einen freien Platz ein → „angefragt“, Admins werden informiert. Keine Überschneidung erlaubt. */
export function requestSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    if (actor.personId === null) throw new AppError(403, 'NO_PERSON', 'Für dieses Event gibt es keine Person zu deinem Account.');
    await lockPerson(tx, actor.personId);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status !== 'free') throw new AppError(409, 'SLOT_TAKEN', 'Dieser Platz ist nicht mehr frei.');
    await assertNoOverlap(tx, actor.personId, slot, false);
    const person = await tx.person.findUniqueOrThrow({ where: { id: actor.personId } });
    const result = await setState(tx, slot, { status: 'requested_by_helper', personId: person.id, requestedById: actor.userId });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_requested',
      payload: payload(slot, person),
      excludePersonId: person.id,
    });
    return result;
  });
}

/** Helfer zieht die eigene Anfrage oder Eintragung zurück. Admins werden informiert. */
export function withdrawSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.personId === null || slot.personId !== actor.personId) {
      throw new AppError(403, 'FORBIDDEN', 'Du kannst nur eigene Eintragungen zurückziehen.');
    }
    expectStatus(slot, 'requested_by_helper', 'confirmed');
    const person = slot.person!;
    const previousStatus = slot.status;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_withdrawn',
      payload: { ...payload(slot, person), previousStatus },
      excludePersonId: person.id,
    });
    return result;
  });
}

/** Admin-Anfrage annehmen (Person selbst oder Admin stellvertretend für eine Person ohne Account). */
export function acceptSlot(actor: Actor, slotId: number, allowOverlap = false) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    const { onBehalf } = assertCanActFor(actor, slot);
    expectStatus(slot, 'requested_by_admin');
    await lockPerson(tx, slot.personId!);
    await assertNoOverlap(tx, slot.personId!, slot, onBehalf && allowOverlap);
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'confirmed', personId: person.id, requestedById: slot.requestedById });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_offer_accepted',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

export function declineSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    assertCanActFor(actor, slot);
    expectStatus(slot, 'requested_by_admin');
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_offer_declined',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

// ---------- Aktionen von Admins ----------

/**
 * Admin trägt eine Person in einen freien Platz ein:
 * `confirm` = sofort bestätigt, `request` = Anfrage, die die Person annehmen muss.
 * Doppelbelegung wird abgelehnt; mit `allowOverlap` (nach Rückfrage im UI) darf der Admin sie bewusst erlauben.
 */
export function assignSlot(actor: Actor, slotId: number, input: { personId: number; mode: 'request' | 'confirm'; allowOverlap?: boolean }) {
  return run(async (tx) => {
    requireAdmin(actor);
    const person = await requirePerson(tx, actor.eventId, input.personId);
    await lockPerson(tx, person.id);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status !== 'free') throw new AppError(409, 'SLOT_TAKEN', 'Dieser Platz ist nicht mehr frei.');
    await assertNoOverlap(tx, person.id, slot, input.allowOverlap === true);
    const status = input.mode === 'confirm' ? 'confirmed' : 'requested_by_admin';
    const result = await setState(tx, slot, { status, personId: person.id, requestedById: actor.userId });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: input.mode === 'confirm' ? 'slot_assigned' : 'slot_offered',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

/** Admin trägt aus. Die Person wird zwingend informiert (auch Personen ohne Account sehen es nach der Verknüpfung). */
export function unassignSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status === 'free' || slot.personId === null) {
      throw new AppError(409, 'INVALID_STATE', 'Dieser Platz ist bereits frei.');
    }
    const person = slot.person!;
    const previousStatus = slot.status;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await tx.notification.create({
      data: {
        eventId: actor.eventId,
        personId: person.id,
        type: 'slot_unassigned',
        payload: { ...payload(slot, person), previousStatus },
      },
    });
    return result;
  });
}

export function approveSlot(actor: Actor, slotId: number, allowOverlap = false) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    expectStatus(slot, 'requested_by_helper');
    await lockPerson(tx, slot.personId!);
    await assertNoOverlap(tx, slot.personId!, slot, allowOverlap);
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'confirmed', personId: person.id, requestedById: slot.requestedById });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: 'slot_request_approved',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

export function rejectSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    expectStatus(slot, 'requested_by_helper');
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: 'slot_request_rejected',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

// ---------- Zusammenführen von Personen ----------

registerPersonMergeHook({
  name: 'schichtplan',
  async findConflicts(tx, ctx) {
    const sourceSlots = await tx.shiftSlot.findMany({
      where: { personId: ctx.sourcePersonId, status: { not: 'free' } },
      include: { block: { include: { grid: { include: { category: true } } } } },
    });
    const conflicts = [];
    for (const s of sourceSlots) {
      const clash = await tx.shiftSlot.findFirst({
        where: {
          personId: ctx.targetPersonId,
          status: { not: 'free' },
          block: { startAt: { lt: s.block.endAt }, endAt: { gt: s.block.startAt } },
        },
        include: { block: { include: { grid: { include: { category: true } } } } },
      });
      if (clash) {
        conflicts.push({
          code: 'SHIFT_OVERLAP',
          message: `„${s.block.grid.category.name}“ überschneidet sich mit „${clash.block.grid.category.name}“.`,
          details: {
            sourceSlotId: s.id,
            targetSlotId: clash.id,
            sourceStartAt: s.block.startAt,
            sourceEndAt: s.block.endAt,
            targetStartAt: clash.block.startAt,
            targetEndAt: clash.block.endAt,
          },
        });
      }
    }
    return conflicts;
  },
  async move(tx, ctx) {
    await tx.shiftSlot.updateMany({
      where: { personId: ctx.sourcePersonId },
      data: { personId: ctx.targetPersonId, version: { increment: 1 } },
    });
  },
});
