import { apiClient } from '../api-client';

export type MobileMoneyProvider = 'MTN_MOMO' | 'ORANGE_MONEY';
export type TransactionStatus = 'PENDING' | 'CONFIRMED' | 'FAILED';
export type PaymentMethodType = 'MOBILE_MONEY' | 'BANK_CARD' | 'BANK_TRANSFER';

/**
 * Transaction du ledger — miroir du modèle Prisma LedgerTransaction.
 * Decimal → string en JSON. groupId est non-nullable (relation requise).
 */
export interface LedgerTransactionDto {
  id: string;
  groupId: string;
  cycleId: string | null;
  userId: string;
  type: string;
  status: TransactionStatus;
  amount: string;
  currency: string;
  amountXaf: string;
  provider: MobileMoneyProvider | null;
  externalReference: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

/** Moyen de paiement — miroir du modèle Prisma PaymentMethod (écran 34). */
export interface PaymentMethodDto {
  id: string;
  type: PaymentMethodType;
  provider: MobileMoneyProvider | null;
  phoneNumber: string | null;
  cardToken: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  bankName: string | null;
  bankCountry: string | null;
  ibanLast4: string | null;
  isDefault: boolean;
  createdAt: string;
}

/** Réponse de l'agrégateur à POST /payments/initiate (écran 32→33). */
export interface InitiateResultDto {
  accepted: boolean;
  reference: string;
  message?: string;
}

/** Compte de dépôt du caissier, sur lequel les membres paient (point 7.6). */
export interface CashierAccountDto {
  cashierName: string | null;
  depositAccount: { provider: MobileMoneyProvider | null; phoneNumber: string } | null;
}

/** Paiement déclaré (IN) ou versement à faire (OUT), en attente du caissier. */
export interface PendingPaymentDto {
  transactionId: string;
  type: 'CONTRIBUTION' | 'EVENT_CONTRIBUTION' | 'LOAN_REPAYMENT' | 'ARREARS_PAYMENT' | 'LOAN_DISBURSEMENT';
  direction: 'IN' | 'OUT';
  userId: string;
  fullName: string | null;
  amount: number;
  cycleNumber: number | null;
  declaredAt: string;
}

export interface PendingPaymentsDto {
  canConfirm: boolean;
  items: PendingPaymentDto[];
}

export const paymentsApi = {
  /**
   * Prépare la cotisation (écran 31→32) : crée la transaction PENDING
   * (montant fixé par le serveur : celui du groupe ou de la cagnotte)
   * et la renvoie à plat — id + amount servent à initiate.
   * - Cycle actif : montant fixé par le groupe, jamais envoyé.
   * - Cagnotte d'évènement (eventId, écran 56) : montant libre optionnel.
   */
  prepareContribution: (
    groupId: string,
    provider: MobileMoneyProvider,
    eventId?: string,
    amount?: number,
  ) =>
    apiClient.post<LedgerTransactionDto>('/payments/prepare', {
      groupId,
      provider,
      eventId,
      amount,
    }),

  /** Déclenche la collecte Mobile Money auprès de l'agrégateur (écran 32→33). */
  initiate: (
    transactionId: string,
    provider: MobileMoneyProvider,
    amount: number,
  ) =>
    apiClient.post<InitiateResultDto>('/payments/initiate', {
      transactionId,
      provider,
      amount,
    }),

  /** Moyens de paiement liés (écran 34). */
  listMethods: () => apiClient.get<PaymentMethodDto[]>('/payments/methods'),

  /** Ajoute un moyen de paiement (écran 35-37). */
  addMethod: (data: unknown) => apiClient.post<PaymentMethodDto>('/payments/methods', data),

  /** Compte de dépôt du caissier du groupe. */
  getCashierAccount: (groupId: string) =>
    apiClient.get<CashierAccountDto>(`/payments/group/${groupId}/cashier-account`),

  /** Paiements déclarés / versements à faire, en attente du caissier. */
  listPending: (groupId: string) =>
    apiClient.get<PendingPaymentsDto>(`/payments/group/${groupId}/pending`),

  /** Le caissier confirme (done) ou rejette un paiement déclaré. */
  decide: (groupId: string, transactionId: string, done: boolean) =>
    apiClient.post(`/payments/group/${groupId}/pending/${transactionId}/decision`, { done }),

  /** Statut d'une transaction du ledger (écran 33 : polling jusqu'à confirmation). */
  getTransaction: (id: string) =>
    apiClient.get<LedgerTransactionDto>(`/transactions/${id}`),
};
