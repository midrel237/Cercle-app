import { apiClient } from '../api-client';

export interface AuthUserDto {
  id: string;
  phoneNumber: string;
  fullName: string | null;
  kycStatus: 'NOT_STARTED' | 'PENDING' | 'VERIFIED' | 'REJECTED';
  language: 'FR' | 'EN';
}

/** Réponse de POST /auth/login. */
export interface AuthTokenDto {
  accessToken: string;
  refreshToken: string;
  user: AuthUserDto;
}

/** Réponse de POST /auth/otp/verify (pas de profil : il peut être incomplet). */
export interface VerifyOtpDto {
  verified: boolean;
  isNewAccount: boolean;
  hasPinConfigured: boolean;
  accessToken: string;
  refreshToken: string;
}

/** Prêt interne simple (aucun échéancier). */
export interface SimpleReply {
  message: string;
}

export const authApi = {
  register: (data: { fullName: string; language: 'fr' | 'en' }) =>
    apiClient.post<AuthUserDto>('/auth/register', data),
  requestOtp: (phoneNumber: string) =>
    apiClient.post<SimpleReply>('/auth/otp/request', { phoneNumber }),
  verifyOtp: (phoneNumber: string, code: string) =>
    apiClient.post<VerifyOtpDto>('/auth/otp/verify', { phoneNumber, code }),
  /** Le compte ciblé est celui du jeton obtenu à la vérification OTP. */
  createPin: (pin: string) => apiClient.post<AuthUserDto>('/auth/pin/create', { pin }),
  login: (phoneNumber: string, pin: string) =>
    apiClient.post<AuthTokenDto>('/auth/login', { phoneNumber, pin }),
};
