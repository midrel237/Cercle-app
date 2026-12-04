import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { notificationsApi } from './endpoints/account';

/**
 * Notifications push (étape 6) : récupère le jeton Expo de l'appareil et
 * l'enregistre côté serveur, qui l'utilise pour les push (secours SMS).
 *
 * Import dynamique d'expo-notifications : Expo Go (SDK 53+) n'embarque pas
 * les modules natifs de push Android (cf. écran 19). Tout échec est
 * silencieux — sans jeton, le serveur bascule sur le SMS.
 *
 * `askPermission` : n'affiche la demande système que depuis l'écran 19 ;
 * ailleurs (lancement, connexion) on ne fait que rafraîchir le jeton si la
 * permission est déjà accordée.
 */
export async function registerPushToken(askPermission = false): Promise<void> {
  try {
    const Notifications = await import('expo-notifications');
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted' && askPermission) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    if (status !== 'granted') return;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Cercle',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const projectId =
      (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
      Constants.easConfig?.projectId;
    if (!projectId) return; // projet EAS pas encore lié (eas init)

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await notificationsApi.registerPushToken(token);
  } catch {
    // Expo Go, simulateur, réseau : le serveur utilisera le SMS.
  }
}

/** Déconnexion : l'appareil ne doit plus recevoir les push de ce compte. */
export async function unregisterPushToken(): Promise<void> {
  try {
    await notificationsApi.clearPushToken();
  } catch {
    // Jeton expiré ou réseau : le serveur effacera le jeton au prochain échec.
  }
}
