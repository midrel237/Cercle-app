import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Language, LedgerTransaction, TransactionType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { assertActiveMember } from '../common/membership';
import { NotificationsService } from '../notifications/notifications.service';
import { TransactionsService } from '../transactions/transactions.service';
import { LoansService } from '../loans/loans.service';
import { RotationService } from '../groups/rotation.service';
import { DebtService } from '../groups/debt.service';
import { CashierService } from '../groups/cashier.service';

const fcfa = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;
const tr = (language: Language, fr: string, en: string) => (language === 'FR' ? fr : en);

/** Paiements reçus par le caissier (membre → compte de dépôt). */
const INCOMING: TransactionType[] = ['CONTRIBUTION', 'EVENT_CONTRIBUTION', 'LOAN_REPAYMENT', 'ARREARS_PAYMENT'];
/** Versements faits par le caissier (compte de dépôt → membre). */
const OUTGOING: TransactionType[] = ['LOAN_DISBURSEMENT'];

const LABEL: Partial<Record<TransactionType, [string, string]>> = {
  CONTRIBUTION: ['sa cotisation', 'their contribution'],
  EVENT_CONTRIBUTION: ['sa participation à la cagnotte', 'their pot contribution'],
  LOAN_REPAYMENT: ['un remboursement de prêt', 'a loan repayment'],
  ARREARS_PAYMENT: ['le règlement de sa dette', 'their debt payment'],
};

/**
 * Point 7.6 — paiement direct au caissier (Option A : Cercle ne détient
 * jamais les fonds). Le membre paie sur le compte de dépôt du caissier puis
 * DÉCLARE son paiement : la transaction PENDING créée par le flux
 * « prepare » vaut déclaration. Le caissier confirme la réception (ou la
 * rejette) ; la confirmation suit exactement le chemin du webhook
 * agrégateur (cycle, échéance de prêt, dette). Même écran pour les
 * versements que le caissier doit faire (prêt accordé).
 *
 * Les règlements de sortie ont leur propre flux (GroupsService) : leurs
 * lignes (référence `exit:`) sont exclues d'ici.
 */
