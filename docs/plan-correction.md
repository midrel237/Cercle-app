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

## Étape 2 — Implémenter le versement de tour de rotation (cœur métier)

**La fonctionnalité la plus critique manquante du projet.** Dépend de
l'étape 1 pour le pattern de traçage transaction ↔ entité métier
(`cycleId` existe déjà sur `LedgerTransaction`, donc pas de migration
nécessaire ici — contrairement aux prêts).

- [ ] **2.1** Ajouter `GroupsService.checkCycleCompletion(cycleId)` (ou
  logique équivalente déclenchée après chaque confirmation de cotisation
  via le webhook) :
  - compte les `LedgerTransaction` `CONTRIBUTION` `CONFIRMED` du cycle actif
    vs le nombre de membres actifs du groupe ;
  - si complet : dans une **transaction Prisma (`$transaction`)** —
    1. crée la `LedgerTransaction` `ROTATION_PAYOUT` (créditée au
       bénéficiaire du cycle, montant = `expectedAmount - deductedAmount`,
       cf. 2.3) ;
    2. passe le `Cycle` en `COMPLETED`, renseigne `paidOutAmount` ;
    3. active le cycle suivant (`cycleNumber + 1`) s'il existe, sinon
       marque le groupe comme ayant terminé sa rotation complète (champ à
       définir : soit déduit de `COMPLETED` sur le dernier cycle, soit un
       nouveau statut `Group.rotationCompletedAt`).

- [ ] **2.2** Brancher cet appel à l'endroit où une cotisation passe
  `CONFIRMED` : `PaymentsService.handleWebhook` → `transactionsService.confirm`
  (`payments.service.ts:195`). Après confirmation, si `type === 'CONTRIBUTION'`
  et `cycleId` renseigné, appeler `checkCycleCompletion`.

- [ ] **2.3** Implémenter la déduction des arrérages (voir étape 3) au
  moment du calcul du `paidOutAmount` — sinon les deux fonctionnalités se
  recoupent ; les développer dans le même PR a du sens.

- [ ] **2.4** Notifier le bénéficiaire (et idéalement le groupe) à la
  complétion du cycle — réutilise `NotificationsService.create` déjà
  existant (type `GROUP_ACTIVITY`), alimente enfin l'écran mobile
  `group/[id]/cycle-completed.tsx` qui n'a aujourd'hui aucune donnée
  réelle à afficher.

- [ ] **2.5** Tests : scénario complet à 3 membres — tous cotisent →
  `ROTATION_PAYOUT` créé, cycle 1 `COMPLETED`, cycle 2 `ACTIVE` ; scénario
  incomplet (2/3 cotisations) → rien ne se déclenche.

**Risque principal** : concurrence (deux webhooks de confirmation
arrivant presque simultanément pour les deux dernières cotisations du
cycle). Utiliser une contrainte ou un verrou (`SELECT ... FOR UPDATE` via
Prisma raw, ou re-vérifier le statut du cycle à l'intérieur de la
transaction avant de créer le payout) pour éviter un double versement.

---

## Étape 3 — Implémenter `outstandingDebt` et `ARREARS_DEDUCTION`

Dépend de l'étape 2 (le point de déduction est au moment du payout).

- [ ] **3.1** Décider du déclencheur d'accumulation de dette : au passage
  `LATE_PAYMENT_ALERT` du cron (`notifications.service.ts:49`) ? À la
  clôture du cycle si un membre n'a jamais payé sa cotisation avant que le
  cycle suivant démarre ? Trancher la règle produit exacte avant de coder
  (le schéma Prisma documente l'intention mais pas la règle de
  déclenchement précise).

- [ ] **3.2** Incrémenter `GroupMember.outstandingDebt` au moment choisi.

- [ ] **3.3** Dans `checkCycleCompletion` (étape 2.1), si le bénéficiaire a
  un `outstandingDebt > 0`, créer une `LedgerTransaction`
  `ARREARS_DEDUCTION` et réduire le `paidOutAmount` en conséquence, puis
  remettre `outstandingDebt` à 0 (ou au solde restant si déduction
  partielle faute de cagnotte suffisante — à trancher en 3.1).

- [ ] **3.4** Tests : membre en retard reçoit son tour avec dette →
  `ARREARS_DEDUCTION` créée, `paidOutAmount` réduit, `outstandingDebt`
  remis à zéro.

---

## Étape 4 — Versement de cagnotte d'événement (`EVENT_PAYOUT`)

