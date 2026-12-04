import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RotationService } from '../groups/rotation.service';
import { EventsService } from './events.service';

/**
 * Versement de la cagnotte d'évènement (étape 4) : après la clôture, le
 * caissier confirme avoir versé le collecté au bénéficiaire.
 */
describe('EventsService — versement de cagnotte', () => {
  function setup(opts: { status?: string; payoutTransactionId?: string | null; canConfirm?: boolean; linked?: number } = {}) {
    const event = {
      id: 'e1',
      groupId: 'g1',
      status: opts.status ?? 'CLOSED',
      beneficiaryUserId: 'benef',
      createdById: 'author',
      payoutTransactionId: opts.payoutTransactionId ?? null,
      beneficiary: { fullName: 'Benef', language: 'FR' },
      group: { name: 'Njangi' },
    };
    const prisma = {
      groupEvent: {
        findUnique: jest.fn().mockResolvedValue(event),
        updateMany: jest.fn().mockResolvedValue({ count: opts.linked ?? 1 }),
      },
      eventContribution: {
        findMany: jest.fn().mockResolvedValue([{ amount: 5000 }, { amount: 2000 }]),
      },
      groupMember: {
        findMany: jest.fn().mockResolvedValue([
          { userId: 'cashier', user: { language: 'FR' }, group: { name: 'Njangi' } },
          { userId: 'other', user: { language: 'FR' }, group: { name: 'Njangi' } },
        ]),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'benef', fullName: 'Benef' }) },
      ledgerTransaction: { create: jest.fn().mockResolvedValue({ id: 'payout-tx' }) },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
    const rotation = {
      canConfirmPayout: jest.fn((_groupId: string, userId: string) =>
        Promise.resolve(opts.canConfirm ?? userId === 'cashier'),
      ),
    };
    const notifications = { create: jest.fn() };
    const service = new EventsService(
      prisma as unknown as PrismaService,
      rotation as unknown as RotationService,
      notifications as unknown as NotificationsService,
    );
    return { prisma, notifications, service };
  }

  describe('confirmPayout', () => {
    it('crée l’EVENT_PAYOUT du collecté confirmé, le lie à l’évènement et prévient le bénéficiaire', async () => {
      const { prisma, notifications, service } = setup();

      const result = await service.confirmPayout('e1', 'cashier');

      expect(result).toEqual({ eventId: 'e1', payoutTransactionId: 'payout-tx', amount: 7000 });
      expect(prisma.eventContribution.findMany).toHaveBeenCalledWith({
        where: { eventId: 'e1', transaction: { status: 'CONFIRMED' } },
        select: { amount: true },
      });
      expect(prisma.ledgerTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'benef', type: 'EVENT_PAYOUT', amount: 7000, status: 'CONFIRMED',
        }) as unknown,
      });
      expect(prisma.groupEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'e1', payoutTransactionId: null },
        data: { payoutTransactionId: 'payout-tx' },
      });
      expect(notifications.create).toHaveBeenCalledWith(
        'benef', 'GROUP_ACTIVITY', 'Cagnotte versée', expect.stringContaining('7'),
      );
    });

    it('est réservé au caissier', async () => {
      const { service } = setup();
      await expect(service.confirmPayout('e1', 'other')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('exige une cagnotte clôturée', async () => {
      const { service } = setup({ status: 'OPEN' });
      await expect(service.confirmPayout('e1', 'cashier')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuse un second versement', async () => {
      const { service } = setup({ payoutTransactionId: 'deja' });
      await expect(service.confirmPayout('e1', 'cashier')).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuse un versement concurrent (lien déjà posé)', async () => {
      const { service } = setup({ linked: 0 });
      await expect(service.confirmPayout('e1', 'cashier')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('close', () => {
    it('clôture et demande au caissier seul de verser le collecté', async () => {
      const { prisma, notifications, service } = setup({ status: 'OPEN' });

      await service.close('e1', 'author');

      expect(prisma.groupEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'e1', status: 'OPEN' },
        data: { status: 'CLOSED', closedAt: expect.any(Date) as unknown },
      });
      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create).toHaveBeenCalledWith(
        'cashier', 'GROUP_ACTIVITY', 'Cagnotte à verser', expect.stringContaining('7'),
      );
    });

    it('refuse une seconde clôture', async () => {
      const { service } = setup({ status: 'OPEN', linked: 0 });
      await expect(service.close('e1', 'author')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
