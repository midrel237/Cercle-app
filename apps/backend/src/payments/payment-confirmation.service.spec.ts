import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TransactionsService } from '../transactions/transactions.service';
import type { LoansService } from '../loans/loans.service';
import type { RotationService } from '../groups/rotation.service';
import type { DebtService } from '../groups/debt.service';
import type { CashierService } from '../groups/cashier.service';
import { PaymentConfirmationService } from './payment-confirmation.service';

/**
 * Point 7.6 — paiement direct au caissier : le membre déclare, le caissier
 * confirme ; la confirmation suit le même chemin que le webhook agrégateur.
 */
describe('PaymentConfirmationService', () => {
  function setup(opts: { type?: string; canConfirm?: boolean; externalReference?: string | null; confirmed?: boolean } = {}) {
    const row = {
      id: 'tx1',
      groupId: 'g1',
      userId: 'member',
      type: opts.type ?? 'CONTRIBUTION',
      amount: 10000,
      externalReference: opts.externalReference ?? null,
      user: { language: 'FR' },
      group: { name: 'Njangi' },
    };
    const prisma = {
      ledgerTransaction: { findFirst: jest.fn().mockResolvedValue(row), findMany: jest.fn().mockResolvedValue([]) },
      groupMember: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    };
    const confirmedRow = { ...row, status: 'CONFIRMED' };
    const transactions = {
      confirm: jest.fn().mockResolvedValue(opts.confirmed === false ? null : confirmedRow),
      markFailed: jest.fn().mockResolvedValue({ ...row, status: 'FAILED' }),
    };
    const loans = { confirmRepayment: jest.fn() };
    const rotation = {
      canConfirmPayout: jest.fn().mockResolvedValue(opts.canConfirm ?? true),
      onContributionConfirmed: jest.fn(),
    };
    const debts = { decide: jest.fn().mockResolvedValue({ received: true }) };
    const notifications = { create: jest.fn() };
    const service = new PaymentConfirmationService(
      prisma as unknown as PrismaService,
      transactions as unknown as TransactionsService,
      loans as unknown as LoansService,
      rotation as unknown as RotationService,
      debts as unknown as DebtService,
      {} as CashierService,
      notifications as unknown as NotificationsService,
    );
    return { transactions, loans, rotation, debts, notifications, service, confirmedRow };
  }

  it('est réservé au caissier', async () => {
    const { service } = setup({ canConfirm: false });
    await expect(service.decide('g1', 'tx1', 'intrus', true)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('une cotisation reçue est confirmée puis traitée comme par le webhook', async () => {
    const { transactions, rotation, notifications, service, confirmedRow } = setup();

    await service.decide('g1', 'tx1', 'cashier', true);

    expect(transactions.confirm).toHaveBeenCalledWith('tx1', 'cashier:tx1');
    expect(rotation.onContributionConfirmed).toHaveBeenCalledWith(confirmedRow);
    expect(notifications.create).toHaveBeenCalledWith(
      'member', 'GROUP_ACTIVITY', 'Paiement confirmé', expect.stringContaining('10'),
    );
  });

  it('un remboursement de prêt reçu solde l’échéance', async () => {
    const { loans, service } = setup({ type: 'LOAN_REPAYMENT' });
    await service.decide('g1', 'tx1', 'cashier', true);
    expect(loans.confirmRepayment).toHaveBeenCalledWith('tx1');
  });

  it('un paiement non reçu passe en échec', async () => {
    const { transactions, notifications, service } = setup();
    await service.decide('g1', 'tx1', 'cashier', false);
    expect(transactions.markFailed).toHaveBeenCalledWith('tx1');
    expect(transactions.confirm).not.toHaveBeenCalled();
    expect(notifications.create).toHaveBeenCalledWith(
      'member', 'GROUP_ACTIVITY', 'Paiement non reçu', expect.any(String),
    );
  });

  it('un paiement de dette est délégué au flux des dettes', async () => {
    const { debts, transactions, service } = setup({ type: 'ARREARS_PAYMENT' });
    await service.decide('g1', 'tx1', 'cashier', true);
    expect(debts.decide).toHaveBeenCalledWith('g1', 'tx1', 'cashier', true);
    expect(transactions.confirm).not.toHaveBeenCalled();
  });

  it('un prêt à verser se confirme mais ne se rejette pas', async () => {
    const { notifications, service } = setup({ type: 'LOAN_DISBURSEMENT' });
    await expect(service.decide('g1', 'tx1', 'cashier', false)).rejects.toBeInstanceOf(BadRequestException);
    await service.decide('g1', 'tx1', 'cashier', true);
    expect(notifications.create).toHaveBeenCalledWith('member', 'GROUP_ACTIVITY', 'Prêt versé', expect.any(String));
  });

  it('les règlements de sortie ne se confirment pas ici', async () => {
    const { service } = setup({ externalReference: 'exit:m1:1:c2' });
    await expect(service.decide('g1', 'tx1', 'cashier', true)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuse une double confirmation', async () => {
    const { service } = setup({ confirmed: false });
    await expect(service.decide('g1', 'tx1', 'cashier', true)).rejects.toBeInstanceOf(ConflictException);
  });
});
