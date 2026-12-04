import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';

/** Champs d'un utilisateur exposables aux autres membres d'un groupe. */
export const PUBLIC_USER_SELECT = { id: true, fullName: true } as const;

export async function assertActiveMember(prisma: PrismaService, groupId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId } },
  });
  if (!member || !member.isActive) {
    throw new ForbiddenException('Action réservée aux membres du groupe.');
  }
  return member;
}
