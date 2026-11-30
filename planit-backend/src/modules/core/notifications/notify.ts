import type { Prisma } from '@prisma/client';

/**
 * Zentraler Dispatcher für Benachrichtigungen. Aktuell wird nur In-App gespeichert.
 * Push (Web-Push/FCM) hängt sich später hier ein: nach dem Speichern die Zustellung für Empfänger mit
 * Push-Abo anstoßen, ohne dass Aufrufer etwas ändern müssen.
 */
export async function notify(
  tx: Prisma.TransactionClient,
  input: { eventId: number; personIds: number[]; type: string; payload: Prisma.InputJsonObject; excludePersonId?: number | null },
): Promise<void> {
  const recipients = [...new Set(input.personIds)].filter((id) => id !== input.excludePersonId);
  if (recipients.length === 0) return;
  await tx.notification.createMany({
    data: recipients.map((personId) => ({
      eventId: input.eventId,
      personId,
      type: input.type,
      payload: input.payload,
    })),
  });
}

/** Personen aller Event-Admins (Empfänger für Anfragen von Helfern). */
export async function adminPersonIds(tx: Prisma.TransactionClient, eventId: number): Promise<number[]> {
  const admins = await tx.eventMembership.findMany({ where: { eventId, role: 'admin' }, select: { userId: true } });
  const persons = await tx.person.findMany({
    where: { eventId, userId: { in: admins.map((a) => a.userId) } },
    select: { id: true },
  });
  return persons.map((p) => p.id);
}
