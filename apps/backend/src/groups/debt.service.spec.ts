import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RotationService } from './rotation.service';
import { DebtService } from './debt.service';
import { CashierService } from './cashier.service';

/**
 * Régularisation d'une dette (point 3.5) : déclarée par le membre, confirmée
 * par le caissier ; relance hebdomadaire des dettes (point 3.6).
 */
describe('DebtService', () => {
  function setup(opts: { debt?: number; pending?: { amount: number }[]; exitStatus?: string; canConfirm?: boolean; updated?: number } = {}) {
    const member = {
      id: 'm-late',
      userId: 'late',
      groupId: 'g1',
      isActive: true,
      outstandingDebt: opts.debt ?? 20000,
      exitStatus: opts.exitStatus ?? 'NONE',
    };
    const prisma = {
      groupMember: {
        findUnique: jest.fn().mockResolvedValue(member),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
      group: {
        findUnique: jest.fn().mockResolvedValue({
          depositAccountProvider: 'MTN_MOMO',
          depositAccountPhoneNumber: '+237600000000',
          cashierMember: { userId: 'cashier', isActive: true, user: { fullName: 'Caisse', language: 'FR' } },
        }),
      },
      ledgerTransaction: {
        findMany: jest.fn().mockResolvedValue(opts.pending ?? []),
        findFirst: jest.fn().mockResolvedValue({
          id: 'tx1', userId: 'late', amount: 15000,
          user: { language: 'FR' }, group: { name: 'Njangi' },
        }),
        create: jest.fn().mockImplementation(({ data }: { data: { amount: number } }) => ({
          id: 'tx1', ...data, user: { fullName: 'Late' }, group: { name: 'Njangi' },
        })),
        updateMany: jest.fn().mockResolvedValue({ count: opts.updated ?? 1 }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
    const rotation = { canConfirmPayout: jest.fn().mockResolvedValue(opts.canConfirm ?? true) };
    const notifications = { create: jest.fn() };
    const service = new DebtService(
      prisma as unknown as PrismaService,
      rotation as unknown as RotationService,
      notifications as unknown as NotificationsService,
      new CashierService(
        prisma as unknown as PrismaService,
        notifications as unknown as NotificationsService,
      ),
    );
    return { prisma, notifications, service };
  }

  describe('declarePayment', () => {
    it('crée une ligne ARREARS_PAYMENT pour toute la dette et prévient le caissier', async () => {
      const { prisma, notifications, service } = setup();

      const result = await service.declarePayment('g1', 'late');

      expect(result).toEqual({ transactionId: 'tx1', amount: 20000 });
      expect(prisma.ledgerTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: 'ARREARS_PAYMENT', amount: 20000, status: 'PENDING' }) as unknown,
        }),
      );
      expect(notifications.create).toHaveBeenCalledWith(
        'cashier', 'GROUP_ACTIVITY', 'Paiement de dette à confirmer', expect.stringContaining('20'),
      );
    });

    it('refuse un montant supérieur à la dette', async () => {
      const { service } = setup();
      await expect(service.declarePayment('g1', 'late', 25000)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuse une seconde déclaration en attente', async () => {
      const { service } = setup({ pending: [{ amount: 20000 }] });
      await expect(service.declarePayment('g1', 'late')).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuse pendant une sortie (la dette est dans le solde de sortie)', async () => {
      const { service } = setup({ exitStatus: 'SETTLEMENT_PENDING' });
      await expect(service.declarePayment('g1', 'late')).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('decide', () => {
    it('est réservé au caissier', async () => {
      const { service } = setup({ canConfirm: false });
      await expect(service.decide('g1', 'tx1', 'intrus', true)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('confirme la réception et réduit la dette', async () => {
      const { prisma, notifications, service } = setup();

      const result = await service.decide('g1', 'tx1', 'cashier', true);

      expect(result).toMatchObject({ received: true, amount: 15000, remainingDebt: 5000 });
      expect(prisma.groupMember.update).toHaveBeenCalledWith({
        where: { id: 'm-late' },
        data: { outstandingDebt: 5000 },
      });
      expect(notifications.create).toHaveBeenCalledWith(
        'late', 'GROUP_ACTIVITY', 'Paiement de dette confirmé', expect.any(String),
      );
    });

    it('un rejet laisse la dette intacte', async () => {
      const { prisma, service } = setup();

      const result = await service.decide('g1', 'tx1', 'cashier', false);

      expect(result).toMatchObject({ received: false, remainingDebt: 20000 });
      expect(prisma.ledgerTransaction.updateMany).toHaveBeenCalledWith({
        where: { id: 'tx1', status: 'PENDING' },
        data: { status: 'FAILED' },
      });
      expect(prisma.groupMember.update).not.toHaveBeenCalled();
    });

    it('refuse une double décision concurrente', async () => {
      const { service } = setup({ updated: 0 });
      await expect(service.decide('g1', 'tx1', 'cashier', true)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('remindDebts', () => {
    it('relance les endettés sans paiement en attente et envoie un récapitulatif au caissier', async () => {
      const { prisma, notifications, service } = setup();
      const debtor = (userId: string, debt: number) => ({
        groupId: 'g1', userId, outstandingDebt: debt,
        user: { fullName: userId, language: 'FR' }, group: { id: 'g1', name: 'Njangi' },
      });
      prisma.groupMember.findMany.mockResolvedValue([debtor('a', 10000), debtor('b', 5000)]);
      prisma.ledgerTransaction.findMany.mockResolvedValue([{ groupId: 'g1', userId: 'b' }]);

      await service.remindDebts();

      expect(notifications.create.mock.calls.map(([userId, , title]) => [userId, title])).toEqual([
        ['a', 'Dette à régulariser'],
        ['cashier', 'Dettes en cours'],
      ]);
    });
  });
});
