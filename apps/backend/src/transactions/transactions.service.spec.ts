import { TransactionsService } from './transactions.service';
import type { PrismaService } from '../database/prisma.service';

/** Idempotence face aux webhooks rejoués ou arrivés dans le désordre. */
describe('TransactionsService — idempotence', () => {
  function setup(updatedCount: number) {
    const prisma = {
      ledgerTransaction: {
        updateMany: jest.fn().mockResolvedValue({ count: updatedCount }),
        findUnique: jest.fn().mockResolvedValue({ id: 'tx1', type: 'LOAN_REPAYMENT' }),
      },
    };
    return { prisma, service: new TransactionsService(prisma as unknown as PrismaService) };
  }

  it('confirme une transaction en attente', async () => {
    const { prisma, service } = setup(1);
    await expect(service.confirm('tx1', 'ref')).resolves.toMatchObject({ id: 'tx1' });
    expect(prisma.ledgerTransaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tx1', status: { in: ['PENDING', 'PROCESSING'] } } }),
    );
  });

  it('renvoie null pour un webhook de confirmation rejoué', async () => {
    const { service } = setup(0);
    await expect(service.confirm('tx1', 'ref')).resolves.toBeNull();
  });

  it('un échec tardif ne modifie pas une transaction déjà confirmée', async () => {
    const { prisma, service } = setup(0);
    await expect(service.markFailed('tx1')).resolves.toBeNull();
    expect(prisma.ledgerTransaction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tx1', status: { in: ['PENDING', 'PROCESSING'] } } }),
    );
  });
});
