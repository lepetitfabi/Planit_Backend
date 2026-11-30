import type { Event, Prisma, Role } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { MODULES, MODULE_KEYS } from '../../registry';

export const toEventSummary = (
  event: Pick<Event, 'id' | 'name' | 'timezone' | 'dayStartTime' | 'startAt' | 'endAt' | 'location'>,
  role: Role,
  personId: number | null,
) => ({
  id: event.id,
  name: event.name,
  timezone: event.timezone,
  dayStartTime: event.dayStartTime,
  startAt: event.startAt,
  endAt: event.endAt,
  location: event.location,
  role,
  personId,
});

/** Legt Event, Admin-Mitgliedschaft des Erstellers, dessen Person und die Modul-Aktivierung in einer Transaktion an. */
/** Beginn und Ende des Events gehören zusammen und müssen in der richtigen Reihenfolge stehen. */
function assertPeriod(startAt: Date | null, endAt: Date | null): void {
  if ((startAt === null) !== (endAt === null)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Beginn und Ende des Events müssen gemeinsam angegeben werden.');
  }
  if (startAt && endAt && endAt.getTime() <= startAt.getTime()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Das Ende des Events muss nach dem Beginn liegen.');
  }
}

export async function createEvent(
  userId: number,
  input: {
    name: string;
    timezone?: string;
    dayStartTime?: string;
    startAt?: Date | null;
    endAt?: Date | null;
    location?: string | null;
    description?: string | null;
  },
) {
  assertPeriod(input.startAt ?? null, input.endAt ?? null);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return prisma.$transaction(async (tx) => {
    const event = await tx.event.create({
      data: {
        name: input.name,
        timezone: input.timezone,
        dayStartTime: input.dayStartTime,
        startAt: input.startAt ?? null,
        endAt: input.endAt ?? null,
        location: input.location ?? null,
        description: input.description ?? null,
        createdById: userId,
      },
    });
    await tx.eventMembership.create({ data: { eventId: event.id, userId, role: 'admin' } });
    const person = await tx.person.create({
      data: { eventId: event.id, userId, displayName: user.displayName },
    });
    await tx.eventModule.createMany({
      data: MODULES.map((m) => ({ eventId: event.id, moduleKey: m.key, enabled: true })),
    });
    return toEventSummary(event, 'admin', person.id);
  });
}

export async function listEventsForUser(userId: number) {
  const memberships = await prisma.eventMembership.findMany({
    where: { userId },
    include: { event: true },
    orderBy: { event: { createdAt: 'asc' } },
  });
  const persons = await prisma.person.findMany({
    where: { userId, eventId: { in: memberships.map((m) => m.eventId) } },
    select: { id: true, eventId: true },
  });
  const personByEvent = new Map(persons.map((p) => [p.eventId, p.id]));
  return memberships.map((m) => toEventSummary(m.event, m.role, personByEvent.get(m.eventId) ?? null));
}

export async function getModules(eventId: number) {
  const rows = await prisma.eventModule.findMany({ where: { eventId } });
  const enabled = new Map(rows.map((r) => [r.moduleKey, r.enabled]));
  return MODULES.map((m) => ({
    key: m.key,
    label: m.label,
    required: m.required,
    enabled: m.required ? true : (enabled.get(m.key) ?? false),
  }));
}

export async function getEventDetail(eventId: number, membership: { role: Role; personId: number | null }) {
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  return {
    ...toEventSummary(event, membership.role, membership.personId),
    description: event.description,
    createdAt: event.createdAt,
    modules: await getModules(eventId),
  };
}

