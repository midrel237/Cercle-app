import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import type { PrismaService } from '../database/prisma.service';
import type { SmsService } from './sms/sms.service';
import { assertActiveMember } from './membership';
import { NotificationsService } from '../notifications/notifications.service';
import { TransactionsService } from '../transactions/transactions.service';
import { LoansService } from '../loans/loans.service';
import { AuthService } from '../auth/auth.service';

/** Contrôles d'accès et non-exposition des données sensibles (audit étape 0). */
describe('Contrôle d’accès', () => {
  function prismaWithMember(member: { isActive: boolean } | null) {
    return {
      groupMember: { findUnique: jest.fn().mockResolvedValue(member), count: jest.fn() },
      ledgerTransaction: { findMany: jest.fn().mockResolvedValue([]) },
      loan: { findUnique: jest.fn() },
      notification: { updateMany: jest.fn(), findUnique: jest.fn() },
      user: { findUnique: jest.fn(), update: jest.fn() },
    };
  }

  describe('assertActiveMember', () => {
    it('refuse un non-membre', async () => {
      const prisma = prismaWithMember(null);
      await expect(
        assertActiveMember(prisma as unknown as PrismaService, 'g1', 'u1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuse un membre inactif (demande en attente, sorti)', async () => {
      const prisma = prismaWithMember({ isActive: false });
      await expect(
        assertActiveMember(prisma as unknown as PrismaService, 'g1', 'u1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('TransactionsService.historyForGroup', () => {
    it('refuse l’historique d’un groupe dont on n’est pas membre', async () => {
      const prisma = prismaWithMember(null);
      const service = new TransactionsService(prisma as unknown as PrismaService);
      await expect(service.historyForGroup('g1', 'outsider')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.ledgerTransaction.findMany).not.toHaveBeenCalled();
    });

    it('n’inclut que les champs publics des utilisateurs', async () => {
      const prisma = prismaWithMember({ isActive: true });
      const service = new TransactionsService(prisma as unknown as PrismaService);
      await service.historyForGroup('g1', 'member');
      expect(prisma.ledgerTransaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: { user: { select: { id: true, fullName: true } } },
        }),
      );
    });
  });

  describe('LoansService.findOne', () => {
    const loan = { id: 'l1', groupId: 'g1', borrowerId: 'borrower', votes: [] };

    it('refuse le détail d’un prêt à un non-membre du groupe', async () => {
      const prisma = prismaWithMember(null);
      prisma.loan.findUnique.mockResolvedValue(loan);
      const service = new LoansService(prisma as unknown as PrismaService, {} as never);
      await expect(service.findOne('l1', 'outsider')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('laisse l’emprunteur consulter son prêt même s’il a quitté le groupe', async () => {
      const prisma = prismaWithMember(null);
      prisma.loan.findUnique.mockResolvedValue(loan);
      prisma.groupMember.count.mockResolvedValue(3);
      const service = new LoansService(prisma as unknown as PrismaService, {} as never);
      await expect(service.findOne('l1', 'borrower')).resolves.toMatchObject({ id: 'l1' });
    });
  });

  describe('NotificationsService.markRead', () => {
    it('ne touche que les notifications de l’appelant', async () => {
      const prisma = prismaWithMember(null);
      prisma.notification.updateMany.mockResolvedValue({ count: 0 });
      const service = new NotificationsService(prisma as unknown as PrismaService, {} as never, {} as never);
      await expect(service.markRead('n1', 'someone-else')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: 'n1', userId: 'someone-else' },
        data: { isRead: true },
      });
    });
  });

  describe('AuthService', () => {
    const jwt = { signAsync: jest.fn().mockResolvedValue('token') } as unknown as JwtService;
    const sms = {} as SmsService;

    beforeAll(() => {
      process.env.JWT_ACCESS_SECRET = 'test-access';
      process.env.JWT_REFRESH_SECRET = 'test-refresh';
    });

    it('login renvoie le profil attendu par le mobile, sans pinHash', async () => {
      const prisma = prismaWithMember(null);
      prisma.user.findUnique.mockResolvedValue({
        id: 'u1',
        phoneNumber: '+237600000000',
        fullName: 'Awa',
        kycStatus: 'VERIFIED',
        language: 'FR',
        pinHash: await bcrypt.hash('1234', 4),
      });
      const service = new AuthService(prisma as unknown as PrismaService, jwt, sms);

      const result = await service.login({ phoneNumber: '+237600000000', pin: '1234' });

      expect(result.user).toEqual({
        id: 'u1',
        phoneNumber: '+237600000000',
        fullName: 'Awa',
        kycStatus: 'VERIFIED',
        language: 'FR',
      });
      expect(JSON.stringify(result)).not.toContain('pinHash');
    });

    it('createPin cible le compte du jeton et ne renvoie pas le hash', async () => {
      const prisma = prismaWithMember(null);
      prisma.user.update.mockResolvedValue({ id: 'u1' });
      const service = new AuthService(prisma as unknown as PrismaService, jwt, sms);

      await service.createPin('u1', { pin: '1234' });

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u1' },
          select: expect.not.objectContaining({ pinHash: true }) as unknown,
        }),
      );
    });
  });
});
