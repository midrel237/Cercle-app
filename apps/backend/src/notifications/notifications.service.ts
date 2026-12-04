import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { SmsService } from '../common/sms/sms.service';
import { ExpoPushClient } from './expo-push.client';

/**
 * Envoi de notifications push (Expo Notifications) + SMS de secours,
 * conformément au cahier des charges §4.1 "Notifications".
 *
 * Cron des retards (cahier des charges §4.1) : balaie chaque heure les
 * cycles actifs dont la date d'échéance est passée et notifie les
 * membres actifs qui n'ont pas encore cotisé pour ce cycle
 * (LATE_PAYMENT_ALERT). Garde anti-doublon : une seule notification de
 * retard par membre et par cycle — sinon l'alerte serait recréée à
 * chaque passage du cron alors que le membre reste en retard.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: ExpoPushClient,
    private readonly sms: SmsService,
  ) {}

  /**
   * Enregistre le jeton de l'appareil. Un appareil n'appartient qu'à un
   * compte : le jeton est retiré d'un éventuel autre compte (changement
   * d'utilisateur sur le même téléphone).
   */
  async registerPushToken(userId: string, token: string) {
    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { pushToken: token, id: { not: userId } },
        data: { pushToken: null },
      }),
      this.prisma.user.update({ where: { id: userId }, data: { pushToken: token } }),
    ]);
  }

  async clearPushToken(userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { pushToken: null } });
  }

  async create(userId: string, type: string, title: string, body: string) {
    const notification = await this.prisma.notification.create({
      data: { userId, type: type as never, title, body },
    });
    await this.dispatch(userId, title, body);
    return notification;
  }

  async listForUser(userId: string) {
    return this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async markRead(id: string, userId: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id, userId },
      data: { isRead: true },
    });
    if (count === 0) throw new NotFoundException('Notification introuvable.');
    return this.prisma.notification.findUnique({ where: { id } });
  }

  /**
   * Cron horaire — retards de cotisation des cycles actifs expirés.
   *
   * Sélection : cycles ACTIVE avec dueDate < maintenant, membres actifs du
   * groupe sans cotisation CONFIRMED sur ce cycle. Un membre déjà notifié
   * pour ce cycle n'est pas re-notifié (garde anti-doublon sur le corps
   * de la notification, qui contient l'identifiant du cycle).
   */
  @Cron(CronExpression.EVERY_HOUR)
  async handleLateContributions() {
    const now = new Date();
    let lateCount = 0;

    // Cycles actifs dont l'échéance est passée.
    const overdueCycles = await this.prisma.cycle.findMany({
      where: { status: 'ACTIVE', dueDate: { lt: now } },
      include: { group: { select: { id: true, name: true } } },
    });

    for (const cycle of overdueCycles) {
      // Cotisations confirmées de ce cycle → membres à jour.
      const paidTx = await this.prisma.ledgerTransaction.findMany({
        where: {
          cycleId: cycle.id,
          type: 'CONTRIBUTION',
          status: 'CONFIRMED',
        },
        select: { userId: true },
      });
      const paidUserIds = new Set(paidTx.map((t) => t.userId));

      // Membres actifs du groupe — un membre absent des payeurs est en retard.
      const members = await this.prisma.groupMember.findMany({
        where: { groupId: cycle.groupId, isActive: true },
        include: { user: { select: { id: true, fullName: true, language: true } } },
      });

      for (const member of members) {
        if (paidUserIds.has(member.userId)) continue;
        const language = member.user.language;

        // Anti-doublon : le corps contient l'identifiant du cycle —
        // si une notification LATE_PAYMENT_ALERT identique existe déjà
        // pour cet utilisateur, le membre a déjà été alerté pour ce cycle.
        const alreadyNotified = await this.prisma.notification.findFirst({
          where: {
            userId: member.userId,
            type: 'LATE_PAYMENT_ALERT',
            body: { contains: cycle.id },
          },
        });
        if (alreadyNotified) continue;

        const title =
          language === 'FR'
            ? 'Cotisation en retard'
            : 'Late contribution';
        const body =
          language === 'FR'
            ? `Votre cotisation au groupe « ${cycle.group.name} » (cycle ${cycle.cycleNumber}, échéance ${cycle.dueDate.toLocaleDateString('fr-FR')}) est en retard. Merci de la régulariser. [cycle:${cycle.id}]`
            : `Your contribution to group "${cycle.group.name}" (cycle ${cycle.cycleNumber}, due ${cycle.dueDate.toLocaleDateString('en-US')}) is late. Please catch up. [cycle:${cycle.id}]`;

        await this.create(member.userId, 'LATE_PAYMENT_ALERT', title, body);
        lateCount++;
      }
    }

    if (lateCount > 0) {
      this.logger.log(`Cron retards : ${lateCount} notification(s) LATE_PAYMENT_ALERT envoyée(s).`);
    }
  }

  /**
   * Envoi hors application : push Expo si l'appareil a un jeton, sinon (ou
   * en cas d'échec) SMS de secours — désactivable par
   * NOTIFICATIONS_SMS_FALLBACK=false (coût des SMS). Un jeton expiré
   * (DeviceNotRegistered) est effacé. Ne lève jamais : la notification
   * in-app est déjà enregistrée et le flux métier ne doit pas échouer.
   */
  async dispatch(userId: string, title: string, body: string) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { pushToken: true, phoneNumber: true },
      });
      if (!user) return;

      if (user.pushToken) {
        const result = await this.push.send(user.pushToken, title, body);
        if (result === 'sent') return;
        if (result === 'device-not-registered') {
          await this.prisma.user.updateMany({
            where: { id: userId, pushToken: user.pushToken },
            data: { pushToken: null },
          });
        }
      }

      if (process.env.NOTIFICATIONS_SMS_FALLBACK === 'false') return;
      // Les marqueurs techniques ([cycle:...]) n'ont rien à faire dans un SMS.
      const text = `${title} — ${body}`.replace(/\s*\[[a-z]+:[^\]]+\]/g, '');
      await this.sms.send({ to: user.phoneNumber, body: `Cercle : ${text}` });
    } catch (error) {
      this.logger.warn(`Envoi de la notification impossible : ${(error as Error).message}`);
    }
  }
}
