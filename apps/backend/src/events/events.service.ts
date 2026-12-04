import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { assertActiveMember, PUBLIC_USER_SELECT } from '../common/membership';
import { NotificationsService } from '../notifications/notifications.service';
import { RotationService } from '../groups/rotation.service';
import { CreateEventDto } from './dto/create-event.dto';
import { ContributeEventDto } from './dto/contribute-event.dto';

/**
 * Cagnottes évènementielles (deuil, anniversaire, naissance, mariage,
 * maladie...) — distinctes du cycle rotatif. Chaque membre du groupe cotise
 * librement pour le bénéficiaire de l'évènement ; comme pour les cotisations
 * de cycle, les fonds transitent vers le compte de dépôt du caissier qui
 * reverse ensuite au bénéficiaire (Option A, cf. cahier des charges §7).
 *
 * Design traçabilité : la ligne EventContribution est créée/lidée dès la
 * PRÉPARATION du paiement (prepareContribution, module payments) avec son
 * transactionId. Elle ne compte comme « collectée » qu'une fois la
 * transaction CONFIRMED par le webhook agrégateur — les lectures filtrent
 * sur transaction.status (cf. findForGroup/findOne). Une transaction FAILED
 * laisse la ligne remplaçable au prochain essai (upsert).
 *
 * Versement (étape 4) : après la clôture, le caissier verse le collecté au
 * bénéficiaire puis le confirme (EVENT_PAYOUT CONFIRMED, lié à
 * l'évènement) — même règle que le versement d'un tour.
 */
