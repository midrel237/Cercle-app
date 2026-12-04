import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Throttling des routes d'authentification, compté par numéro de téléphone
 * plutôt que par IP : un brute-force du PIN reste bloqué même si
 * l'attaquant change d'IP, et les abonnés mobiles qui partagent une même IP
 * opérateur (CGNAT) ne se bloquent pas entre eux.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>): Promise<string> {
    const phoneNumber = (req.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
    return typeof phoneNumber === 'string' && phoneNumber
      ? `phone:${phoneNumber}`
      : `ip:${String(req.ip)}`;
  }
}