Même pattern que l'étape 2, à plus petite échelle, indépendant des
étapes 2/3 mais plus simple à faire après puisque le pattern
« transaction créée dans un `$transaction` + mise à jour de statut » aura
déjà été posé.

- [ ] **4.1** Dans `EventsService.close` (`events.service.ts:187`), créer
  la `LedgerTransaction` `EVENT_PAYOUT` (créditée au bénéficiaire, montant
  = somme des `EventContribution` confirmées) avant/avec le passage à
  `CLOSED`.

- [ ] **4.2** Test : clôture d'un événement avec 2 contributions confirmées
  → `EVENT_PAYOUT` créé avec le bon montant.

---

## Étape 5 — Corriger le flux de sortie de groupe avec dette

Indépendant des étapes 2-4, mais plus simple à traiter après avoir mis en
place le pattern `$transaction` pour les opérations financières
multi-étapes.

- [ ] **5.1** Dans `GroupsService.decideExit` (`groups.service.ts:739`),
  ne pas désactiver le membre (`isActive: false`) tant que la
  `MEMBER_EXIT_SETTLEMENT` due reste `PENDING`. Deux options : garder le
  membre actif jusqu'à confirmation du règlement (webhook), ou introduire
  un statut intermédiaire explicite (`exitStatus: 'APPROVED'` mais
  `isActive: true` jusqu'à règlement, puis un second endpoint/webhook qui
  finalise la désactivation).

- [ ] **5.2** Test : admin approuve la sortie d'un membre avec dette → le
  membre reste actif et apparaît comme « sortie en attente de règlement »
  jusqu'à confirmation du paiement.

---

## Étape 6 — Notifications push réelles

Indépendant du reste, à faire quand les identifiants de prod seront
disponibles (cf. README, "Étapes suivantes" #2).

- [ ] **6.1** Stocker le token Expo Push côté `User` (migration Prisma :
  `pushToken String?`) ; endpoint mobile pour l'enregistrer après la
  permission accordée (`notification-permission.tsx`).

- [ ] **6.2** Implémenter `NotificationsService.dispatch`
  (`notifications.service.ts:113`) : appel à l'API Expo Push ; fallback
  SMS via `SmsService` existant si l'envoi push échoue ou si le token est
  absent.

- [ ] **6.3** Test : `dispatch` appelle le bon provider selon la présence
  du token ; échec push → fallback SMS appelé.

---

## Étape 7 — Finitions mineures

À caser au fil des PR précédentes, sans ordre imposé entre elles.

- [ ] **7.1** Tokenisation carte réelle plutôt que `tok_${Date.now()}`
  (`payment/add-method.tsx:73`) — dépend du choix d'agrégateur carte pour
  la diaspora (hors scope CinetPay Mobile Money).
- [ ] **7.2** Partage natif du reçu (`payment/receipt.tsx:82`,
  `expo-sharing`).
- [ ] **7.4** Aucun endpoint `/auth/refresh` n'existe alors qu'un
  `refreshToken` (30 j) est émis : à l'expiration de l'access token
  (15 min), le mobile doit repasser par le PIN. Ajouter la route de
  renouvellement ou cesser d'émettre le refresh token.
- [ ] **7.5** Expirer les transactions `PENDING` sans webhook (paiement
  abandonné) et revérifier le montant auprès de l'API CinetPay
  (`/v2/payment/check`) avant de confirmer.
- [ ] **7.3** Optimiser le cron de retards (`notifications.service.ts:49`)
  si le nombre de groupes actifs devient significatif (actuellement O(n)
  requêtes par cycle en retard — acceptable à l'échelle MVP).

---

## Suivi

| Étape | Thème | Bloquant pour | Statut |
|---|---|---|---|
| 0 | Sécurité & quick wins | — | Fait (branche `fix/backend-step0-security`) |
| 1 | Traçage prêt ↔ transaction | Étape 2 (pattern réutilisé) | Fait (branche `fix/backend-step1-loan-tracing`) |
| 2 | Versement de tour de rotation | Étape 3 | À faire |
| 3 | Dette & déduction d'arrérages | — | À faire |
| 4 | Versement de cagnotte événement | — | À faire |
| 5 | Sortie de groupe avec dette | — | À faire |
| 6 | Notifications push | Identifiants prod Expo | À faire |
| 7 | Finitions mineures | — | À faire |

Mettre à jour ce tableau (et cocher les cases ci-dessus) à chaque PR
mergée qui clôt un point.
