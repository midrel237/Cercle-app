import type { PrismaService } from '../database/prisma.service';
import type { SmsService } from '../common/sms/sms.service';
import type { ExpoPushClient, PushResult } from './expo-push.client';
import { NotificationsService } from './notifications.service';

/**
 * Envoi hors application (étape 6) : push Expo si l'appareil a un jeton,
 * SMS de secours sinon ou en cas d'échec.
 */
describe('NotificationsService.dispatch', () => {
  const TOKEN = 'ExponentPushToken[abc]';

  function setup(opts: { pushToken?: string | null; push?: PushResult } = {}) {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          pushToken: opts.pushToken === undefined ? TOKEN : opts.pushToken,
          phoneNumber: '+237600000000',
        }),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    const push = { send: jest.fn().mockResolvedValue(opts.push ?? 'sent') };
    const sms = { send: jest.fn() };
    const service = new NotificationsService(
      prisma as unknown as PrismaService,
      push as unknown as ExpoPushClient,
      sms as unknown as SmsService,
    );
    return { prisma, push, sms, service };
  }

  afterEach(() => {
    delete process.env.NOTIFICATIONS_SMS_FALLBACK;
  });

  it('envoie un push quand l’appareil a un jeton, sans SMS', async () => {
    const { push, sms, service } = setup();
    await service.dispatch('u1', 'Titre', 'Corps');
    expect(push.send).toHaveBeenCalledWith(TOKEN, 'Titre', 'Corps');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('sans jeton, envoie un SMS de secours (sans les marqueurs techniques)', async () => {
    const { push, sms, service } = setup({ pushToken: null });
    await service.dispatch('u1', 'Cotisation en retard', 'Merci de régulariser. [cycle:c1]');
    expect(push.send).not.toHaveBeenCalled();
    expect(sms.send).toHaveBeenCalledWith({
      to: '+237600000000',
      body: 'Cercle : Cotisation en retard — Merci de régulariser.',
    });
  });

  it('échec du push → SMS de secours', async () => {
    const { sms, service } = setup({ push: 'failed' });
    await service.dispatch('u1', 'Titre', 'Corps');
    expect(sms.send).toHaveBeenCalled();
  });

  it('jeton expiré : effacé, puis SMS de secours', async () => {
    const { prisma, sms, service } = setup({ push: 'device-not-registered' });
    await service.dispatch('u1', 'Titre', 'Corps');
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', pushToken: TOKEN },
      data: { pushToken: null },
    });
    expect(sms.send).toHaveBeenCalled();
  });

  it('le secours SMS peut être désactivé', async () => {
    process.env.NOTIFICATIONS_SMS_FALLBACK = 'false';
    const { sms, service } = setup({ pushToken: null });
    await service.dispatch('u1', 'Titre', 'Corps');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('ne lève jamais, même si le SMS échoue', async () => {
    const { sms, service } = setup({ pushToken: null });
    sms.send.mockRejectedValue(new Error('Termii down'));
    await expect(service.dispatch('u1', 'Titre', 'Corps')).resolves.toBeUndefined();
  });

  it('un jeton déjà utilisé par un autre compte lui est retiré', async () => {
    const { prisma, service } = setup();
    await service.registerPushToken('u1', TOKEN);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { pushToken: TOKEN, id: { not: 'u1' } },
      data: { pushToken: null },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { pushToken: TOKEN } });
  });
});
