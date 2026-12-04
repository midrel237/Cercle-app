import { apiClient } from '../api-client';
import type { MobileMoneyProvider, PaymentMethodType } from './payments';

export type HistoryFilter = 'ALL' | 'CONTRIBUTIONS' | 'LOANS';
export type KycStatus = 'NONE' | 'PENDING' | 'VERIFIED' | 'REJECTED';

/**
 * Transaction sérialisée — miroir exact de serializeTransaction
 * (apps/backend/src/transactions/transactions.service.ts) :
 * les montants Prisma Decimal deviennent des chaînes en JSON.
 */
export interface TransactionDto {
  id: string;
  groupId: string;
  groupName: string | null;
  cycleId: string | null;
  cycleNumber: number | null;
  type: string;
  status: string;
  amount: string;
  currency: string;
  isCredit: boolean;
  externalReference: string | null;
  provider: MobileMoneyProvider | null;
  createdAt: string;
  confirmedAt: string | null;
}

/** Écran 67 — historique groupé par jour. */
export interface HistoryDay {
  date: string;
  items: TransactionDto[];
}

/**
 * Profil utilisateur — miroir de UsersService.findProfile (écran 72) :
 * kycStatus, trustScore, moyens de paiement et compteurs de cotisations.
 */
export interface UserProfileDto {
  id: string;
  phoneNumber: string;
  fullName: string | null;
  kycStatus: KycStatus;
  trustScore: number;
  language: 'FR' | 'EN';
  activeGroups: number;
  paymentMethods: { id: string; type: PaymentMethodType; provider: MobileMoneyProvider | null }[];
  contributionsPaid: number;
  contributionsOnTime: number;
}

/** Notification — miroir du modèle Notification (écran 70). */
export interface NotificationDto {
  id: string;
  type: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export const transactionsApi = {
  /** Écran 67 — historique groupé par jour (filtre Tout/Cotisations/Prêts). */
  myHistory: (filter?: HistoryFilter) =>
    apiClient.get<HistoryDay[]>('/transactions/me', { params: { filter } }),

  /** Écran 68 — détail d'une de mes transactions. */
  getOne: (id: string) => apiClient.get<TransactionDto>(`/transactions/${id}`),
};

export const usersApi = {
  /** Écran 72 — profil & fiabilité (score, groupes actifs, moyens de paiement). */
  /** `skipRefresh` : restauration de session au lancement (le PIN prime). */
  getProfile: (options?: { skipRefresh?: boolean }) =>
    apiClient.get<UserProfileDto>('/users/me', options),

  /** Écran 73 — modifier le profil (nom, langue). PATCH /users/me. */
  updateProfile: (data: { fullName?: string; language?: 'FR' | 'EN' }) =>
    apiClient.patch<UserProfileDto>('/users/me', data),
};

export const notificationsApi = {
  /** Écran 70 — mes notifications. */
  list: () => apiClient.get<NotificationDto[]>('/notifications'),

  /** Marquer une notification comme lue. */
  markRead: (id: string) => apiClient.patch<NotificationDto>(`/notifications/${id}/read`),

  /** Jeton Expo Push de l'appareil (push serveur, secours SMS sinon). */
  registerPushToken: (token: string) => apiClient.put<void>('/notifications/push-token', { token }),

  /** Déconnexion : plus de push vers cet appareil. */
  clearPushToken: () => apiClient.delete<void>('/notifications/push-token'),
};