@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rotationService: RotationService,
    private readonly notifications: NotificationsService,
  ) {}

  private collected(eventId: string) {
    return this.prisma.eventContribution
      .findMany({ where: { eventId, transaction: { status: 'CONFIRMED' } }, select: { amount: true } })
      .then((rows) => rows.reduce((sum, c) => sum + Number(c.amount), 0));
  }

  async create(userId: string, dto: CreateEventDto) {
    const membership = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: dto.groupId, userId } },
    });
    if (!membership || !membership.isActive) {
      throw new ForbiddenException('Vous n’êtes pas membre de ce groupe.');
    }

    const beneficiary = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: dto.groupId, userId: dto.beneficiaryUserId } },
    });
    if (!beneficiary) {
      throw new BadRequestException('Le bénéficiaire doit être membre du groupe.');
    }

    return this.prisma.groupEvent.create({
      data: {
        groupId: dto.groupId,
        type: dto.type,
        customLabel: dto.customLabel,
        beneficiaryUserId: dto.beneficiaryUserId,
        description: dto.description,
        suggestedAmount: dto.suggestedAmount,
        createdById: userId,
      },
      include: { beneficiary: { select: PUBLIC_USER_SELECT } },
    });
  }

  /**
   * Écran 54 — évènements du groupe : pour chaque cagnotte, total collecté,
   * contributeurs, membres restants (actifs n'ayant pas encore cotisé).
   * Les OPEN en tête, les CLOSED en dessous (maquette 54).
   */
  async findForGroup(groupId: string, requesterId: string) {
    await assertActiveMember(this.prisma, groupId, requesterId);
    const events = await this.prisma.groupEvent.findMany({
      where: { groupId },
      include: {
        beneficiary: { select: { id: true, fullName: true } },
        createdBy: { select: { id: true, fullName: true } },
        contributions: {
          where: { transaction: { status: 'CONFIRMED' } },
          include: { user: { select: { id: true, fullName: true } } },
        },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });

    const activeMembers = await this.prisma.groupMember.count({
      where: { groupId, isActive: true },
    });

    return {
      activeMembers,
      events: events.map((e) => ({
        id: e.id,
        type: e.type,
        customLabel: e.customLabel,
        description: e.description,
        suggestedAmount: e.suggestedAmount,
        status: e.status,
        createdAt: e.createdAt,
        closedAt: e.closedAt,
        beneficiary: e.beneficiary,
        createdBy: e.createdBy,
        collectedAmount: e.contributions.reduce((sum, c) => sum + Number(c.amount), 0),
        contributorsCount: e.contributions.length,
        remainingMembers: Math.max(activeMembers - e.contributions.length, 0),
        contributions: e.contributions.map((c) => ({
          userId: c.userId,
          fullName: c.user.fullName,
          amount: c.amount,
        })),
      })),
    };
  }

  /**
   * Écran 56 — détail d'une cagnotte : collecté, contributeurs (montants)
   * et membres en attente (actifs du groupe n'ayant pas encore cotisé).
   */
  async findOne(eventId: string, requesterId: string) {
    const event = await this.prisma.groupEvent.findUnique({
      where: { id: eventId },
      include: {
        beneficiary: { select: { id: true, fullName: true } },
        createdBy: { select: { id: true, fullName: true } },
        contributions: {
          where: { transaction: { status: 'CONFIRMED' } },
          include: { user: { select: { id: true, fullName: true } } },
        },
      },
    });
    if (!event) throw new NotFoundException('Évènement introuvable.');
    await assertActiveMember(this.prisma, event.groupId, requesterId);

    const activeMembers = await this.prisma.groupMember.findMany({
      where: { groupId: event.groupId, isActive: true },
      include: { user: { select: { id: true, fullName: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    const contributorsUserIds = new Set(event.contributions.map((c) => c.userId));

    const canConfirmPayout =
      event.status === 'CLOSED' &&
      !event.payoutTransactionId &&
      (await this.rotationService.canConfirmPayout(event.groupId, requesterId));

    return {
      id: event.id,
      groupId: event.groupId,
      type: event.type,
      customLabel: event.customLabel,
      description: event.description,
      suggestedAmount: event.suggestedAmount,
      status: event.status,
      createdAt: event.createdAt,
      closedAt: event.closedAt,
      paidOut: event.payoutTransactionId !== null,
      canConfirmPayout,
      beneficiary: event.beneficiary,
      createdBy: event.createdBy,
      collectedAmount: event.contributions.reduce((sum, c) => sum + Number(c.amount), 0),
      contributions: event.contributions.map((c) => ({
        userId: c.userId,
        fullName: c.user.fullName,
        amount: c.amount,
      })),
      waitingMembers: activeMembers
        .filter((m) => !contributorsUserIds.has(m.userId))
        .map((m) => ({ userId: m.userId, fullName: m.user.fullName })),
    };
  }

  /**
   * Écran 56 — déclarer sa cotisation à l'évènement SANS paiement immédiat
   * (montant libre, écrase une précédente tentative non confirmée). Le flux
   * nominal passe par POST /payments/prepare avec eventId (module
   * payments), qui crée la transaction PENDING + la ligne EventContribution
   * liée ; ce endpoint reste utile pour ajuster un montant déclaré avant
   * de payer. Jamais de ligne comptabilisée avant confirmation webhook.
   */
  async contribute(eventId: string, userId: string, dto: ContributeEventDto) {
    const event = await this.prisma.groupEvent.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Évènement introuvable.');
    if (event.status !== 'OPEN') {
      throw new BadRequestException('Cet évènement n’accepte plus de cotisations.');
    }

    const membership = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: event.groupId, userId } },
    });
    if (!membership || !membership.isActive) {
      throw new ForbiddenException('Vous n’êtes pas membre de ce groupe.');
    }

    // Un montant déjà CONFIRMED ne peut pas être écrasé (append-only).
    const confirmed = await this.prisma.eventContribution.findFirst({
      where: { eventId, userId, transaction: { status: 'CONFIRMED' } },
    });
    if (confirmed) {
      throw new BadRequestException('Votre cotisation à cet évènement est déjà confirmée.');
    }

    return this.prisma.eventContribution.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, amount: dto.amount },
      update: { amount: dto.amount },
    });
  }

  async close(eventId: string, requesterId: string) {
    const event = await this.prisma.groupEvent.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException('Évènement introuvable.');
    if (event.beneficiaryUserId !== requesterId && event.createdById !== requesterId) {
      throw new ForbiddenException('Seul le bénéficiaire ou l’auteur peut clôturer l’évènement.');
    }

    const { count } = await this.prisma.groupEvent.updateMany({
      where: { id: eventId, status: 'OPEN' },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    if (count === 0) throw new ConflictException('Cet évènement est déjà clôturé.');

    // Le caissier (à défaut l'admin) doit maintenant verser le collecté.
    const [amount, members, beneficiary] = await Promise.all([
      this.collected(eventId),
      this.prisma.groupMember.findMany({
        where: { groupId: event.groupId, isActive: true },
        include: { user: { select: { language: true } }, group: { select: { name: true } } },
      }),
      this.prisma.user.findUnique({ where: { id: event.beneficiaryUserId }, select: PUBLIC_USER_SELECT }),
    ]);
    if (amount > 0) {
      for (const member of members) {
        if (!(await this.rotationService.canConfirmPayout(event.groupId, member.userId))) continue;
        const fr = member.user.language === 'FR';
        const name = beneficiary?.fullName ?? (fr ? 'le bénéficiaire' : 'the beneficiary');
        await this.notifications.create(
          member.userId,
          'GROUP_ACTIVITY',
          fr ? 'Cagnotte à verser' : 'Pot to pay out',
          fr
            ? `La cagnotte « ${member.group.name} » est clôturée : versez ${amount.toLocaleString('fr-FR')} FCFA à ${name}, puis confirmez le versement dans l'app.`
            : `The "${member.group.name}" pot is closed: pay ${amount.toLocaleString('fr-FR')} FCFA to ${name}, then confirm the payout in the app.`,
        );
      }
    }
    return this.prisma.groupEvent.findUnique({ where: { id: eventId } });
  }

  /**
   * Le caissier confirme avoir versé au bénéficiaire le collecté d'une
   * cagnotte clôturée : EVENT_PAYOUT CONFIRMED (crédit du bénéficiaire),
   * lié à l'évènement — un second versement est refusé.
   */
  async confirmPayout(eventId: string, requesterId: string) {
    const event = await this.prisma.groupEvent.findUnique({
      where: { id: eventId },
      include: {
        beneficiary: { select: { fullName: true, language: true } },
        group: { select: { name: true } },
      },
    });
    if (!event) throw new NotFoundException('Évènement introuvable.');
    if (!(await this.rotationService.canConfirmPayout(event.groupId, requesterId))) {
      throw new ForbiddenException('Seul le caissier du groupe peut confirmer le versement.');
    }
    if (event.status !== 'CLOSED') {
      throw new BadRequestException('La cagnotte doit être clôturée avant son versement.');
    }
    if (event.payoutTransactionId) throw new ConflictException('Cette cagnotte est déjà versée.');

    const amount = await this.collected(eventId);
    if (amount <= 0) throw new BadRequestException('Aucune cotisation confirmée à verser.');

    const payout = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ledgerTransaction.create({
        data: {
          groupId: event.groupId,
          userId: event.beneficiaryUserId,
          type: 'EVENT_PAYOUT',
          amount,
          amountXaf: amount,
          currency: 'XAF',
          status: 'CONFIRMED',
          confirmedAt: new Date(),
        },
      });
      const { count } = await tx.groupEvent.updateMany({
        where: { id: eventId, payoutTransactionId: null },
        data: { payoutTransactionId: created.id },
      });
      if (count === 0) throw new ConflictException('Cette cagnotte est déjà versée.');
      return created;
    });

    const fr = event.beneficiary.language === 'FR';
    await this.notifications.create(
      event.beneficiaryUserId,
      'GROUP_ACTIVITY',
      fr ? 'Cagnotte versée' : 'Pot paid out',
      fr
        ? `Le caissier de « ${event.group.name} » vous a versé la cagnotte : ${amount.toLocaleString('fr-FR')} FCFA.`
        : `The cashier of "${event.group.name}" paid you the pot: ${amount.toLocaleString('fr-FR')} FCFA.`,
    );
    return { eventId, payoutTransactionId: payout.id, amount };
  }

  /**
   * Confirmation interne appelée après le webhook agrégateur
   * (POST /events/confirm-contribution). La cotisation ne compte comme
   * « collectée » qu'une fois sa transaction CONFIRMED — les lectures
   * filtrent sur le statut, donc ce endpoint vérifie la transaction et
   * renvoie l'état courant de la cotisation.
   */
  async confirmEventContribution(transactionId: string, requesterId: string) {
    const tx = await this.prisma.ledgerTransaction.findFirst({
      where: { id: transactionId, userId: requesterId },
    });
    if (!tx) throw new NotFoundException('Transaction introuvable.');

    const contribution = await this.prisma.eventContribution.findFirst({
      where: { transactionId },
    });
    if (!contribution) {
      throw new NotFoundException('Aucune cotisation rattachée à cette transaction.');
    }

    return {
      eventId: contribution.eventId,
      userId: contribution.userId,
      amount: contribution.amount,
      confirmed: tx.status === 'CONFIRMED',
    };
  }
}