@Injectable()
export class PaymentConfirmationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: TransactionsService,
    private readonly loans: LoansService,
    private readonly rotation: RotationService,
    private readonly debts: DebtService,
    private readonly cashier: CashierService,
    private readonly notifications: NotificationsService,
  ) {}

  private pendingWhere(groupId: string) {
    return {
      groupId,
      status: 'PENDING' as const,
      type: { in: [...INCOMING, ...OUTGOING] },
      OR: [{ externalReference: null }, { NOT: { externalReference: { startsWith: 'exit:' } } }],
    };
  }

  /** Le caissier est prévenu qu'un paiement vient d'être déclaré. */
  async notifyDeclared(transaction: Pick<LedgerTransaction, 'groupId' | 'userId' | 'type' | 'amount'>) {
    const [user, group] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: transaction.userId }, select: { fullName: true } }),
      this.prisma.group.findUnique({ where: { id: transaction.groupId }, select: { name: true } }),
    ]);
    const [fr, en] = LABEL[transaction.type] ?? ['un paiement', 'a payment'];
    const amount = fcfa(Number(transaction.amount));
    await this.cashier.notify(transaction.groupId, (lang) => ({
      title: tr(lang, 'Paiement à confirmer', 'Payment to confirm'),
      body: tr(
        lang,
        `${user?.fullName ?? 'Un membre'} déclare vous avoir versé ${amount} (${fr}) dans « ${group?.name ?? ''} ». Confirmez la réception dans l'app.`,
        `${user?.fullName ?? 'A member'} says they paid you ${amount} (${en}) in "${group?.name ?? ''}". Confirm receipt in the app.`,
      ),
    }));
  }

  /** Paiements déclarés et versements à faire, en attente du caissier. */
  async listPending(groupId: string, requesterId: string) {
    await assertActiveMember(this.prisma, groupId, requesterId);
    const [rows, canConfirm] = await Promise.all([
      this.prisma.ledgerTransaction.findMany({
        where: this.pendingWhere(groupId),
        include: {
          user: { select: { id: true, fullName: true } },
          cycle: { select: { cycleNumber: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.rotation.canConfirmPayout(groupId, requesterId),
    ]);
    return {
      canConfirm,
      items: rows.map((r) => ({
        transactionId: r.id,
        type: r.type,
        direction: OUTGOING.includes(r.type) ? ('OUT' as const) : ('IN' as const),
        userId: r.userId,
        fullName: r.user.fullName,
        amount: Number(r.amount),
        cycleNumber: r.cycle?.cycleNumber ?? null,
        declaredAt: r.createdAt,
      })),
    };
  }

  /**
   * Décision du caissier : `done` = paiement reçu (ou versement effectué
   * pour un prêt accordé), sinon déclaration rejetée.
   */
  async decide(groupId: string, transactionId: string, requesterId: string, done: boolean) {
    if (!(await this.rotation.canConfirmPayout(groupId, requesterId))) {
      throw new ForbiddenException('Seul le caissier du groupe peut confirmer un paiement.');
    }
    const transaction = await this.prisma.ledgerTransaction.findFirst({
      where: { id: transactionId, groupId },
      include: { user: { select: { language: true } }, group: { select: { name: true } } },
    });
    if (!transaction) throw new NotFoundException('Paiement introuvable.');
    if (transaction.externalReference?.startsWith('exit:')) {
      throw new BadRequestException('Les règlements de sortie se confirment depuis la carte « Sorties à régler ».');
    }
    if (transaction.type === 'ARREARS_PAYMENT') {
      return this.debts.decide(groupId, transactionId, requesterId, done);
    }
    if (![...INCOMING, ...OUTGOING].includes(transaction.type)) {
      throw new BadRequestException('Ce type de transaction ne se confirme pas ici.');
    }

    const outgoing = OUTGOING.includes(transaction.type);
    if (outgoing && !done) {
      throw new BadRequestException('Un versement à faire ne se rejette pas : confirmez-le une fois effectué.');
    }

    if (done) {
      const confirmed = await this.transactions.confirm(transactionId, `cashier:${transactionId}`);
      if (!confirmed) throw new ConflictException('Ce paiement est déjà traité.');
      // Mêmes effets qu'une confirmation par le webhook agrégateur.
      if (confirmed.type === 'LOAN_REPAYMENT') await this.loans.confirmRepayment(confirmed.id);
      if (confirmed.type === 'CONTRIBUTION') await this.rotation.onContributionConfirmed(confirmed);
    } else {
      const failed = await this.transactions.markFailed(transactionId);
      if (!failed) throw new ConflictException('Ce paiement est déjà traité.');
    }

    const lang = transaction.user.language;
    const amount = fcfa(Number(transaction.amount));
    const group = transaction.group.name;
    await this.notifications.create(
      transaction.userId,
      'GROUP_ACTIVITY',
      outgoing
        ? tr(lang, 'Prêt versé', 'Loan paid out')
        : done
          ? tr(lang, 'Paiement confirmé', 'Payment confirmed')
          : tr(lang, 'Paiement non reçu', 'Payment not received'),
      outgoing
        ? tr(
            lang,
            `Le caissier de « ${group} » vous a versé votre prêt de ${amount}.`,
            `The cashier of "${group}" paid you your ${amount} loan.`,
          )
        : done
          ? tr(
              lang,
              `Le caissier de « ${group} » a confirmé la réception de ${amount}.`,
              `The cashier of "${group}" confirmed receiving ${amount}.`,
            )
          : tr(
              lang,
              `Le caissier de « ${group} » n'a pas reçu votre paiement de ${amount}. Contactez-le puis déclarez à nouveau votre paiement.`,
              `The cashier of "${group}" did not receive your ${amount} payment. Contact them, then declare your payment again.`,
            ),
    );
    return { transactionId, type: transaction.type, done, amount: Number(transaction.amount) };
  }
}
