-- Étape 4 : versement de la cagnotte d'évènement (EVENT_PAYOUT) lié à l'évènement.
ALTER TABLE "group_events" ADD COLUMN "payoutTransactionId" TEXT;

CREATE UNIQUE INDEX "group_events_payoutTransactionId_key" ON "group_events"("payoutTransactionId");

ALTER TABLE "group_events" ADD CONSTRAINT "group_events_payoutTransactionId_fkey" FOREIGN KEY ("payoutTransactionId") REFERENCES "ledger_transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
