# Mise en production — checklist

Ce que le dépôt prépare déjà, et ce qui ne peut être fait que par le
titulaire des comptes (Expo, Firebase, Apple, hébergeur, CinetPay…).

## Déjà en place dans le dépôt

- **Migrations vérifiées en CI** : chaque push lance une base PostgreSQL
  éphémère, applique toutes les migrations (`prisma migrate deploy`) et
  échoue si le schéma Prisma n'est pas entièrement couvert par les
  migrations (`prisma migrate diff --exit-code`).
- **Démarrage backend** : `npm run start:release` (dans `apps/backend`)
  applique les migrations en attente puis démarre l'API. Variante :
  `npm run prisma:deploy` en étape de release, puis `npm run start:prod`.
- **Mobile** : `apps/mobile/eas.json` (profils `development`, `preview`,
  `production`) et le plugin `expo-notifications` dans `app.json`.

## 1. Backend

1. Base PostgreSQL 16 managée, sauvegardes activées.
2. Variables d'environnement (cf. `.env.example` à la racine) :
   - `DATABASE_URL`, `NODE_ENV=production`, `PORT` ;
   - `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` — **obligatoires**,
     longues et aléatoires (`openssl rand -base64 48`), différentes ;
   - `CINETPAY_*` : **inutiles** tant que le paiement in-app est désactivé
     (point 7.6 : les membres paient le caissier). Pour le réactiver :
     `CINETPAY_ENABLED=true` + clés + `CINETPAY_NOTIFY_URL` (URL publique
     HTTPS de `/api/v1/payments/webhook`) ;
   - `DIDIT_*` (KYC) ;
   - `SMS_PROVIDER=termii`, `TERMII_API_KEY`, `TERMII_SENDER_ID`
     (Sender ID approuvé) — en `console`, aucun SMS (ni OTP) n'est envoyé ;
   - `EXPO_ACCESS_TOKEN` (facultatif, cf. §3) ;
   - `NOTIFICATIONS_SMS_FALLBACK` : `true` par défaut ; `false` pour ne
     pas payer un SMS à chaque notification sans push.
3. Build : `npm ci && npx prisma generate && npm run build`, puis
   `npm run start:release`.
4. Une seule instance tant que les crons (retards, relance des dettes)
   ne sont pas protégés contre l'exécution multiple.

## 2. Application mobile (EAS)

À faire une fois, connecté au compte Expo de Cercle :

```bash
npm install -g eas-cli
cd apps/mobile
eas login
eas init                 # lie le projet : ajoute extra.eas.projectId dans app.json — à committer
eas env:create --environment production --name EXPO_PUBLIC_API_URL --value https://<api>/api/v1 --visibility plaintext
eas env:create --environment preview    --name EXPO_PUBLIC_API_URL --value https://<api-staging>/api/v1 --visibility plaintext
```

Sans `extra.eas.projectId`, l'app ne demande pas de jeton push : toutes
les notifications partent alors en SMS de secours.

Builds : `eas build --profile preview --platform android` (APK de test),
`eas build --profile production --platform all`, puis `eas submit`.

## 3. Notifications push

- **Android (FCM)** : créer un projet Firebase, y ajouter l'app
  `com.cercle.tontine`, puis déposer la clé de compte de service FCM V1
  sur EAS : `eas credentials` → Android → *Google Service Account Key
  for Push Notifications (FCM V1)*.
- **iOS (APNs)** : compte Apple Developer requis ; `eas credentials` →
  iOS → *Push Notifications Key* (EAS peut la générer).
- **Sécurité renforcée (recommandé)** : sur expo.dev, *Project
  settings → Push notifications → Enhanced security*, puis créer un
  jeton d'accès et le placer dans `EXPO_ACCESS_TOKEN` côté backend.
- Test : se connecter sur un build (pas Expo Go), accepter les
  notifications, déclencher une action (ex. demande d'adhésion) et
  vérifier la réception.

## 4. Points encore ouverts avant un lancement public

Cf. `docs/plan-correction.md`, étape 7 : **7.1** (prestataire carte pour
la diaspora, à choisir). Chaque caissier doit enregistrer son compte de
dépôt (écran « Compte de dépôt du groupe ») : sans lui, les membres ne
peuvent pas déclarer de paiement.
