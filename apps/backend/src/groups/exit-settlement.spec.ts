import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { SmsService } from '../common/sms/sms.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RotationService } from './rotation.service';
import { GroupsService } from './groups.service';

/**
 * Sortie de groupe (point 5.1) : un membre qui a déjà reçu son tour règle
 * ses retards + une cotisation par cycle restant avant de partir, confirmé
 * par le caissier ; un membre parti avant son tour est remboursé.
 */
describe('GroupsService — règlement de sortie', () => {
  const leaver = {
    id: 'm-leaver',
    userId: 'leaver',
    groupId: 'g1',
    exitStatus: 'REQUESTED',
    outstandingDebt: 5000,
    isActive: true,
  };

  function setup(opts: { ownCycleStatus: 'COMPLETED' | 'PENDING'; canConfirm?: boolean; confirmedCount?: number }) {
    const prisma = {
      group: { findUnique: jest.fn().mockResolvedValue({ contributionAmount: 10000 }) },
      cycle: {
        findFirst: jest.fn().mockResolvedValue({ id: 'own', cycleNumber: 1, status: opts.ownCycleStatus }),
        findMany: jest.fn().mockResolvedValue([{ id: 'c2' }, { id: 'c3' }]),
      },
      groupMember: {
        findUnique: jest.fn().mockResolvedValue({ role: 'ADMIN', isActive: true }),
        findFirst: jest.fn().mockResolvedValue({
          ...leaver,
          user: { language: 'FR' },
          group: { name: 'Njangi' },
        }),
        update: jest.fn(),
      },
      ledgerTransaction: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountXaf: 20000 } }),
        findMany: jest.fn().mockResolvedValue([{ cycleId: 'c2' }]),
        create: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: opts.confirmedCount ?? 2 }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
    const rotation = {
      assertNotCurrentBeneficiary: jest.fn(),
      removeFromRotation: jest.fn(),
      canConfirmPayout: jest.fn().mockResolvedValue(opts.canConfirm ?? true),
    };
    const notifications = { create: jest.fn() };
    const service = new GroupsService(
      prisma as unknown as PrismaService,
      {} as SmsService,
      rotation as unknown as RotationService,
      notifications as unknown as NotificationsService,
    );
    return { prisma, rotation, notifications, service };
  }

  const createdRows = (prisma: ReturnType<typeof setup>['prisma']) =>
    prisma.ledgerTransaction.create.mock.calls.map(
      ([arg]) => (arg as { data: Record<string, unknown> }).data,
    );

  describe('decideExit', () => {
    it('tour déjà reçu : ventile le règlement (cycles restants + retards) et garde le membre en attente', async () => {
      const { prisma, rotation, service } = setup({ ownCycleStatus: 'COMPLETED' });

      await service.decideExit('g1', 'admin', { memberId: 'm-leaver', approve: true });

      const rows = createdRows(prisma);
      expect(rows).toEqual([
        expect.objectContaining({
          type: 'CONTRIBUTION', cycleId: 'c3', amount: 10000, status: 'PENDING',
          externalReference: expect.stringMatching(/^exit:m-leaver:\d+:c3$/) as unknown,
        }),
        expect.objectContaining({
          type: 'MEMBER_EXIT_SETTLEMENT', amount: 5000, status: 'PENDING',
          externalReference: expect.stringMatching(/^exit:m-leaver:\d+:debt$/) as unknown,
        }),
      ]);
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-leaver' },
        data: { exitStatus: 'SETTLEMENT_PENDING', exitDecidedAt: expect.any(Date) as unknown },
      });
      expect(rotation.removeFromRotation).not.toHaveBeenCalled();
    });

    it('tour pas encore reçu : rembourse les cotisations nettes de la dette et retire de la rotation', async () => {
      const { prisma, rotation, service } = setup({ ownCycleStatus: 'PENDING' });

      await service.decideExit('g1', 'admin', { memberId: 'm-leaver', approve: true });

      expect(createdRows(prisma)).toEqual([
        expect.objectContaining({ type: 'MEMBER_EXIT_REFUND', amount: 15000, status: 'PENDING' }),
      ]);
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-leaver' },
        data: expect.objectContaining({ exitStatus: 'APPROVED', isActive: false }) as unknown,
      });
      expect(rotation.removeFromRotation).toHaveBeenCalledWith(prisma, 'g1', 'leaver');
    });
  });

  describe('confirmExitSettlement', () => {
    it('est réservé au caissier', async () => {
      const { service } = setup({ ownCycleStatus: 'COMPLETED', canConfirm: false });
      await expect(
        service.confirmExitSettlement('g1', 'm-leaver', 'SETTLEMENT', 'intrus'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('confirme toutes les lignes, solde la dette et rend la sortie effective', async () => {
      const { prisma, notifications, service } = setup({ ownCycleStatus: 'COMPLETED' });
      prisma.groupMember.findFirst.mockResolvedValue({
        ...leaver,
        exitStatus: 'SETTLEMENT_PENDING',
        user: { language: 'FR' },
        group: { name: 'Njangi' },
      });
      prisma.ledgerTransaction.findMany.mockResolvedValue([
        { id: 'r1', amount: 10000 },
        { id: 'r2', amount: 5000 },
      ]);

      const result = await service.confirmExitSettlement('g1', 'm-leaver', 'SETTLEMENT', 'cashier');

      expect(result).toEqual({ memberId: 'm-leaver', direction: 'SETTLEMENT', amount: 15000 });
      expect(prisma.ledgerTransaction.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r1', 'r2'] }, status: 'PENDING' },
        data: { status: 'CONFIRMED', confirmedAt: expect.any(Date) as unknown },
      });
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-leaver' },
        data: expect.objectContaining({ outstandingDebt: 0, exitStatus: 'APPROVED', isActive: false }) as unknown,
      });
      expect(notifications.create).toHaveBeenCalledWith(
        'leaver', 'GROUP_ACTIVITY', 'Règlement de sortie confirmé', expect.stringContaining('15'),
      );
    });

    it('refuse une double confirmation concurrente', async () => {
      const { prisma, service } = setup({ ownCycleStatus: 'COMPLETED', confirmedCount: 1 });
      prisma.ledgerTransaction.findMany.mockResolvedValue([{ id: 'r1', amount: 10000 }, { id: 'r2', amount: 5000 }]);

      await expect(
        service.confirmExitSettlement('g1', 'm-leaver', 'SETTLEMENT', 'cashier'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
