-- Rattrapage d'écarts entre le schéma et les migrations (détectés par la CI) :
-- clés étrangères absentes de group_messages ; cycleId des transactions en
-- SET NULL (un cycle supprimé lors d'une sortie ne doit pas être bloqué).
-- DropForeignKey
ALTER TABLE "ledger_transactions" DROP CONSTRAINT "ledger_transactions_cycleId_fkey";

-- AddForeignKey
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_messages" ADD CONSTRAINT "group_messages_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "cycles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

