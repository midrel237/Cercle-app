import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import * as SecureStore from 'expo-secure-store';

const AUTH_TOKEN_KEY = 'cercle_access_token';
const PHONE_NUMBER_KEY = 'cercle_phone_number';
const REFRESH_TOKEN_KEY = 'cercle_refresh_token';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
});

apiClient.interceptors.request.use(async (config) => {
  const token = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
  if (token) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/**
 * Point 7.4 — renouvellement silencieux du jeton d'accès (15 min) PENDANT
 * l'utilisation : une requête rejetée en 401 déclenche un seul appel à
 * /auth/refresh (partagé entre requêtes simultanées), puis est rejouée.
 * La restauration de session au lancement passe `skipRefresh` : le PIN
 * reste demandé à chaque ouverture de l'app une fois le jeton expiré.
 */
declare module 'axios' {
  interface AxiosRequestConfig {
    /** Ne pas tenter /auth/refresh sur un 401 (restauration au lancement). */
    skipRefresh?: boolean;
  }
}

type RetriableConfig = InternalAxiosRequestConfig & { _retried?: boolean };

let refreshing: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;
  try {
    const { data } = await axios.post<{ accessToken: string; refreshToken: string }>(
      `${API_BASE_URL}/auth/refresh`,
      { refreshToken },
      { timeout: 15000 },
    );
    await setStoredTokens(data.accessToken, data.refreshToken);
    return data.accessToken;
  } catch {
    await clearStoredAccessToken();
    return null;
  }
}

apiClient.interceptors.response.use(undefined, async (error: AxiosError) => {
  const config = error.config as RetriableConfig | undefined;
  if (
    error.response?.status !== 401 ||
    !config ||
    config._retried ||
    config.skipRefresh ||
    config.url?.startsWith('/auth/')
  ) {
    throw error;
  }
  config._retried = true;
  refreshing ??= refreshAccessToken().finally(() => {
    refreshing = null;
  });
  const token = await refreshing;
  if (!token) throw error;
  config.headers.Authorization = `Bearer ${token}`;
  return apiClient(config);
});

export async function setStoredAccessToken(token: string) {
  await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
}

/** Jetons émis par /auth/login, /auth/otp/verify ou /auth/refresh. */
export async function setStoredTokens(accessToken: string, refreshToken?: string) {
  await SecureStore.setItemAsync(AUTH_TOKEN_KEY, accessToken);
  if (refreshToken) await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken);
}

/** Déconnexion / session expirée : jetons d'accès et de renouvellement purgés. */
export async function clearStoredAccessToken() {
  await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
  await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
}

/**
 * Token JWT d'accès courant — utilisé pour construire les liens ouvrables
 * hors de l'app (relevé PDF via expo-web-browser, qui ne peut pas poser
 * de header Authorization).
 */
export async function getStoredAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(AUTH_TOKEN_KEY);
}

/**
 * Numéro de téléphone (E.164) du dernier compte utilisé sur cet appareil.
 * Persisté en SecureStore car le store zustand est en mémoire : le login
 * PIN-first (POST /auth/login) en a besoin à chaque ouverture, même après
 * un redémarrage ou une déconnexion (le PIN reste défini sur le compte).
 * Seul l'effacement complet de l'app (ou une suppression de compte) le
 * retire — la déconnexion volontaire le conserve pour permettre la
 * reconnexion par PIN.
 */
export async function setStoredPhoneNumber(phoneNumber: string) {
  await SecureStore.setItemAsync(PHONE_NUMBER_KEY, phoneNumber);
}

export async function getStoredPhoneNumber(): Promise<string | null> {
  return SecureStore.getItemAsync(PHONE_NUMBER_KEY);
}

export async function clearStoredPhoneNumber() {
  await SecureStore.deleteItemAsync(PHONE_NUMBER_KEY);
}
