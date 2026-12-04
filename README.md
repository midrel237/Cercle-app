# Cercle — Plateforme de tontine digitalisée (Njangi)

Monorepo du MVP (Expo + NestJS + PostgreSQL/Prisma), conforme au *Cahier des
charges Tontine App* et à la maquette `Cercle_maquettes_ecrans.html` (80 écrans).

## Stack

| Composant | Choix |
|---|---|
| Mobile | React Native + Expo 57, Expo Router |
| Backend | NestJS 11, API REST |
| BDD | PostgreSQL (Prisma 7, adaptateur pg) |
| KYC | Didit eKYC (flux hébergé + webhook signé) |
| Mobile Money | Agrégateur (CinetPay/Maviance) |
| Notifications | In-app + cron @nestjs/schedule (Expo Push/SMS à brancher) |
| Relevés PDF | Générateur TypeScript pur (node:zlib) — module statements |
| SMS | Termii (SmsProvider, console en dev) |
| Auth | JWT + Secure Store + biométrie + OTP SMS |

## Documentation

- Installation Windows (Node, OneDrive, chemins longs, PostgreSQL) :
  docs/installation-windows.md
- Migration des dépendances (Expo 57, NestJS 11, Prisma 7, TS 6.0.3) :
  docs/dev-notes-dependances-2026-08.md
- Cartographie des 80 écrans : docs/screens-map.md
- **Plan de correction et d'avancement (audit backend, suivi à cocher) :
  docs/plan-correction.md**

## Démarrage

```bash
npm install
cp .env.example apps/backend/.env   # DATABASE_URL, secrets JWT (obligatoires), SMS_PROVIDER, DIDIT_*, CINETPAY_*
npx prisma generate                # backend (Prisma 7 ne charge plus les .env)

npm run backend:migrate             # schéma Prisma -> PostgreSQL
npm run backend                     # API sur http://localhost:3000/api/v1
npm run mobile                      # Expo (autre terminal)
```

## État actuel (4 décembre 2026)

### Backend (NestJS 11 + Prisma 7)

- ✅ Modules : auth, users, kyc (Didit v3), groups (+ rotation), transactions
  (ledger append-only), payments (CinetPay), loans, events, notifications
  (cron des retards), statements (PDF), common/sms (Termii).
- ✅ **Sécurité (audit, étape 0)** : `/auth/pin/create` et `/auth/register`
  exigent le JWT issu de l'OTP (fin d'une prise de contrôle de compte
  possible) ; plus aucun `pinHash` ni téléphone exposé ; garde
  d'appartenance sur groupes, historique, événements, prêts ; throttling
  `/auth/*` par numéro de téléphone ; secret JWT obligatoire.
- ✅ **Prêts (étape 1)** : remboursement rattaché au bon prêt
  (`relatedLoanId`), échéances dans l'ordre ; webhooks idempotents (un
  webhook rejoué ne solde plus deux échéances).
- ✅ **Versement du tour de rotation (étapes 2-3)** : le caissier confirme
  avoir versé la cagnotte (`POST /groups/:id/cycles/:cycleId/payout`) →
  `ROTATION_PAYOUT` tracé, cycle clôturé, suivant activé. Versement partiel
  après l'échéance : les cotisations manquantes deviennent une dette,
  déduite du tour du retardataire (`ARREARS_DEDUCTION`).
- ✅ **Sortie avant son tour (point 5.0)** : le cycle du partant est supprimé
  et les suivants avancent ; le bénéficiaire du cycle en cours ne peut pas
  partir avant son versement.
- ✅ Tests Jest : **63** (CI GitHub Actions : lint, build, tests backend ;
  lint, tsc mobile).

### Mobile (Expo 57 + Expo Router)

- ✅ Les 80 écrans de la maquette sont implémentés (KYC 8-12 délégués au
  flux hébergé Didit ; quelques routes conservées en redirection pour les
  liens profonds). Correspondance : docs/screens-map.md.
- ✅ i18n FR/EN, endpoints typés en miroir du backend.
- ✅ Écran 31 : montant collecté et bouton « J'ai versé la cagnotte » pour
  le caissier ; écrans 45/50/52 : sortie bloquée pour le bénéficiaire du
  cycle en cours.

## Étapes suivantes

Détail, règles retenues et état d'avancement : **docs/plan-correction.md**.

1. Sortie d'un membre ayant déjà reçu son tour (point 5.1, en cours) :
   règlement des retards + cycles restants, confirmé par le caissier.
2. Cagnotte d'événement : versement au bénéficiaire (`EVENT_PAYOUT`).
3. Dette : paiement direct par le membre, dette d'un membre dont le tour
   est passé.
4. **À arbitrer** : l'encaissement CinetPay se fait sur le compte marchand
   Cercle, alors que l'Option A prévoit que la plateforme ne détient jamais
   les fonds (point 7.6).
5. Notifications push Expo (token par utilisateur), route `/auth/refresh`.
6. Identifiants de production Termii / Didit / CinetPay ; PSP carte diaspora.
7. Règle trustScore (dégradation, plancher, récupération).

## Points d'attention

- Rendu visuel du PDF de relevé à valider depuis l'app avant la prod.
- Le throttling `/auth/*` est stocké en mémoire : à passer sur Redis si le
  backend tourne sur plusieurs instances.
- Les parcours corrigés (OTP → PIN, login, versement, sortie) sont couverts
  par des tests unitaires mais restent à valider de bout en bout sur
  appareil avec une base réelle.
