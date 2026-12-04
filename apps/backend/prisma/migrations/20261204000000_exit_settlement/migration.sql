-- Sortie de groupe : règlement confirmé par le caissier (plan de correction, point 5.1)
-- Schema source: apps/backend/prisma/schema.prisma
--   enum GroupMemberExitStatus + SETTLEMENT_PENDING
--   enum TransactionType       + MEMBER_EXIT_REFUND
ALTER TYPE "GroupMemberExitStatus" ADD VALUE 'SETTLEMENT_PENDING' BEFORE 'APPROVED';
ALTER TYPE "TransactionType" ADD VALUE 'MEMBER_EXIT_REFUND';
