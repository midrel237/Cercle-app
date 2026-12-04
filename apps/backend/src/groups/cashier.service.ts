import { Injectable } from '@nestjs/common';
import type { Language } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { PUBLIC_USER_SELECT } from '../common/membership';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Le caissier (Option A) : c'est sur son compte de dépôt que les membres
 * paient, et c'est lui qui confirme les paiements reçus et les versements
 * faits. À défaut de caissier actif, les admins du groupe le remplacent
 * (même règle que RotationService.canConfirmPayout).
 */
@Injectable()
export class CashierService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Qui confirme les paiements : le caissier actif, sinon les admins. */
  async confirmers(groupId: string): Promise<{ userId: string; language: Language }[]> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { cashierMember: { include: { user: { select: { language: true } } } } },
    });
    const cashier = group?.cashierMember;
    if (cashier?.isActive) return [{ userId: cashier.userId, language: cashier.user.language }];
    const admins = await this.prisma.groupMember.findMany({
      where: { groupId, isActive: true, role: 'ADMIN' },
      include: { user: { select: { language: true } } },
    });
    return admins.map((a) => ({ userId: a.userId, language: a.user.language }));
  }

  /** Nom du caissier et compte de dépôt sur lequel les membres paient. */
  async account(groupId: string) {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: {
        depositAccountProvider: true,
        depositAccountPhoneNumber: true,
        cashierMember: { select: { isActive: true, user: { select: PUBLIC_USER_SELECT } } },
      },
    });
    return {
      cashierName: group?.cashierMember?.isActive ? group.cashierMember.user.fullName : null,
      depositAccount: group?.depositAccountPhoneNumber
        ? { provider: group.depositAccountProvider, phoneNumber: group.depositAccountPhoneNumber }
        : null,
    };
  }

  /** Notifie le caissier (ou les admins), message dans sa langue. */
  async notify(groupId: string, message: (language: Language) => { title: string; body: string }) {
    for (const confirmer of await this.confirmers(groupId)) {
      const { title, body } = message(confirmer.language);
      await this.notifications.create(confirmer.userId, 'GROUP_ACTIVITY', title, body);
    }
  }
}
