import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Language, LedgerTransaction, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfirmPayoutDto } from './dto/confirm-payout.dto';

const fcfa = (n: number) => `${n.toLocaleString('fr-FR')} FCFA`;
const tr = (language: Language, fr: string, en: string) => (language === 'FR' ? fr : en);

/**
 * Versement du tour de rotation (Option A, §7) : les cotisations arrivent
 * chez le caissier, qui verse lui-même la cagnotte au bénéficiaire puis le
 * confirme ici. Cette confirmation trace le versement dans le ledger,
 * clôture le cycle et active le suivant.
 *
 * Avant l'échéance, le versement exige toutes les cotisations. Après,
 * le caissier peut verser ce qui a été collecté : chaque cotisation
 * manquante devient une dette du membre (outstandingDebt), déduite plus
 * tard du versement de son propre tour (ARREARS_DEDUCTION).
 */
@Injectable()
export class RotationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Membres tenus de cotiser : actifs, inscrits dans l'ordre de rotation et
   * pas en cours de sortie (leur règlement couvre les cycles restants).
   */
  private rotationMembers(groupId: string) {
    return this.prisma.groupMember.findMany({
      where: {
        groupId,
        isActive: true,
        rotationPosition: { not: null },
        exitStatus: { not: 'SETTLEMENT_PENDING' },
      },
      include: { user: { select: { id: true, fullName: true, language: true } } },
    });
  }

  /**
   * Membres tenus de cotiser et cotisations confirmées comptées dans la
   * cagnotte du cycle. Comptent les cotisations des membres encore dans la
   * rotation (rotationPosition), y compris celles prépayées par un membre
   * sorti après son tour ; pas celle d'un membre retiré de la rotation, qui
   * lui est remboursée (MEMBER_EXIT_REFUND).
   */
  private async collection(groupId: string, cycleId: string) {
    const [members, contributors, contributions] = await Promise.all([
      this.rotationMembers(groupId),
      this.prisma.groupMember.findMany({
        where: { groupId, rotationPosition: { not: null } },
        select: { userId: true },
      }),
      this.prisma.ledgerTransaction.findMany({
        where: { cycleId, type: 'CONTRIBUTION', status: 'CONFIRMED' },
        select: { userId: true, amountXaf: true },
      }),
    ]);
    const contributorIds = new Set(contributors.map((m) => m.userId));
    const paid = contributions.filter((c) => contributorIds.has(c.userId));
    return { members, paid, paidUserIds: new Set(paid.map((p) => p.userId)) };
  }

  /**
   * Le bénéficiaire du cycle en cours ne peut pas quitter le groupe avant
   * le versement de son tour : la collecte en cours lui est destinée.
   */
  async assertNotCurrentBeneficiary(groupId: string, userId: string) {
    const active = await this.prisma.cycle.findFirst({
      where: { groupId, status: 'ACTIVE', beneficiaryUserId: userId },
    });
    if (active) {
      throw new ConflictException(
        'Ce membre est le bénéficiaire du cycle en cours : il ne peut quitter le groupe qu’après le versement de son tour.',
      );
    }
  }

  /**
   * Retire de la rotation un membre qui quitte le groupe sans régler les
   * cycles restants (parti avant son tour, ou exclu) : il ne compte plus
   * comme cotisant, son cycle à venir est supprimé, les suivants avancent
   * d'une période (numéro et échéance), et la cagnotte attendue des cycles
   * non versés est recalculée. À appeler dans la transaction de sortie.
   */
  async removeFromRotation(tx: Prisma.TransactionClient, groupId: string, userId: string) {
    const group = await tx.group.findUnique({ where: { id: groupId } });
    if (!group) return;
    await tx.groupMember.updateMany({
      where: { groupId, userId },
      data: { rotationPosition: null },
    });

    const ownCycle = await tx.cycle.findFirst({
      where: { groupId, beneficiaryUserId: userId, status: 'PENDING' },
    });
    if (ownCycle) {
      await tx.cycle.delete({ where: { id: ownCycle.id } });
      const periodMs = group.periodicityDays * 24 * 3600 * 1000;
      const later = await tx.cycle.findMany({
        where: { groupId, cycleNumber: { gt: ownCycle.cycleNumber } },
        orderBy: { cycleNumber: 'asc' },
      });
      // Ordre croissant : chaque cycle prend le numéro libéré juste avant
      // lui, sans heurter la contrainte unique (groupId, cycleNumber).
      for (const cycle of later) {
        await tx.cycle.update({
          where: { id: cycle.id },
          data: {
            cycleNumber: cycle.cycleNumber - 1,
            dueDate: new Date(cycle.dueDate.getTime() - periodMs),
          },
        });
      }
    }

    const remaining = await tx.groupMember.count({
      where: { groupId, rotationPosition: { not: null } },
    });
    await tx.cycle.updateMany({
      where: { groupId, status: { in: ['ACTIVE', 'PENDING'] } },
      data: { expectedAmount: Number(group.contributionAmount) * remaining },
    });
  }

  /** Le caissier désigné ; à défaut, l'administrateur. */
  async canConfirmPayout(groupId: string, userId: string) {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      include: { cashierMember: true },
    });
    if (!group) return false;
    if (group.cashierMember?.isActive) return group.cashierMember.userId === userId;
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
    });
    return member?.isActive === true && member.role === 'ADMIN';
  }

  /** État de collecte du cycle actif, pour l'écran 31. */
  async payoutReadiness(groupId: string, cycle: { id: string; dueDate: Date }, userId: string) {
    const { members, paid, paidUserIds } = await this.collection(groupId, cycle.id);
    const allPaid = members.every((m) => paidUserIds.has(m.userId));
    const overdue = cycle.dueDate < new Date();
    return {
      collectedAmount: paid.reduce((sum, p) => sum + Number(p.amountXaf), 0),
      allPaid,
      readyForPayout: allPaid || overdue,
      canConfirmPayout: (allPaid || overdue) && (await this.canConfirmPayout(groupId, userId)),
    };
  }

  async confirmPayout(groupId: string, cycleId: string, requesterId: string, dto: ConfirmPayoutDto) {
    if (!(await this.canConfirmPayout(groupId, requesterId))) {
      throw new ForbiddenException('Seul le caissier du groupe peut confirmer le versement.');
    }

    const cycle = await this.prisma.cycle.findFirst({
      where: { id: cycleId, groupId },
      include: { group: { select: { name: true, contributionAmount: true } } },
    });
    if (!cycle) throw new NotFoundException('Cycle introuvable.');
    if (cycle.status !== 'ACTIVE') {
      throw new BadRequestException('Ce cycle n’est pas en cours de collecte.');
    }

    const { members, paid, paidUserIds } = await this.collection(groupId, cycle.id);
    // Le bénéficiaire qui ne cotise pas réduit simplement sa propre cagnotte.
    const defaulters = members.filter(
      (m) => !paidUserIds.has(m.userId) && m.userId !== cycle.beneficiaryUserId,
    );
    const missing = members.filter((m) => !paidUserIds.has(m.userId));
    if (missing.length > 0 && cycle.dueDate > new Date()) {
      throw new BadRequestException(
        'Toutes les cotisations ne sont pas encore reçues : le versement partiel n’est possible qu’après l’échéance.',
      );
    }

    const beneficiary = members.find((m) => m.userId === cycle.beneficiaryUserId);
    if (!beneficiary) {
      throw new BadRequestException('Le bénéficiaire de ce cycle n’est plus membre actif du groupe.');
    }

    const collected = paid.reduce((sum, p) => sum + Number(p.amountXaf), 0);
    const deducted = Math.min(Number(beneficiary.outstandingDebt), collected);
    const paidOut = collected - deducted;
    const contribution = Number(cycle.group.contributionAmount);
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      // Garde de concurrence : un seul versement par cycle, même si deux
      // confirmations arrivent en même temps (la seconde ne trouve plus ACTIVE).
      const { count } = await tx.cycle.updateMany({
        where: { id: cycle.id, status: 'ACTIVE' },
        data: { status: 'COMPLETED', deductedAmount: deducted, paidOutAmount: paidOut },
      });
      if (count === 0) throw new ConflictException('Ce cycle a déjà été versé.');

      if (deducted > 0) {
        await tx.ledgerTransaction.create({
          data: {
            groupId,
            userId: beneficiary.userId,
            cycleId: cycle.id,
            type: 'ARREARS_DEDUCTION',
            amount: deducted,
            amountXaf: deducted,
            status: 'CONFIRMED',
            confirmedAt: now,
          },
        });
        await tx.groupMember.update({
          where: { id: beneficiary.id },
          data: { outstandingDebt: { decrement: deducted } },
        });
      }

      const payout = await tx.ledgerTransaction.create({
        data: {
          groupId,
          userId: beneficiary.userId,
          cycleId: cycle.id,
          type: 'ROTATION_PAYOUT',
          amount: paidOut,
          amountXaf: paidOut,
          status: 'CONFIRMED',
          confirmedAt: now,
          provider: dto.provider,
          externalReference: dto.reference,
        },
      });

      for (const member of defaulters) {
        await tx.groupMember.update({
          where: { id: member.id },
          data: { outstandingDebt: { increment: contribution } },
        });
      }

      await tx.cycle.updateMany({
        where: { groupId, cycleNumber: cycle.cycleNumber + 1, status: 'PENDING' },
        data: { status: 'ACTIVE' },
      });
      const nextCycle = await tx.cycle.findFirst({
        where: { groupId, cycleNumber: cycle.cycleNumber + 1 },
      });

      return { payout, nextCycle };
    });

    await this.notifyPayout(cycle, beneficiary, paidOut, deducted, defaulters, contribution);

    return {
      cycleId: cycle.id,
      cycleNumber: cycle.cycleNumber,
      groupName: cycle.group.name,
      collectedAmount: collected,
      deductedAmount: deducted,
      paidOutAmount: paidOut,
      defaulters: defaulters.map((m) => ({ userId: m.userId, fullName: m.user.fullName })),
      payoutTransactionId: result.payout.id,
      nextCycle: result.nextCycle
        ? { id: result.nextCycle.id, cycleNumber: result.nextCycle.cycleNumber, dueDate: result.nextCycle.dueDate }
        : null,
      rotationCompleted: result.nextCycle === null,
    };
  }

  /**
   * Après confirmation webhook d'une cotisation (une seule fois par
   * transaction, cf. TransactionsService.confirm) :
   * - cycle déjà versé : la cotisation tardive rembourse la dette du membre ;
   * - cycle en cours et collecte complète : le caissier est prévenu.
   */
  async onContributionConfirmed(transaction: LedgerTransaction) {
    if (transaction.type !== 'CONTRIBUTION' || !transaction.cycleId) return;
    const cycle = await this.prisma.cycle.findUnique({
      where: { id: transaction.cycleId },
      include: { group: { select: { name: true } } },
    });
    if (!cycle) return;

    if (cycle.status === 'COMPLETED') {
      await this.settleDebt(transaction.groupId, transaction.userId, Number(transaction.amountXaf));
      return;
    }
    if (cycle.status !== 'ACTIVE') return;

    const { members, paid, paidUserIds } = await this.collection(transaction.groupId, cycle.id);
    if (!members.every((m) => paidUserIds.has(m.userId))) return;

    const collected = paid.reduce((sum, p) => sum + Number(p.amountXaf), 0);
    const beneficiary = members.find((m) => m.userId === cycle.beneficiaryUserId);
    for (const member of members) {
      if (!(await this.canConfirmPayout(transaction.groupId, member.userId))) continue;
      await this.notifications.create(
        member.userId,
        'GROUP_ACTIVITY',
        tr(member.user.language, 'Cagnotte prête à verser', 'Pot ready to pay out'),
        tr(
          member.user.language,
          `Toutes les cotisations du cycle ${cycle.cycleNumber} de « ${cycle.group.name} » sont reçues (${fcfa(collected)}). Versez-les à ${beneficiary?.user.fullName ?? 'le bénéficiaire'} puis confirmez le versement dans l'app.`,
          `All contributions for cycle ${cycle.cycleNumber} of "${cycle.group.name}" are in (${fcfa(collected)}). Pay ${beneficiary?.user.fullName ?? 'the beneficiary'} then confirm the payout in the app.`,
        ),
      );
    }
  }

  private async settleDebt(groupId: string, userId: string, amount: number) {
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
    });
    if (!member || Number(member.outstandingDebt) <= 0) return;
    await this.prisma.groupMember.update({
      where: { id: member.id },
      data: { outstandingDebt: Math.max(Number(member.outstandingDebt) - amount, 0) },
    });
  }

  private async notifyPayout(
    cycle: { cycleNumber: number; group: { name: string } },
    beneficiary: { userId: string; user: { language: Language } },
    paidOut: number,
    deducted: number,
    defaulters: { userId: string; user: { language: Language } }[],
    contribution: number,
  ) {
    const lang = beneficiary.user.language;
    const deductionFr = deducted > 0 ? ` (${fcfa(deducted)} déduits au titre de vos retards)` : '';
    const deductionEn = deducted > 0 ? ` (${fcfa(deducted)} deducted for your late contributions)` : '';
    await this.notifications.create(
      beneficiary.userId,
      'GROUP_ACTIVITY',
      tr(lang, 'Votre tour est versé', 'Your turn has been paid out'),
      tr(
        lang,
        `Le caissier de « ${cycle.group.name} » a confirmé le versement de ${fcfa(paidOut)} pour le cycle ${cycle.cycleNumber}${deductionFr}.`,
        `The cashier of "${cycle.group.name}" confirmed a payout of ${fcfa(paidOut)} for cycle ${cycle.cycleNumber}${deductionEn}.`,
      ),
    );

    for (const member of defaulters) {
      await this.notifications.create(
        member.userId,
        'LATE_PAYMENT_ALERT',
        tr(member.user.language, 'Cotisation reportée en dette', 'Contribution added to your debt'),
        tr(
          member.user.language,
          `Le cycle ${cycle.cycleNumber} de « ${cycle.group.name} » a été versé sans votre cotisation. ${fcfa(contribution)} sont ajoutés à votre dette envers le groupe.`,
          `Cycle ${cycle.cycleNumber} of "${cycle.group.name}" was paid out without your contribution. ${fcfa(contribution)} is added to your debt to the group.`,
        ),
      );
    }
  }
}
