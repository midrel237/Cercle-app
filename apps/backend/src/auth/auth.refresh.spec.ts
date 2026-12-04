import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../database/prisma.service';
import type { SmsService } from '../common/sms/sms.service';
import { AuthService } from './auth.service';

/** Point 7.4 — renouvellement des jetons. */
describe('AuthService.refresh', () => {
  const jwt = new JwtService({});
  const user = { id: 'u1', phoneNumber: '+237600000000', pinHash: 'hash' };

  beforeAll(() => {
    process.env.JWT_ACCESS_SECRET = 'access-secret';
    process.env.JWT_REFRESH_SECRET = 'refresh-secret';
  });

  function setup(found: typeof user | null = user) {
    const prisma = { user: { findUnique: jest.fn().mockResolvedValue(found) } };
    return new AuthService(prisma as unknown as PrismaService, jwt, {} as SmsService);
  }

  const sign = (secret: string, expiresIn: number = 60) =>
    jwt.signAsync({ sub: 'u1', phoneNumber: user.phoneNumber }, { secret, expiresIn });

  it('émet une nouvelle paire de jetons à partir d’un refresh token valide', async () => {
    const tokens = await setup().refresh(await sign('refresh-secret'));
    const payload = await jwt.verifyAsync<{ sub: string }>(tokens.accessToken, { secret: 'access-secret' });
    expect(payload.sub).toBe('u1');
    await expect(
      jwt.verifyAsync(tokens.refreshToken, { secret: 'refresh-secret' }),
    ).resolves.toMatchObject({ sub: 'u1' });
  });

  it('refuse un access token présenté comme refresh token', async () => {
    await expect(setup().refresh(await sign('access-secret'))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuse un refresh token expiré', async () => {
    await expect(setup().refresh(await sign('refresh-secret', -10))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuse un compte sans PIN (ou supprimé)', async () => {
    await expect(setup(null).refresh(await sign('refresh-secret'))).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
