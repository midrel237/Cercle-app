import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { LedgerTransaction } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { RotationService } from './rotation.service';

/**
 * Versement du tour (Option A) : confirmé par le caissier, partiel après
 * l'échéance avec report en dette, déduction des arrérages du bénéficiaire.
 */
describe('RotationService', () => {
  const DAY = 24 * 3600 * 1000;
  const member = (userId: string, debt = 0) => ({
    id: `m-${userId}`,
    userId,
    outstandingDebt: debt,
    user: { id: userId, fullName: userId, language: 'FR' },
  });

  function setup(opts: {
    dueInDays: number;
    members: ReturnType<typeof member>[];
    paid: string[];
    cashier?: string;
    cycleUpdated?: number;
  }) {
    const prisma = {
      group: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'g1',
          cashierMember: { userId: opts.cashier ?? 'cashier', isActive: true },
        }),
      },
      groupMember: {
        findMany: jest.fn().mockResolvedValue(opts.members),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      cycle: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'c1',
            groupId: 'g1',
            cycleNumber: 1,
            status: 'ACTIVE',
            beneficiaryUserId: 'benef',
            dueDate: new Date(Date.now() + opts.dueInDays * DAY),
            group: { name: 'Njangi', contributionAmount: 10000 },
          })
          .mockResolvedValue({ id: 'c2', cycleNumber: 2, dueDate: new Date() }),
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: opts.cycleUpdated ?? 1 }),
      },
      ledgerTransaction: {
        findMany: jest
          .fn()
          .mockResolvedValue(opts.paid.map((userId) => ({ userId, amountXaf: 10000 }))),
        create: jest.fn().mockResolvedValue({ id: 'payout-tx' }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
    const notifications = { create: jest.fn() };
    const service = new RotationService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    );
    return { prisma, notifications, service };
  }

  const created = (prisma: ReturnType<typeof setup>['prisma'], type: string) =>
    prisma.ledgerTransaction.create.mock.calls
      .map(([arg]) => (arg as { data: { type: string; amount: number } }).data)
      .filter((d) => d.type === type);

  describe('confirmPayout', () => {
    it('est réservé au caissier', async () => {
      const { service } = setup({ dueInDays: 5, members: [member('benef')], paid: ['benef'] });
      await expect(service.confirmPayout('g1', 'c1', 'intrus', {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('refuse un versement incomplet avant l’échéance', async () => {
      const { service } = setup({
        dueInDays: 5,
        members: [member('benef'), member('a'), member('b')],
        paid: ['benef', 'a'],
      });
      await expect(service.confirmPayout('g1', 'c1', 'cashier', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('verse la cagnotte complète, clôture le cycle et active le suivant', async () => {
      const { prisma, notifications, service } = setup({
        dueInDays: 5,
        members: [member('benef'), member('a'), member('b')],
        paid: ['benef', 'a', 'b'],
      });

      const result = await service.confirmPayout('g1', 'c1', 'cashier', { reference: 'MP123' });

      expect(result).toMatchObject({ paidOutAmount: 30000, deductedAmount: 0, rotationCompleted: false });
      expect(prisma.cycle.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1', status: 'ACTIVE' },
        data: { status: 'COMPLETED', deductedAmount: 0, paidOutAmount: 30000 },
      });
      expect(created(prisma, 'ROTATION_PAYOUT')).toEqual([
        expect.objectContaining({ userId: 'benef', amount: 30000, status: 'CONFIRMED', externalReference: 'MP123' }),
      ]);
      expect(prisma.cycle.updateMany).toHaveBeenCalledWith({
        where: { groupId: 'g1', cycleNumber: 2, status: 'PENDING' },
        data: { status: 'ACTIVE' },
      });
      expect(prisma.groupMember.update).not.toHaveBeenCalled();
      expect(notifications.create).toHaveBeenCalledWith(
        'benef', 'GROUP_ACTIVITY', 'Votre tour est versé', expect.stringContaining('30'),
      );
    });

    it('après l’échéance, verse le collecté et reporte la cotisation manquante en dette', async () => {
      const { prisma, service } = setup({
        dueInDays: -1,
        members: [member('benef'), member('a'), member('late')],
        paid: ['benef', 'a'],
      });

      const result = await service.confirmPayout('g1', 'c1', 'cashier', {});

      expect(result.paidOutAmount).toBe(20000);
      expect(result.defaulters).toEqual([{ userId: 'late', fullName: 'late' }]);
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-late' },
        data: { outstandingDebt: { increment: 10000 } },
      });
    });

    it('ne met pas en dette le bénéficiaire qui n’a pas cotisé à son propre tour', async () => {
      const { prisma, service } = setup({
        dueInDays: -1,
        members: [member('benef'), member('a')],
        paid: ['a'],
      });

      const result = await service.confirmPayout('g1', 'c1', 'cashier', {});

      expect(result.paidOutAmount).toBe(10000);
      expect(prisma.groupMember.update).not.toHaveBeenCalled();
    });

    it('déduit la dette du bénéficiaire de son versement', async () => {
      const { prisma, service } = setup({
        dueInDays: 5,
        members: [member('benef', 15000), member('a'), member('b')],
        paid: ['benef', 'a', 'b'],
      });

      const result = await service.confirmPayout('g1', 'c1', 'cashier', {});

      expect(result).toMatchObject({ collectedAmount: 30000, deductedAmount: 15000, paidOutAmount: 15000 });
      expect(created(prisma, 'ARREARS_DEDUCTION')).toEqual([
        expect.objectContaining({ userId: 'benef', amount: 15000 }),
      ]);
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-benef' },
        data: { outstandingDebt: { decrement: 15000 } },
      });
    });

    it('refuse un second versement concurrent du même cycle', async () => {
      const { prisma, service } = setup({
        dueInDays: 5,
        members: [member('benef'), member('a')],
        paid: ['benef', 'a'],
        cycleUpdated: 0,
      });

      await expect(service.confirmPayout('g1', 'c1', 'cashier', {})).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.ledgerTransaction.create).not.toHaveBeenCalled();
    });
  });

  describe('onContributionConfirmed', () => {
    const contribution = {
      id: 'tx',
      type: 'CONTRIBUTION',
      cycleId: 'c1',
      groupId: 'g1',
      userId: 'late',
      amountXaf: 10000,
    } as unknown as LedgerTransaction;

    it('une cotisation confirmée après le versement rembourse la dette', async () => {
      const { prisma, service } = setup({ dueInDays: -1, members: [], paid: [] });
      prisma.cycle.findUnique.mockResolvedValue({ id: 'c1', status: 'COMPLETED', group: { name: 'Njangi' } });
      prisma.groupMember.findUnique.mockResolvedValue({ id: 'm-late', outstandingDebt: 10000 });

      await service.onContributionConfirmed(contribution);

      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-late' },
        data: { outstandingDebt: 0 },
      });
    });

    it('prévient le caissier quand la collecte est complète', async () => {
      const { prisma, notifications, service } = setup({
        dueInDays: 5,
        members: [member('benef'), member('cashier')],
        paid: ['benef', 'cashier'],
      });
      prisma.cycle.findUnique.mockResolvedValue({
        id: 'c1', status: 'ACTIVE', cycleNumber: 1, beneficiaryUserId: 'benef', group: { name: 'Njangi' },
      });

      await service.onContributionConfirmed(contribution);

      expect(notifications.create).toHaveBeenCalledTimes(1);
      expect(notifications.create).toHaveBeenCalledWith(
        'cashier', 'GROUP_ACTIVITY', 'Cagnotte prête à verser', expect.any(String),
      );
    });
  });
  describe('sortie d’un membre avant son tour', () => {
    const DAY_MS = 24 * 3600 * 1000;
    const due = (n: number) => new Date(Date.UTC(2027, 0, 1) + n * 30 * DAY_MS);

    function txMock() {
      return {
        group: { findUnique: jest.fn().mockResolvedValue({ id: 'g1', periodicityDays: 30, contributionAmount: 10000 }) },
        cycle: {
          findFirst: jest.fn().mockResolvedValue({ id: 'c3', cycleNumber: 3, status: 'PENDING' }),
          delete: jest.fn(),
          findMany: jest.fn().mockResolvedValue([
            { id: 'c4', cycleNumber: 4, dueDate: due(4) },
            { id: 'c5', cycleNumber: 5, dueDate: due(5) },
          ]),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        groupMember: { count: jest.fn().mockResolvedValue(4), updateMany: jest.fn() },
      };
    }

    it('supprime son cycle, avance les suivants et recalcule la cagnotte attendue', async () => {
      const { service } = setup({ dueInDays: 5, members: [], paid: [] });
      const tx = txMock();

      await service.removeFromRotation(tx as never, 'g1', 'leaver');

      expect(tx.cycle.findFirst).toHaveBeenCalledWith({
        where: { groupId: 'g1', beneficiaryUserId: 'leaver', status: 'PENDING' },
      });
      expect(tx.cycle.delete).toHaveBeenCalledWith({ where: { id: 'c3' } });
      expect(tx.cycle.update.mock.calls).toEqual([
        [{ where: { id: 'c4' }, data: { cycleNumber: 3, dueDate: due(3) } }],
        [{ where: { id: 'c5' }, data: { cycleNumber: 4, dueDate: due(4) } }],
      ]);
      expect(tx.cycle.updateMany).toHaveBeenCalledWith({
        where: { groupId: 'g1', status: { in: ['ACTIVE', 'PENDING'] } },
        data: { expectedAmount: 40000 },
      });
    });

    it('ne touche pas au calendrier si son tour est déjà passé', async () => {
      const { service } = setup({ dueInDays: 5, members: [], paid: [] });
      const tx = txMock();
      tx.cycle.findFirst.mockResolvedValue(null);

      await service.removeFromRotation(tx as never, 'g1', 'leaver');

      expect(tx.cycle.delete).not.toHaveBeenCalled();
      expect(tx.cycle.update).not.toHaveBeenCalled();
      expect(tx.cycle.updateMany).toHaveBeenCalled();
    });

    it('bloque la sortie du bénéficiaire du cycle en cours', async () => {
      const { prisma, service } = setup({ dueInDays: 5, members: [], paid: [] });
      prisma.cycle.findFirst.mockReset().mockResolvedValue({ id: 'c1', status: 'ACTIVE' });
      await expect(service.assertNotCurrentBeneficiary('g1', 'benef')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('ne compte pas la cotisation d’un membre parti dans la cagnotte versée', async () => {
      const { prisma, service } = setup({
        dueInDays: -1,
        members: [member('benef'), member('a')],
        paid: ['benef', 'a', 'gone'],
      });

      const result = await service.confirmPayout('g1', 'c1', 'cashier', {});

      expect(result.paidOutAmount).toBe(20000);
      expect(prisma.groupMember.update).not.toHaveBeenCalled();
    });
  });
});