export async function updateEvent(
  eventId: number,
  data: {
    name?: string;
    timezone?: string;
    dayStartTime?: string;
    startAt?: Date | null;
    endAt?: Date | null;
    location?: string | null;
    description?: string | null;
  },
) {
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
  const startAt = data.startAt !== undefined ? data.startAt : event.startAt;
  const endAt = data.endAt !== undefined ? data.endAt : event.endAt;
  assertPeriod(startAt, endAt);

  // Wird der Zeitraum geändert, dürfen keine Schichten außerhalb des neuen Zeitraums liegen
  if (startAt && endAt && (data.startAt !== undefined || data.endAt !== undefined)) {
    const outside = await prisma.shiftBlock.count({
      where: {
        grid: { category: { eventId } },
        OR: [{ startAt: { lt: startAt } }, { endAt: { gt: endAt } }],
      },
    });
    if (outside > 0) {
      throw new AppError(
        409,
        'EVENT_PERIOD_CONFLICT',
        `Im Schichtplan gibt es ${outside} Schichtblöcke außerhalb des neuen Zeitraums. Passe oder lösche sie zuerst.`,
        { blocks: outside },
      );
    }
  }
  return prisma.event.update({ where: { id: eventId }, data });
}

export async function updateModules(eventId: number, modules: { key: string; enabled: boolean }[]) {
  for (const m of modules) {
    const def = MODULES.find((d) => d.key === m.key);
    if (!def) {
      throw new AppError(400, 'UNKNOWN_MODULE', `Unbekanntes Modul: ${m.key}. Erlaubt: ${MODULE_KEYS.join(', ')}`);
    }
    if (def.required && !m.enabled) {
      throw new AppError(400, 'MODULE_REQUIRED', `${def.label} ist ein Pflichtmodul und kann nicht deaktiviert werden.`);
    }
  }
  await prisma.$transaction(
    modules.map((m) =>
      prisma.eventModule.upsert({
        where: { eventId_moduleKey: { eventId, moduleKey: m.key } },
        create: { eventId, moduleKey: m.key, enabled: m.enabled },
        update: { enabled: m.enabled },
      }),
    ),
  );
  return getModules(eventId);
}

export async function listMembers(eventId: number, includeEmail: boolean) {
  const [memberships, persons] = await Promise.all([
    prisma.eventMembership.findMany({
      where: { eventId },
      include: { user: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.person.findMany({ where: { eventId, userId: { not: null } } }),
  ]);
  const personByUser = new Map(persons.map((p) => [p.userId, p.id]));
  return memberships.map((m) => ({
    userId: m.userId,
    personId: personByUser.get(m.userId) ?? null,
    displayName: m.user.displayName,
    role: m.role,
    ...(includeEmail ? { email: m.user.email } : {}),
  }));
}

async function assertNotLastAdmin(eventId: number, userId: number, tx: Prisma.TransactionClient) {
  const target = await tx.eventMembership.findUnique({ where: { eventId_userId: { eventId, userId } } });
  if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Mitglied nicht gefunden.');
  if (target.role === 'admin') {
    const admins = await tx.eventMembership.count({ where: { eventId, role: 'admin' } });
    if (admins <= 1) {
      throw new AppError(409, 'LAST_ADMIN', 'Das Event braucht mindestens einen Admin.');
    }
  }
}

export async function changeMemberRole(eventId: number, userId: number, role: Role) {
  await prisma.$transaction(async (tx) => {
    const target = await tx.eventMembership.findUnique({ where: { eventId_userId: { eventId, userId } } });
    if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Mitglied nicht gefunden.');
    if (target.role === 'admin' && role === 'helper') {
      await assertNotLastAdmin(eventId, userId, tx);
    }
    await tx.eventMembership.update({ where: { id: target.id }, data: { role } });
  });
  return listMembers(eventId, true);
}

/**
 * Entfernt ein Mitglied. Seine Person bleibt (mit allen späteren Schichten) als verwalteter Helfer
 * ohne Account erhalten, damit der Schichtplan nicht kaputtgeht.
 */
export async function removeMember(eventId: number, userId: number) {
  await prisma.$transaction(async (tx) => {
    await assertNotLastAdmin(eventId, userId, tx);
    await tx.eventMembership.delete({ where: { eventId_userId: { eventId, userId } } });
    await tx.person.updateMany({ where: { eventId, userId }, data: { userId: null } });
  });
}
