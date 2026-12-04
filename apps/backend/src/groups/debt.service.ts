import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Language } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RotationService } from './rotation.service';
import { CashierService } from './cashier.service';

const fcfa = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;
const tr = (language: Language, fr: string, en: string) => (language === 'FR' ? fr : en);

/**
 * Dette de cotisation (`GroupMember.outstandingDebt`, points 3.5-3.6).
 *
 * Option A : Cercle ne détient pas les fonds. Le membre endetté paie le
 * caissier sur le compte de dépôt du groupe et déclare ce paiement (ligne
 * `ARREARS_PAYMENT` PENDING) ; le caissier confirme la réception, ce qui
 * réduit la dette. La somme reste due aux bénéficiaires dont le tour a
 * été versé sans la cotisation du membre : le caissier la leur reverse.
 *
 * Une dette non réglée est relancée chaque semaine (membre + caissier) et
 * reste réclamée au règlement de sortie.
 */
@Injectable()
export class DebtService {
  private readonly logger = new Logger(DebtService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rotationService: RotationService,
    private readonly notifications: NotificationsService,
    private readonly cashier: CashierService,
  ) {}

  private async activeMember(groupId: string, userId: string) {
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
    });
    if (!member || !member.isActive) {
      throw new NotFoundException('Membre introuvable dans ce groupe.');
    }
    return member;
  }

  private pendingPayments(groupId: string, userId: string) {
    return this.prisma.ledgerTransaction.findMany({
      where: { groupId, userId, type: 'ARREARS_PAYMENT', status: 'PENDING' },
    });
  }

  /** Le demandeur, sa dette et le compte du caissier à payer. */
  async summary(groupId: string, userId: string) {
    const member = await this.activeMember(groupId, userId);
    const [pending, account] = await Promise.all([
      this.pendingPayments(groupId, userId),
      this.cashier.account(groupId),
    ]);
    const outstandingDebt = Number(member.outstandingDebt);
    const pendingAmount = pending.reduce((sum, t) => sum + Number(t.amount), 0);
    return {
      outstandingDebt,
      pendingAmount,
      // Pendant une sortie, la dette est réglée par le solde de sortie.
      canDeclare:
        outstandingDebt > 0 &&
        pending.length === 0 &&
        (member.exitStatus === 'NONE' || member.exitStatus === 'REJECTED'),
      ...account,
    };
  }

  /**
   * Le membre déclare avoir payé le caissier. Montant par défaut : toute
   * la dette ; un paiement partiel est accepté (jamais au-delà de la dette).
   */
  async declarePayment(groupId: string, userId: string, amount?: number) {
    const summary = await this.summary(groupId, userId);
    if (summary.outstandingDebt <= 0) {
      throw new BadRequestException('Vous n’avez aucune dette dans ce groupe.');
    }
    if (summary.pendingAmount > 0) {
      throw new ConflictException('Un paiement de dette attend déjà la confirmation du caissier.');
    }
    if (!summary.canDeclare) {
      throw new BadRequestException('Votre dette est réglée par le solde de sortie en cours.');
    }
    const value = Math.round(amount ?? summary.outstandingDebt);
    if (value <= 0 || value > summary.outstandingDebt) {
      throw new BadRequestException('Montant invalide : il doit être compris entre 1 et votre dette.');
    }

    const payment = await this.prisma.ledgerTransaction.create({
      data: {
        groupId,
        userId,
        type: 'ARREARS_PAYMENT',
        amount: value,
        amountXaf: value,
        currency: 'XAF',
        status: 'PENDING',
      },
      include: { user: { select: { fullName: true } }, group: { select: { name: true } } },
    });

    await this.cashier.notify(groupId, (lang) => ({
      title: tr(lang, 'Paiement de dette à confirmer', 'Debt payment to confirm'),
      body: tr(
        lang,
        `${payment.user.fullName ?? 'Un membre'} déclare vous avoir versé ${fcfa(value)} pour régulariser sa dette dans « ${payment.group.name} ». Confirmez la réception dans l'app.`,
        `${payment.user.fullName ?? 'A member'} says they paid you ${fcfa(value)} to settle their debt in "${payment.group.name}". Confirm receipt in the app.`,
      ),
    }));
    return { transactionId: payment.id, amount: value };
  }

  /**
   * Le caissier confirme (`received`) ou rejette un paiement déclaré. Une
   * confirmation réduit la dette du montant reçu.
   */
  async decide(groupId: string, transactionId: string, requesterId: string, received: boolean) {
    if (!(await this.rotationService.canConfirmPayout(groupId, requesterId))) {
      throw new ForbiddenException('Seul le caissier du groupe peut confirmer un paiement de dette.');
    }
    const payment = await this.prisma.ledgerTransaction.findFirst({
      where: { id: transactionId, groupId, type: 'ARREARS_PAYMENT' },
      include: { user: { select: { language: true } }, group: { select: { name: true } } },
    });
    if (!payment) throw new NotFoundException('Paiement de dette introuvable.');
    const amount = Number(payment.amount);

    const remainingDebt = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.ledgerTransaction.updateMany({
        where: { id: payment.id, status: 'PENDING' },
        data: received ? { status: 'CONFIRMED', confirmedAt: new Date() } : { status: 'FAILED' },
      });
      if (count === 0) throw new ConflictException('Ce paiement est déjà traité.');
      const member = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: payment.userId } },
      });
      if (!member) return 0;
      const debt = Number(member.outstandingDebt);
      if (!received) return debt;
      const remaining = Math.max(debt - amount, 0);
      await tx.groupMember.update({
        where: { id: member.id },
        data: { outstandingDebt: remaining },
      });
      return remaining;
    });

    const lang = payment.user.language;
    const group = payment.group.name;
    await this.notifications.create(
      payment.userId,
      'GROUP_ACTIVITY',
      received
        ? tr(lang, 'Paiement de dette confirmé', 'Debt payment confirmed')
        : tr(lang, 'Paiement de dette non reçu', 'Debt payment not received'),
      received
        ? tr(
            lang,
            `Le caissier de « ${group} » a confirmé la réception de ${fcfa(amount)}. Dette restante : ${fcfa(remainingDebt)}.`,
            `The cashier of "${group}" confirmed receiving ${fcfa(amount)}. Remaining debt: ${fcfa(remainingDebt)}.`,
          )
        : tr(
            lang,
            `Le caissier de « ${group} » n'a pas reçu votre paiement de ${fcfa(amount)}. Contactez-le puis déclarez à nouveau votre paiement.`,
            `The cashier of "${group}" did not receive your ${fcfa(amount)} payment. Contact them, then declare your payment again.`,
          ),
    );
    return { transactionId: payment.id, received, amount, remainingDebt };
  }

  /**
   * Relance hebdomadaire (lundi 9 h, heure de Douala) des dettes non
   * réglées : chaque membre endetté, puis un récapitulatif au caissier.
   * Un membre dont un paiement attend confirmation, ou en cours de
   * sortie, n'est pas relancé.
   */
  @Cron('0 9 * * 1', { timeZone: 'Africa/Douala' })
  async remindDebts() {
    const debtors = await this.prisma.groupMember.findMany({
      where: {
        isActive: true,
        outstandingDebt: { gt: 0 },
        exitStatus: { in: ['NONE', 'REJECTED'] },
      },
      include: {
        user: { select: { fullName: true, language: true } },
        group: { select: { id: true, name: true } },
      },
    });
    const pending = await this.prisma.ledgerTransaction.findMany({
      where: { type: 'ARREARS_PAYMENT', status: 'PENDING' },
      select: { groupId: true, userId: true },
    });
    const pendingKeys = new Set(pending.map((p) => `${p.groupId}:${p.userId}`));

    const byGroup = new Map<string, { name: string; debtors: { name: string; debt: number }[] }>();
    for (const member of debtors) {
      if (pendingKeys.has(`${member.groupId}:${member.userId}`)) continue;
      const debt = Number(member.outstandingDebt);
      const lang = member.user.language;
      await this.notifications.create(
        member.userId,
        'LATE_PAYMENT_ALERT',
        tr(lang, 'Dette à régulariser', 'Debt to settle'),
        tr(
          lang,
          `Vous devez ${fcfa(debt)} au groupe « ${member.group.name} ». Versez-les au caissier puis déclarez le paiement dans l'app.`,
          `You owe ${fcfa(debt)} to the group "${member.group.name}". Pay the cashier, then declare the payment in the app.`,
        ),
      );
      const entry = byGroup.get(member.groupId) ?? { name: member.group.name, debtors: [] };
      entry.debtors.push({ name: member.user.fullName ?? '—', debt });
      byGroup.set(member.groupId, entry);
    }

    for (const [groupId, { name, debtors: list }] of byGroup) {
      const total = list.reduce((sum, d) => sum + d.debt, 0);
      const detail = list.map((d) => `${d.name} (${fcfa(d.debt)})`).join(', ');
      await this.cashier.notify(groupId, (lang) => ({
        title: tr(lang, 'Dettes en cours', 'Outstanding debts'),
        body: tr(
          lang,
          `« ${name} » : ${fcfa(total)} de dettes non réglées — ${detail}.`,
          `"${name}": ${fcfa(total)} of unpaid debts — ${detail}.`,
        ),
      }));
    }
    if (byGroup.size > 0) {
      this.logger.log(`Relance des dettes : ${byGroup.size} groupe(s) concerné(s).`);
    }
  }
}
