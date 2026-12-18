import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { hashServerSeed, randomSeed } from '@/lib/provablyFair';

// Per-user provably-fair seed commitment (shared across all games).
export async function getOrCreateSeedState(userId: string) {
  const existing = await prisma.seedState.findUnique({ where: { userId } });
  if (existing) return existing;
  const serverSeed = randomSeed();
  try {
    return await prisma.seedState.create({
      data: {
        userId,
        serverSeed,
        serverSeedHash: hashServerSeed(serverSeed),
        clientSeed: randomSeed(8),
        nonce: 0,
      },
    });
  } catch (e) {
    // Lost the first-play create race (userId is unique): re-read the winner.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const row = await prisma.seedState.findUnique({ where: { userId } });
      if (row) return row;
    }
    throw e;
  }
}

// Rotate: reveal the old server seed, commit to a new one, reset nonce.
// Runs under the same per-user seed row lock as playGame so a rotate can never
// interleave with an in-flight round (which would corrupt nonce/seed state, M2).
export async function rotateSeed(userId: string, newClientSeed?: string) {
  await getOrCreateSeedState(userId); // ensure a row exists to lock
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SeedState" WHERE "userId" = ${userId} FOR UPDATE`;
    const current = await tx.seedState.findUnique({ where: { userId } });
    if (!current) throw new Error('种子状态缺失');
    const serverSeed = randomSeed();
    const updated = await tx.seedState.update({
      where: { userId },
      data: {
        serverSeed,
        serverSeedHash: hashServerSeed(serverSeed),
        clientSeed: newClientSeed && newClientSeed.length > 0 ? newClientSeed : current.clientSeed,
        nonce: 0,
      },
    });
    return {
      revealed: { serverSeed: current.serverSeed, serverSeedHash: current.serverSeedHash, nonce: current.nonce },
      next: { serverSeedHash: updated.serverSeedHash, clientSeed: updated.clientSeed, nonce: updated.nonce },
    };
  });
}
