# Plan de correction et d'avancement — Backend Cercle

Document de suivi issu d'un audit complet du backend (code, structure,
tests). Chaque point renvoie au constat détaillé dans la conversation
d'origine ; ce document se concentre sur **quoi faire et dans quel ordre**.

Plan séquentiel unique : les étapes sont ordonnées par dépendance technique
(une étape peut s'appuyer sur la précédente), pas par catégorie. Cocher
`[x]` au fil de l'avancement.

---

## Étape 0 — Corrections indépendantes, sans dépendance (quick wins)

Aucune de ces corrections ne dépend d'une autre : à traiter en premier,
idéalement chacune dans un commit séparé.

- [x] **0.1 — Ne plus jamais renvoyer l'objet `User` brut.**
  `UsersService.findById` (`users.service.ts:8`) et
  `TransactionsService.historyForGroup` (`transactions.service.ts:43`,
  `include: { user: true }`) exposent `pinHash` et le téléphone complet.
  Remplacer par un `select` explicite partout où un `User` est inclus en
  relation (`id`, `fullName` au minimum ; jamais `pinHash`). Grep de
  vérification à faire après coup : `grep -rn "user: true" src/`.

- [x] **0.2 — Généraliser la garde d'appartenance (membership guard).**
  Ajouter `assertIsMember` (ou équivalent) sur :
  - `GroupsService.findOne` (`groups.service.ts:44`)
  - `TransactionsService.historyForGroup` (`transactions.service.ts:43`)
  - `EventsService.findForGroup` et `findOne` (`events.service.ts:58`, `105`)
  - `LoansService.findForGroup` (`loans.service.ts:225`)
  Chaque service doit recevoir `requesterId` depuis son contrôleur (déjà
  disponible via `@CurrentUser()`, juste pas transmis actuellement).

- [x] **0.3 — IDOR sur `PATCH /notifications/:id/read`.**
  `NotificationsService.markRead` (`notifications.service.ts:37`) doit
  vérifier `userId` avant la mise à jour
  (`updateMany({ where: { id, userId } })` plutôt que `update({ where: { id } })`).

- [x] **0.4 — Activer réellement le rate limiting.**
  `ThrottlerModule` est configuré (`app.module.ts`) mais `ThrottlerGuard`
  n'est jamais branché. Ajouter un provider `{ provide: APP_GUARD, useClass:
  ThrottlerGuard }` dans `app.module.ts`. Prévoir une limite plus stricte et
  dédiée sur `auth/otp/request`, `auth/otp/verify` et `auth/login`
  (`@Throttle` par route) — ce sont les cibles de brute-force.

- [x] **0.5 — Verrou anti-brute-force sur le login par PIN.**
  `AuthService.login` (`auth.service.ts:174`) n'a aucun compteur de
  tentatives. Reprendre le même principe que `OtpCode.attempts` : soit un
  compteur en base par utilisateur (`User.pinFailedAttempts`,
  `User.pinLockedUntil` — migration Prisma requise), soit s'appuyer
  uniquement sur le throttling de 0.4 si un compteur dédié est jugé trop
  lourd pour le MVP. Décision à valider avec le porteur produit avant
  d'implémenter.

- [x] **0.6 — Nettoyer les 3 stubs morts.**
  `git rm apps/backend/src/transactions/statements.service.ts
  apps/backend/src/transactions/statements.controller.ts
  apps/backend/src/transactions/statements.service.spec.ts` (déjà signalé
  dans le README comme sans référence).

- [x] **0.7 — Ne plus avaler silencieusement les erreurs de webhook.**
  `PaymentsController.webhook` (`payments.controller.ts:67`) catch-all
  sans log. Logger au minimum (niveau `warn`) la raison de l'échec avant de
  renvoyer `{ received: true }` — sans ce log, une tentative de spoofing de
  signature est invisible.

- [x] **0.8 — Découvert pendant la correction : prise de contrôle de compte.**
  `POST /auth/pin/create` et `POST /auth/register` n'étaient pas
  authentifiés et ciblaient un numéro de téléphone fourni dans le corps :
  n'importe qui pouvait définir le PIN de n'importe quel compte, ou créer
  un compte pour un numéro sans OTP. Les deux routes exigent désormais le
  JWT obtenu à la vérification OTP et ciblent `user.sub`.

- [x] **0.9 — Découvert pendant la correction : login mobile cassé.**
  `POST /auth/login` ne renvoyait que les jetons alors que
  `login.tsx` lit `data.user` : un PIN correct affichait « PIN incorrect ».
  La réponse inclut maintenant le profil (sans `pinHash`).

- [x] **0.10 — Secret JWT de repli codé en dur.** Les stratégies JWT
  acceptaient `'change-me-access'` si `JWT_ACCESS_SECRET` manquait. Le
  serveur refuse désormais de démarrer sans la variable.

- [x] **0.11 — Autres fuites corrigées au passage** : `GET /loans/:id`
  (sans garde), `POST /events/confirm-contribution` (lecture de n'importe
  quelle transaction), `PATCH /users/me` (renvoyait `pinHash`),
  `assignCashier` / `events.create` (objet `User` complet).

Choix retenus :
- 0.4/0.5 : pas de garde de throttling global (les abonnés derrière une
  même IP opérateur — CGNAT — se bloqueraient entre eux). Throttling
  ciblé sur `/auth/*`, compté **par numéro de téléphone**
  (`AuthThrottlerGuard`) : login 5 essais / 15 min, vérification OTP
  10 / 15 min, envoi OTP 3 / 10 min. Stockage en mémoire : remis à zéro
  au redémarrage et non partagé entre instances — à passer sur Redis si
  le backend est déployé sur plusieurs instances.
- 0.6 : les stubs avaient déjà été supprimés ; rien à faire.
- `GET /users/:id` supprimé (non utilisé par le mobile).

Tests ajoutés : `src/common/access-control.spec.ts`.

**Critère de sortie de l'étape 0** : `npm run backend:test` toujours vert,
revue de code ciblée sur les endpoints listés, pas de régression sur les
écrans mobiles qui consomment ces routes (profil membre, historique,
groupe détail, notifications).

---

## Étape 1 — Fiabiliser le rattachement prêt ↔ transaction

Prérequis pour l'étape 2 (le versement de tour réutilisera le même
principe de traçage). À faire avant d'ajouter de nouvelles transactions
liées à un prêt.

- [x] **1.1** Renseigner `LedgerTransaction.relatedLoanId` à la création de
  `LOAN_DISBURSEMENT` (`loans.service.ts:294`) et `LOAN_REPAYMENT`
  (`loans.service.ts:350`).

- [x] **1.2** Réécrire `LoansService.confirmRepayment`
  (`loans.service.ts:364`) pour retrouver l'échéance via `tx.relatedLoanId`
  plutôt que par une recherche heuristique « premier prêt impayé de cet
  emprunteur » — élimine le risque de solder la mauvaise échéance quand un
  utilisateur a plusieurs prêts actifs dans des groupes différents.

- [x] **1.3** Scoper par `loanId` le garde-fou anti-doublon de
  `prepareRepayment` (`loans.service.ts:338`), actuellement filtré
  uniquement par `userId` + `type` (bloque à tort un remboursement sur un
  second prêt si un autre est déjà `PENDING`).

- [x] **1.4** Ajouter un test Jest reproduisant le scénario « un emprunteur
  a deux prêts actifs dans deux groupes, rembourse le second » — doit
  échouer avant 1.1-1.3, passer après.

- [x] **1.5 — Découvert pendant la correction : webhooks rejoués.**
  `TransactionsService.confirm` réécrivait le statut à chaque appel : un
  webhook CinetPay reçu deux fois soldait **deux** échéances pour un seul
  paiement. `confirm` et `markFailed` ne modifient plus qu'une transaction
  encore `PENDING`/`PROCESSING` (renvoient `null` sinon), et un échec
  tardif ne peut plus annuler une transaction confirmée. Indispensable
  avant l'étape 2 (sinon versement de tour en double).

Choix retenu pour 1.2 : les échéances se remboursent **dans l'ordre**
(c'est déjà ce que propose l'écran 64). La confirmation solde la plus
ancienne échéance impayée du prêt rattaché — pas de migration nécessaire.

Restent ouverts (reportés en étape 7) : un remboursement `PENDING` jamais
résolu (paiement abandonné sans webhook d'échec) bloque les suivants ; le
montant payé n'est pas revérifié auprès de CinetPay à la confirmation.
Les transactions `LOAN_REPAYMENT` créées avant ce correctif (sans
`relatedLoanId`) ne seront plus rattachées : à purger en base de dev.

Tests : `loans.service.spec.ts` (remboursements),
`transactions.service.spec.ts`, `payments.service.spec.ts`.

---

## Étape 2 — Versement de tour de rotation (cœur métier) — FAIT

Règle produit retenue (Option A, §7) : **le caissier confirme** avoir
versé la cagnotte au bénéficiaire. Le serveur ne déclenche rien seul.

- [x] **2.1** `RotationService.confirmPayout`
  (`POST /groups/:id/cycles/:cycleId/payout`, caissier désigné, à défaut
  l'admin) : dans une transaction Prisma, passe le cycle en `COMPLETED`
  (garde `updateMany … status: 'ACTIVE'` contre un double versement
  concurrent), crée `ROTATION_PAYOUT` (`CONFIRMED`, référence opérateur
  optionnelle), active le cycle suivant.
- [x] **2.2** Webhook : une cotisation confirmée appelle
  `onContributionConfirmed` — collecte complète → notification « Cagnotte
  prête à verser » au caissier.
- [x] **2.3** Déduction des arrérages : voir étape 3.
- [x] **2.4** Notifications bénéficiaire et retardataires ; mobile : carte
  « Versement du tour » sur l'écran 31 (caissier uniquement), montant
  collecté affiché, redirection vers l'écran 71 « Cycle terminé ».
- [x] **2.5** Tests : `groups/rotation.service.spec.ts`.

`GET /groups/:id/cycle-status` renvoie `payout` : `collectedAmount`,
`allPaid`, `readyForPayout`, `canConfirmPayout`.

---

## Étape 3 — Dette (`outstandingDebt`) et `ARREARS_DEDUCTION` — FAIT

- [x] **3.1** Règle retenue : avant l'échéance, versement seulement si
  toutes les cotisations sont reçues ; après l'échéance, le caissier peut
  verser le collecté, et chaque cotisation manquante (hors bénéficiaire,
  dont l'absence réduit simplement sa propre cagnotte) devient une dette.
- [x] **3.2** Dette incrémentée au versement ; une cotisation `PENDING`
  confirmée après coup (cycle déjà versé) rembourse la dette.
- [x] **3.3** Au versement, la dette du bénéficiaire est déduite
  (`ARREARS_DEDUCTION`, `deductedAmount`/`paidOutAmount` du cycle).
- [x] **3.4** Tests dans `rotation.service.spec.ts`.

- [x] **3.5 — Payer une dette directement.** Option A : le membre paie
  le caissier sur le compte de dépôt puis **déclare** le paiement
  (`POST /groups/:id/debt/payments`, ligne `ARREARS_PAYMENT` PENDING,
  paiement partiel accepté). Le **caissier confirme** la réception (la
  dette baisse) ou la **rejette**
  (`POST /groups/:id/debt/payments/:txId/decision`). Une déclaration en
  attente bloque la demande de sortie et est annulée si la sortie est
  décidée (la dette passe dans le solde de sortie). Mobile : écran
  « Régulariser ma dette », bandeau dans le détail du groupe, carte de
  confirmation côté caissier. La somme reçue reste due aux bénéficiaires
  dont le tour a été versé sans cette cotisation : le caissier la leur
  reverse (pas de suivi automatique).
- [x] **3.6 — Dette d'un membre dont le tour est passé.** Décision :
  relance hebdomadaire (lundi 9 h, heure de Douala) de chaque membre
  endetté et récapitulatif au caissier ; la dette reste réclamée au
  règlement de sortie (5.1). Aucun blocage.
- [x] **3.7** Écran 71 : le taux affiché est la part des cotisations
  attendues reçues (calculée au versement), le sous-titre signale les
  cotisations manquantes reportées en dette.

Tests : `debt.service.spec.ts`.

---

## Étape 4 — Versement de cagnotte d'événement (`EVENT_PAYOUT`) — FAIT

Même pattern que l'étape 2, à plus petite échelle, indépendant des
étapes 2/3 mais plus simple à faire après puisque le pattern
« transaction créée dans un `$transaction` + mise à jour de statut » aura
déjà été posé.

- [x] **4.1** Même règle que le versement d'un tour (Option A) : la
  clôture (bénéficiaire ou auteur, désormais gardée contre une double
  clôture) prévient le caissier ; le **caissier confirme avoir versé** le
  collecté (`POST /events/:id/payout`) → `EVENT_PAYOUT` CONFIRMED au
  bénéficiaire (somme des contributions confirmées), lié à l'évènement
  (`GroupEvent.payoutTransactionId`, unique : pas de double versement).
  Mobile (écran 56) : boutons « Clôturer la cagnotte » et « J'ai versé la
  cagnotte », statut clôturée / versée.

  *Limite* : une contribution confirmée par le webhook après le
  versement n'y est pas incluse (reste chez le caissier).

- [x] **4.2** Tests dans `events.service.spec.ts` (montant, lien,
  caissier seul, cagnotte non clôturée, double versement, clôture).

---

## Étape 5 — Corriger le flux de sortie de groupe avec dette

- [x] **5.0 — Sortie avant son tour (bloquait la rotation).** Règles
  retenues : à la sortie (volontaire approuvée ou retrait par l'admin), le
  cycle à venir du membre est **supprimé et les suivants avancent** d'une
  période (numéro et échéance), la cagnotte attendue des cycles non versés
  est recalculée. Le **bénéficiaire du cycle en cours ne peut pas partir**
  avant le versement de son tour (409, écrans 50/52/45 adaptés). La
  cotisation d'un membre parti n'est plus comptée dans la cagnotte versée
  (elle lui est remboursée par `MEMBER_EXIT_REFUND`, cf. 5.1). Tests dans
  `rotation.service.spec.ts`.

- [x] **5.1 — Sortie d'un membre qui a déjà reçu son tour.** Règles
  retenues : il doit au groupe **ses retards + une cotisation par cycle
  restant** (le pot qu'il a touché a été financé par les autres). À la
  validation, le serveur ventile ce solde en lignes `PENDING` : une
  `CONTRIBUTION` par cycle non versé (référence `exit:<membre>:…:<cycle>`)
  et une `MEMBER_EXIT_SETTLEMENT` pour la dette. Le membre passe en
  `exitStatus: SETTLEMENT_PENDING` et **reste actif** (ne cotise plus
  pour la rotation). Le **caissier confirme la réception**
  (`POST /groups/:id/exit-settlements/:memberId/confirm`) : toutes les
  lignes passent `CONFIRMED`, la dette est soldée, la sortie devient
  effective (`APPROVED`, `isActive: false`). Symétriquement, le membre
  parti avant son tour reçoit un `MEMBER_EXIT_REFUND` (cotisations nettes
  de sa dette, nouveau type de crédit) que le caissier confirme avoir
  versé. Mobile : écran 53 réécrit (détail du solde, compte de dépôt du
  caissier — plus de paiement in-app), bannière côté membre et carte de
  confirmation côté caissier dans le détail du groupe. Le relevé PDF
  compte désormais les remboursements comme sorties et ignore les
  déductions d'arrérages (et ne compte plus les prêts accordés comme
  collecte).

  *Limite connue* : un cycle versé pendant que le règlement est en
  attente l'est sans la part du partant ; quand le caissier confirme
  ensuite, cette cotisation reste sur le compte de dépôt (à reverser
  manuellement au bénéficiaire concerné).

- [x] **5.2** Tests dans `exit-settlement.spec.ts` : ventilation du
  règlement et membre gardé actif, remboursement + retrait de la
  rotation, confirmation réservée au caissier, double confirmation
  concurrente refusée.

---

## Étape 6 — Notifications push réelles — FAIT (code)

Indépendant du reste, à faire quand les identifiants de prod seront
disponibles (cf. README, "Étapes suivantes" #2).

- [x] **6.1** `User.pushToken` (migration) ; `PUT /notifications/push-token`
  (jeton validé, retiré d'un autre compte qui l'aurait déjà) et
  `DELETE /notifications/push-token` (déconnexion). Mobile
  (`src/services/push.ts`) : jeton enregistré après la permission
  (écran 19), à la connexion et au lancement si la permission est déjà
  accordée ; effacé à la déconnexion.
- [x] **6.2** `NotificationsService.dispatch` : push via l'API Expo
  (`ExpoPushClient`, sans dépendance), jeton expiré effacé, **secours
  SMS** si pas de jeton ou échec (désactivable :
  `NOTIFICATIONS_SMS_FALLBACK=false`). Ne lève jamais.
- [x] **6.3** Tests dans `notifications.dispatch.spec.ts`.

**Reste à faire pour la prod (hors code)** : lier le projet à EAS
(`eas init`, qui renseigne `extra.eas.projectId` — sans lui l'app ne
demande pas de jeton) et déposer les identifiants FCM / APNs sur EAS.
Au passage : la déconnexion purge désormais le jeton d'accès stocké
(elle ne le faisait pas : la session était restaurée au lancement).

---

## Étape 7 — Finitions mineures — LARGEMENT FAIT

À caser au fil des PR précédentes, sans ordre imposé entre elles.

- [ ] **7.1** Tokenisation carte réelle plutôt que `tok_${Date.now()}`
  (`payment/add-method.tsx:73`) — dépend du choix d'agrégateur carte pour
  la diaspora. Bloqué tant que ce choix n'est pas fait.
- [x] **7.2** Partage natif du reçu (`payment/receipt.tsx`, `Share` de
  React Native, sans dépendance) ; le détail de transaction (écran 68)
  affiche « Confirmé par le caissier » au lieu d'une référence opérateur.
- [x] **7.4** `POST /auth/refresh` (rotation des jetons). Le mobile
  renouvelle silencieusement le jeton sur un 401 **en cours
  d'utilisation** ; au lancement, pas de renouvellement : le PIN reste
  demandé à chaque ouverture. Limite : refresh token sans révocation
  côté serveur (valable 30 j, purgé de l'appareil à la déconnexion).
- [x] **7.5** Sans objet tant que le paiement in-app est désactivé (7.6) :
  plus de paiement abandonné ni de montant à revérifier — une
  déclaration non reçue est rejetée par le caissier. À reprendre si
  `CINETPAY_ENABLED=true`.
- [x] **7.6 — Décision : paiement direct au caissier.** Le membre paie
  sur le compte de dépôt du caissier puis **déclare** son paiement
  (écran `payment/declare` : cotisation, cagnotte, échéance de prêt) ; le
  caissier le **confirme** ou le rejette depuis la carte « Paiements à
  confirmer » du groupe (`/payments/group/:id/pending`), avec les mêmes
  effets que l'ancien webhook. Il y confirme aussi les prêts accordés
  qu'il a versés. L'initiation CinetPay est désactivée
  (`CINETPAY_ENABLED=true` pour la réactiver ; code et webhook gardés).
- [ ] **7.3** Optimiser le cron de retards (`notifications.service.ts`)
  si le nombre de groupes actifs devient significatif (O(n) requêtes par
  cycle en retard — acceptable à l'échelle MVP). Laissé volontairement.

---

## Suivi

| Étape | Thème | Bloquant pour | Statut |
|---|---|---|---|
| 0 | Sécurité & quick wins | — | Fait (branche `fix/backend-step0-security`) |
| 1 | Traçage prêt ↔ transaction | Étape 2 (pattern réutilisé) | Fait (branche `fix/backend-step1-loan-tracing`) |
| 2 | Versement de tour de rotation | Étape 3 | Fait |
| 3 | Dette & déduction d'arrérages | — | Fait |
| 4 | Versement de cagnotte événement | — | Fait |
| 5 | Sortie de groupe avec dette | — | Fait |
| 6 | Notifications push | `eas init` + identifiants FCM/APNs (config) | Fait (code) |
| 7 | Finitions mineures | — | Fait, sauf 7.1 (choix PSP carte) et 7.3 (optimisation, plus tard) |

Mettre à jour ce tableau (et cocher les cases ci-dessus) à chaque PR
mergée qui clôt un point.
