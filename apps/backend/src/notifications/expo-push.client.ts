import { Injectable, Logger } from '@nestjs/common';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

/** Jeton Expo valide : ExponentPushToken[...] ou ExpoPushToken[...]. */
export const EXPO_PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[^\]]+\]$/;

export type PushResult = 'sent' | 'device-not-registered' | 'failed';

/**
 * Client minimal de l'API Expo Push (aucune dépendance). Le jeton d'accès
 * `EXPO_ACCESS_TOKEN` est facultatif (requis seulement si la « sécurité
 * renforcée des push » est activée sur le projet Expo). Les identifiants
 * FCM/APNs sont configurés côté EAS, pas ici.
 */
@Injectable()
export class ExpoPushClient {
  private readonly logger = new Logger(ExpoPushClient.name);

  async send(to: string, title: string, body: string): Promise<PushResult> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (process.env.EXPO_ACCESS_TOKEN) {
      headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
    }
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to, title, body, sound: 'default' }),
      });
      if (!response.ok) {
        this.logger.warn(`Expo Push HTTP ${response.status}`);
        return 'failed';
      }
      const json = (await response.json()) as {
        data?: { status: 'ok' | 'error'; message?: string; details?: { error?: string } };
      };
      if (json.data?.status === 'ok') return 'sent';
      if (json.data?.details?.error === 'DeviceNotRegistered') return 'device-not-registered';
      this.logger.warn(`Expo Push refusé : ${json.data?.message ?? 'réponse inattendue'}`);
      return 'failed';
    } catch (error) {
      this.logger.warn(`Expo Push injoignable : ${(error as Error).message}`);
      return 'failed';
    }
  }
}
